#ifndef SPM_FACTORY_CALIBRATION_H
#define SPM_FACTORY_CALIBRATION_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "calibration.h"

typedef struct {
    /* 线性拟合斜率，单位 Nm/count。最终写入 torque_scale_nm_per_count。 */
    float slope_nm_per_count;
    /* 线性拟合截距，单位 Nm。非零截距代表等效零点偏移。 */
    float intercept_nm;
    /* 由截距反推的等效 ADC 零点 count。 */
    float equivalent_zero_counts;
    /* 多点拟合 RMS 残差，越小代表线性越好。 */
    float rms_error_nm;
    /* 所有标定点中的最大绝对误差，单位 Nm。 */
    float max_abs_error_nm;
    /* 最大误差占标定扭矩跨度的百分比，用于快速判断是否接近 1% 级目标。 */
    float max_abs_error_percent_of_span;
    /* 本次拟合覆盖的实际扭矩跨度，单位 Nm。 */
    float torque_span_nm;
    /* true 表示拟合结果可用。 */
    bool valid;
} spm_linear_fit_t;

/* 出厂台架的硬性门槛。默认值刻意比骑行 SRM 对标的 1% 目标更严，
 * 给温漂、安装和动态载荷留下误差预算。 */
typedef struct {
    size_t min_point_count;
    float min_torque_span_nm;
    float max_rms_error_percent_of_span;
    float max_abs_error_percent_of_span;
} spm_factory_fit_requirements_t;

/*
 * 多点出厂标定拟合。相比单点挂重，多点拟合能暴露结构非线性、
 * 贴片迟滞和加载方向问题，是靠近商用品质的必要步骤。
 */
bool spm_factory_fit_linear(
    const float *raw_counts,
    const float *known_torque_nm,
    size_t point_count,
    spm_linear_fit_t *fit);

spm_factory_fit_requirements_t spm_factory_fit_requirements_default(void);

/* 拟合成功不等于允许出厂；此函数按点数、量程和残差判定。 */
bool spm_factory_fit_meets_requirements(
    const spm_linear_fit_t *fit,
    size_t point_count,
    const spm_factory_fit_requirements_t *requirements);

/* 将拟合结果写入指定通道的零点和比例系数。 */
bool spm_factory_apply_linear_fit_to_channel(
    spm_calibration_t *calibration,
    uint8_t channel,
    const spm_linear_fit_t *fit);

/* 仅当拟合通过量产门槛时才写入标定，避免把“能算出来”的差样写进设备。 */
bool spm_factory_apply_accepted_linear_fit_to_channel(
    spm_calibration_t *calibration,
    uint8_t channel,
    const spm_linear_fit_t *fit,
    size_t point_count,
    const spm_factory_fit_requirements_t *requirements);

#endif
