#include <assert.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>

#include "calibration.h"
#include "calibration_session.h"
#include "cadence_calc.h"
#include "factory_calibration.h"
#include "filters.h"
#include "ant_bpwr.h"
#include "ble_cps.h"
#include "power_calc.h"
#include "settings_storage.h"
#include "spm_protocol.h"
#include "torque_calc.h"

static void assert_near(float actual, float expected, float tolerance)
{
    assert(fabsf(actual - expected) <= tolerance);
}

static void test_zero_calibration(void)
{
    spm_calibration_t calibration = spm_calibration_default();
    spm_zero_quality_t quality;
    const int32_t samples[] = {
        100, 101, 99, 100, 100, 101, 99, 100,
        100, 101, 99, 100, 100, 101, 99, 100
    };

    assert(spm_calibration_update_zero_channel(&calibration, 0u, samples, 16u, &quality) ==
           SPM_CALIBRATION_OK);
    assert(calibration.zero_offset[0] == 100);
    assert(calibration.valid);
    assert(quality.span == 2);
}

static void test_zero_rejects_unstable_samples(void)
{
    spm_calibration_t calibration = spm_calibration_default();
    const int32_t samples[] = {
        100, 101, 99, 100, 100, 101, 99, 100,
        100, 101, 99, 100, 100, 101, 99, 900
    };

    assert(spm_calibration_update_zero_channel(&calibration, 0u, samples, 16u, 0) ==
           SPM_CALIBRATION_UNSTABLE_ZERO);
    assert(!calibration.valid);
}

static void test_multi_channel_zero(void)
{
    spm_calibration_t calibration = spm_calibration_default();
    spm_zero_quality_t qualities[2];
    const int32_t samples[] = {
        1000, 2000,
        1001, 2001,
        999, 1999,
        1000, 2000,
        1000, 2000,
        1001, 2001,
        999, 1999,
        1000, 2000,
        1000, 2000,
        1001, 2001,
        999, 1999,
        1000, 2000,
        1000, 2000,
        1001, 2001,
        999, 1999,
        1000, 2000
    };

    assert(spm_calibration_update_zero_multi(&calibration, samples, 16u, 2u, qualities) ==
           SPM_CALIBRATION_OK);
    assert(calibration.zero_offset[0] == 1000);
    assert(calibration.zero_offset[1] == 2000);
    assert(qualities[0].span == 2);
    assert(qualities[1].span == 2);
}

static void test_hanging_weight_scale(void)
{
    spm_calibration_t calibration = spm_calibration_default();

    assert(spm_calibration_update_scale_from_hanging_weight(
        &calibration,
        10.0f,
        0.17f,
        100000.0f,
        101000.0f));

    assert_near(calibration.torque_scale_nm_per_count[0], 0.0166713f, 0.0001f);
}

static void test_torque_and_power(void)
{
    spm_calibration_t calibration = spm_calibration_default();
    calibration.zero_offset[0] = 1000;
    calibration.torque_scale_nm_per_count[0] = 0.01f;
    calibration.valid = true;

    assert_near(spm_torque_from_adc(1500.0f, &calibration, 25.0f), 5.0f, 0.001f);
    assert_near(spm_angular_velocity_from_cadence(90.0f), 9.42477f, 0.001f);
    assert_near(spm_power_from_torque_and_cadence(5.0f, 90.0f), 47.1239f, 0.01f);
}

static void test_multi_channel_torque_with_temperature_compensation(void)
{
    spm_calibration_t calibration = spm_calibration_default();
    spm_torque_result_t result;
    const int32_t raw_counts[] = {1510, 2505};

    calibration.channel_count = 2u;
    calibration.zero_offset[0] = 1000;
    calibration.zero_offset[1] = 2000;
    calibration.torque_scale_nm_per_count[0] = 0.01f;
    calibration.torque_scale_nm_per_count[1] = 0.02f;
    calibration.channel_weight[0] = 1.0f;
    calibration.channel_weight[1] = 1.0f;
    calibration.valid = true;

    assert(spm_calibration_set_temperature_compensation(&calibration, 0u, 1.0f, 0.0f));
    assert(spm_calibration_set_temperature_compensation(&calibration, 1u, 0.5f, 0.0f));

    assert(spm_torque_from_channels(raw_counts, 2u, &calibration, 35.0f, &result));
    assert(result.used_channels == 2u);
    assert_near(result.channel_torque_nm[0], 5.0f, 0.001f);
    assert_near(result.channel_torque_nm[1], 10.0f, 0.001f);
    assert_near(result.torque_nm, 7.5f, 0.001f);
}

