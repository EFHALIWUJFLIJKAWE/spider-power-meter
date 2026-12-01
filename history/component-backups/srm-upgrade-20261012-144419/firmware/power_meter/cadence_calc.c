#include "cadence_calc.h"

#include <math.h>

#include "app_config.h"

static void advance_event_time(spm_cadence_tracker_t *tracker, uint32_t elapsed_ms)
{
    /* 用相邻事件的无符号毫秒差推进时钟，跨 millis 回卷仍保持连续。
     * 64 位乘法避免约 70 分钟溢出；保留千分之一 tick 的余数，避免每圈
     * 截断使长骑累计漂移。最终 uint16_t 自然实现协议要求的 64 秒回卷。 */
    const uint64_t scaled = (uint64_t)elapsed_ms * 1024u +
                            tracker->event_time_remainder_1000;
    tracker->last_event_time_1_1024s = (uint16_t)(
        tracker->last_event_time_1_1024s + scaled / 1000u);
    tracker->event_time_remainder_1000 = (uint16_t)(scaled % 1000u);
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
    tracker->event_time_remainder_1000 = 0u;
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
        advance_event_time(tracker, timestamp_ms);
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
    advance_event_time(tracker, period_ms);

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
