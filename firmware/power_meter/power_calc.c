#include "power_calc.h"

#include <math.h>

#define SPM_TWO_PI 6.28318530717958647692f

float spm_angular_velocity_from_cadence(float cadence_rpm)
{
    if (!isfinite(cadence_rpm) || cadence_rpm <= 0.0f) {
        return 0.0f;
    }

    return cadence_rpm * SPM_TWO_PI / 60.0f;
}

float spm_power_from_torque_and_cadence(float torque_nm, float cadence_rpm)
{
    if (!isfinite(torque_nm) || !isfinite(cadence_rpm)) {
        return 0.0f;
    }
    const float omega = spm_angular_velocity_from_cadence(cadence_rpm);
    const float power_w = torque_nm * omega;

    /* 保留负扭矩对应的瞬时负功率，避免把动态制动相位静默改成 0 W。
     * 上层显示可以按需求只显示正功率，但标准 CPS 字段本身是有符号 W。 */
    return power_w;
}
