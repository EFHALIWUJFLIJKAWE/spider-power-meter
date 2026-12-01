#ifndef SPM_TORQUE_CALC_H
#define SPM_TORQUE_CALC_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "app_config.h"
#include "calibration.h"

/*
 * 扭矩诊断 flag 会随 BLE/ANT+ 或调试串口上报。商用品质调试时，
 * 不只要知道功率是多少，还要知道这个功率是否可信。
 */
#define SPM_TORQUE_FLAG_UNCALIBRATED       (1u << 0)
#define SPM_TORQUE_FLAG_INVALID_ARGUMENT   (1u << 1)
#define SPM_TORQUE_FLAG_CHANNEL_SATURATED  (1u << 2)
#define SPM_TORQUE_FLAG_NO_VALID_CHANNELS  (1u << 3)
#define SPM_TORQUE_FLAG_OVERRANGE          (1u << 4)
#define SPM_TORQUE_FLAG_BAD_GAIN_TEMP      (1u << 5)

typedef struct {
    /* 多通道融合后的最终扭矩，单位 Nm。 */
    float torque_nm;
    /* 多通道扣零和温补后的融合 ADC count，主要用于调试和台架回放。 */
    float fused_counts;
    /* 每个桥路独立换算出的扭矩，便于发现贴片、焊点或桥路异常。 */
    float channel_torque_nm[SPM_STRAIN_ADC_MAX_CHANNELS];
    /* 实际参与融合的有效通道数。饱和或权重为 0 的通道不会计入。 */
    uint8_t used_channels;
    /* 实际参与融合的通道位图；bit n 表示第 n 个桥路有效。 */
    uint8_t used_channel_mask;
    /* 诊断 flag，见 SPM_TORQUE_FLAG_*。 */
    uint32_t flags;
} spm_torque_result_t;

float spm_torque_from_adc(float filtered_adc, const spm_calibration_t *calibration, float temperature_c);

/*
 * 多通道扭矩换算主入口：
 * 1. 对每个通道扣零点和温度零漂；
 * 2. 乘以通道 Nm/count 比例系数和增益温补；
 * 3. 剔除饱和/无权重通道；
 * 4. 按权重融合成最终扭矩。
 */
bool spm_torque_from_channels(
    const int32_t *raw_counts,
    size_t channel_count,
    const spm_calibration_t *calibration,
    float temperature_c,
    spm_torque_result_t *result);

/* 静止或低于死区时归零，避免码表静止状态显示假功率。 */
float spm_torque_clamp_static(float torque_nm, int is_moving);

#endif
