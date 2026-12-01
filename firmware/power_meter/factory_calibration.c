#include "factory_calibration.h"

#include <math.h>

static float absolute_float(float value)
{
    return value < 0.0f ? -value : value;
}

bool spm_factory_fit_linear(
    const float *raw_counts,
    const float *known_torque_nm,
    size_t point_count,
    spm_linear_fit_t *fit)
{
    double sum_x = 0.0;
    double sum_y = 0.0;
    double sum_xx = 0.0;
    double sum_xy = 0.0;
    double sum_error_sq = 0.0;
    float min_torque = 0.0f;
    float max_torque = 0.0f;

    if (fit != 0) {
        fit->slope_nm_per_count = 0.0f;
        fit->intercept_nm = 0.0f;
        fit->equivalent_zero_counts = 0.0f;
        fit->rms_error_nm = 0.0f;
        fit->max_abs_error_nm = 0.0f;
        fit->max_abs_error_percent_of_span = 0.0f;
        fit->valid = false;
    }

    if (raw_counts == 0 || known_torque_nm == 0 || fit == 0 || point_count < 2u) {
        return false;
    }

    min_torque = known_torque_nm[0];
    max_torque = known_torque_nm[0];

    for (size_t i = 0; i < point_count; ++i) {
        const double x = (double)raw_counts[i];
        const double y = (double)known_torque_nm[i];

        sum_x += x;
        sum_y += y;
        sum_xx += x * x;
        sum_xy += x * y;

        if (known_torque_nm[i] < min_torque) {
            min_torque = known_torque_nm[i];
        }

        if (known_torque_nm[i] > max_torque) {
            max_torque = known_torque_nm[i];
        }
    }

    const double denominator = (double)point_count * sum_xx - sum_x * sum_x;
    if (denominator == 0.0) {
        return false;
    }

    fit->slope_nm_per_count =
        (float)(((double)point_count * sum_xy - sum_x * sum_y) / denominator);
    fit->intercept_nm =
        (float)((sum_y - (double)fit->slope_nm_per_count * sum_x) / (double)point_count);

    if (fit->slope_nm_per_count == 0.0f) {
        return false;
    }

    fit->equivalent_zero_counts = -fit->intercept_nm / fit->slope_nm_per_count;

    for (size_t i = 0; i < point_count; ++i) {
        const float predicted =
            fit->slope_nm_per_count * raw_counts[i] + fit->intercept_nm;
        const float error = predicted - known_torque_nm[i];
        const float abs_error = absolute_float(error);

        sum_error_sq += (double)error * (double)error;
        if (abs_error > fit->max_abs_error_nm) {
            fit->max_abs_error_nm = abs_error;
        }
    }

    fit->rms_error_nm = (float)sqrt(sum_error_sq / (double)point_count);

    const float torque_span = max_torque - min_torque;
    if (torque_span > 0.0f) {
        fit->max_abs_error_percent_of_span = fit->max_abs_error_nm * 100.0f / torque_span;
    }

    fit->valid = true;
    return true;
}

bool spm_factory_apply_linear_fit_to_channel(
    spm_calibration_t *calibration,
    uint8_t channel,
    const spm_linear_fit_t *fit)
{
    if (calibration == 0 || fit == 0 || !fit->valid ||
        channel >= calibration->channel_count ||
        channel >= SPM_STRAIN_ADC_MAX_CHANNELS) {
        return false;
    }

    calibration->zero_offset[channel] = (int32_t)fit->equivalent_zero_counts;
    calibration->torque_scale_nm_per_count[channel] = fit->slope_nm_per_count;
    calibration->calibration_counter++;
    calibration->valid = true;
    return true;
}
