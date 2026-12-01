#include <assert.h>
#include <math.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#include "calibration.h"
#include "calibration_session.h"
#include "ads1220.h"
#include "cadence_calc.h"
#include "factory_calibration.h"
#include "filters.h"
#include "imu_cadence.h"
#include "ant_bpwr.h"
#include "ble_cps.h"
#include "power_calc.h"
#include "signal_pipeline.h"
#include "settings_storage.h"
#include "spm_protocol.h"
#include "torque_calc.h"
#include "zero_capture.h"

static void assert_near(float actual, float expected, float tolerance)
{
    if (!(fabsf(actual - expected) <= tolerance)) {
        fprintf(stderr, "assert_near actual=%g expected=%g tolerance=%g\n",
                (double)actual, (double)expected, (double)tolerance);
    }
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
    assert(!calibration.valid);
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
    assert(calibration.calibration_counter == 1u);
    assert(!calibration.valid);
}

static void test_multi_channel_zero_is_atomic(void)
{
    spm_calibration_t calibration = spm_calibration_default();
    const int32_t samples[] = {
        1000, 2000, 1001, 2001, 999, 1999, 1000, 2000,
        1000, 2001, 1001, 1999, 999, 2000, 1000, 5000,
        1000, 2000, 1001, 2001, 999, 1999, 1000, 2000,
        1000, 2001, 1001, 1999, 999, 2000, 1000, 2000
    };

    calibration.zero_offset[0] = 111;
    calibration.zero_offset[1] = 222;
    calibration.calibration_counter = 9u;
    calibration.valid = true;

    assert(spm_calibration_update_zero_multi(&calibration, samples, 16u, 2u, 0) ==
           SPM_CALIBRATION_UNSTABLE_ZERO);
    assert(calibration.zero_offset[0] == 111);
    assert(calibration.zero_offset[1] == 222);
    assert(calibration.calibration_counter == 9u);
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

static void test_calibration_rejects_non_finite_parameters(void)
{
    spm_calibration_t calibration = spm_calibration_default();
    const float original_scale = calibration.torque_scale_nm_per_count[0];

    assert(spm_calibration_known_torque_nm(NAN, 0.17f) == 0.0f);
    assert(!spm_calibration_update_scale_from_hanging_weight(
        &calibration, 10.0f, 0.17f, NAN, 101000.0f));
    assert_near(calibration.torque_scale_nm_per_count[0], original_scale, 0.0f);
    assert(!spm_calibration_set_channel_weight(&calibration, 0u, NAN));
    assert(!spm_calibration_set_temperature_compensation(&calibration, 0u, INFINITY, 0.0f));
    assert(!spm_calibration_set_temperature_compensation(&calibration, 0u, 0.0f, 0.11f));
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
    assert_near(spm_power_from_torque_and_cadence(-5.0f, 90.0f), -47.1239f, 0.01f);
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
    assert(result.used_channel_mask == 0x03u);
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
    assert(result.used_channel_mask == 0x02u);
    assert_near(result.torque_nm, 5.0f, 0.001f);
}

static void test_factory_linear_fit(void)
{
    spm_calibration_t calibration = spm_calibration_default();
    spm_linear_fit_t fit;
    const spm_factory_fit_requirements_t requirements = spm_factory_fit_requirements_default();
    const float raw_counts[] = {1000.0f, 1500.0f, 2000.0f, 2500.0f, 3000.0f};
    const float torque_nm[] = {0.0f, 5.0f, 10.0f, 15.0f, 20.0f};

    assert(spm_factory_fit_linear(raw_counts, torque_nm, 5u, &fit));
    assert(fit.valid);
    assert_near(fit.slope_nm_per_count, 0.01f, 0.00001f);
    assert_near(fit.equivalent_zero_counts, 1000.0f, 0.001f);
    assert_near(fit.max_abs_error_nm, 0.0f, 0.001f);
    assert_near(fit.torque_span_nm, 20.0f, 0.001f);
    assert(!spm_factory_fit_meets_requirements(&fit, 5u, &requirements));

    calibration.channel_count = 1u;
    assert(spm_factory_apply_linear_fit_to_channel(&calibration, 0u, &fit));
    assert(calibration.zero_offset[0] == 1000);
    assert_near(calibration.torque_scale_nm_per_count[0], 0.01f, 0.00001f);
    assert(!calibration.valid);
}

static void test_factory_fit_quality_gate(void)
{
    spm_calibration_t calibration = spm_calibration_default();
    spm_linear_fit_t fit;
    const spm_factory_fit_requirements_t requirements = spm_factory_fit_requirements_default();
    const float raw_counts[] = {1000.0f, 2500.0f, 4000.0f, 5500.0f, 7000.0f};
    const float linear_torque_nm[] = {0.0f, 15.0f, 30.0f, 45.0f, 60.0f};
    const float nonlinear_torque_nm[] = {0.0f, 15.0f, 35.0f, 45.0f, 60.0f};

    assert(spm_factory_fit_linear(raw_counts, linear_torque_nm, 5u, &fit));
    assert(spm_factory_fit_meets_requirements(&fit, 5u, &requirements));
    assert(spm_factory_apply_accepted_linear_fit_to_channel(
        &calibration, 0u, &fit, 5u, &requirements));

    calibration = spm_calibration_default();
    assert(spm_factory_fit_linear(raw_counts, nonlinear_torque_nm, 5u, &fit));
    assert(!spm_factory_fit_meets_requirements(&fit, 5u, &requirements));
    assert(!spm_factory_apply_accepted_linear_fit_to_channel(
        &calibration, 0u, &fit, 5u, &requirements));
}

static void test_factory_fit_rejects_non_finite_data(void)
{
    spm_calibration_t calibration = spm_calibration_default();
    spm_linear_fit_t fit;
    const float raw_counts[] = {1000.0f, 2000.0f, NAN, 4000.0f, 5000.0f};
    const float torque_nm[] = {0.0f, 10.0f, 20.0f, 30.0f, 40.0f};

    assert(!spm_factory_fit_linear(raw_counts, torque_nm, 5u, &fit));
    fit.valid = true;
    fit.slope_nm_per_count = NAN;
    fit.equivalent_zero_counts = 1000.0f;
    assert(!spm_factory_apply_linear_fit_to_channel(&calibration, 0u, &fit));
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

static void test_settings_storage_rejects_unsafe_calibration(void)
{
    spm_calibration_t calibration = spm_calibration_default();
    spm_settings_reset_simulated_storage();

    assert(!spm_settings_save_calibration(&calibration));
    calibration.valid = true;
    calibration.torque_scale_nm_per_count[0] = NAN;
    assert(!spm_settings_save_calibration(&calibration));
    assert(!spm_settings_load_calibration(&calibration));
}

static void test_ble_cps_payload(void)
{
    spm_ble_cps_measurement_payload_t payload;

    assert(spm_ble_cps_build_measurement_payload(250, 513u, 1024u, &payload));
    assert(payload.length == 8u);
    assert(payload.bytes[0] == SPM_BLE_CPS_FLAG_CRANK_REVOLUTION_DATA_PRESENT);
    assert(payload.bytes[0] == 0x20u);
    uint8_t response[SPM_BLE_CPS_CONTROL_RESPONSE_MAX_LEN] = {0};
    assert(spm_ble_cps_build_control_response(0x0Cu, 1u, response) == 5u);
    assert(memcmp(response, (const uint8_t[]){0x20u, 0x0Cu, 1u, 0xFFu, 0xFFu}, 5u) == 0);
    assert(spm_ble_cps_build_control_response(0x0Cu, 4u, response) == 3u);
    assert(response[2] == 4u);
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

static void test_magene_style_cadence_output(void)
{
    assert_near(spm_cadence_resolve_rpm(4.9f, 0.0f), 0.0f, 0.001f);
    assert_near(spm_cadence_resolve_rpm(5.0f, 0.0f), 5.0f, 0.001f);
    assert_near(spm_cadence_resolve_rpm(19.4f, 0.0f), 19.0f, 0.001f);
    assert_near(spm_cadence_resolve_rpm(88.6f, 0.0f), 89.0f, 0.001f);
    assert_near(spm_cadence_resolve_rpm(91.2f, 89.6f), 91.0f, 0.001f);
    assert_near(spm_cadence_resolve_rpm(205.0f, 0.0f), 200.0f, 0.001f);
}

static void test_cadence_rejects_glitch_without_corrupting_state(void)
{
    spm_cadence_tracker_t cadence;
    spm_cadence_init(&cadence);

    assert(spm_cadence_on_revolution(&cadence, 1000u));
    const uint16_t first_event_time = cadence.last_event_time_1_1024s;

    /* 100 ms 毛刺必须完全无副作用；后续正常一圈仍应按 1000 ms 计算。 */
    assert(!spm_cadence_on_revolution(&cadence, 1100u));
    assert(cadence.cumulative_revolutions == 1u);
    assert(cadence.last_revolution_ms == 1000u);
    assert(cadence.last_event_time_1_1024s == first_event_time);

    assert(spm_cadence_on_revolution(&cadence, 2000u));
    assert(cadence.cumulative_revolutions == 2u);
    assert_near(cadence.cadence_rpm, 60.0f, 0.001f);
}

static void test_cadence_restart_and_timestamp_wrap(void)
{
    spm_cadence_tracker_t cadence;
    spm_cadence_init(&cadence);

    assert(spm_cadence_on_revolution(&cadence, 1000u));
    assert(!spm_cadence_on_revolution(&cadence, 8000u));
    assert(cadence.cumulative_revolutions == 2u);
    assert_near(cadence.cadence_rpm, 0.0f, 0.001f);
    assert(spm_cadence_on_revolution(&cadence, 9000u));
    assert_near(cadence.cadence_rpm, 60.0f, 0.001f);

    spm_cadence_init(&cadence);
    assert(spm_cadence_on_revolution(&cadence, UINT32_MAX - 499u));
    assert(spm_cadence_on_revolution(&cadence, 500u));
    assert_near(cadence.cadence_rpm, 60.0f, 0.001f);
}

static void test_cadence_event_clock_long_uptime(void)
{
    spm_cadence_tracker_t cadence;
    spm_cadence_init(&cadence);

    /* 跨过旧版 timestamp_ms * 1024 的约 70 分钟溢出点，码表仍应看到一秒。 */
    assert(spm_cadence_on_revolution(&cadence, 4194000u));
    const uint16_t before_overflow = cadence.last_event_time_1_1024s;
    assert(spm_cadence_on_revolution(&cadence, 4195000u));
    assert((uint16_t)(cadence.last_event_time_1_1024s - before_overflow) == 1024u);

    /* 毫秒计时回卷和 BLE 16 位事件时间回卷都必须保持连续；毛刺不推进时钟。 */
    spm_cadence_init(&cadence);
    uint64_t elapsed_ms = (uint64_t)UINT32_MAX - 499u;
    assert(spm_cadence_on_revolution(&cadence, (uint32_t)elapsed_ms));
    const uint16_t before_wrap = cadence.last_event_time_1_1024s;
    assert(!spm_cadence_on_revolution(&cadence, (uint32_t)(elapsed_ms + 100u)));
    assert(cadence.last_event_time_1_1024s == before_wrap);
    for (uint32_t revolution = 0u; revolution < 1000u; ++revolution) {
        elapsed_ms += 667u;
        assert(spm_cadence_on_revolution(&cadence, (uint32_t)elapsed_ms));
        const uint16_t expected = (uint16_t)(elapsed_ms * 1024u / 1000u);
        assert(cadence.last_event_time_1_1024s == expected);
    }

    /* 长停踩只重建踏频基准，事件时钟仍记录真实经过的时间。 */
    elapsed_ms += 5000000u;
    assert(!spm_cadence_on_revolution(&cadence, (uint32_t)elapsed_ms));
    assert(cadence.last_event_time_1_1024s == (uint16_t)(elapsed_ms * 1024u / 1000u));
    elapsed_ms += 1000u;
    assert(spm_cadence_on_revolution(&cadence, (uint32_t)elapsed_ms));
    assert(cadence.last_event_time_1_1024s == (uint16_t)(elapsed_ms * 1024u / 1000u));
    assert_near(cadence.cadence_rpm, 60.0f, 0.001f);
}

static void calibrate_imu_cadence(spm_imu_cadence_t *tracker)
{
    spm_imu_cadence_init(tracker);
    for (uint32_t sample = 0u; sample < SPM_IMU_GYRO_BIAS_SAMPLES; ++sample) {
        assert(!spm_imu_cadence_update(tracker, 1.5f, sample * 10u));
    }
    assert(tracker->calibrated);
}

static void test_imu_cadence_without_magnet(void)
{
    spm_imu_cadence_t tracker;
    spm_cadence_estimate_t estimate;
    calibrate_imu_cadence(&tracker);

    bool revolution = false;
    for (uint32_t sample = 1u; sample <= 130u; ++sample) {
        const spm_imu_sample_t imu = {
            0.0f, 0.0f, 1.0f, 361.5f, 25.0f, 790u + sample * 10u};
        revolution = spm_imu_cadence_update_sample(&tracker, &imu, &estimate) || revolution;
        if (sample == 30u) {
            assert_near(estimate.cadence_rpm, 60.0f, 3.0f);
        }
    }
    assert(revolution);
    assert(tracker.moving);

    for (uint32_t sample = 131u; sample <= 160u; ++sample) {
        const spm_imu_sample_t imu = {
            0.0f, 0.0f, 1.0f, 601.5f, 25.0f, 790u + sample * 10u};
        (void)spm_imu_cadence_update_sample(&tracker, &imu, &estimate);
    }
    assert_near(estimate.cadence_rpm, 100.0f, 3.0f);

    for (uint32_t sample = 161u; sample <= 230u; ++sample) {
        const spm_imu_sample_t imu = {
            0.0f, 0.0f, 1.0f, 1.5f, 25.0f, 790u + sample * 10u};
        (void)spm_imu_cadence_update_sample(&tracker, &imu, &estimate);
    }
    assert(!estimate.moving);
    assert_near(estimate.cadence_rpm, 0.0f, 0.001f);

    calibrate_imu_cadence(&tracker);
    revolution = false;
    for (uint32_t sample = 1u; sample <= 400u; ++sample) {
        const float vibration_dps = (sample & 1u) ? 101.5f : -98.5f;
        const spm_imu_sample_t imu = {
            0.0f, 0.0f, 1.0f, vibration_dps, 25.0f, 790u + sample * 10u};
        revolution = spm_imu_cadence_update_sample(&tracker, &imu, &estimate) || revolution;
    }
    assert(!revolution);
    assert(!estimate.moving);
}

static void test_imu_axis_selection_preserves_rotation_sign(void)
{
    const float positive[3] = {12.0f, -8.0f, 100.0f};
    const float negative[3] = {-12.0f, 8.0f, -100.0f};

    assert_near(spm_imu_select_gyro_axis(positive, 2u), 100.0f, 0.001f);
    assert_near(spm_imu_select_gyro_axis(negative, 2u), -100.0f, 0.001f);
}

static void test_imu_rotation_axis_projection_handles_mounting_angle(void)
{
    spm_imu_rotation_axis_t axis;
    const float forward[3] = {115.1f, -102.9f, 152.4f};
    const float reverse[3] = {-115.1f, 102.9f, -152.4f};

    spm_imu_rotation_axis_init(&axis);
    assert_near(spm_imu_project_rotation_dps(&axis, forward), 216.9f, 0.5f);
    assert_near(spm_imu_project_rotation_dps(&axis, reverse), -216.9f, 0.5f);
}

static void test_imu_direction_reversal_and_timestamp_wrap(void)
{
    spm_imu_cadence_t tracker;
    spm_cadence_estimate_t estimate;
    calibrate_imu_cadence(&tracker);

    for (uint32_t sample = 1u; sample <= 130u; ++sample) {
        const spm_imu_sample_t imu = {
            0.0f, 0.0f, 1.0f, 361.5f, 25.0f, 790u + sample * 10u};
        (void)spm_imu_cadence_update_sample(&tracker, &imu, &estimate);
    }
    assert(tracker.direction == 1);

    for (uint32_t sample = 131u; sample <= 280u; ++sample) {
        const spm_imu_sample_t imu = {
            0.0f, 0.0f, 1.0f, -358.5f, 25.0f, 790u + sample * 10u};
        (void)spm_imu_cadence_update_sample(&tracker, &imu, &estimate);
    }
    assert(tracker.direction == -1);
    assert(estimate.moving);
    assert_near(estimate.cadence_rpm, 60.0f, 3.0f);

    tracker.last_sample_ms = UINT32_MAX - 5u;
    const spm_imu_sample_t wrapped = {
        0.0f, 0.0f, 1.0f, -358.5f, 25.0f, 4u};
    (void)spm_imu_cadence_update_sample(&tracker, &wrapped, &estimate);
    assert(tracker.last_sample_ms == 4u);
    assert(estimate.moving);
}

static void test_imu_cadence_starts_during_acceleration_shock(void)
{
    spm_imu_cadence_t tracker;
    spm_cadence_estimate_t estimate;
    calibrate_imu_cadence(&tracker);

    /* 台架手转和起步会让加速度模长短时越过冲击阈值。冲击只应降低可信度并
     * 阻止这一段生成整圈事件，不能把真实角速度永久冻结为零。 */
    for (uint32_t sample = 1u; sample <= 30u; ++sample) {
        const float accel_z_g = (sample & 1u) ? 0.0f : 2.0f;
        const spm_imu_sample_t imu = {
            0.0f, 0.0f, accel_z_g, 361.5f, 25.0f, 790u + sample * 10u};
        assert(!spm_imu_cadence_update_sample(&tracker, &imu, &estimate));
    }

    assert(estimate.shock_detected);
    assert(estimate.low_confidence);
    assert(estimate.moving);
    assert_near(estimate.cadence_rpm, 60.0f, 3.0f);
}

static spm_calibration_t signal_test_calibration(void)
{
    spm_calibration_t calibration = spm_calibration_default();
    calibration.channel_count = 1u;
    calibration.zero_offset[0] = 1000;
    calibration.torque_scale_nm_per_count[0] = 0.01f;
    calibration.channel_weight[0] = 1.0f;
    calibration.valid = true;
    return calibration;
}

static void test_signal_pipeline_response_and_shock_rejection(void)
{
    spm_signal_pipeline_t pipeline;
    spm_signal_pipeline_input_t input;
    spm_signal_pipeline_output_t output;
    spm_torque_result_t torque_result;
    spm_calibration_t calibration = signal_test_calibration();

    spm_signal_pipeline_init(&pipeline);
    memset(&input, 0, sizeof(input));
    input.channel_count = 1u;
    input.calibration = &calibration;
    input.temperature_c = 25.0f;
    input.cadence_rpm = 60.0f;
    input.moving = true;
    input.measurement_valid = true;

    for (uint32_t sample = 0u; sample < 20u; ++sample) {
        input.timestamp_ms = sample * 13u;
        input.raw_counts[0] = 1000;
        assert(spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    }

    for (uint32_t sample = 20u; sample < 40u; ++sample) {
        input.timestamp_ms = sample * 13u;
        input.raw_counts[0] = 2592;
        assert(spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    }
    assert(output.power_w >= 90.0f);
    assert(output.published_power_w >= 90.0f);

    const float torque_before_shock = output.torque_nm;
    input.timestamp_ms += 13u;
    input.raw_counts[0] = 7000;
    input.shock_detected = true;
    assert(spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    assert(output.shock_rejected);
    assert_near(output.torque_nm, torque_before_shock, 0.001f);

    input.shock_detected = false;
    input.raw_counts[0] = 2592;
    for (uint32_t sample = 0u; sample < 24u; ++sample) {
        input.timestamp_ms += 13u;
        assert(spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    }
    assert_near(output.published_power_w, 100.0f, 2.0f);
}

static void test_torque_confirmation_is_not_reported_as_imu_shock(void)
{
    spm_signal_pipeline_t pipeline;
    spm_signal_pipeline_input_t input;
    spm_signal_pipeline_output_t output;
    spm_torque_result_t torque_result;
    spm_calibration_t calibration = signal_test_calibration();

    spm_signal_pipeline_init(&pipeline);
    memset(&input, 0, sizeof(input));
    input.channel_count = 1u;
    input.calibration = &calibration;
    input.temperature_c = 25.0f;
    input.cadence_rpm = 60.0f;
    input.moving = true;
    input.measurement_valid = true;
    input.raw_counts[0] = 1000;
    assert(spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));

    input.timestamp_ms = 40u;
    input.raw_counts[0] = 7000;
    assert(spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    assert(!output.shock_rejected);
}

static void test_signal_pipeline_vibration_temperature_and_runtime_zero(void)
{
    spm_signal_pipeline_t pipeline;
    spm_signal_pipeline_input_t input;
    spm_signal_pipeline_output_t output;
    spm_temperature_filter_t temperature;
    spm_torque_result_t torque_result;
    spm_calibration_t calibration = signal_test_calibration();

    spm_signal_pipeline_init(&pipeline);
    memset(&input, 0, sizeof(input));
    input.channel_count = 1u;
    input.calibration = &calibration;
    input.temperature_c = 25.0f;
    input.measurement_valid = true;
    input.vibration_g = 0.20f;
    for (uint32_t sample = 0u; sample < 80u; ++sample) {
        input.timestamp_ms = sample * 13u;
        input.raw_counts[0] = (sample & 1u) ? 1300 : 700;
        assert(spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    }
    assert(fabsf(output.published_power_w) <= 5.0f);

    spm_temperature_filter_init(&temperature, 25.0f);
    assert_near(spm_temperature_filter_update(&temperature, 25.0f, true, 25.0f, 0u),
                25.0f, 0.001f);
    const float limited = spm_temperature_filter_update(
        &temperature, 35.0f, true, 25.0f, 1000u);
    assert_near(limited, 25.2f, 0.001f);
    assert_near(spm_temperature_filter_update(
                    &temperature, NAN, false, 25.0f, 2000u),
                limited, 0.001f);
    assert(temperature.stale);

    spm_signal_pipeline_init(&pipeline);
    memset(&input, 0, sizeof(input));
    input.channel_count = 1u;
    input.calibration = &calibration;
    input.temperature_c = 25.0f;
    input.measurement_valid = true;
    input.raw_counts[0] = 1010;
    input.zero_tracking_allowed = true;
    for (uint32_t timestamp_ms = 0u; timestamp_ms <= 12000u; timestamp_ms += 40u) {
        input.timestamp_ms = timestamp_ms;
        assert(spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    }
    assert(output.runtime_zero_tracking);
    assert(pipeline.runtime_zero_bias_counts[0] > 0.0f);
    assert(pipeline.runtime_zero_bias_counts[0] <= 3.0f);

    input.measurement_valid = false;
    input.timestamp_ms += 1000u;
    assert(!spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    assert_near(output.published_power_w, 0.0f, 0.001f);
    spm_signal_pipeline_reset(&pipeline);
    assert_near(pipeline.runtime_zero_bias_counts[0], 0.0f, 0.001f);
    assert(!pipeline.torque_initialized);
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

static void test_numeric_faults_do_not_poison_filters_or_power(void)
{
    spm_lowpass_filter_t filter;
    spm_calibration_t calibration = spm_calibration_default();
    spm_torque_result_t result;
    const int32_t raw_counts[] = {1000};

    spm_lowpass_filter_init(&filter, NAN);
    assert_near(spm_lowpass_filter_apply(&filter, 10.0f), 10.0f, 0.001f);
    assert_near(spm_lowpass_filter_apply(&filter, NAN), 10.0f, 0.001f);
    assert_near(spm_lowpass_filter_apply(&filter, 12.0f), 12.0f, 0.001f);
    assert_near(spm_deadband_apply(NAN, 0.5f), 0.0f, 0.001f);
    assert_near(spm_slew_limit(10.0f, NAN, 3.0f), 10.0f, 0.001f);
    assert_near(spm_power_from_torque_and_cadence(NAN, 90.0f), 0.0f, 0.001f);

    calibration.channel_count = 1u;
    calibration.valid = true;
    assert(!spm_torque_from_channels(raw_counts, 1u, &calibration, NAN, &result));
    assert((result.flags & SPM_TORQUE_FLAG_INVALID_ARGUMENT) != 0u);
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
    assert(spm_calibration_session_prepare_commit(&session, &committed));
    assert(session.active);
    assert(committed.calibration_counter == active.calibration_counter + 1u);
    assert(spm_calibration_session_commit(&session, &committed));
    assert(!session.active);
    assert(committed.valid);
    assert(committed.calibration_counter == active.calibration_counter + 1u);
    assert_near(committed.torque_scale_nm_per_count[0], 0.012f, 0.000001f);
}

static void test_reference_gate_checks_bias_and_rmse(void)
{
    spm_calibration_t active = spm_calibration_default();
    spm_calibration_session_t session;
    const spm_reference_validation_t high_bias = {3u, 0.70f, 0.60f, 0.90f};
    const spm_reference_validation_t high_rmse = {3u, 0.70f, 0.10f, 1.30f};
    const spm_reference_validation_t negative_rmse = {3u, 0.70f, 0.10f, -0.10f};

    active.valid = true;
    spm_calibration_session_init(&session);
    assert(spm_calibration_session_begin(&session, &active, 10u));
    spm_calibration_session_mark_zero_quality(&session, true);
    assert(!spm_calibration_session_submit_reference(&session, &high_bias));
    assert(!spm_calibration_session_submit_reference(&session, &high_rmse));
    assert(!spm_calibration_session_submit_reference(&session, &negative_rmse));
}

static void test_candidate_gate_order_and_initial_factory_commit(void)
{
    spm_calibration_t baseline = spm_calibration_default();
    spm_calibration_t committed;
    spm_calibration_session_t session;
    const spm_reference_validation_t pass = {3u, 0.50f, 0.10f, 0.75f};

    assert(!baseline.valid);
    spm_calibration_session_init(&session);
    assert(spm_calibration_session_begin(&session, &baseline, 11u));

    /* 首次出厂标定允许从数值安全但尚未生效的默认参数开始。 */
    assert(!spm_calibration_session_submit_reference(&session, &pass));
    spm_calibration_session_mark_zero_quality(&session, true);
    assert(spm_calibration_session_submit_reference(&session, &pass));
    assert(spm_calibration_session_can_commit(&session));

    /* 参数或零点一旦变化，旧参考结论必须失效，防止错序提交。 */
    assert(spm_calibration_session_set_scale(&session, 0u, 0.012f));
    assert(!spm_calibration_session_can_commit(&session));
    assert(spm_calibration_session_submit_reference(&session, &pass));
    spm_calibration_session_mark_zero_quality(&session, true);
    assert(!spm_calibration_session_can_commit(&session));
    assert(spm_calibration_session_submit_reference(&session, &pass));

    assert(spm_calibration_session_prepare_commit(&session, &committed));
    assert(committed.valid);
    assert(committed.calibration_counter == baseline.calibration_counter + 1u);
}

typedef struct {
    uint8_t registers[4];
    bool data_ready;
    uint32_t delay_total_us;
    uint8_t fail_command;
    uint32_t clock_us;
    uint32_t delay_scale;
    uint32_t ready_at_us;
    bool delayed_ready;
} ads1220_fake_t;

static bool ads1220_fake_transfer(
    void *context,
    const uint8_t *tx,
    uint8_t *rx,
    size_t length)
{
    ads1220_fake_t *fake = (ads1220_fake_t *)context;
    const uint8_t command = tx[0];
    memset(rx, 0, length);
    if (fake->fail_command != 0u && command == fake->fail_command) return false;

    if ((command & 0xF0u) == 0x40u && length >= 2u) {
        const uint8_t start = (command >> 2) & 0x03u;
        const uint8_t count = (command & 0x03u) + 1u;
        if ((size_t)start + count > 4u || length < (size_t)count + 1u) return false;
        memcpy(&fake->registers[start], &tx[1], count);
    } else if ((command & 0xF0u) == 0x20u && length >= 2u) {
        const uint8_t start = (command >> 2) & 0x03u;
        const uint8_t count = (command & 0x03u) + 1u;
        if ((size_t)start + count > 4u || length < (size_t)count + 1u) return false;
        memcpy(&rx[1], &fake->registers[start], count);
    } else if (command == 0x10u && length == 4u) {
        /* 独立依据 TI 表 8-10 建模，不能从驱动复制 MUX 常量。 */
        if ((fake->registers[0] & 0xF0u) == 0x50u) {
            rx[1] = 0xFFu;
            rx[2] = 0xFFu;
            rx[3] = 0xFEu;
        } else {
            rx[1] = 0x12u;
            rx[2] = 0x34u;
            rx[3] = 0x56u;
        }
    }
    return true;
}

static bool ads1220_fake_drdy_low(void *context)
{
    const ads1220_fake_t *fake = (ads1220_fake_t *)context;
    return fake->data_ready || (fake->delayed_ready &&
        fake->clock_us - fake->ready_at_us <= UINT32_MAX / 2u);
}

static void ads1220_fake_delay_us(void *context, uint32_t delay_us)
{
    ads1220_fake_t *fake = (ads1220_fake_t *)context;
    fake->delay_total_us += delay_us;
    fake->clock_us += delay_us * fake->delay_scale;
}

static uint32_t ads1220_fake_now_us(void *context)
{
    return ((ads1220_fake_t *)context)->clock_us;
}

static void test_ads1220_driver(void)
{
    ads1220_fake_t fake = {0};
    fake.data_ready = true;
    fake.delay_scale = 1u;
    spm_ads1220_t adc;
    int32_t raw = 0;
    const spm_ads1220_transport_t transport = {
        &fake,
        ads1220_fake_transfer,
        ads1220_fake_drdy_low,
        ads1220_fake_delay_us,
        ads1220_fake_now_us};
    const spm_ads1220_config_t config = {
        SPM_ADS1220_GAIN_64,
        SPM_ADS1220_DATA_RATE_330_SPS,
        true,
        1000u};

    assert(spm_ads1220_init(&adc, &transport, &config) == SPM_ADS1220_OK);
    assert(fake.registers[0] == 0x0Cu);
    assert(fake.registers[1] == 0x80u);
    assert(fake.registers[2] == 0x40u);
    assert(spm_ads1220_read_channel(&adc, 0u, &raw) == SPM_ADS1220_OK);
    assert(raw == 0x123456);
    assert(spm_ads1220_read_channel(&adc, 1u, &raw) == SPM_ADS1220_OK);
    assert(fake.registers[0] == 0x5Cu); /* AIN2-AIN3，增益 64，PGA 开启。 */
    assert(raw == -2);
    assert(spm_ads1220_read_channel(&adc, 2u, &raw) == SPM_ADS1220_INVALID_CHANNEL);

    fake.data_ready = false;
    spm_ads1220_timing_t timing;
    fake.clock_us = UINT32_MAX - 199u;
    fake.ready_at_us = 100u;
    fake.delayed_ready = true;
    assert(spm_ads1220_read_channel_timed(&adc, 1u, &raw, &timing) == SPM_ADS1220_OK);
    assert(raw == -2 && timing.valid && timing.started_us == UINT32_MAX - 199u &&
           timing.ready_us == 100u && (timing.ready_us - timing.started_us) == 300u);
    fake.fail_command = 0x10u;
    assert(spm_ads1220_read_channel_timed(&adc, 0u, &raw, &timing) == SPM_ADS1220_TRANSPORT_ERROR);
    assert(!timing.valid && raw == -2);
    fake.fail_command = 0u;
    fake.delayed_ready = false;
    timing.valid = true;
    assert(spm_ads1220_read_channel_timed(&adc, 0u, &raw, &timing) == SPM_ADS1220_TIMEOUT);
    assert(!timing.valid);
    assert(spm_ads1220_read_channel(&adc, 0u, &raw) == SPM_ADS1220_TIMEOUT);
    assert(fake.delay_total_us >= 1000u);
    /* 模拟任务抢占：实际用时为请求延时的五倍，并横跨计时器回卷。 */
    fake.clock_us = UINT32_MAX - 300u;
    fake.delay_total_us = 0u;
    fake.delay_scale = 5u;
    assert(spm_ads1220_read_channel(&adc, 0u, &raw) == SPM_ADS1220_TIMEOUT);
    assert(fake.delay_total_us == 200u);
    fake.delay_scale = 1u;
    assert(spm_ads1220_sleep(&adc) == SPM_ADS1220_OK);
    assert(spm_ads1220_wakeup(&adc) == SPM_ADS1220_OK);

    fake.fail_command = 0x08u;
    assert(spm_ads1220_init(&adc, &transport, &config) == SPM_ADS1220_TRANSPORT_ERROR);
    assert(!adc.initialized);
    assert(spm_ads1220_read_channel(&adc, 0u, &raw) == SPM_ADS1220_NOT_INITIALIZED);
    fake.fail_command = 0u;
    spm_ads1220_config_t invalid = config;
    invalid.data_rate = (spm_ads1220_data_rate_t)7u;
    assert(spm_ads1220_init(&adc, &transport, &invalid) == SPM_ADS1220_INVALID_ARGUMENT);
    invalid.data_rate = (spm_ads1220_data_rate_t)-1;
    assert(spm_ads1220_init(&adc, &transport, &invalid) == SPM_ADS1220_INVALID_ARGUMENT);
    assert(spm_ads1220_init(&adc, &transport, &config) == SPM_ADS1220_OK);
    invalid = config;
    invalid.drdy_timeout_us = 0u;
    assert(spm_ads1220_init(&adc, &transport, &invalid) == SPM_ADS1220_INVALID_ARGUMENT);
    assert(!adc.initialized);
}

static void test_omega_history_alignment(void)
{
    spm_imu_omega_history_t history = {0};
    float omega = -1.0f;
    assert(spm_imu_omega_at(&history, 0u, &omega) == SPM_IMU_OMEGA_UNAVAILABLE);
    spm_imu_omega_push(&history, 100u, 10.0f);
    spm_imu_omega_push(&history, 5100u, 20.0f);
    spm_imu_omega_push(&history, 5100u, 99.0f);
    spm_imu_omega_push(&history, 4000u, 99.0f);
    assert(spm_imu_omega_at(&history, 2600u, &omega) == SPM_IMU_OMEGA_MATCHED);
    assert_near(omega, 15.0f, 0.001f);
    assert(spm_imu_omega_at(&history, 99u, &omega) == SPM_IMU_OMEGA_UNAVAILABLE);
    assert(spm_imu_omega_at(&history, 5100u, &omega) == SPM_IMU_OMEGA_MATCHED);
    assert_near(omega, 20.0f, 0.001f);
    assert(spm_imu_omega_at(&history, 15100u, &omega) == SPM_IMU_OMEGA_HELD);
    assert(spm_imu_omega_at(&history, 15101u, &omega) == SPM_IMU_OMEGA_UNAVAILABLE);
    spm_imu_omega_push(&history, 25200u, 8.0f);
    assert(history.count == 1u);
    assert(spm_imu_omega_at(&history, 15000u, &omega) == SPM_IMU_OMEGA_UNAVAILABLE);

    memset(&history, 0, sizeof(history));
    spm_imu_omega_push(&history, UINT32_MAX - 2499u, 4.0f);
    spm_imu_omega_push(&history, 2500u, 8.0f);
    assert(spm_imu_omega_at(&history, 0u, &omega) == SPM_IMU_OMEGA_MATCHED);
    assert_near(omega, 6.0f, 0.001f);
    for (uint32_t t = 7500u; t <= 57500u; t += 5000u) spm_imu_omega_push(&history, t, 8.0f);
    assert(history.count == SPM_IMU_OMEGA_HISTORY_SIZE);
    assert(spm_imu_omega_at(&history, 2500u, &omega) == SPM_IMU_OMEGA_UNAVAILABLE);
    assert(spm_imu_omega_at(&history, 55000u, &omega) == SPM_IMU_OMEGA_MATCHED);
    assert_near(omega, 8.0f, 0.001f);
}

static void test_old_adc_calibration_is_rejected(void)
{
    spm_calibration_t calibration = spm_calibration_default();
    assert(calibration.version == 3u);
    calibration.version = 2u;
    assert(!spm_calibration_is_sane(&calibration));
    calibration.valid = true;
    assert(!spm_settings_save_calibration(&calibration));
}

static void test_imu_fault_clears_motion_history(void)
{
    spm_imu_cadence_t tracker;
    spm_cadence_estimate_t estimate;
    spm_imu_cadence_init(&tracker);
    tracker.calibrated = true;
    tracker.last_sample_ms = 100u;
    tracker.moving = true;
    tracker.cadence_rpm = 90.0f;
    tracker.accumulated_angle_deg = 350.0f;
    tracker.low_speed_since_ms = 80u;
    tracker.direction_candidate = 1;
    spm_imu_sample_t sample = {0.0f, 0.0f, 1.0f, 540.0f, 25.0f, 1000u};
    assert(!spm_imu_cadence_update_sample(&tracker, &sample, &estimate));
    assert(!estimate.moving && estimate.low_confidence);
    assert(tracker.accumulated_angle_deg == 0.0f);
    assert(tracker.low_speed_since_ms == 0u);
    assert(tracker.direction_candidate == 0);
    tracker.moving = true;
    tracker.accumulated_angle_deg = 355.0f;
    sample.gyro_axis_dps = NAN;
    sample.timestamp_ms = 1040u;
    assert(!spm_imu_cadence_update_sample(&tracker, &sample, &estimate));
    assert(!tracker.moving && estimate.low_confidence);
    assert(tracker.accumulated_angle_deg == 0.0f);
    /* 无效输入不得刷新最后一次有效采样的时间。 */
    assert(tracker.last_sample_ms == 1000u);

    spm_imu_cadence_init(&tracker);
    sample.gyro_axis_dps = 0.0f;
    sample.timestamp_ms = 40u;
    spm_imu_cadence_update_sample(&tracker, &sample, &estimate);
    assert(tracker.last_sample_ms == 40u && !tracker.calibrated);
    assert(tracker.bias_sample_count == 1u);
    sample.gyro_axis_dps = NAN;
    spm_imu_cadence_update_sample(&tracker, &sample, &estimate);
    assert(tracker.bias_sample_count == 0u);
    sample.gyro_axis_dps = 0.0f;
    sample.timestamp_ms = 80u;
    spm_imu_cadence_update_sample(&tracker, &sample, &estimate);
    sample.timestamp_ms = 1000u;
    spm_imu_cadence_update_sample(&tracker, &sample, &estimate);
    assert(tracker.bias_sample_count == 1u);
}

static void signal_continuity_setup(
    spm_signal_pipeline_t *pipeline,
    spm_signal_pipeline_input_t *input,
    spm_calibration_t *calibration)
{
    spm_signal_pipeline_init(pipeline);
    *calibration = spm_calibration_default();
    calibration->channel_count = 1u;
    calibration->zero_offset[0] = 1000;
    calibration->torque_scale_nm_per_count[0] = 0.01f;
    calibration->channel_weight[0] = 1.0f;
    calibration->valid = true;
    memset(input, 0, sizeof(*input));
    input->channel_count = 1u;
    input->calibration = calibration;
    input->temperature_c = 25.0f;
    input->measurement_valid = true;
    input->raw_counts[0] = 1010;
    input->zero_tracking_allowed = true;
}

static void test_signal_pipeline_continuity(void)
{
    spm_signal_pipeline_t pipeline;
    spm_signal_pipeline_input_t input;
    spm_signal_pipeline_output_t output;
    spm_torque_result_t torque_result;
    spm_calibration_t calibration;

    /* A rejected frame breaks the required ten seconds of observed stillness. */
    signal_continuity_setup(&pipeline, &input, &calibration);
    for (uint32_t now = 0u; now < 10000u; now += 40u) {
        input.timestamp_ms = now;
        assert(spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
        assert(!output.runtime_zero_tracking);
    }
    input.measurement_valid = false;
    input.timestamp_ms = 10000u;
    assert(!spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    input.measurement_valid = true;
    input.timestamp_ms = 10040u;
    assert(spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    assert(!output.runtime_zero_tracking);
    assert(pipeline.runtime_zero_bias_counts[0] == 0.0f);
    for (uint32_t now = 10080u; now <= 20040u; now += 40u) {
        input.timestamp_ms = now;
        assert(spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    }
    assert(output.runtime_zero_tracking);
    assert(pipeline.runtime_zero_bias_counts[0] == 1.0f);

    /* Missing samples cannot count toward stillness or erase learned RAM bias. */
    const float learned_bias = pipeline.runtime_zero_bias_counts[0];
    input.timestamp_ms += SPM_IMU_MAX_SAMPLE_GAP_MS + 1u;
    assert(spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    assert(!output.runtime_zero_tracking);
    assert(pipeline.runtime_zero_bias_counts[0] == learned_bias);
    input.temperature_c = NAN;
    input.timestamp_ms += 40u;
    assert(!spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    assert(pipeline.stationary_since_ms == 0u);
    assert(pipeline.runtime_zero_bias_counts[0] == learned_bias);
    assert(output.torque_nm == 0.0f && output.published_power_w == 0.0f);
    assert(torque_result.torque_nm == 0.0f && torque_result.used_channel_mask == 0u);

    /* A 100 ms gap remains usable; 101 ms starts fresh without old power. */
    signal_continuity_setup(&pipeline, &input, &calibration);
    input.moving = true;
    input.cadence_rpm = 60.0f;
    input.raw_counts[0] = 2000;
    assert(spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    input.timestamp_ms = 40u;
    assert(spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    input.raw_counts[0] = 1000;
    input.timestamp_ms += SPM_IMU_MAX_SAMPLE_GAP_MS;
    assert(spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    assert(output.power_w > 60.0f);
    input.timestamp_ms += SPM_IMU_MAX_SAMPLE_GAP_MS + 1u;
    assert(spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    assert(output.torque_nm == 0.0f && output.published_power_w == 0.0f);

    /* Rejected numeric inputs also clear output and all transient state. */
    input.raw_counts[0] = 2000;
    input.timestamp_ms += 40u;
    assert(spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    input.cadence_rpm = NAN;
    assert(!spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    assert(!pipeline.torque_initialized && pipeline.innovation_streak == 0u);
    assert(pipeline.innovation_direction == 0 && !pipeline.deadband_active);
    assert(output.torque_nm == 0.0f && output.published_power_w == 0.0f);
    assert(torque_result.torque_nm == 0.0f && torque_result.used_channel_mask == 0u);

    /* The first sample after a reset must not turn an impact into power. */
    input.cadence_rpm = 60.0f;
    input.raw_counts[0] = 7000;
    input.shock_detected = true;
    input.timestamp_ms += 40u;
    assert(!spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    assert(output.shock_rejected && pipeline.shock_rejected);
    assert(!pipeline.torque_initialized);
    assert(output.torque_nm == 0.0f && output.published_power_w == 0.0f);
    assert(torque_result.torque_nm == 0.0f && torque_result.used_channel_mask == 0u);
    input.shock_detected = false;
    input.raw_counts[0] = 1000;
    input.timestamp_ms += 40u;
    assert(spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    assert(output.published_power_w == 0.0f && !output.shock_rejected);

    /* Current acquisition faults remain visible, while absent frames clear old flags. */
    input.raw_counts[0] = SPM_ADC_RAW_MAX_COUNTS;
    input.timestamp_ms += 40u;
    assert(!spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    assert((torque_result.flags & SPM_TORQUE_FLAG_CHANNEL_SATURATED) != 0u);
    assert((torque_result.flags & SPM_TORQUE_FLAG_NO_VALID_CHANNELS) != 0u);
    input.raw_counts[0] = 1000 + (int32_t)((SPM_MAX_ABS_TORQUE_NM + 10.0f) / 0.01f);
    input.timestamp_ms += 40u;
    assert(!spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    assert((torque_result.flags & SPM_TORQUE_FLAG_OVERRANGE) != 0u);
    assert(output.published_power_w == 0.0f);
    input.measurement_valid = false;
    input.timestamp_ms += 40u;
    assert(!spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    assert(torque_result.flags == 0u && torque_result.used_channel_mask == 0u);

    /* millis() zero and wrap are ordinary valid sample times. */
    signal_continuity_setup(&pipeline, &input, &calibration);
    for (uint32_t elapsed = 0u; elapsed <= 10000u; elapsed += 40u) {
        input.timestamp_ms = elapsed;
        assert(spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    }
    assert(output.runtime_zero_tracking);
    signal_continuity_setup(&pipeline, &input, &calibration);
    for (uint32_t elapsed = 0u; elapsed <= 10000u; elapsed += 40u) {
        input.timestamp_ms = UINT32_MAX - 9999u + elapsed;
        assert(spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    }
    assert(input.timestamp_ms == 0u);
    assert(output.runtime_zero_tracking);
    input.timestamp_ms = 40u;
    assert(spm_signal_pipeline_update(&pipeline, &input, &torque_result, &output));
    assert(!output.runtime_zero_tracking);
    assert(pipeline.runtime_zero_bias_counts[0] == 1.0f);
}

static void test_zero_capture_guard(void)
{
    spm_zero_capture_guard_t guard;
    int32_t raw[2] = {1000, 2000};
    spm_zero_capture_observation_t sample = {0};
    sample.raw_counts = raw;
    sample.channel_count = 2u;
    sample.adc_valid = true;
    sample.stationary_verified = true;
    sample.temperature_valid = true;
    sample.temperature_required = true;
    sample.temperature_c = 25.0f;
    sample.sensor_temperature_c = 25.0f;
    spm_zero_capture_begin(&guard, UINT32_MAX - 39u);
    for (uint32_t i = 0u; i < SPM_ZERO_CALIBRATION_SAMPLES; ++i) {
        sample.timestamp_ms = i * 40u;
        sample.temperature_c = 25.0f + ((i & 1u) ? 0.25f : 0.0f);
        sample.sensor_temperature_c = sample.temperature_c;
        assert(spm_zero_capture_accept(&guard, &sample) == SPM_ZERO_CAPTURE_ACCEPTED);
    }
    assert(guard.sample_count == SPM_ZERO_CALIBRATION_SAMPLES);
    assert_near(spm_zero_capture_mean_temperature(&guard), 25.125f, 0.001f);
    assert(spm_zero_capture_accept(&guard, &sample) == SPM_ZERO_CAPTURE_INVALID_SAMPLE);

    spm_zero_capture_begin(&guard, 0u);
    sample.timestamp_ms = 0u;
    sample.temperature_c = 25.0f;
    sample.sensor_temperature_c = 25.0f;
    assert(spm_zero_capture_accept(&guard, &sample) == SPM_ZERO_CAPTURE_ACCEPTED);
    const spm_zero_capture_guard_t before = guard;
    sample.timestamp_ms = 40u;
    sample.stationary_verified = false;
    assert(spm_zero_capture_accept(&guard, &sample) == SPM_ZERO_CAPTURE_MOTION_UNTRUSTED);
    assert(memcmp(&guard, &before, sizeof(guard)) == 0);
    sample.stationary_verified = true;
    sample.adc_valid = false;
    assert(spm_zero_capture_accept(&guard, &sample) == SPM_ZERO_CAPTURE_INVALID_SAMPLE);
    sample.adc_valid = true;
    raw[1] = SPM_ADC_RAW_MAX_COUNTS;
    assert(spm_zero_capture_accept(&guard, &sample) == SPM_ZERO_CAPTURE_ADC_SATURATED);
    raw[1] = 2000;
    sample.channel_count = 1u;
    assert(spm_zero_capture_accept(&guard, &sample) == SPM_ZERO_CAPTURE_INVALID_SAMPLE);
    sample.channel_count = 2u;
    sample.temperature_valid = false;
    assert(spm_zero_capture_accept(&guard, &sample) == SPM_ZERO_CAPTURE_TEMPERATURE_UNSTABLE);
    sample.temperature_valid = true;
    sample.temperature_c = NAN;
    assert(spm_zero_capture_accept(&guard, &sample) == SPM_ZERO_CAPTURE_TEMPERATURE_UNSTABLE);
    sample.temperature_c = 26.0f;
    sample.sensor_temperature_c = 26.0f;
    assert(spm_zero_capture_accept(&guard, &sample) == SPM_ZERO_CAPTURE_TEMPERATURE_UNSTABLE);
    sample.temperature_c = 25.0f;
    sample.timestamp_ms = 101u;
    sample.sensor_temperature_c = 25.0f;
    assert(spm_zero_capture_accept(&guard, &sample) == SPM_ZERO_CAPTURE_SAMPLE_GAP);
    sample.timestamp_ms = 0u;
    assert(spm_zero_capture_accept(&guard, &sample) == SPM_ZERO_CAPTURE_SAMPLE_GAP);
    assert(memcmp(&guard, &before, sizeof(guard)) == 0);
    sample.timestamp_ms = 100u;
    assert(spm_zero_capture_accept(&guard, &sample) == SPM_ZERO_CAPTURE_ACCEPTED);
    spm_zero_capture_begin(&guard, 200u);
    sample.timestamp_ms = 200u;
    sample.temperature_required = false;
    sample.temperature_valid = false;
    assert(spm_zero_capture_accept(&guard, &sample) == SPM_ZERO_CAPTURE_ACCEPTED);
}

static void test_zero_temperature_reference(void)
{
    spm_calibration_t calibration = spm_calibration_default();
    int32_t samples[32];
    spm_zero_quality_t quality[2];
    calibration.zero_temp_coeff_count_per_c[0] = 10.0f;
    calibration.zero_temp_coeff_count_per_c[1] = -4.0f;
    calibration.gain_temp_coeff_per_c[0] = 0.001f;
    const spm_calibration_t original = calibration;
    for (size_t i = 0u; i < 16u; ++i) {
        samples[i * 2u] = 1100;
        samples[i * 2u + 1u] = -500;
    }
    assert(spm_calibration_update_zero_multi_at_temperature(
        &calibration, samples, 16u, 2u, 35.0f, quality) == SPM_CALIBRATION_OK);
    assert(calibration.zero_offset[0] == 1000);
    assert(calibration.zero_offset[1] == -460);
    assert(calibration.calibration_counter == original.calibration_counter + 1u);
    assert(calibration.temperature_ref_c == original.temperature_ref_c);
    assert(calibration.gain_temp_coeff_per_c[0] == original.gain_temp_coeff_per_c[0]);
    assert(calibration.zero_temp_coeff_count_per_c[1] == original.zero_temp_coeff_count_per_c[1]);
    assert(!calibration.valid && calibration.version == original.version);
    assert(quality[0].mean == 1100.0f && quality[1].mean == -500.0f);
    assert_near(spm_calibration_compensated_counts(&calibration, 0u, 1100, 35.0f), 0.0f, 0.001f);
    assert_near(spm_calibration_compensated_counts(&calibration, 0u, 1000, 25.0f), 0.0f, 0.001f);
    assert_near(spm_calibration_compensated_counts(&calibration, 0u, 1150, 40.0f), 0.0f, 0.001f);
    assert_near(spm_calibration_compensated_counts(&calibration, 1u, -500, 35.0f), 0.0f, 0.001f);
    /* Old API still treats input as reference-temperature raw counts. */
    assert(spm_calibration_update_zero_multi(&calibration, samples, 16u, 2u, 0) == SPM_CALIBRATION_OK);
    assert(calibration.zero_offset[0] == 1100 && calibration.zero_offset[1] == -500);
}

static void test_zero_temperature_rejection_is_atomic(void)
{
    spm_calibration_t calibration = spm_calibration_default();
    int32_t samples[32];
    for (size_t i = 0u; i < 16u; ++i) {
        samples[2u * i] = 1100;
        samples[2u * i + 1u] = SPM_ADC_RAW_MAX_COUNTS;
    }
    calibration.valid = true;
    const spm_calibration_t original = calibration;
    assert(spm_calibration_update_zero_multi_at_temperature(
        &calibration, samples, 16u, 2u, 35.0f, 0) == SPM_CALIBRATION_UNSTABLE_ZERO);
    assert(memcmp(&calibration, &original, sizeof(calibration)) == 0);
    assert(spm_calibration_update_zero_multi(&calibration, samples, 16u, 2u, 0) ==
        SPM_CALIBRATION_UNSTABLE_ZERO);
    for (size_t i = 0u; i < 32u; ++i) samples[i] = 1000;
    assert(spm_calibration_update_zero_multi_at_temperature(
        &calibration, samples, 16u, 2u, NAN, 0) == SPM_CALIBRATION_INVALID_ARGUMENT);
    assert(spm_calibration_update_zero_multi_at_temperature(
        &calibration, samples, 16u, 2u, 101.0f, 0) == SPM_CALIBRATION_INVALID_ARGUMENT);
    assert(memcmp(&calibration, &original, sizeof(calibration)) == 0);
    calibration.temperature_ref_c = -40.0f;
    calibration.zero_temp_coeff_count_per_c[1] = 100000.0f;
    const spm_calibration_t before_overflow = calibration;
    assert(spm_calibration_update_zero_multi_at_temperature(
        &calibration, samples, 16u, 2u, 100.0f, 0) == SPM_CALIBRATION_INVALID_ARGUMENT);
    assert(memcmp(&calibration, &before_overflow, sizeof(calibration)) == 0);
}

static void test_zero_capture_temperature_pairing(void)
{
    spm_calibration_t calibration = spm_calibration_default();
    spm_zero_capture_guard_t guard;
    spm_zero_capture_observation_t observation = {0};
    int32_t samples[16];
    calibration.channel_count = 1u;
    calibration.zero_temp_coeff_count_per_c[0] = 100.0f;
    observation.channel_count = 1u;
    observation.adc_valid = true;
    observation.stationary_verified = true;
    observation.temperature_valid = true;
    observation.temperature_required = true;
    spm_zero_capture_begin(&guard, 0u);
    for (size_t i = 0u; i < 16u; ++i) {
        observation.temperature_c = i < 8u ? 30.0f : 30.4f;
        observation.sensor_temperature_c = observation.temperature_c;
        samples[i] = i < 8u ? 1500 : 1540;
        observation.raw_counts = &samples[i];
        observation.timestamp_ms = (uint32_t)i * 40u;
        assert(spm_zero_capture_accept(&guard, &observation) == SPM_ZERO_CAPTURE_ACCEPTED);
    }
    assert(spm_calibration_update_zero_multi_at_temperature(
        &calibration, samples, 16u, 1u, spm_zero_capture_mean_temperature(&guard), 0) ==
        SPM_CALIBRATION_OK);
    assert(calibration.zero_offset[0] == 1000);
}

static void test_zero_capture_detects_temperature_step_before_filter(void)
{
    spm_temperature_filter_t temperature;
    spm_zero_capture_guard_t guard;
    spm_zero_capture_observation_t sample = {0};
    int32_t raw = 1000;
    sample.raw_counts = &raw;
    sample.channel_count = 1u;
    sample.adc_valid = sample.stationary_verified = true;
    sample.temperature_valid = sample.temperature_required = true;
    spm_temperature_filter_init(&temperature, 25.0f);
    spm_zero_capture_begin(&guard, 0u);
    for (uint32_t i = 0u; i <= 64u; ++i) {
        sample.timestamp_ms = i * 40u;
        sample.sensor_temperature_c = i < 64u ? 25.0f : 27.0f;
        sample.temperature_c = spm_temperature_filter_update(
            &temperature, sample.sensor_temperature_c, true, 25.0f, sample.timestamp_ms);
        const spm_zero_capture_result_t result = spm_zero_capture_accept(&guard, &sample);
        assert(result == (i < 64u ? SPM_ZERO_CAPTURE_ACCEPTED : SPM_ZERO_CAPTURE_TEMPERATURE_UNSTABLE));
    }
    assert(guard.sample_count == 64u);
    assert(sample.temperature_c - 25.0f < SPM_ZERO_MAX_TEMPERATURE_SPAN_C);
}

static void test_runtime_zero_window_qualification(void)
{
    spm_signal_pipeline_t pipeline;
    spm_signal_pipeline_input_t input;
    spm_signal_pipeline_output_t output;
    spm_torque_result_t torque;
    spm_calibration_t calibration;
    for (unsigned scenario = 0u; scenario < 7u; ++scenario) {
        signal_continuity_setup(&pipeline, &input, &calibration);
        calibration.torque_scale_nm_per_count[0] = 0.001f;
        if (scenario == 0u) input.zero_tracking_allowed = false;
        if (scenario == 2u || scenario == 3u || scenario == 4u) {
            calibration.channel_count = 2u;
            calibration.zero_offset[1] = 1000;
            calibration.torque_scale_nm_per_count[1] = 0.001f;
            calibration.channel_weight[0] = calibration.channel_weight[1] = 0.5f;
            input.channel_count = scenario == 3u ? 1u : 2u;
            input.raw_counts[1] = scenario == 2u ? SPM_ADC_RAW_MAX_COUNTS : 1000;
        }
        for (uint32_t now = 0u; now <= 12000u; now += scenario == 5u ? 100u : 40u) {
            input.timestamp_ms = now;
            if (scenario == 1u) input.raw_counts[0] = (now / 40u) % 2u ? 1080 : 920;
            if (scenario == 4u) { input.raw_counts[0] = 2000; input.raw_counts[1] = 0; }
            assert(spm_signal_pipeline_update(&pipeline, &input, &torque, &output));
            if (scenario == 6u && now % 1000u == 0u) {
                assert(spm_signal_pipeline_update(&pipeline, &input, &torque, &output));
            }
        }
        assert(pipeline.runtime_zero_bias_counts[0] == 0.0f);
        assert(pipeline.runtime_zero_bias_counts[1] == 0.0f);
        assert(!output.runtime_zero_tracking);
    }
}

static void test_runtime_zero_cannot_hide_static_load(void)
{
    spm_signal_pipeline_t pipeline;
    spm_signal_pipeline_input_t input;
    spm_signal_pipeline_output_t output;
    spm_torque_result_t torque;
    spm_calibration_t calibration;
    signal_continuity_setup(&pipeline, &input, &calibration);
    calibration.torque_scale_nm_per_count[0] = 0.002f;
    input.zero_tracking_allowed = true;
    input.raw_counts[0] = 1020;
    for (uint32_t now = 0u; now <= 31000u; now += 40u) {
        input.timestamp_ms = now;
        assert(spm_signal_pipeline_update(&pipeline, &input, &torque, &output));
    }
    assert_near(pipeline.runtime_zero_bias_counts[0], 20.0f, 0.001f);

    /* 0.37 Nm relative to the calibrated zero, but only 0.33 Nm after RAM correction. */
    input.raw_counts[0] = 1185;
    for (uint32_t now = 31040u; now <= 43000u; now += 40u) {
        input.timestamp_ms = now;
        assert(spm_signal_pipeline_update(&pipeline, &input, &torque, &output));
        assert(!output.runtime_zero_tracking);
    }
    assert_near(pipeline.runtime_zero_bias_counts[0], 20.0f, 0.001f);
}

static void test_vector_bias_and_coherent_installation_axis(void)
{
    spm_imu_rotation_axis_t axis;
    spm_imu_rotation_axis_init(&axis);
    const float bias[3] = {1.0f, -2.0f, 3.0f};
    const float gravity[3] = {0.0f, 0.0f, 1.0f};
    float projected = -1.0f;
    for (uint32_t t = 5u; t <= 1000u; t += 5u) {
        assert(!spm_imu_prepare_rotation_sample(&axis, bias, gravity, t, &projected));
        assert(projected == 0.0f && !axis.initialized);
    }
    assert(spm_imu_prepare_rotation_sample(&axis, bias, gravity, 1005u, &projected));
    assert(axis.bias_calibrated);
    for (unsigned i = 0u; i < 3u; ++i) assert_near(axis.bias_dps[i], bias[i], 0.001f);
    const float forward[3] = {109.0f, 142.0f, 3.0f};  // 180 dps, 斜装轴 (0.6,0.8,0)
    for (uint32_t t = 1010u; t < 1130u; t += 5u) {
        assert(spm_imu_prepare_rotation_sample(&axis, forward, gravity, t, &projected));
        assert(!axis.initialized);
    }
    assert(spm_imu_prepare_rotation_sample(&axis, forward, gravity, 1130u, &projected));
    assert(axis.initialized);
    assert_near(projected, 180.0f, 0.001f);
    const float reverse[3] = {-107.0f, -146.0f, 3.0f};
    assert(spm_imu_prepare_rotation_sample(&axis, reverse, gravity, 1135u, &projected));
    assert_near(projected, -180.0f, 0.001f);
    assert(spm_imu_prepare_rotation_sample(&axis, bias, gravity, 1140u, &projected));
    assert_near(projected, 0.0f, 0.001f);
    /* 同一时刻重复读不能推进观察窗口。重连由实机重新初始化所有状态。 */
    assert(!spm_imu_prepare_rotation_sample(&axis, forward, gravity, 1140u, &projected));
    spm_imu_rotation_axis_init(&axis);
    const float moving[3] = {0.0f, 0.0f, 90.0f};
    for (uint32_t t = 5u; t <= 2000u; t += 5u) {
        assert(!spm_imu_prepare_rotation_sample(&axis, moving, gravity, t, &projected));
    }
    assert(!axis.bias_calibrated && !axis.initialized);
    /* 缓慢旋转时重力方向持续变化，即使角速度小也不能完成静止学习。 */
    for (uint32_t t = 2005u; t <= 4005u; t += 5u) {
        const float a = (float)(t - 2000u) * 0.0001f;
        const float drift_gravity[3] = {sinf(a), 0.0f, cosf(a)};
        (void)spm_imu_prepare_rotation_sample(&axis, bias, drift_gravity, t, &projected);
    }
    assert(!axis.bias_calibrated);
    spm_imu_rotation_axis_init(&axis);
    for (uint32_t t = 5u; t <= 2005u; t += 5u) {
        const float noisy[3] = {(t & 1u) ? 4.0f : -4.0f, 0.0f, 0.0f};
        (void)spm_imu_prepare_rotation_sample(&axis, noisy, gravity, t, &projected);
    }
    assert(!axis.bias_calibrated);  // 高频抖动不能通过静止零偏方差门限。
}

static float simulate_angle_fusion(uint32_t period_ms, float direction, unsigned *events)
{
    spm_imu_cadence_t tracker;
    spm_cadence_estimate_t estimate;
    spm_imu_rotation_axis_t axis;
    spm_imu_cadence_init(&tracker);
    spm_imu_rotation_axis_init(&axis);
    axis.axis_z = 1.0f;
    axis.initialized = true;
    tracker.calibrated = true;
    assert(spm_imu_cadence_set_rotation_axis(&tracker, &axis));
    *events = 0u;
    for (uint32_t t = period_ms; t <= 12000u; t += period_ms) {
        const float angle = direction * 360.0f * (float)t / 1000.0f * 0.0174532925f;
        const spm_imu_sample_t sample = {
            cosf(angle), -sinf(angle), 0.0f, direction * 363.0f, 25.0f, t};
        if (spm_imu_cadence_update_sample(&tracker, &sample, &estimate)) (*events)++;
    }
    assert(estimate.accel_fusion_active && estimate.moving);
    assert_near(estimate.angular_velocity_rad_s, 6.2831853f, 0.02f);
    /* 3 dps 残余零偏纯积分会漂移 36 度；融合后圆周误差保持在 4 度以内。 */
    float error = fmodf(tracker.angle_deg + 180.0f, 360.0f) - 180.0f;
    assert(fabsf(error) < 4.0f);
    assert(*events >= 11u && *events <= 12u);
    spm_imu_sample_t shock = {0.0f, 0.0f, 4.0f, direction * 363.0f, 25.0f, 12000u + period_ms};
    assert(!spm_imu_cadence_update_sample(&tracker, &shock, &estimate));
    assert(estimate.shock_detected && !estimate.accel_fusion_active);
    shock.timestamp_ms += 500u;
    shock.accel_z_g = 1.0f;
    (void)spm_imu_cadence_update_sample(&tracker, &shock, &estimate);
    assert(!estimate.moving && !estimate.accel_fusion_active);
    return error;
}

static void test_angle_fusion_time_scaling_and_reverse(void)
{
    unsigned events_fast, events_slow;
    const float fast = simulate_angle_fusion(5u, 1.0f, &events_fast);
    const float slow = simulate_angle_fusion(40u, 1.0f, &events_slow);
    assert_near(fast, slow, 0.3f);
    (void)simulate_angle_fusion(5u, -1.0f, &events_fast);
    spm_imu_cadence_t tracker;
    spm_cadence_estimate_t estimate;
    spm_imu_rotation_axis_t axis;
    spm_imu_cadence_init(&tracker);
    spm_imu_rotation_axis_init(&axis);
    axis.axis_z = 1.0f;
    axis.initialized = true;
    tracker.calibrated = true;
    assert(spm_imu_cadence_set_rotation_axis(&tracker, &axis));
    /* 加速度独自绕圈、陀螺仪静止时，不得制造踏频/整圈。 */
    for (uint32_t t = 5u; t <= 2000u; t += 5u) {
        const float a = (float)t * 0.0062831853f;
        const spm_imu_sample_t sample = {cosf(a), -sinf(a), 0.0f, 0.0f, 25.0f, t};
        assert(!spm_imu_cadence_update_sample(&tracker, &sample, &estimate));
        assert(!estimate.moving && !estimate.accel_fusion_active);
    }
}

static void test_power_uses_continuous_angular_velocity_and_clears_stop_history(void)
{
    spm_signal_pipeline_t pipeline;
    spm_signal_pipeline_input_t input;
    spm_signal_pipeline_output_t output;
    spm_torque_result_t torque;
    spm_calibration_t calibration;
    signal_continuity_setup(&pipeline, &input, &calibration);
    input.raw_counts[0] = 2000;
    input.moving = true;
    input.cadence_rpm = 60.0f;
    input.angular_velocity_valid = true;
    input.angular_velocity_rad_s = 9.5f;
    assert(spm_signal_pipeline_update(&pipeline, &input, &torque, &output));
    assert_near(output.power_w, output.torque_nm * 9.5f, 0.001f);
    assert(output.power_w > 0.0f);
    input.timestamp_ms += 40u;
    input.moving = false;
    input.angular_velocity_rad_s = 0.0f;
    assert(spm_signal_pipeline_update(&pipeline, &input, &torque, &output));
    assert(output.power_w == 0.0f && output.published_power_w == 0.0f);
    input.timestamp_ms += 40u;
    input.angular_velocity_rad_s = NAN;
    assert(!spm_signal_pipeline_update(&pipeline, &input, &torque, &output));
    input.angular_velocity_rad_s = -1.0f;
    assert(!spm_signal_pipeline_update(&pipeline, &input, &torque, &output));
}

static void test_oblique_axis_and_untrustworthy_gravity_fallback(void)
{
    spm_imu_cadence_t tracker;
    spm_cadence_estimate_t estimate;
    spm_imu_rotation_axis_t axis;
    spm_imu_cadence_init(&tracker);
    spm_imu_rotation_axis_init(&axis);
    axis.axis_x = 0.6f;
    axis.axis_y = 0.8f;
    axis.initialized = true;
    tracker.calibrated = true;
    assert(spm_imu_cadence_set_rotation_axis(&tracker, &axis));
    for (uint32_t t = 5u; t <= 8000u; t += 5u) {
        const float angle = (float)t * 0.0062831853f;
        float accel[3];
        for (unsigned i = 0u; i < 3u; ++i) {
            accel[i] = cosf(angle) * tracker.plane_u[i] - sinf(angle) * tracker.plane_v[i];
        }
        const spm_imu_sample_t sample = {accel[0], accel[1], accel[2], 363.0f, 25.0f, t};
        (void)spm_imu_cadence_update_sample(&tracker, &sample, &estimate);
    }
    assert(estimate.accel_fusion_active);
    /* 离心/非重力成分使模长偏离 1g 后，即使长期稳定而振动值回落，也不融合。 */
    for (uint32_t t = 8005u; t <= 10000u; t += 5u) {
        const spm_imu_sample_t sample = {0.0f, 0.0f, 1.3f, 363.0f, 25.0f, t};
        (void)spm_imu_cadence_update_sample(&tracker, &sample, &estimate);
        assert(!estimate.accel_fusion_active);
    }
    assert(estimate.moving);
    /* 自由落体/重力与安装轴近乎平行时，atan2 没有可观察角度。 */
    for (uint32_t t = 10005u; t <= 12000u; t += 5u) {
        const spm_imu_sample_t sample = {0.6f, 0.8f, 0.0f, 363.0f, 25.0f, t};
        (void)spm_imu_cadence_update_sample(&tracker, &sample, &estimate);
        assert(!estimate.accel_fusion_active);
    }
    const spm_imu_sample_t freefall = {0.0f, 0.0f, 0.0f, 363.0f, 25.0f, 12005u};
    (void)spm_imu_cadence_update_sample(&tracker, &freefall, &estimate);
    assert(!estimate.accel_fusion_active);
}

static void test_slow_imu_rotation_keeps_real_crank_events(void)
{
    spm_imu_cadence_t tracker;
    spm_cadence_estimate_t estimate;
    spm_cadence_tracker_t crank;
    spm_imu_cadence_init(&tracker);
    spm_cadence_init(&crank);
    tracker.calibrated = true;
    for (uint32_t t = 5u; t <= 25000u; t += 5u) {
        const spm_imu_sample_t sample = {0.0f, 0.0f, 1.0f, 30.0f, 25.0f, t};
        if (spm_imu_cadence_update_sample(&tracker, &sample, &estimate)) {
            /* 长圈周期不作为霍尔显示后备，但真实圈数/事件时钟不能丢失。 */
            (void)spm_cadence_on_revolution(&crank, t);
        }
    }
    assert(estimate.moving);
    assert_near(estimate.cadence_rpm, 5.0f, 0.01f);
    assert(crank.cumulative_revolutions == 2u);
    assert_near(spm_cadence_resolve_rpm(estimate.cadence_rpm, crank.cadence_rpm), 5.0f, 0.001f);
}

int main(void)
{
    /* 加速时旧的整圈平均值不能覆盖当前 IMU 踏频。先固定此回归再改实现。 */
    assert_near(spm_cadence_resolve_rpm(90.0f, 60.0f), 90.0f, 0.001f);
    test_zero_calibration();
    test_zero_rejects_unstable_samples();
    test_multi_channel_zero();
    test_multi_channel_zero_is_atomic();
    test_hanging_weight_scale();
    test_calibration_rejects_non_finite_parameters();
    test_torque_and_power();
    test_multi_channel_torque_with_temperature_compensation();
    test_saturated_channel_is_rejected();
    test_factory_linear_fit();
    test_factory_fit_quality_gate();
    test_factory_fit_rejects_non_finite_data();
    test_settings_storage_crc_and_slots();
    test_settings_storage_rejects_unsafe_calibration();
    test_ble_cps_payload();
    test_ant_bpwr_payload();
    test_cadence();
    test_magene_style_cadence_output();
    test_cadence_rejects_glitch_without_corrupting_state();
    test_cadence_restart_and_timestamp_wrap();
    test_cadence_event_clock_long_uptime();
    test_imu_cadence_without_magnet();
    test_imu_axis_selection_preserves_rotation_sign();
    test_imu_rotation_axis_projection_handles_mounting_angle();
    test_imu_direction_reversal_and_timestamp_wrap();
    test_imu_cadence_starts_during_acceleration_shock();
    test_signal_pipeline_response_and_shock_rejection();
    test_torque_confirmation_is_not_reported_as_imu_shock();
    test_signal_pipeline_vibration_temperature_and_runtime_zero();
    test_signal_pipeline_continuity();
    test_lowpass();
    test_numeric_faults_do_not_poison_filters_or_power();
    test_protocol_frame();
    test_candidate_calibration_commit_gate();
    test_reference_gate_checks_bias_and_rmse();
    test_candidate_gate_order_and_initial_factory_commit();
    test_ads1220_driver();
    test_omega_history_alignment();
    test_old_adc_calibration_is_rejected();
    test_imu_fault_clears_motion_history();
    test_zero_capture_guard();
    test_zero_temperature_reference();
    test_zero_temperature_rejection_is_atomic();
    test_zero_capture_temperature_pairing();
    test_zero_capture_detects_temperature_step_before_filter();
    test_runtime_zero_window_qualification();
    test_runtime_zero_cannot_hide_static_load();
    test_vector_bias_and_coherent_installation_axis();
    test_angle_fusion_time_scaling_and_reverse();
    test_power_uses_continuous_angular_velocity_and_clears_stop_history();
    test_oblique_axis_and_untrustworthy_gravity_fallback();
    test_slow_imu_rotation_keeps_real_crank_events();

    puts("spm_core_tests passed");
    return 0;
}
