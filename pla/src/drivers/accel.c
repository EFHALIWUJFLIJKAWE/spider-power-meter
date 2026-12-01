#include "accel.h"

static bool simulated_moving = true;

void spm_accel_init(void)
{
    simulated_moving = true;
}

bool spm_accel_is_moving(void)
{
    return simulated_moving;
}

void spm_accel_set_simulated_moving(bool moving)
{
    simulated_moving = moving;
}
