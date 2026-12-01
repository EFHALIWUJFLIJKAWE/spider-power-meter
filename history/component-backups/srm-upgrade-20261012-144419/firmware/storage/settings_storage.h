#ifndef SPM_SETTINGS_STORAGE_H
#define SPM_SETTINGS_STORAGE_H

#include <stdbool.h>

#include "calibration.h"

bool spm_settings_load_calibration(spm_calibration_t *calibration);
bool spm_settings_save_calibration(const spm_calibration_t *calibration);

/*
 * 对标定结构做 CRC32。真实上板后，flash 中的标定数据必须有校验，
 * 否则断电、写入中断或 flash 位翻转会导致错误比例系数直接变成功率误差。
 */
uint32_t spm_settings_calibration_crc32(const spm_calibration_t *calibration);

/* 仅主机端测试使用：清空模拟双槽存储。 */
void spm_settings_reset_simulated_storage(void);

#endif
