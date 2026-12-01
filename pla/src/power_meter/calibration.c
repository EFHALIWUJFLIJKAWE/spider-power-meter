#include "calibration.h"

#include <math.h>

#define SPM_GRAVITY_MPS2 9.80665f
#define SPM_CALIBRATION_MAGIC 0x53504D43u
/* v3 对应已修正的 AIN2-AIN3 通道。拒绝 v2 的旧零点/斜率，必须重新标定。 */
#define SPM_CALIBRATION_VERSION 3u

static uint8_t default_channel_count(void)
{
    return SPM_STRAIN_ADC_ACTIVE_CHANNELS > SPM_STRAIN_ADC_MAX_CHANNELS
               ? SPM_STRAIN_ADC_MAX_CHANNELS
               : SPM_STRAIN_ADC_ACTIVE_CHANNELS;
}

static bool valid_channel(const spm_calibration_t *calibration, uint8_t channel)
{
    return calibration != 0 &&
           channel < SPM_STRAIN_ADC_MAX_CHANNELS &&
           channel < calibration->channel_count;
}

static spm_zero_quality_t calculate_zero_quality(const int32_t *samples, size_t count)
{
    spm_zero_quality_t quality;
    double mean = 0.0;
    double m2 = 0.0;

    quality.sample_count = count;
    quality.mean = 0.0f;
    quality.stddev = 0.0f;
    quality.min_sample = 0;
    quality.max_sample = 0;
    quality.span = 0;

    if (samples == 0 || count == 0u) {
        return quality;
    }

    quality.min_sample = samples[0];
    quality.max_sample = samples[0];

    for (size_t i = 0; i < count; ++i) {
        const double sample = (double)samples[i];
        const double delta = sample - mean;
        mean += delta / (double)(i + 1u);
        m2 += delta * (sample - mean);

        if (samples[i] < quality.min_sample) {
            quality.min_sample = samples[i];
        }

        if (samples[i] > quality.max_sample) {
            quality.max_sample = samples[i];
        }
    }

    quality.mean = (float)mean;
    if (count > 1u) {
        const double variance = m2 / (double)count;
        quality.stddev = variance > 0.0 ? (float)sqrt(variance) : 0.0f;
    }
    {
        const int64_t span = (int64_t)quality.max_sample - (int64_t)quality.min_sample;
        quality.span = span > INT32_MAX ? INT32_MAX : (int32_t)span;
    }

    return quality;
}

static bool zero_quality_is_stable(const spm_zero_quality_t *quality)
{
    return quality != 0 &&
           quality->sample_count >= SPM_ZERO_MIN_VALID_SAMPLES &&
           quality->span <= SPM_ZERO_STABILITY_MAX_SPAN_COUNTS &&
           quality->stddev <= SPM_ZERO_STABILITY_MAX_STDDEV_COUNTS;
}

bool spm_calibration_is_sane(const spm_calibration_t *calibration)
{
    float weight_sum = 0.0f;

    if (calibration == 0 || calibration->magic != SPM_CALIBRATION_MAGIC ||
        calibration->version != SPM_CALIBRATION_VERSION || calibration->channel_count == 0u ||
        calibration->channel_count > SPM_STRAIN_ADC_MAX_CHANNELS ||
        !isfinite(calibration->temperature_ref_c) || calibration->temperature_ref_c < -40.0f ||
        calibration->temperature_ref_c > 100.0f) {
        return false;
    }

    for (uint8_t channel = 0; channel < calibration->channel_count; ++channel) {
        const float scale = calibration->torque_scale_nm_per_count[channel];
        const float weight = calibration->channel_weight[channel];

        if (calibration->zero_offset[channel] < SPM_ADC_RAW_MIN_COUNTS ||
            calibration->zero_offset[channel] > SPM_ADC_RAW_MAX_COUNTS ||
            !isfinite(scale) || fabsf(scale) < 0.000000001f || fabsf(scale) > 1.0f ||
            !isfinite(weight) || weight < 0.0f || weight > 100.0f ||
            !isfinite(calibration->zero_temp_coeff_count_per_c[channel]) ||
            fabsf(calibration->zero_temp_coeff_count_per_c[channel]) >
                SPM_MAX_ABS_ZERO_TEMP_COEFF_COUNT_PER_C ||
            !isfinite(calibration->gain_temp_coeff_per_c[channel]) ||
            fabsf(calibration->gain_temp_coeff_per_c[channel]) >
                SPM_MAX_ABS_GAIN_TEMP_COEFF_PER_C) {
            return false;
        }
        weight_sum += weight;
    }

    return weight_sum > 0.0f;
}

