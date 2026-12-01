#include "cadence_calc.h"

#include "app_config.h"

static uint16_t to_ant_ble_event_time(uint32_t timestamp_ms)
{
    return (uint16_t)((timestamp_ms * 1024u / 1000u) & 0xFFFFu);
}

void spm_cadence_init(spm_cadence_tracker_t *tracker)
{
    if (tracker == 0) {
        return;
    }

    tracker->last_revolution_ms = 0u;
    tracker->cumulative_revolutions = 0u;
    tracker->last_event_time_1_1024s = 0u;
    tracker->cadence_rpm = 0.0f;
    tracker->has_revolution = false;
}

bool spm_cadence_on_revolution(spm_cadence_tracker_t *tracker, uint32_t timestamp_ms)
{
    uint32_t period_ms;

    if (tracker == 0) {
        return false;
    }

    tracker->cumulative_revolutions++;
    tracker->last_event_time_1_1024s = to_ant_ble_event_time(timestamp_ms);

    if (!tracker->has_revolution) {
        tracker->has_revolution = true;
        tracker->last_revolution_ms = timestamp_ms;
        tracker->cadence_rpm = 0.0f;
        return true;
    }

    period_ms = timestamp_ms - tracker->last_revolution_ms;
    tracker->last_revolution_ms = timestamp_ms;

    if (period_ms < SPM_CADENCE_MIN_EVENT_MS) {
        return false;
    }

    if (period_ms > SPM_CADENCE_MAX_EVENT_MS) {
        tracker->cadence_rpm = 0.0f;
        return false;
    }

    tracker->cadence_rpm = 60000.0f / (float)period_ms;
    return true;
}

void spm_cadence_update_timeout(spm_cadence_tracker_t *tracker, uint32_t now_ms, uint32_t timeout_ms)
{
    if (tracker == 0 || !tracker->has_revolution) {
        return;
    }

    if ((now_ms - tracker->last_revolution_ms) > timeout_ms) {
        tracker->cadence_rpm = 0.0f;
    }
}
