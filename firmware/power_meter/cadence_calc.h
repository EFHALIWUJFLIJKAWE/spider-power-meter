#ifndef SPM_CADENCE_CALC_H
#define SPM_CADENCE_CALC_H

#include <stdbool.h>
#include <stdint.h>

typedef struct {
    uint32_t last_revolution_ms;
    uint32_t cumulative_revolutions;
    uint16_t last_event_time_1_1024s;
    uint16_t event_time_remainder_1000;
    float cadence_rpm;
    bool has_revolution;
} spm_cadence_tracker_t;

void spm_cadence_init(spm_cadence_tracker_t *tracker);
float spm_cadence_resolve_rpm(float instantaneous_rpm, float revolution_rpm);
bool spm_cadence_on_revolution(spm_cadence_tracker_t *tracker, uint32_t timestamp_ms);
void spm_cadence_update_timeout(spm_cadence_tracker_t *tracker, uint32_t now_ms, uint32_t timeout_ms);

#endif