spm_calibration_t spm_calibration_default(void)
{
    spm_calibration_t calibration;
    calibration.magic = SPM_CALIBRATION_MAGIC;
    calibration.version = SPM_CALIBRATION_VERSION;
    calibration.channel_count = default_channel_count();
    calibration.temperature_ref_c = SPM_DEFAULT_TEMPERATURE_REF_C;
    calibration.calibration_counter = 0u;
    calibration.valid = false;

    for (uint8_t channel = 0; channel < SPM_STRAIN_ADC_MAX_CHANNELS; ++channel) {
        calibration.zero_offset[channel] = 0;
        calibration.torque_scale_nm_per_count[channel] = SPM_DEFAULT_TORQUE_SCALE_NM_PER_COUNT;
        calibration.zero_temp_coeff_count_per_c[channel] = SPM_DEFAULT_ZERO_TEMP_COEFF_COUNT_PER_C;
        calibration.gain_temp_coeff_per_c[channel] = SPM_DEFAULT_GAIN_TEMP_COEFF_PER_C;
        calibration.channel_weight[channel] =
            channel < calibration.channel_count ? 1.0f / (float)calibration.channel_count : 0.0f;
    }

    return calibration;
}

bool spm_calibration_update_zero(spm_calibration_t *calibration, const int32_t *samples, size_t count)
{
    return spm_calibration_update_zero_channel(calibration, 0u, samples, count, 0) ==
           SPM_CALIBRATION_OK;
}

spm_calibration_status_t spm_calibration_update_zero_channel(
    spm_calibration_t *calibration,
    uint8_t channel,
    const int32_t *samples,
    size_t count,
    spm_zero_quality_t *quality)
{
    return spm_calibration_update_zero_channel_at_temperature(
        calibration, channel, samples, count,
        calibration != 0 ? calibration->temperature_ref_c : NAN, quality);
}

spm_calibration_status_t spm_calibration_update_zero_channel_at_temperature(
    spm_calibration_t *calibration,
    uint8_t channel,
    const int32_t *samples,
    size_t count,
    float capture_temperature_c,
    spm_zero_quality_t *quality)
{
    const spm_zero_quality_t local_quality = calculate_zero_quality(samples, count);

    if (quality != 0) {
        *quality = local_quality;
    }

    if (calibration == 0 || samples == 0 || count == 0u ||
        !spm_calibration_is_sane(calibration) || !isfinite(capture_temperature_c) ||
        capture_temperature_c < -40.0f || capture_temperature_c > 100.0f) {
        return SPM_CALIBRATION_INVALID_ARGUMENT;
    }

    if (!valid_channel(calibration, channel)) {
        return SPM_CALIBRATION_INVALID_CHANNEL;
    }

    if (!zero_quality_is_stable(&local_quality) ||
        local_quality.min_sample <= SPM_ADC_RAW_MIN_COUNTS + SPM_ADC_SATURATION_MARGIN_COUNTS ||
        local_quality.max_sample >= SPM_ADC_RAW_MAX_COUNTS - SPM_ADC_SATURATION_MARGIN_COUNTS) {
        return SPM_CALIBRATION_UNSTABLE_ZERO;
    }

    /* raw(T) 的均值先还原到 Tref；否则下一帧会再次减去同一温漂项。 */
    const double reference_zero = (double)local_quality.mean -
        (double)calibration->zero_temp_coeff_count_per_c[channel] *
        ((double)capture_temperature_c - (double)calibration->temperature_ref_c);
    const double rounded_zero = round(reference_zero);
    if (!isfinite(rounded_zero) || rounded_zero < SPM_ADC_RAW_MIN_COUNTS ||
        rounded_zero > SPM_ADC_RAW_MAX_COUNTS) {
        return SPM_CALIBRATION_INVALID_ARGUMENT;
    }
    calibration->zero_offset[channel] = (int32_t)rounded_zero;
    calibration->calibration_counter++;
    return SPM_CALIBRATION_OK;
}

spm_calibration_status_t spm_calibration_update_zero_multi(
    spm_calibration_t *calibration,
    const int32_t *interleaved_samples,
    size_t sample_count,
    size_t channel_count,
    spm_zero_quality_t *qualities)
{
    return spm_calibration_update_zero_multi_at_temperature(
        calibration, interleaved_samples, sample_count, channel_count,
        calibration != 0 ? calibration->temperature_ref_c : NAN, qualities);
}

