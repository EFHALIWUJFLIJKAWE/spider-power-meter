#include "power_calc.h"

#define SPM_TWO_PI 6.28318530717958647692f

float spm_angular_velocity_from_cadence(float cadence_rpm)
{
    if (cadence_rpm <= 0.0f) {
        return 0.0f;
    }

    return cadence_rpm * SPM_TWO_PI / 60.0f;
}

float spm_power_from_torque_and_cadence(float torque_nm, float cadence_rpm)
{
    const float omega = spm_angular_velocity_from_cadence(cadence_rpm);
    const float power_w = torque_nm * omega;

    return power_w > 0.0f ? power_w : 0.0f;
}
