#include <assert.h>
#include <math.h>
#include "imu_temperature.h"
int main(void) {
    assert(fabsf(spm_imu_temperature_c(0x68, 0) - 36.53f) < 0.001f);
    assert(fabsf(spm_imu_temperature_c(0x70, 0) - 21.0f) < 0.001f);
    assert(fabsf(spm_imu_temperature_c(0x70, 3339) - 31.0009f) < 0.002f);
    assert(fabsf(spm_imu_temperature_c(0x70, -3339) - 10.9991f) < 0.002f);
    assert(isnan(spm_imu_temperature_c(0x69, 0)));
    return 0;
}
