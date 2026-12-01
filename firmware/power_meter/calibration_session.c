#include "calibration_session.h"

#include <math.h>
#include <string.h>

static bool session_channel_is_valid(const spm_calibration_session_t *session, uint8_t channel)
{
    return session != 0 && session->active && channel < session->draft.channel_count &&
           channel < SPM_STRAIN_ADC_MAX_CHANNELS;
}

static void invalidate_reference_gate(spm_calibration_session_t *session)
{
    if (session != 0) {
        session->reference_passed = false;
    }
}

void spm_calibration_session_init(spm_calibration_session_t *session)
{
    if (session != 0) {
        memset(session, 0, sizeof(*session));
    }
}

bool spm_calibration_session_begin(
    spm_calibration_session_t *session,
    const spm_calibration_t *active_calibration,
    uint16_t transaction_id)
{
    if (session == 0 || active_calibration == 0 || session->active ||
        !spm_calibration_is_sane(active_calibration)) {
        return false;
    }

    memset(session, 0, sizeof(*session));
    session->active = true;
    session->transaction_id = transaction_id;
    session->baseline = *active_calibration;
    session->draft = *active_calibration;
    return true;
}

bool spm_calibration_session_set_zero(
    spm_calibration_session_t *session,
    uint8_t channel,
    int32_t zero_offset)
{
    if (!session_channel_is_valid(session, channel) ||
        zero_offset < SPM_ADC_RAW_MIN_COUNTS || zero_offset > SPM_ADC_RAW_MAX_COUNTS) {
        return false;
    }

    session->draft.zero_offset[channel] = zero_offset;
    session->zero_quality_passed = false;
    invalidate_reference_gate(session);
    return true;
}

bool spm_calibration_session_set_scale(
    spm_calibration_session_t *session,
    uint8_t channel,
    float torque_scale_nm_per_count)
{
    if (!session_channel_is_valid(session, channel) || !isfinite(torque_scale_nm_per_count) ||
        fabsf(torque_scale_nm_per_count) < 0.000000001f ||
        fabsf(torque_scale_nm_per_count) > 1.0f) {
        return false;
    }

    session->draft.torque_scale_nm_per_count[channel] = torque_scale_nm_per_count;
    invalidate_reference_gate(session);
    return true;
}

bool spm_calibration_session_set_weight(
    spm_calibration_session_t *session,
    uint8_t channel,
    float weight)
{
    return session_channel_is_valid(session, channel) &&
           spm_calibration_set_channel_weight(&session->draft, channel, weight) &&
           (invalidate_reference_gate(session), true);
}

bool spm_calibration_session_set_temperature(
    spm_calibration_session_t *session,
    uint8_t channel,
    float zero_temp_coeff_count_per_c,
    float gain_temp_coeff_per_c)
{
    return session_channel_is_valid(session, channel) &&
           isfinite(zero_temp_coeff_count_per_c) && isfinite(gain_temp_coeff_per_c) &&
           spm_calibration_set_temperature_compensation(
               &session->draft,
               channel,
               zero_temp_coeff_count_per_c,
               gain_temp_coeff_per_c) &&
           (invalidate_reference_gate(session), true);
}

bool spm_calibration_session_set_temperature_reference(
    spm_calibration_session_t *session,
    float temperature_ref_c)
{
    if (session == 0 || !session->active || !isfinite(temperature_ref_c) ||
        temperature_ref_c < -40.0f || temperature_ref_c > 100.0f) {
        return false;
    }

    session->draft.temperature_ref_c = temperature_ref_c;
    invalidate_reference_gate(session);
    return true;
}

void spm_calibration_session_mark_zero_quality(
    spm_calibration_session_t *session,
    bool passed)
{
    if (session != 0 && session->active) {
        session->zero_quality_passed = passed;
        /* 每次零点重采都会改变候选参数，之前的 SRM 对标结论必须作废。 */
        invalidate_reference_gate(session);
    }
}

bool spm_calibration_session_submit_reference(
    spm_calibration_session_t *session,
    const spm_reference_validation_t *reference)
{
    if (session == 0 || reference == 0 || !session->active ||
        !session->zero_quality_passed ||
        !isfinite(reference->mae_percent) || !isfinite(reference->mean_bias_percent) ||
        !isfinite(reference->rmse_percent)) {
        return false;
    }

    session->reference = *reference;
    session->reference_passed = reference->stable_segments >= SPM_REFERENCE_MIN_STABLE_SEGMENTS &&
                                reference->mae_percent >= 0.0f &&
                                reference->mae_percent <= SPM_REFERENCE_MAX_MAE_PERCENT &&
                                fabsf(reference->mean_bias_percent) <=
                                    SPM_REFERENCE_MAX_ABS_BIAS_PERCENT &&
                                reference->rmse_percent >= 0.0f &&
                                reference->rmse_percent <= SPM_REFERENCE_MAX_RMSE_PERCENT;
    return session->reference_passed;
}

bool spm_calibration_session_can_commit(const spm_calibration_session_t *session)
{
    return session != 0 && session->active && session->zero_quality_passed &&
           session->reference_passed && spm_calibration_is_sane(&session->draft);
}

bool spm_calibration_session_prepare_commit(
    const spm_calibration_session_t *session,
    spm_calibration_t *prepared_calibration)
{
    if (!spm_calibration_session_can_commit(session) || prepared_calibration == 0) {
        return false;
    }

    *prepared_calibration = session->draft;
    prepared_calibration->calibration_counter = session->baseline.calibration_counter + 1u;
    prepared_calibration->valid = true;
    return spm_calibration_is_sane(prepared_calibration);
}

bool spm_calibration_session_commit(
    spm_calibration_session_t *session,
    spm_calibration_t *committed_calibration)
{
    if (!spm_calibration_session_prepare_commit(session, committed_calibration)) {
        return false;
    }

    spm_calibration_session_rollback(session);
    return true;
}

void spm_calibration_session_rollback(spm_calibration_session_t *session)
{
    if (session != 0) {
        memset(session, 0, sizeof(*session));
    }
}
