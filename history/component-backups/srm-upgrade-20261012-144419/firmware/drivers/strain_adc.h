#ifndef SPM_STRAIN_ADC_H
#define SPM_STRAIN_ADC_H

#include <stdint.h>

typedef enum {
    SPM_STRAIN_ADC_OK = 0,
    SPM_STRAIN_ADC_ERROR = -1,
    SPM_STRAIN_ADC_INVALID_CHANNEL = -2
} spm_strain_adc_status_t;

spm_strain_adc_status_t spm_strain_adc_init(void);
int32_t spm_strain_adc_read_raw(uint8_t channel);
void spm_strain_adc_sleep(void);
void spm_strain_adc_wakeup(void);

#endif
