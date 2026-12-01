#include "ads1220.h"

#include <string.h>

#define ADS1220_COMMAND_POWERDOWN 0x02u
#define ADS1220_COMMAND_RESET 0x06u
#define ADS1220_COMMAND_START_SYNC 0x08u
#define ADS1220_COMMAND_RDATA 0x10u
#define ADS1220_COMMAND_RREG 0x20u
#define ADS1220_COMMAND_WREG 0x40u

#define ADS1220_REG0_MUX_AIN0_AIN1 0x00u
/* TI 表 8-10：0101 为 AIN2-AIN3；0110 实际是 AIN1-AIN0。 */
#define ADS1220_REG0_MUX_AIN2_AIN3 0x50u
#define ADS1220_REG2_REFERENCE_REFP0_REFN0 0x40u

static bool gain_to_register(spm_ads1220_gain_t gain, uint8_t *register_bits)
{
    if (register_bits == 0) {
        return false;
    }

    switch (gain) {
    case SPM_ADS1220_GAIN_1: *register_bits = 0x00u; return true;
    case SPM_ADS1220_GAIN_2: *register_bits = 0x02u; return true;
    case SPM_ADS1220_GAIN_4: *register_bits = 0x04u; return true;
    case SPM_ADS1220_GAIN_8: *register_bits = 0x06u; return true;
    case SPM_ADS1220_GAIN_16: *register_bits = 0x08u; return true;
    case SPM_ADS1220_GAIN_32: *register_bits = 0x0Au; return true;
    case SPM_ADS1220_GAIN_64: *register_bits = 0x0Cu; return true;
    case SPM_ADS1220_GAIN_128: *register_bits = 0x0Eu; return true;
    default: return false;
    }
}

static bool transport_ready(const spm_ads1220_transport_t *transport)
{
    return transport != 0 && transport->transfer != 0 && transport->drdy_low != 0 &&
           transport->delay_us != 0;
}

static spm_ads1220_status_t send_command(spm_ads1220_t *adc, uint8_t command)
{
    uint8_t tx[1] = {command};
    uint8_t rx[1] = {0u};
    return adc->transport.transfer(adc->transport.context, tx, rx, sizeof(tx))
               ? SPM_ADS1220_OK
               : SPM_ADS1220_TRANSPORT_ERROR;
}

static spm_ads1220_status_t write_registers(
    spm_ads1220_t *adc,
    uint8_t start_register,
    const uint8_t *values,
    size_t count)
{
    uint8_t tx[5] = {0u};
    uint8_t rx[5] = {0u};

    if (start_register >= 4u || values == 0 || count == 0u ||
        count > 4u || (size_t)start_register + count > 4u) {
        return SPM_ADS1220_INVALID_ARGUMENT;
    }

    /* ADS1220 把寄存器地址 rr 和数量 nn 都编码在同一个命令字节中。 */
    tx[0] = (uint8_t)(ADS1220_COMMAND_WREG |
                      (start_register << 2) |
                      (uint8_t)(count - 1u));
    memcpy(&tx[1], values, count);
    if (!adc->transport.transfer(adc->transport.context, tx, rx, count + 1u)) {
        return SPM_ADS1220_TRANSPORT_ERROR;
    }
    return SPM_ADS1220_OK;
}

static spm_ads1220_status_t read_registers(
    spm_ads1220_t *adc,
    uint8_t start_register,
    uint8_t *values,
    size_t count)
{
    uint8_t tx[5] = {0u};
    uint8_t rx[5] = {0u};

    if (start_register >= 4u || values == 0 || count == 0u ||
        count > 4u || (size_t)start_register + count > 4u) {
        return SPM_ADS1220_INVALID_ARGUMENT;
    }

    tx[0] = (uint8_t)(ADS1220_COMMAND_RREG |
                      (start_register << 2) |
                      (uint8_t)(count - 1u));
    if (!adc->transport.transfer(adc->transport.context, tx, rx, count + 1u)) {
        return SPM_ADS1220_TRANSPORT_ERROR;
    }
    memcpy(values, &rx[1], count);
    return SPM_ADS1220_OK;
}

static spm_ads1220_status_t wait_for_data_ready(
    spm_ads1220_t *adc, uint32_t started_us, uint32_t *ready_us)
{
    uint32_t waited_us = 0u;
    const uint32_t poll_us = 50u;

    for (;;) {
        /* 无符号相减兼容 micros 回卷；抢占期间也计入预算。回调本身仍须有界。 */
        if (adc->transport.now_us != 0) {
            waited_us = adc->transport.now_us(adc->transport.context) - started_us;
        }
        if (waited_us >= adc->config.drdy_timeout_us) {
            return SPM_ADS1220_TIMEOUT;
        }
        if (adc->transport.drdy_low(adc->transport.context)) {
            *ready_us = started_us + waited_us;
            return SPM_ADS1220_OK;
        }
        const uint32_t remaining_us = adc->config.drdy_timeout_us - waited_us;
        const uint32_t step_us = remaining_us < poll_us ? remaining_us : poll_us;
        adc->transport.delay_us(adc->transport.context, step_us);
        waited_us += step_us;
    }
}

static spm_ads1220_status_t configure_channel(
    spm_ads1220_t *adc, uint8_t channel, uint32_t *started_us)
{
    uint8_t gain_bits = 0u;
    uint8_t register0;
    if (channel >= SPM_ADS1220_CHANNEL_COUNT || !gain_to_register(adc->config.gain, &gain_bits)) {
        return SPM_ADS1220_INVALID_CHANNEL;
    }

    register0 = (uint8_t)((channel == 0u ? ADS1220_REG0_MUX_AIN0_AIN1 : ADS1220_REG0_MUX_AIN2_AIN3) |
                          gain_bits);
    if (write_registers(adc, 0u, &register0, 1u) != SPM_ADS1220_OK) {
        return SPM_ADS1220_TRANSPORT_ERROR;
    }
    adc->registers[0] = register0;
    adc->active_channel = channel;
    if (started_us != 0 && adc->transport.now_us != 0) {
        *started_us = adc->transport.now_us(adc->transport.context);
    }
    return send_command(adc, ADS1220_COMMAND_START_SYNC);
}

