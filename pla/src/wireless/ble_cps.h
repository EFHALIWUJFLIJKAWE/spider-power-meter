#ifndef SPM_BLE_CPS_H
#define SPM_BLE_CPS_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define SPM_BLE_CPS_MEASUREMENT_MAX_LEN 20u

/* Measurement (0x2A63) bit5 携带曲柄数据；Feature (0x2A65) 的支持位才是 bit3。 */
#define SPM_BLE_CPS_FLAG_CRANK_REVOLUTION_DATA_PRESENT (1u << 5)
#define SPM_BLE_CPS_FEATURE_CRANK_REVOLUTION_DATA (1u << 3)
#define SPM_BLE_CPS_FEATURE_OFFSET_COMPENSATION (1u << 9)
#define SPM_BLE_CPS_FEATURE_TORQUE_CONTEXT (1u << 16)
#define SPM_BLE_CPS_FEATURE_NOT_DISTRIBUTED (1u << 20)
#define SPM_BLE_CPS_CONTROL_RESPONSE_MAX_LEN 5u

typedef struct {
    /* 按 BLE CPS 小端格式打包后的 characteristic payload。 */
    uint8_t bytes[SPM_BLE_CPS_MEASUREMENT_MAX_LEN];
    /* 实际 payload 长度。当前基础功率 + 曲柄数据为 8 字节。 */
    size_t length;
} spm_ble_cps_measurement_payload_t;

bool spm_ble_cps_init(void);

/* 当前固件不测补偿前的物理偏移量；成功时按 CPS 规范返回 0xFFFF。 */
size_t spm_ble_cps_build_control_response(uint8_t opcode, uint8_t result,
    uint8_t payload[SPM_BLE_CPS_CONTROL_RESPONSE_MAX_LEN]);

/*
 * 构造标准 BLE Cycling Power Measurement payload。
 * 字节布局：
 * 0..1 flags
 * 2..3 instantaneous power，单位 W，有符号
 * 4..5 cumulative crank revolutions，低 16 位
 * 6..7 last crank event time，单位 1/1024 s
 */
bool spm_ble_cps_build_measurement_payload(
    int16_t instantaneous_power_w,
    uint32_t cumulative_crank_revolutions,
    uint16_t last_crank_event_time_1_1024s,
    spm_ble_cps_measurement_payload_t *payload);
bool spm_ble_cps_publish_measurement(
    int16_t instantaneous_power_w,
    uint32_t cumulative_crank_revolutions,
    uint16_t last_crank_event_time_1_1024s,
    float cadence_rpm);
bool spm_ble_cps_handle_zero_calibration_request(void);

#endif
