#ifndef SPM_RUNTIME_SAFETY_H
#define SPM_RUNTIME_SAFETY_H

#include <stdbool.h>
#include <stdint.h>
#include <string.h>

/* 固定容量控制邮箱：一笔事务从 ATT 接收一直占用到 HVC 确认。
 * BLE 任务和主循环共享时，调用方必须用短临界区保护，不能跨临界区等蓝牙或写 Flash。 */
typedef struct {
    uint32_t generation;
    uint16_t length;
    uint8_t kind;
    uint8_t data[64];
} spm_control_request_t;

typedef struct {
    spm_control_request_t request;
    uint32_t generation;
    uint32_t rejected;
    bool busy;
    bool ready;
} spm_control_mailbox_t;

static inline void spm_saturating_increment(uint32_t *value)
{
    if (*value != UINT32_MAX) ++*value;
}

static inline void spm_control_mailbox_reset(spm_control_mailbox_t *box, uint32_t generation)
{
    box->generation = generation;
    box->busy = false;
    box->ready = false;
}

static inline bool spm_control_mailbox_reserve(spm_control_mailbox_t *box,
    uint32_t generation, uint8_t kind, const uint8_t *data, uint16_t length)
{
    if (box->busy || box->generation != generation || data == 0 ||
        length == 0u || length > sizeof(box->request.data)) {
        spm_saturating_increment(&box->rejected);
        return false;
    }
    box->busy = true;
    box->ready = false;
    box->request.generation = generation;
    box->request.kind = kind;
    box->request.length = length;
    memcpy(box->request.data, data, length);
    return true;
}

/* 只有授权回复成功才发布给主循环，防止 ATT 写入失败却已经执行标定。 */
static inline bool spm_control_mailbox_publish(spm_control_mailbox_t *box, uint32_t generation)
{
    if (!box->busy || box->generation != generation) return false;
    box->ready = true;
    return true;
}

static inline bool spm_control_mailbox_take(spm_control_mailbox_t *box, spm_control_request_t *request)
{
    if (!box->busy || !box->ready) return false;
    *request = box->request;
    box->ready = false;
    return true;
}

static inline bool spm_control_mailbox_finish(spm_control_mailbox_t *box, uint32_t generation)
{
    if (!box->busy || box->generation != generation) return false;
    box->busy = false;
    box->ready = false;
    return true;
}

typedef struct {
    uint32_t missed;
    uint32_t max_missed_burst;
} spm_schedule_stats_t;

static inline void spm_schedule_record(spm_schedule_stats_t *stats, uint32_t elapsed_slots)
{
    const uint32_t missed = elapsed_slots > 0u ? elapsed_slots - 1u : 0u;
    stats->missed = UINT32_MAX - stats->missed < missed ? UINT32_MAX : stats->missed + missed;
    if (missed > stats->max_missed_burst) stats->max_missed_burst = missed;
}

/* 看门狗检查任务“被调度”，不是检查传感器一定在线。接线故障不能制造复位循环。
 * 无符号差值兼容 millis 回卷；仅在主循环完整走完后调用。 */
static inline bool spm_watchdog_tasks_fresh(uint32_t now_ms, uint32_t bridge_ms,
    uint32_t imu_ms, bool imu_required, uint32_t maximum_age_ms)
{
    return (now_ms - bridge_ms) <= maximum_age_ms &&
        (!imu_required || (now_ms - imu_ms) <= maximum_age_ms);
}

#endif
