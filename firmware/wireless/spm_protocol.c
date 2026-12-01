#include "spm_protocol.h"

static void put_u16_le(uint8_t *dst, uint16_t value)
{
    dst[0] = (uint8_t)(value & 0xFFu);
    dst[1] = (uint8_t)((value >> 8) & 0xFFu);
}

static void put_u32_le(uint8_t *dst, uint32_t value)
{
    dst[0] = (uint8_t)(value & 0xFFu);
    dst[1] = (uint8_t)((value >> 8) & 0xFFu);
    dst[2] = (uint8_t)((value >> 16) & 0xFFu);
    dst[3] = (uint8_t)((value >> 24) & 0xFFu);
}

static uint16_t get_u16_le(const uint8_t *src)
{
    return (uint16_t)src[0] | ((uint16_t)src[1] << 8);
}

static uint32_t get_u32_le(const uint8_t *src)
{
    return (uint32_t)src[0] |
           ((uint32_t)src[1] << 8) |
           ((uint32_t)src[2] << 16) |
           ((uint32_t)src[3] << 24);
}

uint16_t spm_protocol_crc16(const uint8_t *data, size_t length)
{
    uint16_t crc = 0xFFFFu;

    if (data == 0) {
        return 0u;
    }

    for (size_t index = 0; index < length; ++index) {
        crc ^= (uint16_t)data[index] << 8;
        for (uint8_t bit = 0; bit < 8u; ++bit) {
            crc = (crc & 0x8000u) != 0u ? (uint16_t)((crc << 1) ^ 0x1021u)
                                         : (uint16_t)(crc << 1);
        }
    }

    return crc;
}

size_t spm_protocol_build_frame(
    uint8_t type,
    uint16_t sequence,
    uint32_t timestamp_ms,
    const uint8_t *payload,
    size_t payload_length,
    uint8_t *frame,
    size_t capacity)
{
    const size_t frame_length = SPM_PROTOCOL_HEADER_SIZE + payload_length + SPM_PROTOCOL_CRC_SIZE;

    if (frame == 0 || payload_length > SPM_PROTOCOL_MAX_PAYLOAD_SIZE ||
        frame_length > capacity || (payload_length > 0u && payload == 0)) {
        return 0u;
    }

    frame[0] = SPM_PROTOCOL_VERSION;
    frame[1] = type;
    put_u16_le(&frame[2], sequence);
    put_u32_le(&frame[4], timestamp_ms);

    for (size_t index = 0; index < payload_length; ++index) {
        frame[SPM_PROTOCOL_HEADER_SIZE + index] = payload[index];
    }

    put_u16_le(&frame[frame_length - SPM_PROTOCOL_CRC_SIZE],
               spm_protocol_crc16(frame, frame_length - SPM_PROTOCOL_CRC_SIZE));
    return frame_length;
}

bool spm_protocol_parse_frame(
    const uint8_t *frame,
    size_t length,
    spm_protocol_frame_t *parsed)
{
    const size_t minimum_length = SPM_PROTOCOL_HEADER_SIZE + SPM_PROTOCOL_CRC_SIZE;

    if (frame == 0 || parsed == 0 || length < minimum_length ||
        length > SPM_PROTOCOL_MAX_FRAME_SIZE || frame[0] != SPM_PROTOCOL_VERSION) {
        return false;
    }

    if (get_u16_le(&frame[length - SPM_PROTOCOL_CRC_SIZE]) !=
        spm_protocol_crc16(frame, length - SPM_PROTOCOL_CRC_SIZE)) {
        return false;
    }

    parsed->version = frame[0];
    parsed->type = frame[1];
    parsed->sequence = get_u16_le(&frame[2]);
    parsed->timestamp_ms = get_u32_le(&frame[4]);
    parsed->payload = &frame[SPM_PROTOCOL_HEADER_SIZE];
    parsed->payload_length = length - minimum_length;
    return true;
}