static void test_saturated_channel_is_rejected(void)
{
    spm_calibration_t calibration = spm_calibration_default();
    spm_torque_result_t result;
    const int32_t raw_counts[] = {SPM_ADC_RAW_MAX_COUNTS, 2500};

    calibration.channel_count = 2u;
    calibration.zero_offset[0] = 1000;
    calibration.zero_offset[1] = 2000;
    calibration.torque_scale_nm_per_count[0] = 0.01f;
    calibration.torque_scale_nm_per_count[1] = 0.01f;
    calibration.channel_weight[0] = 1.0f;
    calibration.channel_weight[1] = 1.0f;
    calibration.valid = true;

    assert(spm_torque_from_channels(raw_counts, 2u, &calibration, 25.0f, &result));
    assert((result.flags & SPM_TORQUE_FLAG_CHANNEL_SATURATED) != 0u);
    assert(result.used_channels == 1u);
    assert_near(result.torque_nm, 5.0f, 0.001f);
}

static void test_factory_linear_fit(void)
{
    spm_calibration_t calibration = spm_calibration_default();
    spm_linear_fit_t fit;
    const float raw_counts[] = {1000.0f, 1500.0f, 2000.0f, 2500.0f, 3000.0f};
    const float torque_nm[] = {0.0f, 5.0f, 10.0f, 15.0f, 20.0f};

    assert(spm_factory_fit_linear(raw_counts, torque_nm, 5u, &fit));
    assert(fit.valid);
    assert_near(fit.slope_nm_per_count, 0.01f, 0.00001f);
    assert_near(fit.equivalent_zero_counts, 1000.0f, 0.001f);
    assert_near(fit.max_abs_error_nm, 0.0f, 0.001f);

    calibration.channel_count = 1u;
    assert(spm_factory_apply_linear_fit_to_channel(&calibration, 0u, &fit));
    assert(calibration.zero_offset[0] == 1000);
    assert_near(calibration.torque_scale_nm_per_count[0], 0.01f, 0.00001f);
    assert(calibration.valid);
}

static void test_settings_storage_crc_and_slots(void)
{
    spm_calibration_t calibration = spm_calibration_default();
    spm_calibration_t loaded = spm_calibration_default();
    uint32_t crc_before;
    uint32_t crc_after;

    spm_settings_reset_simulated_storage();

    calibration.channel_count = 2u;
    calibration.zero_offset[0] = 1000;
    calibration.zero_offset[1] = 2000;
    calibration.torque_scale_nm_per_count[0] = 0.01f;
    calibration.torque_scale_nm_per_count[1] = 0.02f;
    calibration.valid = true;

    crc_before = spm_settings_calibration_crc32(&calibration);
    calibration.zero_offset[0] = 1001;
    crc_after = spm_settings_calibration_crc32(&calibration);
    assert(crc_before != crc_after);

    assert(spm_settings_save_calibration(&calibration));
    calibration.zero_offset[0] = 1200;
    calibration.calibration_counter++;
    assert(spm_settings_save_calibration(&calibration));

    assert(spm_settings_load_calibration(&loaded));
    assert(loaded.zero_offset[0] == 1200);
    assert(loaded.calibration_counter == calibration.calibration_counter);
}

static void test_ble_cps_payload(void)
{
    spm_ble_cps_measurement_payload_t payload;

    assert(spm_ble_cps_build_measurement_payload(250, 513u, 1024u, &payload));
    assert(payload.length == 8u);
    assert(payload.bytes[0] == SPM_BLE_CPS_FLAG_CRANK_REVOLUTION_DATA_PRESENT);
    assert(payload.bytes[1] == 0x00u);
    assert(payload.bytes[2] == 0xFAu);
    assert(payload.bytes[3] == 0x00u);
    assert(payload.bytes[4] == 0x01u);
    assert(payload.bytes[5] == 0x02u);
    assert(payload.bytes[6] == 0x00u);
    assert(payload.bytes[7] == 0x04u);
}

static void test_ant_bpwr_payload(void)
{
    spm_ant_bpwr_payload_t payload;

    assert(spm_ant_bpwr_build_standard_power_payload(250, 7u, 3000u, 90u, &payload));
    assert(payload.bytes[0] == SPM_ANT_BPWR_PAGE_STANDARD_POWER_ONLY);
    assert(payload.bytes[1] == 7u);
    assert(payload.bytes[2] == SPM_ANT_BPWR_UNKNOWN_PEDAL_POWER);
    assert(payload.bytes[3] == 90u);
    assert(payload.bytes[4] == 0xB8u);
    assert(payload.bytes[5] == 0x0Bu);
    assert(payload.bytes[6] == 0xFAu);
    assert(payload.bytes[7] == 0x00u);
}

