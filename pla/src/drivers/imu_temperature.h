#ifndef SPM_IMU_TEMPERATURE_H
#define SPM_IMU_TEMPERATURE_H
#include <stdint.h>
#include <math.h>
static inline float spm_imu_temperature_c(uint8_t identity, int16_t raw)
{
    if (identity == 0x68u) return (float)raw / 340.0f + 36.53f;
    if (identity == 0x70u) return (float)raw / 333.87f + 21.0f;
    return NAN;
}
#endif
