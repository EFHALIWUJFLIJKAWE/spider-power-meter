#include <assert.h>
#include <string.h>
#include "runtime_safety.h"
#include "battery_monitor.h"

int main(void)
{
    spm_control_mailbox_t box = {0};
    spm_control_request_t request = {0};
    const uint8_t command[] = {0x10u, 1u};
    spm_control_mailbox_reset(&box, 7u);
    assert(spm_control_mailbox_reserve(&box, 7u, 1u, command, sizeof(command)));
    assert(!spm_control_mailbox_take(&box, &request));
    assert(!spm_control_mailbox_reserve(&box, 7u, 1u, command, sizeof(command)));
    assert(box.rejected == 1u);
    assert(spm_control_mailbox_publish(&box, 7u));
    assert(spm_control_mailbox_take(&box, &request));
    assert(request.length == sizeof(command) && request.generation == 7u);
    assert(memcmp(request.data, command, sizeof(command)) == 0);
    assert(!spm_control_mailbox_take(&box, &request));
    assert(box.busy); /* 执行完请求仍占用额度，直到手机确认响应。 */
    assert(!spm_control_mailbox_finish(&box, 6u));
    assert(spm_control_mailbox_finish(&box, 7u));
    assert(!box.busy);

    assert(spm_control_mailbox_reserve(&box, 7u, 1u, command, sizeof(command)));
    spm_control_mailbox_reset(&box, 8u);
    assert(!spm_control_mailbox_publish(&box, 7u));
    assert(!spm_control_mailbox_reserve(&box, 7u, 1u, command, sizeof(command)));
    assert(!spm_control_mailbox_reserve(&box, 8u, 1u, command, 65u));
    assert(!spm_control_mailbox_reserve(&box, 8u, 1u, 0, 1u));
    assert(!box.busy);
    assert(spm_control_mailbox_reserve(&box, 8u, 2u, command, sizeof(command)));
    assert(spm_control_mailbox_publish(&box, 8u));
    assert(spm_control_mailbox_take(&box, &request) && request.kind == 2u);
    assert(spm_control_mailbox_finish(&box, 8u));

    spm_schedule_stats_t stats = {0};
    spm_schedule_record(&stats, 1u);
    assert(stats.missed == 0u && stats.max_missed_burst == 0u);
    spm_schedule_record(&stats, 5u);
    spm_schedule_record(&stats, 2u);
    assert(stats.missed == 5u && stats.max_missed_burst == 4u);
    stats.missed = UINT32_MAX - 1u;
    spm_schedule_record(&stats, 5u);
    assert(stats.missed == UINT32_MAX);
    assert(spm_watchdog_tasks_fresh(20u, UINT32_MAX - 19u, 10u, true, 100u));
    assert(!spm_watchdog_tasks_fresh(200u, 10u, 199u, true, 100u));
    assert(!spm_watchdog_tasks_fresh(200u, 199u, 10u, true, 100u));
    assert(spm_watchdog_tasks_fresh(200u, 199u, 0u, false, 100u));
    /* 这里只是插值测试数据，不是实际电芯曲线。 */
    const spm_battery_soc_point_t curve[] = {{3.0f, 0u}, {3.5f, 20u}, {4.0f, 100u}};
    assert(spm_battery_percent(curve, 3u, 3.25f) == 10);
    assert(spm_battery_percent(curve, 3u, 3.75f) == 60);
    assert(spm_battery_percent(curve, 3u, 2.0f) == 0);
    assert(spm_battery_percent(curve, 3u, 5.0f) == 100);
    assert(spm_battery_percent(curve, 3u, NAN) == -1);
    assert(spm_battery_percent(curve, 1u, 3.0f) == -1);
    const spm_battery_soc_point_t bad_curve[] = {{3.5f, 0u}, {3.0f, 100u}};
    assert(!spm_battery_curve_valid(bad_curve, 2u));
    spm_battery_voltage_filter_t battery = {0};
    assert(fabsf(spm_battery_voltage_update(&battery, 3.0f, 1.1f, 0.1f, 0.25f) - 3.4f) < 0.001f);
    assert(fabsf(spm_battery_voltage_update(&battery, 3.4f, 1.0f, 0.4f, 0.25f) - 3.5f) < 0.001f);
    assert(isnan(spm_battery_voltage_update(&battery, NAN, 1.0f, 0.0f, 0.25f)) && !battery.valid);
    assert(isnan(spm_battery_voltage_update(&battery, 3.4f, 1.0f, 0.0f, 0.0f)));
    assert(fabsf(spm_battery_voltage_update(&battery, 3.4f, 1.0f, 0.0f, 0.25f) - 3.4f) < 0.001f);
    return 0;
}
