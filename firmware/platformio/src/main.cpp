#include <Arduino.h>
#include <InternalFileSystem.h>
#include <bluefruit.h>
#include <string.h>

extern "C" {
#include "app_config.h"
#include "ble_cps.h"
#include "calibration.h"
#include "calibration_session.h"
#include "cadence_calc.h"
#include "filters.h"
#include "power_calc.h"
#include "power_meter_state.h"
#include "settings_storage.h"
#include "spm_protocol.h"
#include "torque_calc.h"
}

#include "spm_board_profile.h"

namespace {

constexpr uint32_t kSampleIntervalMs = 1000u / SPM_STRAIN_ADC_SAMPLE_RATE_HZ;
constexpr uint32_t kMeasurementNotifyIntervalMs = 250u;
constexpr uint32_t kStatusLogIntervalMs = 5000u;
constexpr uint8_t kMedianHistoryLength = 3u;
constexpr uint32_t kCalibrationRecordMagic = 0x53434C31u;  // "SCL1"
constexpr uint16_t kCalibrationRecordVersion = 2u;
constexpr size_t kSpmTelemetryPayloadLen = 20u;
constexpr size_t kCalibrationAuditDepth = 4u;

/* Cycling Power Control Point 的标准操作码与响应码。 */
constexpr uint8_t kCpsOpcodeStartOffsetCompensation = 0x0Cu;
constexpr uint8_t kCpsOpcodeResponseCode = 0x20u;
constexpr uint8_t kCpsResultSuccess = 0x01u;
constexpr uint8_t kCpsResultOpNotSupported = 0x02u;
constexpr uint8_t kCpsResultOperationFailed = 0x04u;

/* Cycling Power Feature bit 3：支持曲柄累计转数与事件时间字段。 */
constexpr uint32_t kCpsFeatureCrankRevolutionData = (1u << 3);

constexpr uint8_t kSpmCommandStartZeroCalibration = 0x01u;
constexpr uint16_t kSpmTelemetryFlagAdcOnline = (1u << 0);
constexpr uint16_t kSpmTelemetryFlagCalibrated = (1u << 1);
constexpr uint16_t kSpmTelemetryFlagMoving = (1u << 2);
constexpr uint16_t kSpmTelemetryFlagZeroCaptureActive = (1u << 3);
constexpr uint16_t kSpmTelemetryFlagStorageOnline = (1u << 4);
constexpr uint16_t kSpmTelemetryFlagChannelSaturated = (1u << 5);
constexpr uint16_t kSpmTelemetryFlagNoValidChannel = (1u << 6);
constexpr uint16_t kSpmTelemetryFlagOverrange = (1u << 7);

constexpr char kSpmServiceUuid[] = "8f4d0001-0f2a-4a90-8d4a-8c7a6b4d1000";
constexpr char kSpmTelemetryUuid[] = "8f4d0002-0f2a-4a90-8d4a-8c7a6b4d1000";
constexpr char kSpmCommandUuid[] = "8f4d0003-0f2a-4a90-8d4a-8c7a6b4d1000";
constexpr char kSpmCapabilitiesUuid[] = "8f4d0004-0f2a-4a90-8d4a-8c7a6b4d1000";
constexpr char kSpmDiagnosticsUuid[] = "8f4d0005-0f2a-4a90-8d4a-8c7a6b4d1000";
constexpr char kSpmControlUuid[] = "8f4d0006-0f2a-4a90-8d4a-8c7a6b4d1000";

constexpr uint16_t kSpmTelemetryFlagCandidateActive = (1u << 8);
constexpr uint16_t kSpmTelemetryFlagTemperatureOnline = (1u << 9);

struct CalibrationAuditEntry {
    uint32_t calibration_counter;
    uint16_t transaction_id;
    uint16_t stable_segments;
    int16_t mae_basis_points;
    int16_t bias_basis_points;
    int16_t rmse_basis_points;
    uint8_t result;
    uint8_t reason;
};

/*
 * 两个独立文件轮换保存标定参数。即使电源在写入时中断，另一个已通过 CRC 的槽位
 * 仍可恢复，避免一次异常把车上唯一的标定系数清空。
 */
struct CalibrationRecord {
    uint32_t magic;
    uint16_t version;
    uint16_t reserved;
    uint32_t sequence;
    uint32_t calibration_crc;
    spm_calibration_t calibration;
    uint8_t audit_count;
    uint8_t reserved_audit[3];
    CalibrationAuditEntry audits[kCalibrationAuditDepth];
    uint32_t audit_crc;
};

struct Runtime {
    spm_power_meter_state_t state;
    spm_calibration_t calibration;
    spm_calibration_session_t calibration_session;
    spm_lowpass_filter_t torque_filter;
    spm_cadence_tracker_t cadence;
    spm_torque_result_t torque_result;
    int32_t unfiltered_raw_counts[SPM_STRAIN_ADC_MAX_CHANNELS];
    int32_t raw_counts[SPM_STRAIN_ADC_MAX_CHANNELS];
    int32_t history[SPM_STRAIN_ADC_MAX_CHANNELS][kMedianHistoryLength];
    uint8_t history_count;
    uint8_t history_index;
    bool adc_available;
    bool calibration_storage_available;
    uint32_t calibration_sequence;
    spm_zero_quality_t zero_quality[SPM_STRAIN_ADC_MAX_CHANNELS];
    CalibrationAuditEntry audits[kCalibrationAuditDepth];
    uint8_t audit_count;
};

Runtime g_runtime = {};

/* ISR 只记录事件。浮点计算、闪存写入和 BLE 回复都留在主循环处理，防止中断阻塞。 */
volatile bool g_cadence_event_pending = false;
volatile uint32_t g_cadence_event_ms = 0u;
volatile uint32_t g_last_cadence_edge_us = 0u;

bool g_zero_capture_active = false;
bool g_zero_capture_for_candidate = false;
size_t g_zero_capture_count = 0u;
int32_t g_zero_samples[SPM_ZERO_CALIBRATION_SAMPLES * SPM_STRAIN_ADC_MAX_CHANNELS] = {};

bool g_control_response_pending = false;
uint8_t g_control_response_request_opcode = 0u;
uint8_t g_control_response_result = kCpsResultOperationFailed;

uint32_t g_last_sample_ms = 0u;
uint32_t g_last_notify_ms = 0u;
uint32_t g_last_status_log_ms = 0u;
uint16_t g_telemetry_sequence = 0u;
uint16_t g_protocol_sequence = 0u;
uint16_t g_pending_zero_response_sequence = 0u;
bool g_pending_zero_response = false;
uint8_t g_diagnostic_channel_index = 0u;

BLEService g_cps_service(UUID16_SVC_CYCLING_POWER);
BLECharacteristic g_cps_measurement(UUID16_CHR_CYCLING_POWER_MEASUREMENT);
BLECharacteristic g_cps_feature(UUID16_CHR_CYCLING_POWER_FEATURE);
BLECharacteristic g_cps_sensor_location(UUID16_CHR_SENSOR_LOCATION);
BLECharacteristic g_cps_control_point(UUID16_CHR_CYCLING_POWER_CONTROL_POINT);
BLEService g_battery_service(UUID16_SVC_BATTERY);
BLECharacteristic g_battery_level(UUID16_CHR_BATTERY_LEVEL);
BLEService g_spm_service{BLEUuid(kSpmServiceUuid)};
BLECharacteristic g_spm_telemetry{BLEUuid(kSpmTelemetryUuid)};
BLECharacteristic g_spm_command{BLEUuid(kSpmCommandUuid)};
BLECharacteristic g_spm_capabilities{BLEUuid(kSpmCapabilitiesUuid)};
BLECharacteristic g_spm_diagnostics{BLEUuid(kSpmDiagnosticsUuid)};
BLECharacteristic g_spm_control{BLEUuid(kSpmControlUuid)};

void resolve_pending_candidate_zero_response(spm_protocol_result_t result, uint8_t reason);

int32_t median_of_three(int32_t a, int32_t b, int32_t c)
{
    if ((a >= b && a <= c) || (a <= b && a >= c)) {
        return a;
    }
    if ((b >= a && b <= c) || (b <= a && b >= c)) {
        return b;
    }
    return c;
}

int32_t round_float_to_i32(float value)
{
    return value >= 0.0f ? static_cast<int32_t>(value + 0.5f)
                         : static_cast<int32_t>(value - 0.5f);
}

int16_t clamp_i16(int32_t value)
{
    if (value > 32767) {
        return 32767;
    }
    if (value < -32768) {
        return -32768;
    }
    return static_cast<int16_t>(value);
}

uint16_t clamp_u16(int32_t value)
{
    if (value > 65535) {
        return 65535u;
    }
    if (value < 0) {
        return 0u;
    }
    return static_cast<uint16_t>(value);
}

void put_u16_le(uint8_t *dst, uint16_t value)
{
    dst[0] = static_cast<uint8_t>(value & 0xFFu);
    dst[1] = static_cast<uint8_t>((value >> 8) & 0xFFu);
}

void put_i16_le(uint8_t *dst, int16_t value)
{
    put_u16_le(dst, static_cast<uint16_t>(value));
}

void put_i32_le(uint8_t *dst, int32_t value)
{
    const uint32_t uvalue = static_cast<uint32_t>(value);
    dst[0] = static_cast<uint8_t>(uvalue & 0xFFu);
    dst[1] = static_cast<uint8_t>((uvalue >> 8) & 0xFFu);
    dst[2] = static_cast<uint8_t>((uvalue >> 16) & 0xFFu);
    dst[3] = static_cast<uint8_t>((uvalue >> 24) & 0xFFu);
}

uint16_t get_u16_le(const uint8_t *src)
{
    return static_cast<uint16_t>(src[0]) |
           (static_cast<uint16_t>(src[1]) << 8);
}

int32_t get_i32_le(const uint8_t *src)
{
    const uint32_t value = static_cast<uint32_t>(src[0]) |
                           (static_cast<uint32_t>(src[1]) << 8) |
                           (static_cast<uint32_t>(src[2]) << 16) |
                           (static_cast<uint32_t>(src[3]) << 24);
    return static_cast<int32_t>(value);
}

void put_float_le(uint8_t *dst, float value)
{
    uint32_t bits = 0u;
    memcpy(&bits, &value, sizeof(bits));
    dst[0] = static_cast<uint8_t>(bits & 0xFFu);
    dst[1] = static_cast<uint8_t>((bits >> 8) & 0xFFu);
    dst[2] = static_cast<uint8_t>((bits >> 16) & 0xFFu);
    dst[3] = static_cast<uint8_t>((bits >> 24) & 0xFFu);
}

float get_float_le(const uint8_t *src)
{
    const uint32_t bits = static_cast<uint32_t>(src[0]) |
                          (static_cast<uint32_t>(src[1]) << 8) |
                          (static_cast<uint32_t>(src[2]) << 16) |
                          (static_cast<uint32_t>(src[3]) << 24);
    float value = 0.0f;
    memcpy(&value, &bits, sizeof(value));
    return value;
}

const spm_calibration_t &measurement_calibration()
{
    return g_runtime.calibration_session.active
               ? g_runtime.calibration_session.draft
               : g_runtime.calibration;
}

uint32_t audit_crc32(const CalibrationAuditEntry *entries, uint8_t count)
{
    uint32_t crc = 2166136261u;
    const uint8_t *bytes = reinterpret_cast<const uint8_t *>(entries);
    const size_t length = static_cast<size_t>(count) * sizeof(CalibrationAuditEntry);

    for (size_t index = 0; index < length; ++index) {
        crc ^= bytes[index];
        crc *= 16777619u;
    }
    return crc;
}

void append_calibration_audit(uint8_t result, uint8_t reason, uint16_t transaction_id)
{
    CalibrationAuditEntry entry = {};
    entry.calibration_counter = g_runtime.calibration.calibration_counter;
    entry.transaction_id = transaction_id;
    entry.result = result;
    entry.reason = reason;

    if (g_runtime.calibration_session.active) {
        entry.stable_segments = g_runtime.calibration_session.reference.stable_segments;
        entry.mae_basis_points = clamp_i16(round_float_to_i32(
            g_runtime.calibration_session.reference.mae_percent * 100.0f));
        entry.bias_basis_points = clamp_i16(round_float_to_i32(
            g_runtime.calibration_session.reference.mean_bias_percent * 100.0f));
        entry.rmse_basis_points = clamp_i16(round_float_to_i32(
            g_runtime.calibration_session.reference.rmse_percent * 100.0f));
    }

    if (g_runtime.audit_count < kCalibrationAuditDepth) {
        g_runtime.audits[g_runtime.audit_count++] = entry;
    } else {
        for (size_t index = 1u; index < kCalibrationAuditDepth; ++index) {
            g_runtime.audits[index - 1u] = g_runtime.audits[index];
        }
        g_runtime.audits[kCalibrationAuditDepth - 1u] = entry;
    }
}

uint8_t battery_percent_from_voltage(float voltage_v)
{
    if (voltage_v <= 0.0f) {
        return 0u;
    }
    if (voltage_v <= 3.30f) {
        return 1u;
    }
    if (voltage_v >= 4.20f) {
        return 100u;
    }

    const float percent = ((voltage_v - 3.30f) * 100.0f) / (4.20f - 3.30f);
    return static_cast<uint8_t>(clamp_u16(round_float_to_i32(percent)));
}

bool is_board_adc_configured()
{
    return SPM_ADC_BACKEND != SPM_ADC_BACKEND_NONE &&
           SPM_PIN_ADC_SCK >= 0 &&
           SPM_PIN_ADC_MOSI >= 0 &&
           SPM_PIN_ADC_MISO >= 0 &&
           SPM_PIN_ADC_CS >= 0 &&
           SPM_PIN_ADC_DRDY >= 0;
}

/*
 * ADC 是硬件相关层，不能把未知型号的 SPI 命令硬猜成可量产的读取逻辑。
 * 确认 ADS1220 / ADS1232 / NAU7802 及桥路拓扑后，在这里接入对应驱动，必须保证：
 * - DRDY 超时会返回 false；
 * - 24 位有符号数正确符号扩展；
 * - 配置寄存器读回校验失败时禁止功率输出。
 */
bool read_strain_adc(uint8_t channel, int32_t *raw_counts)
{
    (void)channel;

    if (raw_counts == nullptr || !is_board_adc_configured()) {
        return false;
    }

#if SPM_ADC_BACKEND == SPM_ADC_BACKEND_ADS1220
    /* ADS1220 驱动待最终原理图确认后接入；当前故意拒绝读取，避免输出不可信功率。 */
    return false;
#else
    return false;
#endif
}

float read_temperature_c()
{
#if SPM_HAS_TEMPERATURE_SENSOR
    /* 接入温度传感器后在此返回实测温度；温补基准见 calibration.temperature_ref_c。 */
    return SPM_DEFAULT_TEMPERATURE_REF_C;
#else
    return SPM_DEFAULT_TEMPERATURE_REF_C;
#endif
}

float read_battery_voltage_v()
{
    if (SPM_PIN_BATTERY_ADC < 0) {
        return 0.0f;
    }

    /* nRF52 Arduino 的 ADC 值与参考电压/增益有关，量产板应以实测两点标定替换此换算。 */
    const uint16_t raw = analogRead(SPM_PIN_BATTERY_ADC);
    const float input_voltage_v = (3.6f * (float)raw) / 4095.0f;
    return input_voltage_v * SPM_BATTERY_DIVIDER_RATIO;
}

bool record_is_valid(const CalibrationRecord &record)
{
    return record.magic == kCalibrationRecordMagic &&
           record.version == kCalibrationRecordVersion &&
           record.calibration_crc == spm_settings_calibration_crc32(&record.calibration) &&
           record.audit_count <= kCalibrationAuditDepth &&
           record.audit_crc == audit_crc32(record.audits, record.audit_count) &&
           record.calibration.valid && spm_calibration_is_sane(&record.calibration);
}

bool read_calibration_record(const char *path, CalibrationRecord *record)
{
    using namespace Adafruit_LittleFS_Namespace;
    File file(path, FILE_O_READ, InternalFS);

    if (!file || record == nullptr || file.size() != sizeof(CalibrationRecord)) {
        return false;
    }

    const int bytes_read = file.read(record, sizeof(CalibrationRecord));
    file.close();
    return bytes_read == sizeof(CalibrationRecord) && record_is_valid(*record);
}

bool load_calibration()
{
    CalibrationRecord slot_a = {};
    CalibrationRecord slot_b = {};
    const bool a_valid = read_calibration_record("/spm_cal_a.bin", &slot_a);
    const bool b_valid = read_calibration_record("/spm_cal_b.bin", &slot_b);

    if (!a_valid && !b_valid) {
        return false;
    }

    const CalibrationRecord &newest = (!b_valid || (a_valid && slot_a.sequence >= slot_b.sequence))
                                          ? slot_a
                                          : slot_b;
    g_runtime.calibration = newest.calibration;
    g_runtime.calibration_sequence = newest.sequence;
    g_runtime.audit_count = newest.audit_count;
    memcpy(g_runtime.audits, newest.audits, sizeof(g_runtime.audits));
    return true;
}

bool save_calibration()
{
    using namespace Adafruit_LittleFS_Namespace;
    if (!g_runtime.calibration_storage_available) {
        return false;
    }

    const char *path = (g_runtime.calibration_sequence & 1u) == 0u
                           ? "/spm_cal_a.bin"
                           : "/spm_cal_b.bin";
    CalibrationRecord record = {};
    record.magic = kCalibrationRecordMagic;
    record.version = kCalibrationRecordVersion;
    record.sequence = g_runtime.calibration_sequence + 1u;
    record.calibration = g_runtime.calibration;
    record.calibration_crc = spm_settings_calibration_crc32(&record.calibration);
    record.audit_count = g_runtime.audit_count;
    memcpy(record.audits, g_runtime.audits, sizeof(record.audits));
    record.audit_crc = audit_crc32(record.audits, record.audit_count);

    File file(path, FILE_O_WRITE, InternalFS);
    if (!file) {
        return false;
    }

    const size_t bytes_written = file.write(
        reinterpret_cast<const uint8_t *>(&record), sizeof(CalibrationRecord));
    file.flush();
    file.close();

    if (bytes_written != sizeof(CalibrationRecord)) {
        return false;
    }

    g_runtime.calibration_sequence = record.sequence;
    return true;
}

void queue_control_response(uint8_t request_opcode, uint8_t result)
{
    g_control_response_request_opcode = request_opcode;
    g_control_response_result = result;
    g_control_response_pending = true;
}

void send_pending_control_response()
{
    if (!g_control_response_pending || !g_cps_control_point.indicateEnabled()) {
        return;
    }

    const uint8_t response[] = {
        kCpsOpcodeResponseCode,
        g_control_response_request_opcode,
        g_control_response_result,
    };

    if (g_cps_control_point.indicate(response, sizeof(response))) {
        g_control_response_pending = false;
    }
}

void start_zero_capture(bool for_candidate)
{
    g_zero_capture_count = 0u;
    g_zero_capture_for_candidate = for_candidate;
    g_zero_capture_active = true;
}

uint8_t request_zero_capture(bool for_candidate)
{
    const spm_calibration_t &calibration = for_candidate
                                               ? g_runtime.calibration_session.draft
                                               : g_runtime.calibration;
    if ((for_candidate && !g_runtime.calibration_session.active) ||
        !spm_calibration_is_sane(&calibration) || !g_runtime.adc_available ||
        g_zero_capture_active || g_runtime.cadence.cadence_rpm > 0.5f) {
        return kCpsResultOperationFailed;
    }

    start_zero_capture(for_candidate);
    return kCpsResultSuccess;
}

void finish_zero_capture()
{
    const spm_calibration_t previous_calibration = g_runtime.calibration;
    spm_calibration_t candidate = g_zero_capture_for_candidate
                                      ? g_runtime.calibration_session.draft
                                      : g_runtime.calibration;
    const spm_calibration_status_t result = spm_calibration_update_zero_multi(
        &candidate,
        g_zero_samples,
        g_zero_capture_count,
        candidate.channel_count,
        g_runtime.zero_quality);

    g_zero_capture_active = false;

    if (result == SPM_CALIBRATION_OK && g_zero_capture_for_candidate) {
        g_runtime.calibration_session.draft = candidate;
        spm_calibration_session_mark_zero_quality(&g_runtime.calibration_session, true);
        resolve_pending_candidate_zero_response(SPM_PROTOCOL_RESULT_OK, 0u);
        Serial.println("[SPM] Candidate zero calibration accepted; awaiting SRM reference validation.");
        return;
    }

    if (result == SPM_CALIBRATION_OK) {
        g_runtime.calibration = candidate;
    }

    if (result == SPM_CALIBRATION_OK && save_calibration()) {
        Serial.println("[SPM] Zero calibration saved.");
        queue_control_response(kCpsOpcodeStartOffsetCompensation, kCpsResultSuccess);
        return;
    }

    /* 只要质量判定或双槽写入失败，就恢复上一次可用参数，不能留下半完成标定。 */
    g_runtime.calibration = previous_calibration;
    if (g_zero_capture_for_candidate) {
        spm_calibration_session_mark_zero_quality(&g_runtime.calibration_session, false);
        append_calibration_audit(SPM_PROTOCOL_RESULT_QUALITY_REJECTED,
                                 static_cast<uint8_t>(result),
                                 g_runtime.calibration_session.transaction_id);
        resolve_pending_candidate_zero_response(
            SPM_PROTOCOL_RESULT_QUALITY_REJECTED,
            static_cast<uint8_t>(result));
    }

    Serial.print("[SPM] Zero calibration rejected, status=");
    Serial.println(static_cast<int>(result));
    queue_control_response(kCpsOpcodeStartOffsetCompensation, kCpsResultOperationFailed);
}

void append_zero_sample()
{
    if (!g_zero_capture_active || g_zero_capture_count >= SPM_ZERO_CALIBRATION_SAMPLES) {
        return;
    }

    int32_t *destination = &g_zero_samples[
        g_zero_capture_count * measurement_calibration().channel_count];
    for (uint8_t channel = 0; channel < measurement_calibration().channel_count; ++channel) {
        destination[channel] = g_runtime.raw_counts[channel];
    }

    ++g_zero_capture_count;
    if (g_zero_capture_count >= SPM_ZERO_CALIBRATION_SAMPLES) {
        finish_zero_capture();
    }
}

void on_cadence_edge()
{
    const uint32_t now_us = micros();

    /* 磁铁经过一次的最短合理周期是 250 ms，对应 240 rpm；更快的沿作为毛刺丢弃。 */
    if ((now_us - g_last_cadence_edge_us) < SPM_CADENCE_MIN_EVENT_MS * 1000u) {
        return;
    }

    g_last_cadence_edge_us = now_us;
    g_cadence_event_ms = millis();
    g_cadence_event_pending = true;
}

void process_pending_cadence_event()
{
    if (!g_cadence_event_pending) {
        return;
    }

    noInterrupts();
    const uint32_t event_ms = g_cadence_event_ms;
    g_cadence_event_pending = false;
    interrupts();

    (void)spm_cadence_on_revolution(&g_runtime.cadence, event_ms);
}

void cps_control_point_write_callback(
    uint16_t connection_handle,
    BLECharacteristic *characteristic,
    uint8_t *data,
    uint16_t length)
{
    (void)connection_handle;
    (void)characteristic;

    if (data == nullptr || length == 0u) {
        return;
    }

    const uint8_t request_opcode = data[0];
    if (request_opcode != kCpsOpcodeStartOffsetCompensation) {
        queue_control_response(request_opcode, kCpsResultOpNotSupported);
        return;
    }

    queue_control_response(request_opcode, request_zero_capture(false));
}

void spm_command_write_callback(
    uint16_t connection_handle,
    BLECharacteristic *characteristic,
    uint8_t *data,
    uint16_t length)
{
    (void)connection_handle;
    (void)characteristic;

    if (data == nullptr || length == 0u) {
        return;
    }

    if (data[0] == kSpmCommandStartZeroCalibration) {
        queue_control_response(kCpsOpcodeStartOffsetCompensation, request_zero_capture(false));
    }
}

uint16_t current_spm_telemetry_flags()
{
    const spm_calibration_t &calibration = measurement_calibration();
    uint16_t flags = 0u;
    if (g_runtime.adc_available) {
        flags |= kSpmTelemetryFlagAdcOnline;
    }
    if (calibration.valid) {
        flags |= kSpmTelemetryFlagCalibrated;
    }
    if (g_runtime.state.is_moving) {
        flags |= kSpmTelemetryFlagMoving;
    }
    if (g_zero_capture_active) {
        flags |= kSpmTelemetryFlagZeroCaptureActive;
    }
    if (g_runtime.calibration_storage_available) {
        flags |= kSpmTelemetryFlagStorageOnline;
    }
    if ((g_runtime.torque_result.flags & SPM_TORQUE_FLAG_CHANNEL_SATURATED) != 0u) {
        flags |= kSpmTelemetryFlagChannelSaturated;
    }
    if ((g_runtime.torque_result.flags & SPM_TORQUE_FLAG_NO_VALID_CHANNELS) != 0u) {
        flags |= kSpmTelemetryFlagNoValidChannel;
    }
    if ((g_runtime.torque_result.flags & SPM_TORQUE_FLAG_OVERRANGE) != 0u) {
        flags |= kSpmTelemetryFlagOverrange;
    }
    if (g_runtime.calibration_session.active) {
        flags |= kSpmTelemetryFlagCandidateActive;
    }
#if SPM_HAS_TEMPERATURE_SENSOR
    flags |= kSpmTelemetryFlagTemperatureOnline;
#endif
    return flags;
}

void send_spm_control_response(
    uint16_t request_sequence,
    uint8_t opcode,
    spm_protocol_result_t result,
    uint8_t reason)
{
    uint8_t payload[26] = {};
    uint8_t frame[SPM_PROTOCOL_MAX_FRAME_SIZE] = {};
    payload[0] = opcode;
    payload[1] = static_cast<uint8_t>(result);
    payload[2] = reason;
    payload[3] = g_runtime.calibration_session.active ? 1u : 0u;
    put_u16_le(&payload[4], g_runtime.calibration_session.transaction_id);
    put_u16_le(&payload[6], g_runtime.audit_count);
    put_u16_le(&payload[8], current_spm_telemetry_flags());
    if (g_runtime.audit_count > 0u) {
        const CalibrationAuditEntry &audit = g_runtime.audits[g_runtime.audit_count - 1u];
        put_i32_le(&payload[10], static_cast<int32_t>(audit.calibration_counter));
        put_u16_le(&payload[14], audit.transaction_id);
        put_u16_le(&payload[16], audit.stable_segments);
        put_i16_le(&payload[18], audit.mae_basis_points);
        put_i16_le(&payload[20], audit.bias_basis_points);
        put_i16_le(&payload[22], audit.rmse_basis_points);
        payload[24] = audit.result;
        payload[25] = audit.reason;
    }
    const size_t length = spm_protocol_build_frame(
        SPM_PROTOCOL_MESSAGE_CONTROL_RESPONSE,
        request_sequence,
        millis(),
        payload,
        sizeof(payload),
        frame,
        sizeof(frame));

    if (length > 0u && g_spm_control.indicateEnabled()) {
        (void)g_spm_control.indicate(frame, static_cast<uint16_t>(length));
    }
}

void resolve_pending_candidate_zero_response(spm_protocol_result_t result, uint8_t reason)
{
    if (!g_pending_zero_response) {
        return;
    }
    send_spm_control_response(
        g_pending_zero_response_sequence,
        SPM_PROTOCOL_CONTROL_START_ZERO,
        result,
        reason);
    g_pending_zero_response = false;
}

void spm_control_write_callback(
    uint16_t connection_handle,
    BLECharacteristic *characteristic,
    uint8_t *data,
    uint16_t length)
{
    (void)connection_handle;
    (void)characteristic;

    spm_protocol_frame_t request = {};
    if (data == nullptr || !spm_protocol_parse_frame(data, length, &request) ||
        request.type != SPM_PROTOCOL_MESSAGE_CONTROL_REQUEST || request.payload_length < 1u) {
        send_spm_control_response(0u, 0u, SPM_PROTOCOL_RESULT_INVALID_FRAME, 0u);
        return;
    }

    const uint8_t opcode = request.payload[0];
    spm_protocol_result_t result = SPM_PROTOCOL_RESULT_OK;
    uint8_t reason = 0u;

    switch (opcode) {
    case SPM_PROTOCOL_CONTROL_BEGIN_CANDIDATE:
        if (!spm_calibration_session_begin(
                &g_runtime.calibration_session, &g_runtime.calibration, request.sequence)) {
            result = SPM_PROTOCOL_RESULT_PRECONDITION_FAILED;
        }
        break;

    case SPM_PROTOCOL_CONTROL_SET_ZERO:
        if (request.payload_length < 6u ||
            !spm_calibration_session_set_zero(
                &g_runtime.calibration_session, request.payload[1], get_i32_le(&request.payload[2]))) {
            result = SPM_PROTOCOL_RESULT_INVALID_ARGUMENT;
        }
        break;

    case SPM_PROTOCOL_CONTROL_SET_SCALE:
        if (request.payload_length < 6u ||
            !spm_calibration_session_set_scale(
                &g_runtime.calibration_session, request.payload[1], get_float_le(&request.payload[2]))) {
            result = SPM_PROTOCOL_RESULT_INVALID_ARGUMENT;
        }
        break;

    case SPM_PROTOCOL_CONTROL_SET_WEIGHT:
        if (request.payload_length < 6u ||
            !spm_calibration_session_set_weight(
                &g_runtime.calibration_session, request.payload[1], get_float_le(&request.payload[2]))) {
            result = SPM_PROTOCOL_RESULT_INVALID_ARGUMENT;
        }
        break;

    case SPM_PROTOCOL_CONTROL_SET_TEMPERATURE:
        if (request.payload_length < 10u ||
            !spm_calibration_session_set_temperature(
                &g_runtime.calibration_session,
                request.payload[1],
                get_float_le(&request.payload[2]),
                get_float_le(&request.payload[6]))) {
            result = SPM_PROTOCOL_RESULT_INVALID_ARGUMENT;
        }
        break;

    case SPM_PROTOCOL_CONTROL_SET_TEMPERATURE_REFERENCE:
        if (request.payload_length < 5u ||
            !spm_calibration_session_set_temperature_reference(
                &g_runtime.calibration_session, get_float_le(&request.payload[1]))) {
            result = SPM_PROTOCOL_RESULT_INVALID_ARGUMENT;
        }
        break;

    case SPM_PROTOCOL_CONTROL_START_ZERO:
        if (g_pending_zero_response) {
            result = SPM_PROTOCOL_RESULT_BUSY;
        } else if (request_zero_capture(true) != kCpsResultSuccess) {
            result = SPM_PROTOCOL_RESULT_PRECONDITION_FAILED;
        } else {
            g_pending_zero_response = true;
            g_pending_zero_response_sequence = request.sequence;
            return;  // Completion response follows the quality gate.
        }
        break;

    case SPM_PROTOCOL_CONTROL_SUBMIT_REFERENCE_RESULT: {
        if (request.payload_length < 15u) {
            result = SPM_PROTOCOL_RESULT_INVALID_ARGUMENT;
            break;
        }
        const spm_reference_validation_t reference = {
            get_u16_le(&request.payload[1]),
            get_float_le(&request.payload[3]),
            get_float_le(&request.payload[7]),
            get_float_le(&request.payload[11])};
        if (!spm_calibration_session_submit_reference(&g_runtime.calibration_session, &reference)) {
            result = SPM_PROTOCOL_RESULT_QUALITY_REJECTED;
            reason = 1u;
            append_calibration_audit(result, reason, request.sequence);
        }
        break;
    }

    case SPM_PROTOCOL_CONTROL_COMMIT_CANDIDATE: {
        spm_calibration_t committed = {};
        if (!spm_calibration_session_can_commit(&g_runtime.calibration_session)) {
            result = SPM_PROTOCOL_RESULT_QUALITY_REJECTED;
            reason = 2u;
            append_calibration_audit(result, reason, request.sequence);
            break;
        }
        append_calibration_audit(SPM_PROTOCOL_RESULT_OK, 0u, request.sequence);
        const spm_calibration_t previous = g_runtime.calibration;
        if (!spm_calibration_session_commit(&g_runtime.calibration_session, &committed)) {
            result = SPM_PROTOCOL_RESULT_PRECONDITION_FAILED;
        } else {
            g_runtime.calibration = committed;
            if (!save_calibration()) {
                g_runtime.calibration = previous;
                result = SPM_PROTOCOL_RESULT_STORAGE_FAILED;
            }
        }
        break;
    }

    case SPM_PROTOCOL_CONTROL_ROLLBACK_CANDIDATE:
        if (!g_runtime.calibration_session.active) {
            result = SPM_PROTOCOL_RESULT_PRECONDITION_FAILED;
        } else {
            append_calibration_audit(SPM_PROTOCOL_RESULT_QUALITY_REJECTED, 3u, request.sequence);
            spm_calibration_session_rollback(&g_runtime.calibration_session);
            (void)save_calibration();
        }
        break;

    case SPM_PROTOCOL_CONTROL_GET_AUDIT:
        break;

    default:
        result = SPM_PROTOCOL_RESULT_UNSUPPORTED;
        break;
    }

    send_spm_control_response(request.sequence, opcode, result, reason);
}

size_t build_spm_telemetry_payload(uint8_t *payload, size_t capacity)
{
    if (payload == nullptr || capacity < kSpmTelemetryPayloadLen) {
        return 0u;
    }

    const spm_calibration_t &calibration = measurement_calibration();
    const uint16_t flags = current_spm_telemetry_flags();

    put_u16_le(&payload[0], g_telemetry_sequence++);
    put_u16_le(&payload[2], flags);
    put_i16_le(&payload[4], clamp_i16(round_float_to_i32(g_runtime.state.power_w)));
    put_u16_le(&payload[6], clamp_u16(round_float_to_i32(g_runtime.state.cadence_rpm * 10.0f)));
    put_i16_le(&payload[8], clamp_i16(round_float_to_i32(g_runtime.state.torque_nm * 100.0f)));
    put_i16_le(&payload[10], clamp_i16(round_float_to_i32(g_runtime.state.temperature_c * 10.0f)));
    put_u16_le(&payload[12], clamp_u16(round_float_to_i32(g_runtime.state.battery_v * 1000.0f)));
    put_i32_le(&payload[14], g_runtime.state.raw_adc);
    payload[18] = calibration.channel_count;
    payload[19] = g_runtime.torque_result.used_channels;

    return kSpmTelemetryPayloadLen;
}

void publish_spm_telemetry()
{
    uint8_t payload[kSpmTelemetryPayloadLen] = {};
    const size_t length = build_spm_telemetry_payload(payload, sizeof(payload));
    if (length == 0u) {
        return;
    }

    g_spm_telemetry.write(payload, static_cast<uint16_t>(length));
    if (g_spm_telemetry.notifyEnabled()) {
        g_spm_telemetry.notify(payload, static_cast<uint16_t>(length));
    }

    g_battery_level.write8(battery_percent_from_voltage(g_runtime.state.battery_v));
}

void publish_spm_capabilities()
{
    uint8_t payload[12] = {};
    uint8_t frame[SPM_PROTOCOL_MAX_FRAME_SIZE] = {};
    uint32_t features = SPM_PROTOCOL_FEATURE_DIAGNOSTICS |
                        SPM_PROTOCOL_FEATURE_CANDIDATE_SESSION |
                        SPM_PROTOCOL_FEATURE_REFERENCE_GATE;
    if (is_board_adc_configured()) {
        features |= SPM_PROTOCOL_FEATURE_ADC_ONLINE;
    }
#if SPM_HAS_TEMPERATURE_SENSOR
    features |= SPM_PROTOCOL_FEATURE_TEMPERATURE;
#endif

    put_i32_le(&payload[0], static_cast<int32_t>(features));
    payload[4] = measurement_calibration().channel_count;
    payload[5] = SPM_STRAIN_ADC_MAX_CHANNELS;
    put_u16_le(&payload[6], SPM_STRAIN_ADC_SAMPLE_RATE_HZ);
    payload[8] = SPM_FIRMWARE_VERSION_MAJOR;
    payload[9] = SPM_FIRMWARE_VERSION_MINOR;
    payload[10] = SPM_FIRMWARE_VERSION_PATCH;
    payload[11] = static_cast<uint8_t>(SPM_PROTOCOL_VERSION);

    const size_t length = spm_protocol_build_frame(
        SPM_PROTOCOL_MESSAGE_CAPABILITIES,
        g_protocol_sequence++,
        millis(),
        payload,
        sizeof(payload),
        frame,
        sizeof(frame));
    if (length > 0u) {
        g_spm_capabilities.write(frame, static_cast<uint16_t>(length));
        if (g_spm_capabilities.notifyEnabled()) {
            (void)g_spm_capabilities.notify(frame, static_cast<uint16_t>(length));
        }
    }
}

void publish_spm_v2_diagnostics()
{
    uint8_t payload[30] = {};
    uint8_t frame[SPM_PROTOCOL_MAX_FRAME_SIZE] = {};
    const spm_calibration_t &calibration = measurement_calibration();

    put_u16_le(&payload[0], current_spm_telemetry_flags());
    put_i32_le(&payload[2], static_cast<int32_t>(calibration.calibration_counter));
    put_u16_le(&payload[6], SPM_STRAIN_ADC_SAMPLE_RATE_HZ);
    put_i16_le(&payload[8], clamp_i16(round_float_to_i32(g_runtime.state.temperature_c * 10.0f)));
    put_i16_le(&payload[10], clamp_i16(round_float_to_i32(g_runtime.state.power_w)));
    put_u16_le(&payload[12], clamp_u16(round_float_to_i32(g_runtime.state.cadence_rpm * 10.0f)));
    put_i16_le(&payload[14], clamp_i16(round_float_to_i32(g_runtime.state.torque_nm * 100.0f)));
    put_u16_le(&payload[16], clamp_u16(round_float_to_i32(g_runtime.state.battery_v * 1000.0f)));
    payload[18] = calibration.channel_count;
    payload[19] = g_runtime.torque_result.used_channels;
    payload[20] = g_zero_capture_active ? 1u : 0u;
    payload[21] = g_runtime.calibration_session.active ? 1u : 0u;
    put_i32_le(&payload[22], g_runtime.state.raw_adc);
    put_i32_le(&payload[26], round_float_to_i32(g_runtime.state.filtered_adc));

    size_t length = spm_protocol_build_frame(
        SPM_PROTOCOL_MESSAGE_STATUS,
        g_protocol_sequence++,
        millis(),
        payload,
        sizeof(payload),
        frame,
        sizeof(frame));
    if (length > 0u) {
        g_spm_diagnostics.write(frame, static_cast<uint16_t>(length));
        if (g_spm_diagnostics.notifyEnabled()) {
            (void)g_spm_diagnostics.notify(frame, static_cast<uint16_t>(length));
        }
    }

    if (calibration.channel_count == 0u) {
        return;
    }

    const uint8_t channel = g_diagnostic_channel_index++ % calibration.channel_count;
    uint8_t channel_payload[28] = {};
    channel_payload[0] = channel;
    channel_payload[1] = channel < g_runtime.torque_result.used_channels ? 1u : 0u;
    put_i32_le(&channel_payload[2], g_runtime.unfiltered_raw_counts[channel]);
    put_i32_le(&channel_payload[6], g_runtime.raw_counts[channel]);
    put_i32_le(&channel_payload[10], calibration.zero_offset[channel]);
    put_float_le(&channel_payload[14], calibration.torque_scale_nm_per_count[channel]);
    put_float_le(&channel_payload[18], calibration.channel_weight[channel]);
    put_i16_le(&channel_payload[22], clamp_i16(g_runtime.zero_quality[channel].span));
    put_u16_le(&channel_payload[24], clamp_u16(round_float_to_i32(
        g_runtime.zero_quality[channel].stddev * 10.0f)));
    put_i16_le(&channel_payload[26], clamp_i16(round_float_to_i32(
        g_runtime.torque_result.channel_torque_nm[channel] * 100.0f)));

    length = spm_protocol_build_frame(
        SPM_PROTOCOL_MESSAGE_CHANNEL,
        g_protocol_sequence++,
        millis(),
        channel_payload,
        sizeof(channel_payload),
        frame,
        sizeof(frame));
    if (length > 0u && g_spm_diagnostics.notifyEnabled()) {
        (void)g_spm_diagnostics.notify(frame, static_cast<uint16_t>(length));
    }
}

void setup_ble_cycling_power()
{
    Bluefruit.begin(1u, 0u);
    Bluefruit.setName(SPM_BLE_DEVICE_NAME);
    Bluefruit.setTxPower(4);

    g_cps_service.begin();

    g_cps_measurement.setProperties(CHR_PROPS_NOTIFY);
    /*
     * Bluefruit 用 characteristic 的读权限作为 CCCD 的写权限来源。这里必须保持 OPEN，
     * 否则码表无法订阅通知；由于 Characteristic 没有 READ 属性，客户端仍不能读取测量值。
     * Cycling Power Measurement 的字段会随 flags 变化，因而必须使用可变长度而不是固定 20 字节。
     */
    g_cps_measurement.setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
    g_cps_measurement.setMaxLen(SPM_BLE_CPS_MEASUREMENT_MAX_LEN);
    g_cps_measurement.begin();

    g_cps_feature.setProperties(CHR_PROPS_READ);
    g_cps_feature.setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
    g_cps_feature.setFixedLen(sizeof(uint32_t));
    g_cps_feature.begin();
    g_cps_feature.write32(kCpsFeatureCrankRevolutionData);

    g_cps_sensor_location.setProperties(CHR_PROPS_READ);
    g_cps_sensor_location.setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
    g_cps_sensor_location.setFixedLen(sizeof(uint8_t));
    g_cps_sensor_location.begin();
    g_cps_sensor_location.write8(SPM_SENSOR_LOCATION_CRANK);

    g_cps_control_point.setProperties(CHR_PROPS_WRITE | CHR_PROPS_INDICATE);
    /* 同理，Control Point 的 indication CCCD 需要开放权限，码表才能接收校准结果。 */
    g_cps_control_point.setPermission(SECMODE_OPEN, SECMODE_OPEN);
    g_cps_control_point.setMaxLen(3u);
    g_cps_control_point.begin();
    g_cps_control_point.setWriteCallback(cps_control_point_write_callback);

    g_battery_service.begin();
    g_battery_level.setProperties(CHR_PROPS_READ | CHR_PROPS_NOTIFY);
    g_battery_level.setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
    g_battery_level.setFixedLen(sizeof(uint8_t));
    g_battery_level.begin();
    g_battery_level.write8(battery_percent_from_voltage(g_runtime.state.battery_v));

    g_spm_service.begin();

    g_spm_telemetry.setProperties(CHR_PROPS_READ | CHR_PROPS_NOTIFY);
    g_spm_telemetry.setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
    g_spm_telemetry.setFixedLen(kSpmTelemetryPayloadLen);
    g_spm_telemetry.begin();

    g_spm_command.setProperties(CHR_PROPS_WRITE | CHR_PROPS_WRITE_WO_RESP);
    g_spm_command.setPermission(SECMODE_NO_ACCESS, SECMODE_OPEN);
    g_spm_command.setMaxLen(20u);
    g_spm_command.begin();
    g_spm_command.setWriteCallback(spm_command_write_callback);

    g_spm_capabilities.setProperties(CHR_PROPS_READ | CHR_PROPS_NOTIFY);
    g_spm_capabilities.setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
    g_spm_capabilities.setMaxLen(SPM_PROTOCOL_MAX_FRAME_SIZE);
    g_spm_capabilities.begin();

    g_spm_diagnostics.setProperties(CHR_PROPS_READ | CHR_PROPS_NOTIFY);
    g_spm_diagnostics.setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
    g_spm_diagnostics.setMaxLen(SPM_PROTOCOL_MAX_FRAME_SIZE);
    g_spm_diagnostics.begin();

    g_spm_control.setProperties(CHR_PROPS_WRITE | CHR_PROPS_INDICATE);
    g_spm_control.setPermission(SECMODE_OPEN, SECMODE_OPEN);
    g_spm_control.setMaxLen(SPM_PROTOCOL_MAX_FRAME_SIZE);
    g_spm_control.begin();
    g_spm_control.setWriteCallback(spm_control_write_callback);
    publish_spm_capabilities();

    Bluefruit.Advertising.addFlags(BLE_GAP_ADV_FLAGS_LE_ONLY_GENERAL_DISC_MODE);
    Bluefruit.Advertising.addTxPower();
    Bluefruit.Advertising.addService(g_cps_service);
    Bluefruit.Advertising.addService(g_spm_service);
    Bluefruit.ScanResponse.addName();
    Bluefruit.Advertising.restartOnDisconnect(true);
    Bluefruit.Advertising.setInterval(32u, 244u);
    Bluefruit.Advertising.setFastTimeout(30u);
    Bluefruit.Advertising.start(0u);
}

bool sample_and_update_power(uint32_t now_ms)
{
    bool frame_valid = true;
    const spm_calibration_t &calibration = measurement_calibration();

    for (uint8_t channel = 0; channel < calibration.channel_count; ++channel) {
        int32_t raw = 0;
        if (!read_strain_adc(channel, &raw)) {
            frame_valid = false;
            break;
        }
        g_runtime.unfiltered_raw_counts[channel] = raw;
        g_runtime.history[channel][g_runtime.history_index] = raw;
    }

    if (!frame_valid) {
        g_runtime.adc_available = false;
        g_runtime.state.temperature_c = read_temperature_c();
        g_runtime.state.battery_v = read_battery_voltage_v();
        g_runtime.state.is_calibrated = calibration.valid;
        g_runtime.state.is_moving = g_runtime.cadence.cadence_rpm > 0.0f;
        g_runtime.state.power_w = 0.0f;
        return false;
    }

    g_runtime.adc_available = true;
    if (g_runtime.history_count < kMedianHistoryLength) {
        ++g_runtime.history_count;
    }
    g_runtime.history_index = (g_runtime.history_index + 1u) % kMedianHistoryLength;

    for (uint8_t channel = 0; channel < calibration.channel_count; ++channel) {
        if (g_runtime.history_count == kMedianHistoryLength) {
            g_runtime.raw_counts[channel] = median_of_three(
                g_runtime.history[channel][0],
                g_runtime.history[channel][1],
                g_runtime.history[channel][2]);
        } else {
            g_runtime.raw_counts[channel] = g_runtime.history[channel][0];
        }
    }

    g_runtime.state.raw_adc = g_runtime.raw_counts[0];
    g_runtime.state.temperature_c = read_temperature_c();
    g_runtime.state.battery_v = read_battery_voltage_v();
    g_runtime.state.is_calibrated = calibration.valid;
    spm_cadence_update_timeout(&g_runtime.cadence, now_ms, SPM_STATIC_POWER_ZERO_TIMEOUT_MS);

    if (spm_torque_from_channels(
            g_runtime.raw_counts,
            calibration.channel_count,
            &calibration,
            g_runtime.state.temperature_c,
            &g_runtime.torque_result)) {
        g_runtime.state.filtered_adc = g_runtime.torque_result.fused_counts;
        g_runtime.state.torque_nm = spm_lowpass_filter_apply(
            &g_runtime.torque_filter, g_runtime.torque_result.torque_nm);
    } else {
        g_runtime.state.filtered_adc = 0.0f;
        g_runtime.state.torque_nm = 0.0f;
    }

    g_runtime.state.cadence_rpm = g_runtime.cadence.cadence_rpm;
    g_runtime.state.angular_velocity_rad_s = spm_angular_velocity_from_cadence(
        g_runtime.state.cadence_rpm);
    g_runtime.state.is_moving = g_runtime.state.cadence_rpm > 0.0f;
    g_runtime.state.torque_nm = spm_torque_clamp_static(
        g_runtime.state.torque_nm, g_runtime.state.is_moving ? 1 : 0);
    g_runtime.state.power_w = spm_power_from_torque_and_cadence(
        g_runtime.state.torque_nm, g_runtime.state.cadence_rpm);
    g_runtime.state.cumulative_crank_revolutions = g_runtime.cadence.cumulative_revolutions;
    g_runtime.state.last_crank_event_time_1_1024s = g_runtime.cadence.last_event_time_1_1024s;

    append_zero_sample();
    return true;
}

void notify_cycling_power()
{
    if (!g_runtime.adc_available || !measurement_calibration().valid ||
        !g_cps_measurement.notifyEnabled()) {
        return;
    }

    spm_ble_cps_measurement_payload_t payload = {};
    float power_w = g_runtime.state.power_w;
    if (power_w > 32767.0f) {
        power_w = 32767.0f;
    }

    if (spm_ble_cps_build_measurement_payload(
            static_cast<int16_t>(power_w),
            g_runtime.state.cumulative_crank_revolutions,
            g_runtime.state.last_crank_event_time_1_1024s,
            &payload)) {
        g_cps_measurement.notify(payload.bytes, payload.length);
    }
}

void emit_periodic_status(uint32_t now_ms)
{
    if ((now_ms - g_last_status_log_ms) < kStatusLogIntervalMs) {
        return;
    }

    g_last_status_log_ms = now_ms;
    Serial.print("[SPM] adc=");
    Serial.print(g_runtime.adc_available ? "online" : "offline");
    Serial.print(" calibrated=");
    Serial.print(measurement_calibration().valid ? "yes" : "no");
    if (g_runtime.calibration_session.active) {
        Serial.print(" candidate=yes");
    }
    Serial.print(" raw=");
    Serial.print(g_runtime.state.raw_adc);
    Serial.print(" torqueNm=");
    Serial.print(g_runtime.state.torque_nm, 3);
    Serial.print(" cadenceRpm=");
    Serial.print(g_runtime.state.cadence_rpm, 1);
    Serial.print(" powerW=");
    Serial.println(g_runtime.state.power_w, 1);
}

}  // namespace

