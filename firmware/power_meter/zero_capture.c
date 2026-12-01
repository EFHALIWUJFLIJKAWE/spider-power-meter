#include "zero_capture.h"

#include <math.h>
#include <string.h>
#include "app_config.h"

void spm_zero_capture_begin(spm_zero_capture_guard_t *guard, uint32_t timestamp_ms)
{
    if (guard == 0) return;
    memset(guard, 0, sizeof(*guard));
    guard->last_sample_ms = timestamp_ms;
}

spm_zero_capture_result_t spm_zero_capture_accept(
    spm_zero_capture_guard_t *guard, const spm_zero_capture_observation_t *sample)
{
    if (guard == 0 || sample == 0 || sample->raw_counts == 0 || !sample->adc_valid ||
        sample->channel_count == 0u || sample->channel_count > SPM_STRAIN_ADC_MAX_CHANNELS ||
        guard->sample_count >= SPM_ZERO_CALIBRATION_SAMPLES ||
        (guard->sample_count > 0u && sample->channel_count != guard->channel_count)) {
        return SPM_ZERO_CAPTURE_INVALID_SAMPLE;
    }
    if (!sample->stationary_verified) return SPM_ZERO_CAPTURE_MOTION_UNTRUSTED;
    const uint32_t elapsed_ms = sample->timestamp_ms - guard->last_sample_ms;
    if (elapsed_ms > SPM_IMU_MAX_SAMPLE_GAP_MS ||
        (guard->sample_count > 0u && elapsed_ms == 0u)) {
        return SPM_ZERO_CAPTURE_SAMPLE_GAP;
    }
    if (!isfinite(sample->temperature_c) || sample->temperature_c < -40.0f ||
        sample->temperature_c > 100.0f ||
        (sample->temperature_required && !sample->temperature_valid)) {
        return SPM_ZERO_CAPTURE_TEMPERATURE_UNSTABLE;
    }
    for (size_t channel = 0u; channel < sample->channel_count; ++channel) {
        if (sample->raw_counts[channel] <= SPM_ADC_RAW_MIN_COUNTS + SPM_ADC_SATURATION_MARGIN_COUNTS ||
            sample->raw_counts[channel] >= SPM_ADC_RAW_MAX_COUNTS - SPM_ADC_SATURATION_MARGIN_COUNTS) {
            return SPM_ZERO_CAPTURE_ADC_SATURATED;
        }
    }
    const float stability_temperature = sample->temperature_valid
        ? sample->sensor_temperature_c : sample->temperature_c;
    if (!isfinite(stability_temperature) || stability_temperature < -40.0f ||
        stability_temperature > 100.0f) return SPM_ZERO_CAPTURE_TEMPERATURE_UNSTABLE;
    float minimum = stability_temperature;
    float maximum = stability_temperature;
    if (guard->sample_count > 0u) {
        if (guard->minimum_temperature_c < minimum) minimum = guard->minimum_temperature_c;
        if (guard->maximum_temperature_c > maximum) maximum = guard->maximum_temperature_c;
    }
    if (maximum - minimum > SPM_ZERO_MAX_TEMPERATURE_SPAN_C) {
        return SPM_ZERO_CAPTURE_TEMPERATURE_UNSTABLE;
    }
    /* 全部检查通过再纳入；拒绝不能污染这批 ADC 对应的温度均值。 */
    guard->minimum_temperature_c = minimum;
    guard->maximum_temperature_c = maximum;
    guard->temperature_sum_c += sample->temperature_c;
    guard->sample_count++;
    guard->channel_count = (uint8_t)sample->channel_count;
    guard->last_sample_ms = sample->timestamp_ms;
    return SPM_ZERO_CAPTURE_ACCEPTED;
}

float spm_zero_capture_mean_temperature(const spm_zero_capture_guard_t *guard)
{
    if (guard == 0 || guard->sample_count == 0u) return NAN;
    return guard->temperature_sum_c / (float)guard->sample_count;
}