static void test_cadence(void)
{
    spm_cadence_tracker_t cadence;
    spm_cadence_init(&cadence);

    assert(spm_cadence_on_revolution(&cadence, 1000u));
    assert_near(cadence.cadence_rpm, 0.0f, 0.001f);

    assert(spm_cadence_on_revolution(&cadence, 2000u));
    assert_near(cadence.cadence_rpm, 60.0f, 0.001f);
    assert(cadence.cumulative_revolutions == 2u);

    spm_cadence_update_timeout(&cadence, 6001u, 3000u);
    assert_near(cadence.cadence_rpm, 0.0f, 0.001f);
}

static void test_lowpass(void)
{
    spm_lowpass_filter_t filter;
    spm_lowpass_filter_init(&filter, 0.5f);

    assert_near(spm_lowpass_filter_apply(&filter, 10.0f), 10.0f, 0.001f);
    assert_near(spm_lowpass_filter_apply(&filter, 20.0f), 15.0f, 0.001f);
    assert_near(spm_median3(3.0f, 1.0f, 2.0f), 2.0f, 0.001f);
    assert_near(spm_deadband_apply(0.2f, 0.5f), 0.0f, 0.001f);
    assert_near(spm_slew_limit(10.0f, 20.0f, 3.0f), 13.0f, 0.001f);
}

static void test_protocol_frame(void)
{
    const uint8_t payload[] = {0x17u, 0x03u, 0x00u};
    uint8_t frame[SPM_PROTOCOL_MAX_FRAME_SIZE];
    spm_protocol_frame_t parsed;
    const size_t length = spm_protocol_build_frame(
        SPM_PROTOCOL_MESSAGE_CONTROL_REQUEST,
        42u,
        123456u,
        payload,
        sizeof(payload),
        frame,
        sizeof(frame));

    assert(length == SPM_PROTOCOL_HEADER_SIZE + sizeof(payload) + SPM_PROTOCOL_CRC_SIZE);
    assert(spm_protocol_parse_frame(frame, length, &parsed));
    assert(parsed.version == SPM_PROTOCOL_VERSION);
    assert(parsed.type == SPM_PROTOCOL_MESSAGE_CONTROL_REQUEST);
    assert(parsed.sequence == 42u);
    assert(parsed.timestamp_ms == 123456u);
    assert(parsed.payload_length == sizeof(payload));
    assert(parsed.payload[0] == payload[0]);

    frame[5] ^= 0x80u;
    assert(!spm_protocol_parse_frame(frame, length, &parsed));
}

static void test_candidate_calibration_commit_gate(void)
{
    spm_calibration_t active = spm_calibration_default();
    spm_calibration_t committed;
    spm_calibration_session_t session;
    const spm_reference_validation_t pass = {3u, 0.72f, -0.08f, 0.90f};
    const spm_reference_validation_t fail = {3u, 1.01f, 0.11f, 1.20f};

    active.valid = true;
    spm_calibration_session_init(&session);
    assert(spm_calibration_session_begin(&session, &active, 7u));
    assert(spm_calibration_session_set_scale(&session, 0u, 0.012f));
    spm_calibration_session_mark_zero_quality(&session, true);
    assert(!spm_calibration_session_submit_reference(&session, &fail));
    assert(!spm_calibration_session_can_commit(&session));
    spm_calibration_session_rollback(&session);

    assert(spm_calibration_session_begin(&session, &active, 8u));
    assert(spm_calibration_session_set_scale(&session, 0u, 0.012f));
    spm_calibration_session_mark_zero_quality(&session, true);
    assert(spm_calibration_session_submit_reference(&session, &pass));
    assert(spm_calibration_session_can_commit(&session));
    assert(spm_calibration_session_commit(&session, &committed));
    assert(committed.valid);
    assert(committed.calibration_counter == active.calibration_counter + 1u);
    assert_near(committed.torque_scale_nm_per_count[0], 0.012f, 0.000001f);
}

int main(void)
{
    test_zero_calibration();
    test_zero_rejects_unstable_samples();
    test_multi_channel_zero();
    test_hanging_weight_scale();
    test_torque_and_power();
    test_multi_channel_torque_with_temperature_compensation();
    test_saturated_channel_is_rejected();
    test_factory_linear_fit();
    test_settings_storage_crc_and_slots();
    test_ble_cps_payload();
    test_ant_bpwr_payload();
    test_cadence();
    test_lowpass();
    test_protocol_frame();
    test_candidate_calibration_commit_gate();

    puts("spm_core_tests passed");
    return 0;
}
