#include "ant_bpwr.h"

static bool ant_initialized = false;

static void put_u16_le(uint8_t *dst, uint16_t value)
{
    dst[0] = (uint8_t)(value & 0xFFu);
    dst[1] = (uint8_t)((value >> 8) & 0xFFu);
}

bool spm_ant_bpwr_init(uint16_t device_number)
{
    (void)device_number;
    ant_initialized = true;
    return true;
}

bool spm_ant_bpwr_build_standard_power_payload(
    int16_t instantaneous_power_w,
    uint8_t event_count,
    uint16_t accumulated_power_w,
    uint8_t cadence_rpm,
    spm_ant_bpwr_payload_t *payload)
{
    if (payload == 0) {
        return false;
    }

    payload->bytes[0] = SPM_ANT_BPWR_PAGE_STANDARD_POWER_ONLY;
    payload->bytes[1] = event_count;
    payload->bytes[2] = SPM_ANT_BPWR_UNKNOWN_PEDAL_POWER;
    payload->bytes[3] = cadence_rpm;
    put_u16_le(&payload->bytes[4], accumulated_power_w);
    put_u16_le(&payload->bytes[6], (uint16_t)instantaneous_power_w);

    return true;
}

bool spm_ant_bpwr_publish_power_page(
    int16_t instantaneous_power_w,
    uint8_t event_count,
    uint16_t accumulated_power_w)
{
    spm_ant_bpwr_payload_t payload;

    if (!spm_ant_bpwr_build_standard_power_payload(
            instantaneous_power_w,
            event_count,
            accumulated_power_w,
            SPM_ANT_BPWR_UNKNOWN_CADENCE,
            &payload)) {
        return false;
    }

    return ant_initialized;
}

bool spm_ant_bpwr_publish_crank_page(
    uint32_t cumulative_crank_revolutions,
    uint16_t last_crank_event_time_1_1024s)
{
    (void)cumulative_crank_revolutions;
    (void)last_crank_event_time_1_1024s;

    return ant_initialized;
}

bool spm_ant_bpwr_handle_zero_calibration_request(void)
{
    return ant_initialized;
}
