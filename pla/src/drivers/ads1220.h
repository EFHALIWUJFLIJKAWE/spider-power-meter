#ifndef SPM_ADS1220_H
#define SPM_ADS1220_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* ADS1220 的总线操作由板级层实现，算法与寄存器逻辑可在主机端测试。 */
typedef bool (*spm_ads1220_transfer_fn)(
    void *context,
    const uint8_t *tx,
    uint8_t *rx,
    size_t length);
typedef bool (*spm_ads1220_drdy_low_fn)(void *context);
typedef void (*spm_ads1220_delay_us_fn)(void *context, uint32_t delay_us);

typedef struct {
    void *context;
    spm_ads1220_transfer_fn transfer;
    spm_ads1220_drdy_low_fn drdy_low;
    spm_ads1220_delay_us_fn delay_us;
} spm_ads1220_transport_t;

typedef enum {
    SPM_ADS1220_GAIN_1 = 1u,
    SPM_ADS1220_GAIN_2 = 2u,
    SPM_ADS1220_GAIN_4 = 4u,
    SPM_ADS1220_GAIN_8 = 8u,
    SPM_ADS1220_GAIN_16 = 16u,
    SPM_ADS1220_GAIN_32 = 32u,
    SPM_ADS1220_GAIN_64 = 64u,
    SPM_ADS1220_GAIN_128 = 128u
} spm_ads1220_gain_t;

typedef enum {
    SPM_ADS1220_DATA_RATE_20_SPS = 0u,
    SPM_ADS1220_DATA_RATE_45_SPS = 1u,
    SPM_ADS1220_DATA_RATE_90_SPS = 2u,
    SPM_ADS1220_DATA_RATE_175_SPS = 3u,
    SPM_ADS1220_DATA_RATE_330_SPS = 4u,
    SPM_ADS1220_DATA_RATE_600_SPS = 5u,
    SPM_ADS1220_DATA_RATE_1000_SPS = 6u,
    SPM_ADS1220_DATA_RATE_2000_SPS = 7u
} spm_ads1220_data_rate_t;

typedef struct {
    spm_ads1220_gain_t gain;
    spm_ads1220_data_rate_t data_rate;
    /* Rev A 按桥路实际激励电压作外部比率参考，必须为 true。 */
    bool use_external_reference;
    uint32_t drdy_timeout_us;
} spm_ads1220_config_t;

typedef enum {
    SPM_ADS1220_OK = 0,
    SPM_ADS1220_INVALID_ARGUMENT = -1,
    SPM_ADS1220_TRANSPORT_ERROR = -2,
    SPM_ADS1220_CONFIGURATION_ERROR = -3,
    SPM_ADS1220_TIMEOUT = -4,
    SPM_ADS1220_INVALID_CHANNEL = -5,
    SPM_ADS1220_NOT_INITIALIZED = -6
} spm_ads1220_status_t;

typedef struct {
    spm_ads1220_transport_t transport;
    spm_ads1220_config_t config;
    uint8_t registers[4];
    uint8_t active_channel;
    bool initialized;
} spm_ads1220_t;

/* 两路全桥：CH0=A0/A1，CH1=A2/A3。 */
#define SPM_ADS1220_CHANNEL_COUNT 2u

spm_ads1220_status_t spm_ads1220_init(
    spm_ads1220_t *adc,
    const spm_ads1220_transport_t *transport,
    const spm_ads1220_config_t *config);
spm_ads1220_status_t spm_ads1220_read_channel(
    spm_ads1220_t *adc,
    uint8_t channel,
    int32_t *raw_counts);
spm_ads1220_status_t spm_ads1220_sleep(spm_ads1220_t *adc);
spm_ads1220_status_t spm_ads1220_wakeup(spm_ads1220_t *adc);

#endif