spm_ads1220_status_t spm_ads1220_init(
    spm_ads1220_t *adc,
    const spm_ads1220_transport_t *transport,
    const spm_ads1220_config_t *config)
{
    uint8_t gain_bits = 0u;
    uint8_t readback[4] = {0u};
    spm_ads1220_status_t status;

    /* 重初始化失败时也必须关闭读取，不能沿用上一次成功的状态。 */
    if (adc != 0) adc->initialized = false;
    if (adc == 0 || !transport_ready(transport) || config == 0 ||
        (unsigned)config->data_rate > SPM_ADS1220_DATA_RATE_1000_SPS ||
        config->drdy_timeout_us == 0u || config->drdy_timeout_us > INT32_MAX ||
        !gain_to_register(config->gain, &gain_bits)) {
        return SPM_ADS1220_INVALID_ARGUMENT;
    }

    memset(adc, 0, sizeof(*adc));
    adc->transport = *transport;
    adc->config = *config;

    status = send_command(adc, ADS1220_COMMAND_RESET);
    if (status != SPM_ADS1220_OK) {
        return status;
    }
    /* 数据手册要求 RESET 后至少等待 50 us + 32 个系统时钟周期。 */
    adc->transport.delay_us(adc->transport.context, 100u);

    adc->registers[0] = (uint8_t)(ADS1220_REG0_MUX_AIN0_AIN1 | gain_bits);
    adc->registers[1] = (uint8_t)((uint8_t)config->data_rate << 5);
    adc->registers[2] = config->use_external_reference
                            ? ADS1220_REG2_REFERENCE_REFP0_REFN0
                            : 0u;
    adc->registers[3] = 0u;

    status = write_registers(adc, 0u, adc->registers, sizeof(adc->registers));
    if (status != SPM_ADS1220_OK) {
        return status;
    }
    status = read_registers(adc, 0u, readback, sizeof(readback));
    if (status != SPM_ADS1220_OK) {
        return status;
    }
    if (memcmp(readback, adc->registers, sizeof(readback)) != 0) {
        return SPM_ADS1220_CONFIGURATION_ERROR;
    }

    status = configure_channel(adc, 0u, 0);
    adc->initialized = status == SPM_ADS1220_OK;
    return status;
}

spm_ads1220_status_t spm_ads1220_read_channel(
    spm_ads1220_t *adc,
    uint8_t channel,
    int32_t *raw_counts)
{
    return spm_ads1220_read_channel_timed(adc, channel, raw_counts, 0);
}

spm_ads1220_status_t spm_ads1220_read_channel_timed(
    spm_ads1220_t *adc,
    uint8_t channel,
    int32_t *raw_counts,
    spm_ads1220_timing_t *timing)
{
    uint8_t tx[4] = {ADS1220_COMMAND_RDATA, 0u, 0u, 0u};
    uint8_t rx[4] = {0u};
    uint32_t raw;
    uint32_t started_us = 0u;
    uint32_t ready_us = 0u;
    spm_ads1220_status_t status;

    /* 先清空调用方的窗口，任一步失败都不会把上一帧时间误当成本帧。 */
    if (timing != 0) memset(timing, 0, sizeof(*timing));
    if (adc == 0 || raw_counts == 0) {
        return SPM_ADS1220_INVALID_ARGUMENT;
    }
    if (!adc->initialized) {
        return SPM_ADS1220_NOT_INITIALIZED;
    }
    if (channel >= SPM_ADS1220_CHANNEL_COUNT) {
        return SPM_ADS1220_INVALID_CHANNEL;
    }

    status = configure_channel(adc, channel, &started_us);
    if (status != SPM_ADS1220_OK) {
        return status;
    }
    status = wait_for_data_ready(adc, started_us, &ready_us);
    if (status != SPM_ADS1220_OK) {
        return status;
    }
    if (!adc->transport.transfer(adc->transport.context, tx, rx, sizeof(tx))) {
        return SPM_ADS1220_TRANSPORT_ERROR;
    }

    raw = ((uint32_t)rx[1] << 16) | ((uint32_t)rx[2] << 8) | (uint32_t)rx[3];
    if ((raw & 0x800000u) != 0u) {
        raw |= 0xFF000000u;
    }
    *raw_counts = (int32_t)raw;
    /* DRDY 就绪还不够，必须读到转换结果才提交窗口；没有微秒时钟时仍可读数，但不参与对时。 */
    if (timing != 0 && adc->transport.now_us != 0) {
        timing->started_us = started_us;
        timing->ready_us = ready_us;
        timing->valid = true;
    }
    return SPM_ADS1220_OK;
}

spm_ads1220_status_t spm_ads1220_sleep(spm_ads1220_t *adc)
{
    if (adc == 0 || !adc->initialized) {
        return SPM_ADS1220_NOT_INITIALIZED;
    }
    return send_command(adc, ADS1220_COMMAND_POWERDOWN);
}

spm_ads1220_status_t spm_ads1220_wakeup(spm_ads1220_t *adc)
{
    if (adc == 0 || !adc->initialized) {
        return SPM_ADS1220_NOT_INITIALIZED;
    }
    return send_command(adc, ADS1220_COMMAND_START_SYNC);
}
