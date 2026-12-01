#include "cadence_calc.h"

#include <math.h>

#include "app_config.h"

static uint16_t to_ant_ble_event_time(uint32_t timestamp_ms)
{
    return (uint16_t)((timestamp_ms * 1024u / 1000u) & 0xFFFFu);
}

float spm_cadence_resolve_rpm(float instantaneous_rpm, float revolution_rpm)
{
    float cadence_rpm = revolution_rpm > 0.0f ? revolution_rpm : instantaneous_rpm;
    if (!isfinite(cadence_rpm) || cadence_rpm < SPM_CADENCE_MIN_RPM) return 0.0f;
    if (cadence_rpm > SPM_CADENCE_MAX_RPM) cadence_rpm = SPM_CADENCE_MAX_RPM;
    return floorf(cadence_rpm + 0.5f);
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

    if (!tracker->has_revolution) {
        tracker->has_revolution = true;
        tracker->last_revolution_ms = timestamp_ms;
        tracker->cumulative_revolutions++;
        tracker->last_event_time_1_1024s = to_ant_ble_event_time(timestamp_ms);
        tracker->cadence_rpm = 0.0f;
        return true;
    }

    period_ms = timestamp_ms - tracker->last_revolution_ms;

    /*
     * 过密事件通常是触点回弹、震动或中断毛刺。拒绝时不能改写任何状态，
     * 否则一个毛刺会同时污染累计转数、BLE 事件时间和下一圈的周期基准。
     */
    if (period_ms < SPM_CADENCE_MIN_EVENT_MS) {
        return false;
    }

    tracker->last_revolution_ms = timestamp_ms;
    tracker->cumulative_revolutions++;
    tracker->last_event_time_1_1024s = to_ant_ble_event_time(timestamp_ms);

    /*
     * 停踩后重新出现的第一圈只用于恢复时间基准，不输出一个虚假的超低踏频；
     * 下一圈到来后再产生可信踏频值。
     */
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