spm_calibration_status_t spm_calibration_update_zero_multi_at_temperature(
    spm_calibration_t *calibration,
    const int32_t *interleaved_samples,
    size_t sample_count,
    size_t channel_count,
    float capture_temperature_c,
    spm_zero_quality_t *qualities)
{
    int32_t channel_samples[SPM_ZERO_CALIBRATION_SAMPLES];
    spm_calibration_t draft;

    if (calibration == 0 || interleaved_samples == 0 || sample_count == 0u ||
        channel_count == 0u || channel_count > SPM_STRAIN_ADC_MAX_CHANNELS ||
        sample_count > SPM_ZERO_CALIBRATION_SAMPLES) {
        return SPM_CALIBRATION_INVALID_ARGUMENT;
    }

    draft = *calibration;
    draft.channel_count = (uint8_t)channel_count;

    for (uint8_t channel = 0; channel < channel_count; ++channel) {
        for (size_t sample = 0; sample < sample_count; ++sample) {
            channel_samples[sample] = interleaved_samples[sample * channel_count + channel];
        }

        const spm_calibration_status_t status =
            spm_calibration_update_zero_channel_at_temperature(
                &draft,
                channel,
                channel_samples,
                sample_count,
                capture_temperature_c,
                qualities == 0 ? 0 : &qualities[channel]);

        if (status != SPM_CALIBRATION_OK) {
            return status;
        }
    }

    /* 多通道零点是一笔事务：全部通过后再提交，并只记一次标定版本。 */
    draft.calibration_counter = calibration->calibration_counter + 1u;
    *calibration = draft;
    return SPM_CALIBRATION_OK;
}

float spm_calibration_known_torque_nm(float mass_kg, float lever_length_m)
{
    if (!isfinite(mass_kg) || !isfinite(lever_length_m) ||
        mass_kg <= 0.0f || lever_length_m <= 0.0f) {
        return 0.0f;
    }

    return mass_kg * SPM_GRAVITY_MPS2 * lever_length_m;
}

bool spm_calibration_update_scale_from_hanging_weight(
    spm_calibration_t *calibration,
    float mass_kg,
    float lever_length_m,
    float no_load_filtered_adc,
    float loaded_filtered_adc)
{
    return spm_calibration_update_scale_from_hanging_weight_channel(
               calibration,
               0u,
               mass_kg,
               lever_length_m,
               no_load_filtered_adc,
               loaded_filtered_adc) == SPM_CALIBRATION_OK;
}

spm_calibration_status_t spm_calibration_update_scale_from_hanging_weight_channel(
    spm_calibration_t *calibration,
    uint8_t channel,
    float mass_kg,
    float lever_length_m,
    float no_load_filtered_adc,
    float loaded_filtered_adc)
{
    const float adc_delta = loaded_filtered_adc - no_load_filtered_adc;
    const float known_torque_nm = spm_calibration_known_torque_nm(mass_kg, lever_length_m);
    float scale;

    if (calibration == 0 || !isfinite(no_load_filtered_adc) ||
        !isfinite(loaded_filtered_adc) || !isfinite(adc_delta) ||
        !isfinite(known_torque_nm) || known_torque_nm <= 0.0f) {
        return SPM_CALIBRATION_INVALID_ARGUMENT;
    }

    if (!valid_channel(calibration, channel)) {
        return SPM_CALIBRATION_INVALID_CHANNEL;
    }

    if (fabsf(adc_delta) < 1.0f) {
        return SPM_CALIBRATION_ADC_DELTA_TOO_SMALL;
    }

    scale = known_torque_nm / adc_delta;
    if (!isfinite(scale) || fabsf(scale) < 0.000000001f || fabsf(scale) > 1.0f) {
        return SPM_CALIBRATION_INVALID_ARGUMENT;
    }

    calibration->torque_scale_nm_per_count[channel] = scale;
    calibration->calibration_counter++;
    return SPM_CALIBRATION_OK;
}

bool spm_calibration_set_channel_weight(spm_calibration_t *calibration, uint8_t channel, float weight)
{
    if (!valid_channel(calibration, channel) || !isfinite(weight) ||
        weight < 0.0f || weight > 100.0f) {
        return false;
    }

    calibration->channel_weight[channel] = weight;
    return true;
}

bool spm_calibration_set_temperature_compensation(
    spm_calibration_t *calibration,
    uint8_t channel,
    float zero_temp_coeff_count_per_c,
    float gain_temp_coeff_per_c)
{
    if (!valid_channel(calibration, channel) ||
        !isfinite(zero_temp_coeff_count_per_c) ||
        fabsf(zero_temp_coeff_count_per_c) > SPM_MAX_ABS_ZERO_TEMP_COEFF_COUNT_PER_C ||
        !isfinite(gain_temp_coeff_per_c) ||
        fabsf(gain_temp_coeff_per_c) > SPM_MAX_ABS_GAIN_TEMP_COEFF_PER_C) {
        return false;
    }

    calibration->zero_temp_coeff_count_per_c[channel] = zero_temp_coeff_count_per_c;
    calibration->gain_temp_coeff_per_c[channel] = gain_temp_coeff_per_c;
    return true;
}

float spm_calibration_compensated_counts(
    const spm_calibration_t *calibration,
    uint8_t channel,
    int32_t raw_counts,
    float temperature_c)
{
    if (!valid_channel(calibration, channel) || !isfinite(temperature_c)) {
        return 0.0f;
    }

    const float temperature_delta_c = temperature_c - calibration->temperature_ref_c;

    return (float)raw_counts -
           (float)calibration->zero_offset[channel] -
           temperature_delta_c * calibration->zero_temp_coeff_count_per_c[channel];
}
