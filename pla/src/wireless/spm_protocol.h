#ifndef SPM_PROTOCOL_H
#define SPM_PROTOCOL_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

/* Versioned application protocol carried by the private SPM GATT service.
 * Frames are little-endian and end with CRC-16/CCITT-FALSE.  The legacy
 * 20-byte telemetry characteristic deliberately remains outside this format. */
#define SPM_PROTOCOL_VERSION 2u
#define SPM_PROTOCOL_HEADER_SIZE 8u
#define SPM_PROTOCOL_CRC_SIZE 2u
#define SPM_PROTOCOL_MAX_FRAME_SIZE 64u
#define SPM_PROTOCOL_MAX_PAYLOAD_SIZE \
    (SPM_PROTOCOL_MAX_FRAME_SIZE - SPM_PROTOCOL_HEADER_SIZE - SPM_PROTOCOL_CRC_SIZE)

typedef enum {
    SPM_PROTOCOL_MESSAGE_CAPABILITIES = 0x01u,
    SPM_PROTOCOL_MESSAGE_STATUS = 0x02u,
    SPM_PROTOCOL_MESSAGE_CHANNEL = 0x03u,
    SPM_PROTOCOL_MESSAGE_RUNTIME = 0x04u,
    SPM_PROTOCOL_MESSAGE_CONTROL_REQUEST = 0x10u,
    SPM_PROTOCOL_MESSAGE_CONTROL_RESPONSE = 0x11u
} spm_protocol_message_type_t;

typedef enum {
    SPM_PROTOCOL_CONTROL_BEGIN_CANDIDATE = 0x10u,
    SPM_PROTOCOL_CONTROL_SET_ZERO = 0x11u,
    SPM_PROTOCOL_CONTROL_SET_SCALE = 0x12u,
    SPM_PROTOCOL_CONTROL_SET_WEIGHT = 0x13u,
    SPM_PROTOCOL_CONTROL_SET_TEMPERATURE = 0x14u,
    SPM_PROTOCOL_CONTROL_SET_TEMPERATURE_REFERENCE = 0x15u,
    SPM_PROTOCOL_CONTROL_START_ZERO = 0x16u,
    SPM_PROTOCOL_CONTROL_SUBMIT_REFERENCE_RESULT = 0x17u,
    SPM_PROTOCOL_CONTROL_COMMIT_CANDIDATE = 0x18u,
    SPM_PROTOCOL_CONTROL_ROLLBACK_CANDIDATE = 0x19u,
    SPM_PROTOCOL_CONTROL_GET_AUDIT = 0x1Au
} spm_protocol_control_opcode_t;

typedef enum {
    SPM_PROTOCOL_RESULT_OK = 0u,
    SPM_PROTOCOL_RESULT_INVALID_FRAME = 1u,
    SPM_PROTOCOL_RESULT_UNSUPPORTED = 2u,
    SPM_PROTOCOL_RESULT_INVALID_ARGUMENT = 3u,
    SPM_PROTOCOL_RESULT_PRECONDITION_FAILED = 4u,
    SPM_PROTOCOL_RESULT_QUALITY_REJECTED = 5u,
    SPM_PROTOCOL_RESULT_STORAGE_FAILED = 6u,
    SPM_PROTOCOL_RESULT_BUSY = 7u
} spm_protocol_result_t;

#define SPM_PROTOCOL_FEATURE_DIAGNOSTICS       (1u << 0)
#define SPM_PROTOCOL_FEATURE_CANDIDATE_SESSION (1u << 1)
#define SPM_PROTOCOL_FEATURE_REFERENCE_GATE    (1u << 2)
#define SPM_PROTOCOL_FEATURE_TEMPERATURE       (1u << 3)
#define SPM_PROTOCOL_FEATURE_ADC_ONLINE        (1u << 4)

typedef struct {
    uint8_t version;
    uint8_t type;
    uint16_t sequence;
    uint32_t timestamp_ms;
    const uint8_t *payload;
    size_t payload_length;
} spm_protocol_frame_t;

uint16_t spm_protocol_crc16(const uint8_t *data, size_t length);

size_t spm_protocol_build_frame(
    uint8_t type,
    uint16_t sequence,
    uint32_t timestamp_ms,
    const uint8_t *payload,
    size_t payload_length,
    uint8_t *frame,
    size_t capacity);

bool spm_protocol_parse_frame(
    const uint8_t *frame,
    size_t length,
    spm_protocol_frame_t *parsed);

#endif
