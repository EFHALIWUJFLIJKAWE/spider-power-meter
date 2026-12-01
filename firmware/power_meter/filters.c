#include "filters.h"

void spm_lowpass_filter_init(spm_lowpass_filter_t *filter, float alpha)
{
    if (filter == 0) {
        return;
    }

    if (alpha < 0.0f) {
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
