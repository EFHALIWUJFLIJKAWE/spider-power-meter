#include "strain_adc.h"

#include "app_config.h"

static int32_t simulated_raw[SPM_STRAIN_ADC_MAX_CHANNELS];
static int adc_awake = 1;

spm_strain_adc_status_t spm_strain_adc_init(void)
{
    for (uint8_t channel = 0; channel < SPM_STRAIN_ADC_MAX_CHANNELS; ++channel) {
        simulated_raw[channel] = 100000 + (int32_t)channel * 1000;
    }
    adc_awake = 1;
    return SPM_STRAIN_ADC_OK;
}

int32_t spm_strain_adc_read_raw(uint8_t channel)
{
    if (!adc_awake || channel >= SPM_STRAIN_ADC_CHANNELS) {
        return 0;
    }

    simulated_raw[channel] += 37 + (int32_t)channel * 3;
    return simulated_raw[channel];
}

void spm_strain_adc_sleep(void)
{
    adc_awake = 0;
}

void spm_strain_adc_wakeup(void)
{
    adc_awake = 1;
}
