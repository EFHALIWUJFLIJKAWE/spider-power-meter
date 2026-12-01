#ifndef SPM_ACCEL_H
#define SPM_ACCEL_H

#include <stdbool.h>

void spm_accel_init(void);
bool spm_accel_is_moving(void);
void spm_accel_set_simulated_moving(bool moving);

#endif
