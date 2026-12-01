#include "torque_calc.h"

#include <math.h>

static bool raw_is_saturated(int32_t raw_counts)
{
    return raw_counts <= (SPM_ADC_RAW_MIN_COUNTS + SPM_ADC_SATURATION_MARGIN_COUNTS) ||
           raw_counts >= (SPM_ADC_RAW_MAX_COUNTS - SPM_ADC_SATURATION_MARGIN_COUNTS);
}

float spm_torque_from_adc(float filtered_adc, const spm_calibration_t *calibration, float temperature_c)
{
    int32_t raw_counts;
    spm_torque_result_t result;

    if (calibration == 0 || !calibration->valid || !isfinite(filtered_adc) ||
        filtered_adc < (float)INT32_MIN || filtered_adc > (float)INT32_MAX) {
        return 0.0f;
    }

    raw_counts = (int32_t)filtered_adc;
    if (!spm_torque_from_channels(&raw_counts, 1u, calibration, temperature_c, &result)) {
        return 0.0f;
    }

    return result.torque_nm;
}

bool spm_torque_from_channels(
    const int32_t *raw_counts,
    size_t channel_count,
    const spm_calibration_t *calibration,
    float temperature_c,
    spm_torque_result_t *result)
{
    float weighted_torque_sum = 0.0f;
    float weighted_count_sum = 0.0f;
    float weight_sum = 0.0f;

    if (result != 0) {
        result->torque_nm = 0.0f;
        result->fused_counts = 0.0f;
        result->used_channels = 0u;
        result->used_channel_mask = 0u;
        result->flags = 0u;
        for (uint8_t channel = 0; channel < SPM_STRAIN_ADC_MAX_CHANNELS; ++channel) {
            result->channel_torque_nm[channel] = 0.0f;
        }
    }

    if (raw_counts == 0 || calibration == 0 || result == 0 || channel_count == 0u ||
        !isfinite(temperature_c) || temperature_c < -50.0f || temperature_c > 125.0f) {
        if (result != 0) {
            result->flags |= SPM_TORQUE_FLAG_INVALID_ARGUMENT;
        }
        return false;
    }

    if (!calibration->valid || !spm_calibration_is_sane(calibration)) {
        result->flags |= SPM_TORQUE_FLAG_UNCALIBRATED;
        return false;
    }

    if (channel_count > calibration->channel_count) {
        channel_count = calibration->channel_count;
    }

    if (channel_count > SPM_STRAIN_ADC_MAX_CHANNELS) {
        channel_count = SPM_STRAIN_ADC_MAX_CHANNELS;
    }

    for (uint8_t channel = 0; channel < channel_count; ++channel) {
        float compensated_counts;
        float gain_temp_factor;
        float channel_torque_nm;
        const float temperature_delta_c = temperature_c - calibration->temperature_ref_c;
        const float weight = calibration->channel_weight[channel];

        if (weight <= 0.0f) {
            continue;
        }

        if (raw_is_saturated(raw_counts[channel])) {
            result->flags |= SPM_TORQUE_FLAG_CHANNEL_SATURATED;
            continue;
        }

        compensated_counts =
            spm_calibration_compensated_counts(calibration, channel, raw_counts[channel], temperature_c);
        gain_temp_factor = 1.0f + calibration->gain_temp_coeff_per_c[channel] * temperature_delta_c;

        if (gain_temp_factor < 0.5f || gain_temp_factor > 1.5f) {
            result->flags |= SPM_TORQUE_FLAG_BAD_GAIN_TEMP;
            gain_temp_factor = 1.0f;
        }

        channel_torque_nm =
            compensated_counts * calibration->torque_scale_nm_per_count[channel] * gain_temp_factor;

        result->channel_torque_nm[channel] = channel_torque_nm;
        weighted_torque_sum += channel_torque_nm * weight;
        weighted_count_sum += compensated_counts * weight;
        weight_sum += weight;
        result->used_channels++;
        result->used_channel_mask |= (uint8_t)(1u << channel);
    }

    if (result->used_channels == 0u || weight_sum <= 0.0f) {
        result->flags |= SPM_TORQUE_FLAG_NO_VALID_CHANNELS;
        return false;
    }

    result->torque_nm = weighted_torque_sum / weight_sum;
    result->fused_counts = weighted_count_sum / weight_sum;

    if (fabsf(result->torque_nm) > SPM_MAX_ABS_TORQUE_NM) {
        result->flags |= SPM_TORQUE_FLAG_OVERRANGE;
    }

    return (result->flags & (SPM_TORQUE_FLAG_UNCALIBRATED |
                             SPM_TORQUE_FLAG_INVALID_ARGUMENT |
                             SPM_TORQUE_FLAG_NO_VALID_CHANNELS)) == 0u;
}

float spm_torque_clamp_static(float torque_nm, int is_moving)
{
    if (!is_moving || fabsf(torque_nm) < SPM_STATIC_TORQUE_DEADBAND_NM) {
        return 0.0f;
    }

    return torque_nm;
}
