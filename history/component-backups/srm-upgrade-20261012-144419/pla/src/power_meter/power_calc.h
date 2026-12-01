#ifndef SPM_POWER_CALC_H
#define SPM_POWER_CALC_H

float spm_angular_velocity_from_cadence(float cadence_rpm);
float spm_power_from_torque_and_cadence(float torque_nm, float cadence_rpm);

#endif
