#ifndef SPM_BLE_CPS_H
#define SPM_BLE_CPS_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define SPM_BLE_CPS_MEASUREMENT_MAX_LEN 20u

/* BLE Cycling Power Measurement 的 flag bit5：携带曲柄累计转数和事件时间。 */
#define SPM_BLE_CPS_FLAG_CRANK_REVOLUTION_DATA_PRESENT (1u << 5)

typedef struct {
    /* 按 BLE CPS 小端格式打包后的 characteristic payload。 */
    uint8_t bytes[SPM_BLE_CPS_MEASUREMENT_MAX_LEN];
    /* 实际 payload 长度。当前基础功率 + 曲柄数据为 8 字节。 */
    size_t length;
} spm_ble_cps_measurement_payload_t;

bool spm_ble_cps_init(void);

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
