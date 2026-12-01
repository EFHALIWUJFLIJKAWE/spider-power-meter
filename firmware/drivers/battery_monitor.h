#ifndef SPM_BATTERY_MONITOR_H
#define SPM_BATTERY_MONITOR_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <math.h>

typedef struct { float voltage_v; uint8_t percent; } spm_battery_soc_point_t;
typedef struct { float voltage_v; bool valid; } spm_battery_voltage_filter_t;

static inline bool spm_battery_curve_valid(const spm_battery_soc_point_t *points, size_t count)
{
    if (points == NULL || count < 2u || points[0].percent != 0u || points[count - 1u].percent != 100u) return false;
    for (size_t i = 0u; i < count; ++i) {
        if (!isfinite(points[i].voltage_v) || points[i].voltage_v <= 0.0f || points[i].percent > 100u) return false;
        if (i > 0u && (points[i].voltage_v <= points[i - 1u].voltage_v || points[i].percent < points[i - 1u].percent)) return false;
    }
    return true;
}

/* 曲线由目标电芯在目标负载/温度下实测后填写；返回 -1 表示未知，不伪装成 0%。 */
static inline int spm_battery_percent(const spm_battery_soc_point_t *points, size_t count, float voltage_v)
{
    if (!isfinite(voltage_v) || voltage_v <= 0.0f || !spm_battery_curve_valid(points, count)) return -1;
    if (voltage_v <= points[0].voltage_v) return 0;
    for (size_t i = 1u; i < count; ++i) {
        if (voltage_v <= points[i].voltage_v) {
            const float fraction = (voltage_v - points[i - 1u].voltage_v) /
                (points[i].voltage_v - points[i - 1u].voltage_v);
            return (int)(points[i - 1u].percent + fraction * (points[i].percent - points[i - 1u].percent) + 0.5f);
        }
    }
    return 100;
}

/* 电压两点校准和电量曲线是两件事。先校正电压，再 EMA；无效输入立即标为未知。 */
static inline float spm_battery_voltage_update(spm_battery_voltage_filter_t *filter,
    float measured_v, float gain, float offset_v, float alpha)
{
    const float corrected_v = measured_v * gain + offset_v;
    if (!isfinite(measured_v) || measured_v <= 0.0f || !isfinite(gain) || gain <= 0.0f ||
        !isfinite(corrected_v) || corrected_v <= 0.0f || !isfinite(alpha) || alpha <= 0.0f || alpha > 1.0f) {
        filter->valid = false;
        filter->voltage_v = 0.0f;
        return NAN;
    }
    filter->voltage_v = filter->valid
        ? filter->voltage_v + alpha * (corrected_v - filter->voltage_v) : corrected_v;
    filter->valid = true;
    return filter->voltage_v;
}

#endif
