#ifndef SPM_ZERO_CAPTURE_H
#define SPM_ZERO_CAPTURE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* 这是采样资格检查，不是无外载的证明；用户仍须离开踏板再执行归零。 */
typedef enum {
    SPM_ZERO_CAPTURE_ACCEPTED = 0,
    SPM_ZERO_CAPTURE_INVALID_SAMPLE,
    SPM_ZERO_CAPTURE_MOTION_UNTRUSTED,
    SPM_ZERO_CAPTURE_SAMPLE_GAP,
    SPM_ZERO_CAPTURE_TEMPERATURE_UNSTABLE,
    SPM_ZERO_CAPTURE_ADC_SATURATED
} spm_zero_capture_result_t;

typedef struct {
    const int32_t *raw_counts;
    size_t channel_count;
    uint32_t timestamp_ms;
    float temperature_c;
    /* 未滤波传感器温度用于稳定性门控；temperature_c 与现有温补模型配对。 */
    float sensor_temperature_c;
    bool adc_valid;
    bool stationary_verified;
    bool temperature_valid;
    bool temperature_required;
} spm_zero_capture_observation_t;

typedef struct {
    uint32_t last_sample_ms;
    float temperature_sum_c;
    float minimum_temperature_c;
    float maximum_temperature_c;
    uint16_t sample_count;
    uint8_t channel_count;
} spm_zero_capture_guard_t;

void spm_zero_capture_begin(spm_zero_capture_guard_t *guard, uint32_t timestamp_ms);
spm_zero_capture_result_t spm_zero_capture_accept(
    spm_zero_capture_guard_t *guard, const spm_zero_capture_observation_t *sample);
float spm_zero_capture_mean_temperature(const spm_zero_capture_guard_t *guard);

#endif