void setup()
{
    Serial.begin(115200);
    pinMode(SPM_PIN_STATUS_LED, OUTPUT);
    digitalWrite(SPM_PIN_STATUS_LED, LOW);

    g_runtime.calibration = spm_calibration_default();
    spm_calibration_session_init(&g_runtime.calibration_session);
    spm_lowpass_filter_init(&g_runtime.torque_filter, SPM_TORQUE_FILTER_ALPHA);
    spm_cadence_init(&g_runtime.cadence);
    g_runtime.state.temperature_c = SPM_DEFAULT_TEMPERATURE_REF_C;

    g_runtime.calibration_storage_available = InternalFS.begin();
    if (g_runtime.calibration_storage_available && load_calibration()) {
        Serial.println("[SPM] Valid calibration loaded from redundant flash slots.");
    } else {
        Serial.println("[SPM] No valid calibration. BLE will not publish measurement until calibrated.");
    }

    if (SPM_PIN_CADENCE >= 0) {
        pinMode(SPM_PIN_CADENCE, INPUT_PULLUP);
        attachInterrupt(digitalPinToInterrupt(SPM_PIN_CADENCE), on_cadence_edge, RISING);
    }

    if (SPM_PIN_BATTERY_ADC >= 0) {
        analogReadResolution(12);
    }

    setup_ble_cycling_power();
    digitalWrite(SPM_PIN_STATUS_LED, HIGH);

    if (!is_board_adc_configured()) {
        Serial.println("[SPM] ADC board profile is not configured; safe idle mode is active.");
    }
}

void loop()
{
    const uint32_t now_ms = millis();
    process_pending_cadence_event();

    if ((now_ms - g_last_sample_ms) >= kSampleIntervalMs) {
        /* 使用当前时刻重新计时，不补跑过期采样，避免一次阻塞后造成 BLE 与采样堆积。 */
        g_last_sample_ms = now_ms;
        sample_and_update_power(now_ms);
    }

    if ((now_ms - g_last_notify_ms) >= kMeasurementNotifyIntervalMs) {
        g_last_notify_ms = now_ms;
        notify_cycling_power();
        publish_spm_telemetry();
        publish_spm_v2_diagnostics();
    }

    send_pending_control_response();
    emit_periodic_status(now_ms);
}
