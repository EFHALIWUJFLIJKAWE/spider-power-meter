#ifndef SPM_CALIBRATION_H
#define SPM_CALIBRATION_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "app_config.h"

typedef enum {
    /* 标定操作成功。 */
    SPM_CALIBRATION_OK = 0,
    /* 参数为空、样本数不足或通道数不合法。 */
    SPM_CALIBRATION_INVALID_ARGUMENT,
    /* 访问了不存在的桥路通道。 */
    SPM_CALIBRATION_INVALID_CHANNEL,
    /* 零点样本抖动过大，不能写入标定。 */
    SPM_CALIBRATION_UNSTABLE_ZERO,
    /* 挂重前后 ADC 差值太小，无法可靠计算比例系数。 */
    SPM_CALIBRATION_ADC_DELTA_TOO_SMALL
} spm_calibration_status_t;

typedef struct {
    /* 参与零点统计的样本数量。 */
    size_t sample_count;
    /* 原始零点样本均值；温度感知接口会换算到参考温度后再写入 zero_offset。 */
    float mean;
    /* 零点样本标准差，用于判断静止稳定性。 */
    float stddev;
    /* 样本最小值和最大值，用于快速发现冲击或手动晃动。 */
    int32_t min_sample;
    int32_t max_sample;
    /* max - min，商用校准时比单纯均值更能发现不稳定零点。 */
    int32_t span;
} spm_zero_quality_t;

typedef struct {
    /* 用于识别 flash 中的标定结构，防止误读旧格式或空白数据。 */
    uint32_t magic;
    /* 结构版本，后续字段变化时用于兼容迁移。 */
    uint16_t version;
    /* 实际启用的应变桥通道数，最大不超过 SPM_STRAIN_ADC_MAX_CHANNELS。 */
    uint8_t channel_count;

    /*
     * 每个通道独立零点。多桥路设计中，各桥路的装配应力、线阻、
     * 贴片偏差都不同，不能用一个全局零点糊过去。
     */
    int32_t zero_offset[SPM_STRAIN_ADC_MAX_CHANNELS];

    /*
     * 每个通道的比例系数，单位 Nm/count。通过挂重或台架标定得到。
     * 正负号由桥路方向决定，必要时允许某些通道为负。
     */
    float torque_scale_nm_per_count[SPM_STRAIN_ADC_MAX_CHANNELS];

    /*
     * 通道融合权重。机械仿真或实测发现某个桥路更线性、更少受侧向力影响时，
     * 可以给它更高权重；噪声大或异常通道可以降权甚至设为 0。
     */
    float channel_weight[SPM_STRAIN_ADC_MAX_CHANNELS];

    /*
     * 零点温漂系数，单位 count/degC。用于补偿温度变化造成的 ADC 零点漂移。
     */
    float zero_temp_coeff_count_per_c[SPM_STRAIN_ADC_MAX_CHANNELS];

    /*
     * 增益温漂系数，单位 1/degC。用于补偿灵敏度随温度变化的比例误差。
     */
    float gain_temp_coeff_per_c[SPM_STRAIN_ADC_MAX_CHANNELS];

    /* 温补参考温度，通常取出厂标定时的环境温度。 */
    float temperature_ref_c;

    /* 每次写入零点/比例/出厂拟合时递增，便于追踪标定历史。 */
    uint32_t calibration_counter;

    /* true 表示至少完成过有效标定，可用于决定是否允许广播可信功率。 */
    bool valid;
} spm_calibration_t;

spm_calibration_t spm_calibration_default(void);
/* Reject malformed or unsafe calibration values before they can affect power output. */
bool spm_calibration_is_sane(const spm_calibration_t *calibration);
bool spm_calibration_update_zero(spm_calibration_t *calibration, const int32_t *samples, size_t count);

/*
 * 对单个应变桥通道做零点校准。函数会计算均值、标准差和峰峰值；
 * 如果样本不稳定，直接拒绝写入，避免坏零点破坏后续功率输出。
 */
spm_calibration_status_t spm_calibration_update_zero_channel(
    spm_calibration_t *calibration,
    uint8_t channel,
    const int32_t *samples,
    size_t count,
    spm_zero_quality_t *quality);

/*
 * 多通道零点校准入口。interleaved_samples 按 sample0_ch0, sample0_ch1...
 * 排列，方便直接接 ADC 扫描结果。
 */
spm_calibration_status_t spm_calibration_update_zero_multi(
    spm_calibration_t *calibration,
    const int32_t *interleaved_samples,
    size_t sample_count,
    size_t channel_count,
    spm_zero_quality_t *qualities);

/* 样本在 capture_temperature_c 下采集；只更新参考温度零点，不改变温补/斜率。 */
spm_calibration_status_t spm_calibration_update_zero_channel_at_temperature(
    spm_calibration_t *calibration,
    uint8_t channel,
    const int32_t *samples,
    size_t count,
    float capture_temperature_c,
    spm_zero_quality_t *quality);
spm_calibration_status_t spm_calibration_update_zero_multi_at_temperature(
    spm_calibration_t *calibration,
    const int32_t *interleaved_samples,
    size_t sample_count,
    size_t channel_count,
    float capture_temperature_c,
    spm_zero_quality_t *qualities);
bool spm_calibration_update_scale_from_hanging_weight(
    spm_calibration_t *calibration,
    float mass_kg,
    float lever_length_m,
    float no_load_filtered_adc,
    float loaded_filtered_adc);

/* 对单通道用挂重计算比例系数：T = m * g * L。 */
spm_calibration_status_t spm_calibration_update_scale_from_hanging_weight_channel(
    spm_calibration_t *calibration,
    uint8_t channel,
    float mass_kg,
    float lever_length_m,
    float no_load_filtered_adc,
    float loaded_filtered_adc);

/* 设置融合权重，通常来自台架测试、噪声评估或机械仿真结果。 */
bool spm_calibration_set_channel_weight(spm_calibration_t *calibration, uint8_t channel, float weight);

/* 设置通道级温补参数。出厂温度箱测试后应写入真实系数。 */
bool spm_calibration_set_temperature_compensation(
    spm_calibration_t *calibration,
    uint8_t channel,
    float zero_temp_coeff_count_per_c,
    float gain_temp_coeff_per_c);
float spm_calibration_known_torque_nm(float mass_kg, float lever_length_m);

/* 返回扣除零点和零漂后的 count，尚未乘以 Nm/count 比例系数。 */
float spm_calibration_compensated_counts(
    const spm_calibration_t *calibration,
    uint8_t channel,
    int32_t raw_counts,
    float temperature_c);

#endif
