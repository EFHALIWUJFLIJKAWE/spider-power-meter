#include "filters.h"

#include <math.h>

void spm_lowpass_filter_init(spm_lowpass_filter_t *filter, float alpha)
{
    if (filter == 0) {
        return;
    }

    if (!isfinite(alpha)) {
        alpha = 1.0f;
    } else if (alpha < 0.0f) {
        alpha = 0.0f;
    } else if (alpha > 1.0f) {
        alpha = 1.0f;
    }

    filter->alpha = alpha;
    filter->value = 0.0f;
    filter->initialized = false;
}

float spm_lowpass_filter_apply(spm_lowpass_filter_t *filter, float sample)
{
    if (filter == 0) {
        return sample;
    }

    /* 丢弃非有限样本，避免一次总线/换算异常永久污染滤波器状态。 */
    if (!isfinite(sample)) {
        return filter->initialized && isfinite(filter->value) ? filter->value : 0.0f;
    }

    if (!isfinite(filter->alpha) || !isfinite(filter->value)) {
        filter->alpha = 1.0f;
        filter->initialized = false;
    }

    if (!filter->initialized) {
        filter->value = sample;
        filter->initialized = true;
        return sample;
    }

    filter->value = filter->alpha * sample + (1.0f - filter->alpha) * filter->value;
    return filter->value;
}

float spm_median3(float a, float b, float c)
{
    if ((a >= b && a <= c) || (a <= b && a >= c)) {
        return a;
    }

    if ((b >= a && b <= c) || (b <= a && b >= c)) {
        return b;
    }

    return c;
}

float spm_deadband_apply(float value, float deadband_abs)
{
    if (!isfinite(value)) {
        return 0.0f;
    }
    if (!isfinite(deadband_abs)) {
        deadband_abs = 0.0f;
    }
    if (deadband_abs < 0.0f) {
        deadband_abs = -deadband_abs;
    }

    if (value > -deadband_abs && value < deadband_abs) {
        return 0.0f;
    }

    return value;
}

float spm_slew_limit(float previous, float target, float max_delta)
{
    if (!isfinite(target)) {
        return isfinite(previous) ? previous : 0.0f;
    }
    if (!isfinite(previous) || !isfinite(max_delta)) {
        return target;
    }
    if (max_delta < 0.0f) {
        max_delta = -max_delta;
    }

    if ((target - previous) > max_delta) {
        return previous + max_delta;
    }

    if ((previous - target) > max_delta) {
        return previous - max_delta;
    }

    return target;
}
