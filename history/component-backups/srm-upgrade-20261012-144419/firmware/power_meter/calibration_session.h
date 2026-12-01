#ifndef SPM_CALIBRATION_SESSION_H
#define SPM_CALIBRATION_SESSION_H

#include <stdbool.h>
#include <stdint.h>

#include "calibration.h"

#define SPM_REFERENCE_MIN_STABLE_SEGMENTS 3u
#define SPM_REFERENCE_MAX_MAE_PERCENT 1.0f
#define SPM_REFERENCE_MAX_ABS_BIAS_PERCENT 0.5f
#define SPM_REFERENCE_MAX_RMSE_PERCENT 1.25f

typedef struct {
    uint16_t stable_segments;
    float mae_percent;
    float mean_bias_percent;
    float rmse_percent;
} spm_reference_validation_t;

typedef struct {
    bool active;
    bool zero_quality_passed;
    bool reference_passed;
    uint16_t transaction_id;
    spm_calibration_t baseline;
    spm_calibration_t draft;
    spm_reference_validation_t reference;
} spm_calibration_session_t;

void spm_calibration_session_init(spm_calibration_session_t *session);
bool spm_calibration_session_begin(
    spm_calibration_session_t *session,
    const spm_calibration_t *active_calibration,
    uint16_t transaction_id);
bool spm_calibration_session_set_zero(
    spm_calibration_session_t *session,
    uint8_t channel,
    int32_t zero_offset);
bool spm_calibration_session_set_scale(
    spm_calibration_session_t *session,
    uint8_t channel,
    float torque_scale_nm_per_count);
bool spm_calibration_session_set_weight(
    spm_calibration_session_t *session,
    uint8_t channel,
    float weight);
bool spm_calibration_session_set_temperature(
    spm_calibration_session_t *session,
    uint8_t channel,
    float zero_temp_coeff_count_per_c,
    float gain_temp_coeff_per_c);
bool spm_calibration_session_set_temperature_reference(
    spm_calibration_session_t *session,
    float temperature_ref_c);
void spm_calibration_session_mark_zero_quality(
    spm_calibration_session_t *session,
    bool passed);
bool spm_calibration_session_submit_reference(
    spm_calibration_session_t *session,
    const spm_reference_validation_t *reference);
bool spm_calibration_session_can_commit(const spm_calibration_session_t *session);
/* 生成待持久化配置但不关闭会话；Flash 写入并读回成功后再 rollback/finalize。 */
bool spm_calibration_session_prepare_commit(
    const spm_calibration_session_t *session,
    spm_calibration_t *prepared_calibration);
bool spm_calibration_session_commit(
    spm_calibration_session_t *session,
    spm_calibration_t *committed_calibration);
void spm_calibration_session_rollback(spm_calibration_session_t *session);

#endif
