#ifndef SPM_ADS1220_H
#define SPM_ADS1220_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/*
 * ADS1220 驱动接口：板级层负责 SPI、片选、DRDY 和时钟；本模块负责寄存器和转换。
 * CH0 = AIN0-AIN1，CH1 = AIN2-AIN3；输出为带符号原始 ADC 计数，不是瓦数。
 * 每次 read_channel 都切换输入并启动单次转换，等待 DRDY 后读取 24 位结果。
 * 该接口是有超时的同步接口，不是 DMA 或异步采集任务。
 * SPI 本身没有从机应答；transfer 返回 true 不等于模拟前端正常。
 */
typedef bool (*spm_ads1220_transfer_fn)(
    void *context,
    const uint8_t *tx,
    uint8_t *rx,
    size_t length);
typedef bool (*spm_ads1220_drdy_low_fn)(void *context);
typedef void (*spm_ads1220_delay_us_fn)(void *context, uint32_t delay_us);
typedef uint32_t (*spm_ads1220_now_us_fn)(void *context);

typedef struct {
    void *context;
    spm_ads1220_transfer_fn transfer;
    spm_ads1220_drdy_low_fn drdy_low;
    spm_ads1220_delay_us_fn delay_us;
    /* 板级传入 micros；为空时仅按请求延时计预算，不保证真实墙钟超时。 */
    spm_ads1220_now_us_fn now_us;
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
    /* 仅保留旧源码兼容名；码 7 为保留值，init 会拒绝。
     * 2000 SPS 需要 turbo 模式加码 6，本驱动目前仅支持 normal 模式。 */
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

/* 时间来自主控的微秒时钟：started_us 在发送 START/SYNC 前记录，
 * ready_us 对应轮询发现 DRDY 为低的那一轮。这不是 ADC 的物理采样时刻，
 * 不能替代数字滤波器群延迟的实测。用 valid 判有效，时间戳为 0 也合法。 */
typedef struct {
    uint32_t started_us;
    uint32_t ready_us;
    bool valid;
} spm_ads1220_timing_t;

spm_ads1220_status_t spm_ads1220_init(
    spm_ads1220_t *adc,
    const spm_ads1220_transport_t *transport,
    const spm_ads1220_config_t *config);
spm_ads1220_status_t spm_ads1220_read_channel(
    spm_ads1220_t *adc,
    uint8_t channel,
    int32_t *raw_counts);
spm_ads1220_status_t spm_ads1220_read_channel_timed(
    spm_ads1220_t *adc,
    uint8_t channel,
    int32_t *raw_counts,
    spm_ads1220_timing_t *timing);
spm_ads1220_status_t spm_ads1220_sleep(spm_ads1220_t *adc);
spm_ads1220_status_t spm_ads1220_wakeup(spm_ads1220_t *adc);

#endif
