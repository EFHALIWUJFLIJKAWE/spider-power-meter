#ifndef SPM_FILTERS_H
#define SPM_FILTERS_H

#include <stdbool.h>

typedef struct {
    float alpha;
    float value;
    bool initialized;
} spm_lowpass_filter_t;

void spm_lowpass_filter_init(spm_lowpass_filter_t *filter, float alpha);
float spm_lowpass_filter_apply(spm_lowpass_filter_t *filter, float sample);
float spm_median3(float a, float b, float c);
float spm_deadband_apply(float value, float deadband_abs);
float spm_slew_limit(float previous, float target, float max_delta);

#endif
