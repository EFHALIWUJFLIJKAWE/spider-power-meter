#ifndef SPM_ANT_BPWR_H
#define SPM_ANT_BPWR_H

#include <stdbool.h>
#include <stdint.h>

#define SPM_ANT_BPWR_PAYLOAD_LEN 8u

/* ANT+ Bicycle Power 标准功率页，常用于基础功率广播。 */
#define SPM_ANT_BPWR_PAGE_STANDARD_POWER_ONLY 0x10u

/* 0xFF 表示当前字段未知或未提供，符合 ANT+ 常见占位写法。 */
#define SPM_ANT_BPWR_UNKNOWN_PEDAL_POWER 0xFFu
#define SPM_ANT_BPWR_UNKNOWN_CADENCE 0xFFu

typedef struct {
    /* ANT+ 数据页固定 8 字节，由协议栈按 channel period 广播。 */
    uint8_t bytes[SPM_ANT_BPWR_PAYLOAD_LEN];
} spm_ant_bpwr_payload_t;

bool spm_ant_bpwr_init(uint16_t device_number);

/*
 * 构造 ANT+ Bicycle Power 标准功率页 payload。
 * 字节布局：
 * 0 page number
 * 1 event count
 * 2 pedal power
 * 3 cadence
 * 4..5 accumulated power
 * 6..7 instantaneous power
 */
bool spm_ant_bpwr_build_standard_power_payload(
    int16_t instantaneous_power_w,
    uint8_t event_count,
    uint16_t accumulated_power_w,
    uint8_t cadence_rpm,
    spm_ant_bpwr_payload_t *payload);
bool spm_ant_bpwr_publish_power_page(
    int16_t instantaneous_power_w,
    uint8_t event_count,
    uint16_t accumulated_power_w);
bool spm_ant_bpwr_publish_crank_page(
    uint32_t cumulative_crank_revolutions,
    uint16_t last_crank_event_time_1_1024s);
bool spm_ant_bpwr_handle_zero_calibration_request(void);

#endif
