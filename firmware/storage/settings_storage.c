#include "settings_storage.h"

#include <string.h>

#define SPM_SETTINGS_MAGIC 0x53504D53u
#define SPM_SETTINGS_VERSION 1u
#define SPM_SETTINGS_SLOT_COUNT 2u

typedef struct {
    uint32_t magic;
    uint16_t version;
    uint32_t sequence;
    uint32_t calibration_crc;
    spm_calibration_t calibration;
    bool occupied;
} spm_settings_slot_t;

static spm_settings_slot_t settings_slots[SPM_SETTINGS_SLOT_COUNT];
static uint32_t next_sequence = 1u;

static uint32_t crc32_update(uint32_t crc, const void *data, size_t length)
{
    const unsigned char *bytes = (const unsigned char *)data;

    for (size_t i = 0; i < length; ++i) {
        crc ^= (uint32_t)bytes[i];
        for (uint8_t bit = 0; bit < 8u; ++bit) {
            const uint32_t mask = 0u - (crc & 1u);
            crc = (crc >> 1) ^ (0xEDB88320u & mask);
        }
    }

    return crc;
}

static uint32_t crc32_u8(uint32_t crc, uint8_t value)
{
    return crc32_update(crc, &value, sizeof(value));
}

static uint32_t crc32_u16(uint32_t crc, uint16_t value)
{
    return crc32_update(crc, &value, sizeof(value));
}

static uint32_t crc32_u32(uint32_t crc, uint32_t value)
{
    return crc32_update(crc, &value, sizeof(value));
}

static uint32_t crc32_i32(uint32_t crc, int32_t value)
{
    return crc32_update(crc, &value, sizeof(value));
}

static uint32_t crc32_float(uint32_t crc, float value)
{
    uint32_t bits = 0u;
    memcpy(&bits, &value, sizeof(bits));
    return crc32_u32(crc, bits);
}

uint32_t spm_settings_calibration_crc32(const spm_calibration_t *calibration)
{
    uint32_t crc = 0xFFFFFFFFu;

    if (calibration == 0) {
        return 0u;
    }

    crc = crc32_u32(crc, calibration->magic);
    crc = crc32_u16(crc, calibration->version);
    crc = crc32_u8(crc, calibration->channel_count);
    crc = crc32_float(crc, calibration->temperature_ref_c);
    crc = crc32_u32(crc, calibration->calibration_counter);
    crc = crc32_u8(crc, calibration->valid ? 1u : 0u);

    for (uint8_t channel = 0; channel < SPM_STRAIN_ADC_MAX_CHANNELS; ++channel) {
        crc = crc32_i32(crc, calibration->zero_offset[channel]);
        crc = crc32_float(crc, calibration->torque_scale_nm_per_count[channel]);
        crc = crc32_float(crc, calibration->channel_weight[channel]);
        crc = crc32_float(crc, calibration->zero_temp_coeff_count_per_c[channel]);
        crc = crc32_float(crc, calibration->gain_temp_coeff_per_c[channel]);
    }

    return crc ^ 0xFFFFFFFFu;
}

static bool slot_is_valid(const spm_settings_slot_t *slot)
{
    if (slot == 0 || !slot->occupied ||
        slot->magic != SPM_SETTINGS_MAGIC ||
        slot->version != SPM_SETTINGS_VERSION) {
        return false;
    }

    return slot->calibration_crc == spm_settings_calibration_crc32(&slot->calibration) &&
           slot->calibration.valid && spm_calibration_is_sane(&slot->calibration);
}

bool spm_settings_load_calibration(spm_calibration_t *calibration)
{
    const spm_settings_slot_t *best_slot = 0;

    if (calibration == 0) {
        return false;
    }

    for (uint8_t slot_index = 0; slot_index < SPM_SETTINGS_SLOT_COUNT; ++slot_index) {
        const spm_settings_slot_t *slot = &settings_slots[slot_index];

        if (!slot_is_valid(slot)) {
            continue;
        }

        if (best_slot == 0 || slot->sequence > best_slot->sequence) {
            best_slot = slot;
        }
    }

    if (best_slot == 0) {
        return false;
    }

    *calibration = best_slot->calibration;
    return true;
}

bool spm_settings_save_calibration(const spm_calibration_t *calibration)
{
    spm_settings_slot_t *slot;

    if (calibration == 0 || !calibration->valid || !spm_calibration_is_sane(calibration)) {
        return false;
    }

    slot = &settings_slots[next_sequence % SPM_SETTINGS_SLOT_COUNT];
    slot->magic = SPM_SETTINGS_MAGIC;
    slot->version = SPM_SETTINGS_VERSION;
    slot->sequence = next_sequence++;
    slot->calibration = *calibration;
    slot->calibration_crc = spm_settings_calibration_crc32(calibration);
    slot->occupied = true;
    return true;
}

void spm_settings_reset_simulated_storage(void)
{
    memset(settings_slots, 0, sizeof(settings_slots));
    next_sequence = 1u;
}
