#include "ble_cps.h"

static bool ble_initialized = false;

size_t spm_ble_cps_build_control_response(uint8_t opcode, uint8_t result,
    uint8_t payload[SPM_BLE_CPS_CONTROL_RESPONSE_MAX_LEN])
{
    if (payload == NULL) return 0u;
    payload[0] = 0x20u;
    payload[1] = opcode;
    payload[2] = result;
    if (opcode != 0x0Cu || result != 0x01u) return 3u;
    payload[3] = 0xFFu;
    payload[4] = 0xFFu;
    return SPM_BLE_CPS_CONTROL_RESPONSE_MAX_LEN;
}

static void put_u16_le(uint8_t *dst, uint16_t value)
{
    dst[0] = (uint8_t)(value & 0xFFu);
    dst[1] = (uint8_t)((value >> 8) & 0xFFu);
}

bool spm_ble_cps_init(void)
{
    ble_initialized = true;
    return true;
}

bool spm_ble_cps_build_measurement_payload(
    int16_t instantaneous_power_w,
    uint32_t cumulative_crank_revolutions,
    uint16_t last_crank_event_time_1_1024s,
    spm_ble_cps_measurement_payload_t *payload)
{
    uint16_t flags = SPM_BLE_CPS_FLAG_CRANK_REVOLUTION_DATA_PRESENT;

    if (payload == 0) {
        return false;
    }

    put_u16_le(&payload->bytes[0], flags);
    put_u16_le(&payload->bytes[2], (uint16_t)instantaneous_power_w);
    put_u16_le(&payload->bytes[4], (uint16_t)(cumulative_crank_revolutions & 0xFFFFu));
    put_u16_le(&payload->bytes[6], last_crank_event_time_1_1024s);
    payload->length = 8u;
    return true;
}

bool spm_ble_cps_publish_measurement(
    int16_t instantaneous_power_w,
    uint32_t cumulative_crank_revolutions,
    uint16_t last_crank_event_time_1_1024s,
    float cadence_rpm)
{
    spm_ble_cps_measurement_payload_t payload;

    (void)cadence_rpm;

    if (!spm_ble_cps_build_measurement_payload(
            instantaneous_power_w,
            cumulative_crank_revolutions,
            last_crank_event_time_1_1024s,
            &payload)) {
        return false;
    }

    return ble_initialized;
}

bool spm_ble_cps_handle_zero_calibration_request(void)
{
    return ble_initialized;
}
