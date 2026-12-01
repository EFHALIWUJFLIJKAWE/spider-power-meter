/*
 * Spider Power Meter 验证版主程序，当前发布标识见 app/app_config.h。
 *
 * 硬件基线：ProMicro nRF52840 + ADS1220 双全桥 + MPU6050 无磁铁踏频。
 * PlatformIO 主环境：spm_promicro_nrf52840_ads1220；不要向实物烧录 DK 环境。
 * 接线定义集中在 platformio.ini 和 include/spm_board_profile.h，不能仅按 D 号
 * 猜开发板的实际 GPIO；目前 MPU6050 SCL 用 D18/P1.15，而非默认 D3。
 *
 * 数据路径：IMU 有符号角速度 -> 踏频；两桥 ADC -> 零点/斜率/滤波 -> 扭矩；
 * 有效扭矩与角速度一起计算功率。未标定、采样失效等状态不得当作有效功率发布。
 * 私有诊断通过 READ 快照供客户端轮询，避免多路阻塞通知拖慢 25 Hz 采样。
 * 标准 CPS 与控制响应采用非阻塞发送；仍需做蓝牙拥塞实测，编译不代表实测通过。
 *
 * 升级注意：0.3.1 修正第二桥 MUX。旧版本标定被算法版本校验拒绝，必须重新
 * 做零点、每桥斜率及参考验证；只重新清零不能替代完整标定。
 */
#include <Arduino.h>
#include <InternalFileSystem.h>
#include <SPI.h>
#include <Wire.h>
#include <bluefruit.h>
#include <limits.h>
#include <math.h>
#include <string.h>

extern "C" {
#include "app_config.h"
#include "ads1220.h"
#include "battery_monitor.h"
#include "ble_cps.h"
#include "calibration.h"
#include "calibration_session.h"
#include "cadence_calc.h"
#include "filters.h"
#include "imu_cadence.h"
#include "imu_temperature.h"
#include "power_calc.h"
#include "power_meter_state.h"
#include "runtime_safety.h"
#include "signal_pipeline.h"
#include "settings_storage.h"
#include "spm_protocol.h"
#include "torque_calc.h"
#include "zero_capture.h"
}

#include "spm_board_profile.h"
#if SPM_WATCHDOG_ENABLED
#include "nrf_wdt.h"
#endif

namespace {

constexpr uint32_t kSampleIntervalUs = 1000000u / SPM_STRAIN_ADC_SAMPLE_RATE_HZ;
constexpr uint32_t kMeasurementNotifyIntervalMs = SPM_MEASUREMENT_NOTIFY_INTERVAL_MS;
constexpr uint32_t kStatusLogIntervalMs = 5000u;
constexpr uint8_t kMedianHistoryLength = 3u;
constexpr uint32_t kCalibrationRecordMagic = 0x53434C31u;  // "SCL1"
/* 外层文件布局仍为 v2；内层标定语义为 v3，由 spm_calibration_is_sane 校验。
 * 两个版本含义不同，不应为了让旧文件通过而把内层标定版本改回去。 */
constexpr uint16_t kCalibrationRecordVersion = 2u;
constexpr size_t kSpmTelemetryPayloadLen = 20u;
constexpr size_t kCalibrationAuditDepth = 4u;
constexpr uint8_t kCpsResponseQueueDepth = 4u;
constexpr uint8_t kSpmResponseQueueDepth = 4u;
constexpr uint8_t kControlKindCps = 1u;
constexpr uint8_t kControlKindPrivate = 2u;
constexpr uint8_t kControlKindLegacy = 3u;
constexpr uint32_t kControlConfirmationTimeoutMs = 4000u;

/* Cycling Power Control Point 的标准操作码与响应码。 */
constexpr uint8_t kCpsOpcodeStartOffsetCompensation = 0x0Cu;
constexpr uint8_t kCpsResultSuccess = 0x01u;
constexpr uint8_t kCpsResultOpNotSupported = 0x02u;
constexpr uint8_t kCpsResultOperationFailed = 0x04u;

/* Cycling Power Feature bit 3：支持曲柄累计转数与事件时间字段。 */
constexpr uint32_t kCpsFeatures = SPM_BLE_CPS_FEATURE_CRANK_REVOLUTION_DATA |
    SPM_BLE_CPS_FEATURE_OFFSET_COMPENSATION | SPM_BLE_CPS_FEATURE_TORQUE_CONTEXT |
    SPM_BLE_CPS_FEATURE_NOT_DISTRIBUTED;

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
constexpr char kSpmCadenceDiagnosticsUuid[] = "8f4d0007-0f2a-4a90-8d4a-8c7a6b4d1000";
constexpr char kSpmChannelDiagnosticsUuid[][37] = {
    "8f4d0008-0f2a-4a90-8d4a-8c7a6b4d1000",
    "8f4d0009-0f2a-4a90-8d4a-8c7a6b4d1000",
    "8f4d000a-0f2a-4a90-8d4a-8c7a6b4d1000",
    "8f4d000b-0f2a-4a90-8d4a-8c7a6b4d1000"
};
constexpr char kSpmRuntimeDiagnosticsUuid[] = "8f4d000c-0f2a-4a90-8d4a-8c7a6b4d1000";
static_assert(SPM_STRAIN_ADC_MAX_CHANNELS <= 4, "Channel diagnostic UUID table supports at most four bridges");
static_assert(SPM_STRAIN_ADC_ACTIVE_CHANNELS > 0 && SPM_STRAIN_ADC_ACTIVE_CHANNELS <= SPM_STRAIN_ADC_MAX_CHANNELS,
    "Active bridge count exceeds diagnostic storage");

constexpr uint16_t kSpmTelemetryFlagCandidateActive = (1u << 8);
constexpr uint16_t kSpmTelemetryFlagTemperatureOnline = (1u << 9);
constexpr uint16_t kSpmTelemetryFlagMeasurementInvalid = (1u << 10);
constexpr uint16_t kSpmTelemetryFlagVibrationSuppressed = (1u << 11);
constexpr uint16_t kSpmTelemetryFlagShockRejected = (1u << 12);
constexpr uint16_t kSpmTelemetryFlagTemperatureDegraded = (1u << 13);
constexpr uint16_t kSpmTelemetryFlagCadenceLowConfidence = (1u << 14);
constexpr uint16_t kSpmTelemetryFlagSamplingOverrun = (1u << 15);

/* V2 状态帧尾部的 IMU 诊断位。该扩展只追加字段，不改变前 30 字节布局。 */
/* V2 状态追加 6 字节，仍在 64 字节协议上限内；旧 48 字节接收器可忽略尾部。 */
constexpr size_t kSpmDiagnosticsPayloadLen = 54u;
constexpr uint8_t kSpmImuStatusAvailable = (1u << 0);
constexpr uint8_t kSpmImuStatusCalibrated = (1u << 1);
constexpr uint8_t kSpmImuStatusMoving = (1u << 2);
constexpr uint8_t kSpmImuStatusShock = (1u << 3);
constexpr uint8_t kSpmImuStatusLowConfidence = (1u << 4);
constexpr uint8_t kSpmImuStatusSampleFresh = (1u << 5);
constexpr uint8_t kSpmImuStatusRotationAxisLearned = (1u << 6);
constexpr uint8_t kSpmImuStatusAccelFusionActive = (1u << 7);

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

struct CpsResponseEntry {
    uint8_t request_opcode;
    uint8_t result;
};

struct SpmResponseEntry {
    uint8_t frame[SPM_PROTOCOL_MAX_FRAME_SIZE];
    uint16_t length;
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
    spm_cadence_tracker_t cadence;
    spm_imu_cadence_t imu_cadence;
    spm_cadence_estimate_t cadence_estimate;
    spm_imu_rotation_axis_t imu_rotation_axis;
    spm_signal_pipeline_t signal_pipeline;
    spm_signal_pipeline_output_t signal_output;
    spm_temperature_filter_t temperature_filter;
    spm_torque_result_t torque_result;
    int32_t unfiltered_raw_counts[SPM_STRAIN_ADC_MAX_CHANNELS];
    int32_t raw_counts[SPM_STRAIN_ADC_MAX_CHANNELS];
    int32_t history[SPM_STRAIN_ADC_MAX_CHANNELS][kMedianHistoryLength];
#if SPM_HAS_MPU6050
    float history_omega_rad_s[kMedianHistoryLength];
    spm_imu_omega_match_t history_omega_match[kMedianHistoryLength];
#endif
    uint8_t history_count;
    uint8_t history_index;
    bool adc_available;
    bool measurement_valid;
    uint16_t consecutive_adc_failures;
    uint32_t total_adc_failures;
    bool calibration_storage_available;
    uint32_t calibration_sequence;
    spm_zero_quality_t zero_quality[SPM_STRAIN_ADC_MAX_CHANNELS];
    CalibrationAuditEntry audits[kCalibrationAuditDepth];
    uint8_t audit_count;
};

Runtime g_runtime = {};

/* ISR 只记录事件。浮点计算、闪存写入和 BLE 回复都留在主循环处理，防止中断阻塞。 */

bool g_zero_capture_active = false;
bool g_zero_capture_for_candidate = false;
size_t g_zero_capture_count = 0u;
uint32_t g_zero_capture_started_ms = 0u;
uint32_t g_zero_capture_generation = 0u;
spm_zero_capture_guard_t g_zero_capture_guard = {};
int32_t g_zero_samples[SPM_ZERO_CALIBRATION_SAMPLES * SPM_STRAIN_ADC_MAX_CHANNELS] = {};

CpsResponseEntry g_cps_response_queue[kCpsResponseQueueDepth] = {};
uint8_t g_cps_response_head = 0u;
uint8_t g_cps_response_tail = 0u;
uint8_t g_cps_response_count = 0u;

SpmResponseEntry g_spm_response_queue[kSpmResponseQueueDepth] = {};
uint8_t g_spm_response_head = 0u;
uint8_t g_spm_response_tail = 0u;
uint8_t g_spm_response_count = 0u;

uint32_t g_last_sample_ms = 0u;
uint32_t g_last_sample_us = 0u;
uint32_t g_last_notify_ms = 0u;
uint32_t g_last_status_log_ms = 0u;
uint32_t g_last_battery_sample_ms = 0u;
bool g_battery_sampled = false;
bool g_battery_service_ready = false;
spm_battery_voltage_filter_t g_battery_voltage_filter = {};
constexpr spm_battery_soc_point_t kBatterySocCurve[] = SPM_BATTERY_SOC_CURVE;
uint16_t g_telemetry_sequence = 0u;
uint16_t g_protocol_sequence = 0u;
uint8_t g_cadence_diagnostic_sequence = 0u;
uint16_t g_pending_zero_response_sequence = 0u;
bool g_pending_zero_response = false;
uint8_t g_diagnostic_channel_index = 0u;
#if SPM_HAS_MPU6050
bool g_mpu6050_available = false;
uint8_t g_imu_identity = 0u;
uint32_t g_last_mpu6050_recovery_ms = 0u;
float g_latest_gyro_dps[3] = {};
float g_latest_gyro_magnitude_dps = 0.0f;
uint8_t g_active_mpu6050_axis = SPM_MPU6050_GYRO_AXIS;
bool g_imu_task_enabled = false;
uint32_t g_last_imu_task_us = 0u;
uint32_t g_missed_imu_slots = 0u;
uint32_t g_imu_rate_window_ms = 0u;
uint32_t g_imu_rate_window_samples = 0u;
uint16_t g_imu_observed_rate_tenths_hz = 0u;
spm_imu_omega_history_t g_imu_omega_history = {};
uint32_t g_power_alignment_misses = 0u;
uint32_t g_power_alignment_holds = 0u;
uint32_t g_max_bridge_skew_us = 0u;
#endif
void service_imu_task();
float g_latest_imu_temperature_c = NAN;
bool g_latest_imu_temperature_valid = false;
uint32_t g_latest_imu_temperature_ms = 0u;
bool g_bridge_settled = false;
uint32_t g_missed_sample_slots = 0u;
spm_schedule_stats_t g_sample_schedule = {};
uint32_t g_max_acquisition_us = 0u;
uint32_t g_max_telemetry_publish_us = 0u;
uint32_t g_max_v2_publish_us = 0u;
uint32_t g_max_cadence_publish_us = 0u;
bool g_sampling_overrun = false;
uint32_t g_max_imu_service_gap_us = 0u;
#if SPM_HAS_MPU6050
uint32_t g_last_imu_service_us = 0u;
uint32_t g_last_imu_attempt_ms = 0u;
#endif
uint32_t g_max_loop_us = 0u;
uint32_t g_max_control_service_us = 0u;
uint32_t g_response_queue_overflows = 0u;
uint32_t g_indication_timeouts = 0u;
uint32_t g_cps_notify_dropped = 0u;
uint32_t g_reset_reason = 0u;
bool g_watchdog_started = false;
bool g_watchdog_conflict = false;

spm_control_mailbox_t g_control_mailbox = {};
uint16_t g_control_connection = BLE_CONN_HANDLE_INVALID;
uint32_t g_main_control_generation = 0u;
bool g_indication_pending = false;
bool g_indication_confirmed = false;
uint16_t g_indication_value_handle = BLE_GATT_HANDLE_INVALID;
uint32_t g_indication_started_ms = 0u;
uint32_t g_last_indication_attempt_ms = 0u;
uint8_t g_indication_kind = 0u;

#if SPM_ADC_BACKEND == SPM_ADC_BACKEND_ADS1220
spm_ads1220_t g_ads1220 = {};
bool g_ads1220_ready = false;
uint32_t g_last_adc_recovery_ms = 0u;
#endif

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
BLECharacteristic g_spm_cadence_diagnostics{BLEUuid(kSpmCadenceDiagnosticsUuid)};
BLECharacteristic g_spm_channel_diagnostics[SPM_STRAIN_ADC_MAX_CHANNELS];
BLECharacteristic g_spm_runtime_diagnostics{BLEUuid(kSpmRuntimeDiagnosticsUuid)};

void resolve_pending_candidate_zero_response(spm_protocol_result_t result, uint8_t reason);
void publish_spm_capabilities();

bool control_session_current()
{
    taskENTER_CRITICAL();
    const bool current = g_control_connection != BLE_CONN_HANDLE_INVALID &&
        g_main_control_generation == g_control_mailbox.generation;
    taskEXIT_CRITICAL();
    return current;
}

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

/* 采样中断只丢弃连续测量历史，已学习的 RAM 零偏交给管线保留。
 * 必须连同前级中值窗口一起清理，避免恢复首帧仍携带中断前的桥路值。 */
void invalidate_measurement_history(bool calibration_changed = false)
{
    g_runtime.history_count = 0u;
    g_runtime.history_index = 0u;
    memset(g_runtime.history, 0, sizeof(g_runtime.history));
    memset(g_runtime.raw_counts, 0, sizeof(g_runtime.raw_counts));
    memset(g_runtime.unfiltered_raw_counts, 0, sizeof(g_runtime.unfiltered_raw_counts));
    g_runtime.torque_result = {};
    g_runtime.signal_output = {};
    g_runtime.measurement_valid = false;
    g_runtime.state.raw_adc = 0;
    g_runtime.state.filtered_adc = 0.0f;
    g_runtime.state.torque_nm = 0.0f;
    g_runtime.state.power_w = 0.0f;
    if (calibration_changed) {
        // 标定基准变化后，旧扭矩和附着于旧零点的 RAM 补偿都不能沿用。
        spm_signal_pipeline_reset(&g_runtime.signal_pipeline);
    } else {
        spm_signal_pipeline_invalidate(&g_runtime.signal_pipeline);
    }
}

#if SPM_ADC_BACKEND == SPM_ADC_BACKEND_ADS1220
void reset_measurement_pipeline()
{
    invalidate_measurement_history();
    spm_temperature_filter_init(
        &g_runtime.temperature_filter, g_runtime.calibration.temperature_ref_c);
    g_latest_imu_temperature_valid = false;
    g_bridge_settled = false;
}
#endif

int32_t round_float_to_i32(float value)
{
    if (!isfinite(value)) {
        return 0;
    }
    if (value >= static_cast<float>(INT32_MAX)) {
        return INT32_MAX;
    }
    if (value <= static_cast<float>(INT32_MIN)) {
        return INT32_MIN;
    }
    return value >= 0.0f ? static_cast<int32_t>(value + 0.5f)
                         : static_cast<int32_t>(value - 0.5f);
}

/* Flash sequence 允许 32 位回绕；有符号差值可在半个回绕周期内正确判断新旧。 */
bool sequence_is_newer_or_equal(uint32_t candidate, uint32_t current)
{
    return static_cast<int32_t>(candidate - current) >= 0;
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
    const int percent = spm_battery_percent(kBatterySocCurve,
        sizeof(kBatterySocCurve) / sizeof(kBatterySocCurve[0]), voltage_v);
    return static_cast<uint8_t>(percent >= 0 ? percent : 0);
}

bool is_board_adc_configured()
{
    return SPM_ADC_BACKEND != SPM_ADC_BACKEND_NONE &&
           SPM_PIN_ADC_SCK >= 0 &&
           SPM_PIN_ADC_MOSI >= 0 &&
           SPM_PIN_ADC_MISO >= 0 &&
           SPM_PIN_ADC_CS >= 0 &&
           SPM_PIN_ADC_DRDY >= 0 &&
           SPM_PIN_BRIDGE_EN >= 0;
}

void set_bridge_excitation(bool enabled)
{
    if (SPM_PIN_BRIDGE_EN < 0) {
        return;
    }

    const bool power_enabled = SPM_SENSOR_POWER_ALWAYS_ON ? true : enabled;
    const int inactive_level = SPM_BRIDGE_EN_ACTIVE_LEVEL == LOW ? HIGH : LOW;
    digitalWrite(SPM_PIN_BRIDGE_EN, power_enabled ? SPM_BRIDGE_EN_ACTIVE_LEVEL : inactive_level);
}

#if SPM_ADC_BACKEND == SPM_ADC_BACKEND_ADS1220
bool ads1220_transfer(void *context, const uint8_t *tx, uint8_t *rx, size_t length)
{
    (void)context;
    if (tx == nullptr || rx == nullptr || length == 0u) {
        return false;
    }

    SPI.beginTransaction(SPISettings(1000000u, MSBFIRST, SPI_MODE1));
    digitalWrite(SPM_PIN_ADC_CS, LOW);
    for (size_t index = 0; index < length; ++index) {
        rx[index] = SPI.transfer(tx[index]);
    }
    digitalWrite(SPM_PIN_ADC_CS, HIGH);
    SPI.endTransaction();
    return true;
}

bool ads1220_drdy_low(void *context)
{
    (void)context;
    return digitalRead(SPM_PIN_ADC_DRDY) == LOW;
}

void ads1220_delay_us(void *context, uint32_t delay_us)
{
    (void)context;
    /* ADS 驱动只在 CS 已释放、SPI 事务结束后等待 DRDY。利用这一段
     * 服务独立 I2C 采样，不递归读 ADC；驱动用真实 micros 计入超时预算。 */
    service_imu_task();
    delayMicroseconds(delay_us);
}

/* 建立总线后执行芯片复位、寄存器写入及读回校验。
 * 返回 true 只证明初始化步骤通过，不证明桥路接线、参考电压或精度合格。 */
bool configure_ads1220()
{
    if (!is_board_adc_configured()) {
        return false;
    }

    pinMode(SPM_PIN_ADC_CS, OUTPUT);
    digitalWrite(SPM_PIN_ADC_CS, HIGH);
    pinMode(SPM_PIN_ADC_DRDY, INPUT);
    pinMode(SPM_PIN_BRIDGE_EN, OUTPUT);
    set_bridge_excitation(false);
    /* Adafruit SPI 参数顺序为 MISO、SCK、MOSI，与接线表常用顺序不同。 */
    SPI.setPins(SPM_PIN_ADC_MISO, SPM_PIN_ADC_SCK, SPM_PIN_ADC_MOSI);
    SPI.begin();

    const spm_ads1220_transport_t transport = {
        nullptr,
        ads1220_transfer,
        ads1220_drdy_low,
        ads1220_delay_us,
        /* 真实微秒时钟把任务抢占时间也计入 DRDY 等待预算。 */
        [](void *) -> uint32_t { return micros(); },
    };
    const spm_ads1220_config_t config = {
        static_cast<spm_ads1220_gain_t>(SPM_ADS1220_GAIN),
        static_cast<spm_ads1220_data_rate_t>(SPM_ADS1220_DATA_RATE_CODE),
        true,
        SPM_ADC_DRDY_TIMEOUT_US,
    };
    g_ads1220_ready = spm_ads1220_init(&g_ads1220, &transport, &config) == SPM_ADS1220_OK;
    return g_ads1220_ready;
}
#endif

bool is_adc_driver_ready()
{
#if SPM_ADC_BACKEND == SPM_ADC_BACKEND_ADS1220
    return g_ads1220_ready;
#else
    return false;
#endif
}

void try_recover_adc(uint32_t now_ms)
{
#if SPM_ADC_BACKEND == SPM_ADC_BACKEND_ADS1220
#if SPM_HAS_MPU6050
    /* ADS1220 恢复包含等待 DRDY 的阻塞过程。骑行中禁止执行，避免拖断踏频采样。 */
    if (g_runtime.cadence_estimate.moving || g_runtime.state.is_moving ||
        g_latest_gyro_magnitude_dps >= SPM_IMU_GYRO_MOVING_MIN_DPS) {
        return;
    }
#endif
    if (!is_board_adc_configured() ||
        g_runtime.consecutive_adc_failures < SPM_ADC_RECOVERY_FAILURE_THRESHOLD ||
        (now_ms - g_last_adc_recovery_ms) < SPM_ADC_RECOVERY_INTERVAL_MS) {
        return;
    }

    g_last_adc_recovery_ms = now_ms;
    g_ads1220_ready = false;
    set_bridge_excitation(false);
    if (configure_ads1220()) {
        g_runtime.consecutive_adc_failures = 0u;
        reset_measurement_pipeline();
        Serial.println("[SPM] ADS1220 recovered after consecutive read failures.");
    } else {
        Serial.println("[SPM] ADS1220 recovery attempt failed.");
    }
#if SPM_HAS_MPU6050
    /* IMU 仍由独立调度器服务，禁止额外补读造成同毫秒重复样本。
     * 只重排桥路周期，不改变 IMU 相位或掩盖真实漏调度计数。 */
    const uint32_t resumed_ms = millis();
    service_imu_task();
    g_last_sample_ms = resumed_ms;
    g_last_sample_us = micros();
#endif
    publish_spm_capabilities();
#else
    (void)now_ms;
#endif
}

/*
 * ADC 是硬件相关层，不能把未知型号的 SPI 命令硬猜成可量产的读取逻辑。
 * 当前 Rev A 已为 ADS1220 双全桥实现寄存器驱动，但仍必须满足：
 * - DRDY 超时会返回 false；
 * - 24 位有符号数正确符号扩展；
 * - 配置寄存器读回校验失败时禁止功率输出。
 */
bool read_strain_adc(uint8_t channel, int32_t *raw_counts, spm_ads1220_timing_t *timing)
{
    if (raw_counts == nullptr || !is_board_adc_configured()) {
        return false;
    }

#if SPM_ADC_BACKEND == SPM_ADC_BACKEND_ADS1220
    return g_ads1220_ready &&
           spm_ads1220_read_channel_timed(&g_ads1220, channel, raw_counts, timing) == SPM_ADS1220_OK;
#else
    (void)channel;
    (void)timing;
    return false;
#endif
}

float read_battery_voltage_v()
{
    if (SPM_PIN_BATTERY_ADC < 0) {
        return 0.0f;
    }

    /* nRF52 Arduino 的 ADC 值与参考电压/增益有关，量产板应以实测两点标定替换此换算。 */
    const uint16_t raw = analogRead(SPM_PIN_BATTERY_ADC);
    const float input_voltage_v = (SPM_BATTERY_ADC_FULL_SCALE_V * (float)raw) /
                                  SPM_BATTERY_ADC_MAX_COUNTS;
    return input_voltage_v * SPM_BATTERY_DIVIDER_RATIO;
}

void update_battery_voltage(uint32_t now_ms, bool force)
{
    if (SPM_PIN_BATTERY_ADC < 0) {
        g_runtime.state.battery_v = 0.0f;
        return;
    }

    if (!force && g_battery_sampled &&
        (now_ms - g_last_battery_sample_ms) < SPM_BATTERY_SAMPLE_INTERVAL_MS) {
        return;
    }

    const float voltage_v = spm_battery_voltage_update(&g_battery_voltage_filter,
        read_battery_voltage_v(), SPM_BATTERY_ADC_CAL_GAIN, SPM_BATTERY_ADC_CAL_OFFSET_V, SPM_BATTERY_VOLTAGE_FILTER_ALPHA);
    g_runtime.state.battery_v = isfinite(voltage_v) ? voltage_v : 0.0f;
    g_last_battery_sample_ms = now_ms;
    g_battery_sampled = true;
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

    const CalibrationRecord &newest = (!b_valid || (a_valid && sequence_is_newer_or_equal(
                                                           slot_a.sequence, slot_b.sequence)))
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

    /* LittleFS 的 FILE_O_WRITE 从文件尾追加；覆盖旧槽前必须先删除，
     * 否则轮换到同一槽时会形成两个记录拼接的坏文件。 */
    if (InternalFS.exists(path) && !InternalFS.remove(path)) {
        return false;
    }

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

    CalibrationRecord verified = {};
    if (!read_calibration_record(path, &verified) || verified.sequence != record.sequence) {
        return false;
    }

    g_runtime.calibration_sequence = record.sequence;
    return true;
}

void queue_control_response(uint8_t request_opcode, uint8_t result)
{
    if (!control_session_current()) return;
    if (g_cps_response_count >= kCpsResponseQueueDepth) {
        /* 正常入口只允许一笔未确认事务；越界说明内部不变量失效，禁止静默覆盖。 */
        spm_saturating_increment(&g_response_queue_overflows);
        Bluefruit.disconnect(g_control_connection);
        return;
    }

    g_cps_response_queue[g_cps_response_tail] = {request_opcode, result};
    g_cps_response_tail = (g_cps_response_tail + 1u) % kCpsResponseQueueDepth;
    ++g_cps_response_count;
}

bool calibration_uses_temperature(const spm_calibration_t &calibration)
{
    for (uint8_t channel = 0u; channel < calibration.channel_count; ++channel) {
        if (calibration.zero_temp_coeff_count_per_c[channel] != 0.0f ||
            calibration.gain_temp_coeff_per_c[channel] != 0.0f) return true;
    }
    return false;
}

bool imu_temperature_sample_fresh(uint32_t now_ms)
{
    return g_latest_imu_temperature_valid &&
           (now_ms - g_latest_imu_temperature_ms) <= SPM_IMU_MAX_SAMPLE_GAP_MS;
}

bool zero_temperature_available(uint32_t now_ms)
{
    return imu_temperature_sample_fresh(now_ms) && g_runtime.temperature_filter.initialized &&
           !g_runtime.temperature_filter.stale &&
           (now_ms - g_runtime.temperature_filter.last_valid_ms) <= SPM_IMU_MAX_SAMPLE_GAP_MS &&
           isfinite(g_runtime.state.temperature_c);
}

bool measurement_temperature_ready(const spm_calibration_t &calibration, uint32_t now_ms)
{
    return !calibration_uses_temperature(calibration) || zero_temperature_available(now_ms);
}

bool measurement_motion_ready(uint32_t now_ms)
{
#if SPM_HAS_MPU6050
    /* 掉线、陀螺仪零偏未就绪、采样超龄都会使运动证据失效。
     * 这时清零只是撤销旧值，不代表确认停踩；即使 ADC 自身正常，也不能发有效 0 W。 */
    return g_mpu6050_available && g_runtime.imu_cadence.calibrated &&
        g_runtime.imu_rotation_axis.bias_calibrated &&
        now_ms - g_runtime.imu_cadence.last_sample_ms <= SPM_IMU_MAX_SAMPLE_GAP_MS;
#else
    (void)now_ms;
    return true;
#endif
}

bool measurement_output_valid(uint32_t now_ms)
{
    /* 采样和发布不同步：一帧采到时有效，排到发包时可能已经过期。
     * 送出功率前重查运动证据及所需温度；无效时仍可看私有诊断中的 ADC 数据。 */
    return g_runtime.adc_available && g_runtime.measurement_valid &&
           measurement_motion_ready(now_ms) &&
           measurement_temperature_ready(measurement_calibration(), now_ms);
}

bool stationary_motion_verified(uint32_t now_ms)
{
#if SPM_HAS_MPU6050
    float corrected_norm_squared = 0.0f;
    for (uint8_t axis = 0u; axis < 3u; ++axis) {
        const float corrected = g_latest_gyro_dps[axis] - g_runtime.imu_rotation_axis.bias_dps[axis];
        corrected_norm_squared += corrected * corrected;
    }
    /* 静止时 cadence low_confidence 本来就为 true；改用新鲜 IMU、预热完成、
     * 三轴角速度和振动证据判断，不能把 I2C 故障清出的零值当作静止。 */
    return g_mpu6050_available && g_runtime.imu_cadence.calibrated &&
           g_runtime.imu_rotation_axis.bias_calibrated &&
           g_runtime.imu_cadence.bias_sample_count > 0u &&
           (now_ms - g_runtime.imu_cadence.last_sample_ms) <= SPM_IMU_MAX_SAMPLE_GAP_MS &&
           isfinite(corrected_norm_squared) &&
           corrected_norm_squared <= SPM_IMU_STATIONARY_MAX_DPS * SPM_IMU_STATIONARY_MAX_DPS &&
           !g_runtime.cadence_estimate.moving && !g_runtime.state.is_moving &&
           !g_runtime.cadence_estimate.shock_detected &&
           isfinite(g_runtime.cadence_estimate.vibration_g) &&
           g_runtime.cadence_estimate.vibration_g < SPM_IMU_VIBRATION_THRESHOLD_G &&
           isfinite(g_runtime.state.cadence_rpm) && g_runtime.state.cadence_rpm <= 0.5f;
#else
    (void)now_ms;
    return false;  // 无运动传感器的安全/编译环境不能自行证明静止。
#endif
}

void start_zero_capture(bool for_candidate)
{
    g_zero_capture_generation = g_main_control_generation;
    g_zero_capture_count = 0u;
    g_zero_capture_started_ms = millis();
    spm_zero_capture_begin(&g_zero_capture_guard, g_zero_capture_started_ms);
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
        (!for_candidate && !calibration.valid) ||
        (!for_candidate && g_runtime.calibration_session.active) ||
        g_zero_capture_active || !stationary_motion_verified(millis()) ||
        (calibration_uses_temperature(calibration) && !zero_temperature_available(millis()))) {
        return kCpsResultOperationFailed;
    }

    start_zero_capture(for_candidate);
    return kCpsResultSuccess;
}

void finish_zero_capture()
{
    if (!control_session_current() || g_zero_capture_generation != g_main_control_generation) {
        /* 断线可能发生在本帧采集途中，不能等下一次 loop 才阻止旧零点落盘。 */
        g_zero_capture_active = false;
        g_zero_capture_for_candidate = false;
        g_zero_capture_count = 0u;
        return;
    }
    const bool for_candidate = g_zero_capture_for_candidate;
    const spm_calibration_t previous_calibration = g_runtime.calibration;
    spm_calibration_t candidate = for_candidate
                                      ? g_runtime.calibration_session.draft
                                      : g_runtime.calibration;
    const spm_calibration_status_t result = spm_calibration_update_zero_multi_at_temperature(
        &candidate,
        g_zero_samples,
        g_zero_capture_count,
        candidate.channel_count,
        spm_zero_capture_mean_temperature(&g_zero_capture_guard),
        g_runtime.zero_quality);

    g_zero_capture_active = false;
    g_zero_capture_for_candidate = false;
    g_zero_capture_started_ms = 0u;

    if (result == SPM_CALIBRATION_OK && for_candidate) {
        g_runtime.calibration_session.draft = candidate;
        spm_calibration_session_mark_zero_quality(&g_runtime.calibration_session, true);
        invalidate_measurement_history(true);
        resolve_pending_candidate_zero_response(SPM_PROTOCOL_RESULT_OK, 0u);
        Serial.println("[SPM] Candidate zero calibration accepted; awaiting SRM reference validation.");
        return;
    }

    if (result == SPM_CALIBRATION_OK) {
        g_runtime.calibration = candidate;
    }

    if (result == SPM_CALIBRATION_OK && save_calibration()) {
        invalidate_measurement_history(true);
        Serial.println("[SPM] Zero calibration saved.");
        queue_control_response(kCpsOpcodeStartOffsetCompensation, kCpsResultSuccess);
        return;
    }

    /* 只要质量判定或双槽写入失败，就恢复上一次可用参数，不能留下半完成标定。 */
    g_runtime.calibration = previous_calibration;
    if (for_candidate) {
        spm_calibration_session_mark_zero_quality(&g_runtime.calibration_session, false);
        append_calibration_audit(SPM_PROTOCOL_RESULT_QUALITY_REJECTED,
                                 static_cast<uint8_t>(result),
                                 g_runtime.calibration_session.transaction_id);
        resolve_pending_candidate_zero_response(
            SPM_PROTOCOL_RESULT_QUALITY_REJECTED,
            static_cast<uint8_t>(result));
    } else {
        queue_control_response(kCpsOpcodeStartOffsetCompensation, kCpsResultOperationFailed);
    }

    Serial.print("[SPM] Zero calibration rejected, status=");
    Serial.println(static_cast<int>(result));
}

void abort_zero_capture(uint8_t reason)
{
    if (!g_zero_capture_active) return;

    const bool for_candidate = g_zero_capture_for_candidate;
    g_zero_capture_active = false;
    g_zero_capture_for_candidate = false;
    g_zero_capture_count = 0u;
    g_zero_capture_started_ms = 0u;
    spm_zero_capture_begin(&g_zero_capture_guard, 0u);

    if (for_candidate) {
        spm_calibration_session_mark_zero_quality(&g_runtime.calibration_session, false);
        append_calibration_audit(
            SPM_PROTOCOL_RESULT_PRECONDITION_FAILED,
            reason,
            g_runtime.calibration_session.transaction_id);
        resolve_pending_candidate_zero_response(
            SPM_PROTOCOL_RESULT_PRECONDITION_FAILED,
            reason);
    } else {
        queue_control_response(kCpsOpcodeStartOffsetCompensation, kCpsResultOperationFailed);
    }
    Serial.print("[SPM] Zero calibration aborted; reason=");
    Serial.println(reason);
}

void check_zero_capture_timeout(uint32_t now_ms)
{
    if (g_zero_capture_active &&
        (now_ms - g_zero_capture_started_ms) > SPM_ZERO_CAPTURE_TIMEOUT_MS) {
        abort_zero_capture(0xFEu);
    }
}

void append_zero_sample()
{
    if (!g_zero_capture_active || g_zero_capture_count >= SPM_ZERO_CALIBRATION_SAMPLES) {
        return;
    }

    const uint32_t now_ms = millis();
    const spm_calibration_t &calibration = measurement_calibration();
    spm_zero_capture_observation_t observation = {};
    observation.raw_counts = g_runtime.unfiltered_raw_counts;
    observation.channel_count = calibration.channel_count;
    observation.timestamp_ms = now_ms;
    observation.adc_valid = g_runtime.adc_available;
    observation.stationary_verified = stationary_motion_verified(now_ms);
    observation.temperature_valid = zero_temperature_available(now_ms);
    observation.temperature_required = calibration_uses_temperature(calibration);
    observation.temperature_c = observation.temperature_valid
        ? g_runtime.state.temperature_c : calibration.temperature_ref_c;
    observation.sensor_temperature_c = g_latest_imu_temperature_c;
    const spm_zero_capture_result_t result = spm_zero_capture_accept(
        &g_zero_capture_guard, &observation);
    if (result != SPM_ZERO_CAPTURE_ACCEPTED) {
        abort_zero_capture(static_cast<uint8_t>(0xD0u + result));
        return;
    }

    int32_t *destination = &g_zero_samples[
        g_zero_capture_count * measurement_calibration().channel_count];
    for (uint8_t channel = 0; channel < measurement_calibration().channel_count; ++channel) {
        destination[channel] = g_runtime.unfiltered_raw_counts[channel];
    }

    ++g_zero_capture_count;
    if (g_zero_capture_count >= SPM_ZERO_CALIBRATION_SAMPLES) {
        finish_zero_capture();
    }
}

#if SPM_HAS_MPU6050
bool mpu6050_write_register(uint8_t address, uint8_t value)
{
    Wire.beginTransmission(SPM_MPU6050_I2C_ADDRESS);
    Wire.write(address);
    Wire.write(value);
    return Wire.endTransmission() == 0u;
}

bool mpu6050_read_registers(uint8_t address, uint8_t *data, size_t length)
{
    if (data == nullptr || length == 0u) {
        return false;
    }

    Wire.beginTransmission(SPM_MPU6050_I2C_ADDRESS);
    Wire.write(address);
    if (Wire.endTransmission(false) != 0u ||
        Wire.requestFrom(SPM_MPU6050_I2C_ADDRESS, length, true) != length) {
        return false;
    }

    for (size_t index = 0u; index < length; ++index) {
        data[index] = static_cast<uint8_t>(Wire.read());
    }
    return true;
}

bool configure_mpu6050()
{
    uint8_t who_am_i = 0u;

    Wire.setPins(SPM_PIN_I2C_SDA, SPM_PIN_I2C_SCL);
    Wire.begin();
    Wire.setClock(400000u);
    if (!mpu6050_read_registers(0x75u, &who_am_i, 1u) ||
        (who_am_i != 0x68u && who_am_i != 0x70u)) {
        return false;
    }
    g_imu_identity = who_am_i;

    /* PLL + DLPF_CFG=3；DLPF 启用后的 1 kHz 基准 / (1+4) = 200 Hz。
     * 保留 +/-2000 度/秒、+/-8 g 换算，独立于桥路 25 Hz。
     * DATA_RDY 防止把重复寄存器值作为新样本。实际吞吐需查看诊断速率。 */
    if (!mpu6050_write_register(0x6Bu, 0x01u) ||
        !mpu6050_write_register(0x1Au, 0x03u) ||
        !mpu6050_write_register(0x19u, 0x04u) ||
        !mpu6050_write_register(0x1Bu, 0x18u) ||
        !mpu6050_write_register(0x1Cu, 0x10u) ||
        !mpu6050_write_register(0x38u, 0x01u)) return false;
    uint8_t configuration[4] = {};
    uint8_t interrupt_enable = 0u;
    /* 部分标作 MPU6050 的模块实际 WHO_AM_I=0x70，属于 MPU6500 兼容路径。
     * 它的加速度低通独立在 ACCEL_CONFIG2；0x68 不得写这个异义寄存器。 */
    if (who_am_i == 0x70u) {
        uint8_t accel_config2 = 0u;
        if (!mpu6050_write_register(0x1Du, 0x03u) ||
            !mpu6050_read_registers(0x1Du, &accel_config2, 1u) ||
            accel_config2 != 0x03u) return false;
    }
    return mpu6050_read_registers(0x19u, configuration, sizeof(configuration)) &&
           configuration[0] == 0x04u && configuration[1] == 0x03u &&
           configuration[2] == 0x18u && configuration[3] == 0x10u &&
           mpu6050_read_registers(0x38u, &interrupt_enable, 1u) &&
           (interrupt_enable & 0x01u) != 0u;
}

void update_imu_cadence(uint32_t now_ms)
{
    uint8_t raw_bytes[14] = {};

    if (!g_mpu6050_available) {
        g_runtime.imu_cadence.moving = false;
        g_runtime.cadence_estimate = {};
        g_runtime.cadence_estimate.low_confidence = true;
        g_latest_imu_temperature_valid = false;
        if ((now_ms - g_last_mpu6050_recovery_ms) < 1000u) {
            return;
        }
        g_last_mpu6050_recovery_ms = now_ms;
        g_mpu6050_available = configure_mpu6050();
        if (g_mpu6050_available) {
            spm_imu_cadence_init(&g_runtime.imu_cadence);
            /* 重新连接可能换板或安装角度改变，不能继承旧轴与旧零偏。 */
            spm_imu_rotation_axis_init(&g_runtime.imu_rotation_axis);
            g_imu_rate_window_ms = now_ms;
            g_imu_rate_window_samples = 0u;
        }
        return;
    }

    uint8_t interrupt_status = 0u;
    if (!mpu6050_read_registers(0x3Au, &interrupt_status, 1u)) {
        g_mpu6050_available = false;
    } else if ((interrupt_status & 0x01u) == 0u) {
        return;  // 未就绪不刷新采样时间，也不补造过去的样本。
    }
    /* 用主控观测到 IMU 就绪的时刻来对齐桥路，不用之后 I2C 读完的时刻。
     * 只有接下来的突发寄存器读取成功，才有观测可写入角速度历史。 */
    const uint32_t ready_observed_us = micros();
    if (!g_mpu6050_available ||
        !mpu6050_read_registers(0x3Bu, raw_bytes, sizeof(raw_bytes))) {
        g_mpu6050_available = false;
        g_runtime.imu_cadence.moving = false;
        g_runtime.cadence_estimate = {};
        g_runtime.cadence_estimate.low_confidence = true;
        g_latest_imu_temperature_valid = false;
        return;
    }
    now_ms = millis();  // 读完后取真实时间，避免桥路等待导致时间戳陈旧。
    g_imu_rate_window_samples++;
    const uint32_t rate_elapsed_ms = now_ms - g_imu_rate_window_ms;
    if (rate_elapsed_ms >= 1000u) {
        g_imu_observed_rate_tenths_hz = clamp_u16(static_cast<int32_t>(
            (static_cast<uint64_t>(g_imu_rate_window_samples) * 10000u) / rate_elapsed_ms));
        g_imu_rate_window_samples = 0u;
        g_imu_rate_window_ms = now_ms;
    }

    const int16_t raw_accel[3] = {
        static_cast<int16_t>((static_cast<uint16_t>(raw_bytes[0]) << 8) | raw_bytes[1]),
        static_cast<int16_t>((static_cast<uint16_t>(raw_bytes[2]) << 8) | raw_bytes[3]),
        static_cast<int16_t>((static_cast<uint16_t>(raw_bytes[4]) << 8) | raw_bytes[5]),
    };
    const int16_t raw_temperature = static_cast<int16_t>(
        (static_cast<uint16_t>(raw_bytes[6]) << 8) | raw_bytes[7]);
    const int16_t raw_gyro[3] = {
        static_cast<int16_t>((static_cast<uint16_t>(raw_bytes[8]) << 8) | raw_bytes[9]),
        static_cast<int16_t>((static_cast<uint16_t>(raw_bytes[10]) << 8) | raw_bytes[11]),
        static_cast<int16_t>((static_cast<uint16_t>(raw_bytes[12]) << 8) | raw_bytes[13]),
    };
    for (uint8_t axis = 0u; axis < 3u; ++axis) {
        g_latest_gyro_dps[axis] = static_cast<float>(raw_gyro[axis]) / 16.4f;
    }
    g_latest_gyro_magnitude_dps = sqrtf(
        g_latest_gyro_dps[0] * g_latest_gyro_dps[0] +
        g_latest_gyro_dps[1] * g_latest_gyro_dps[1] +
        g_latest_gyro_dps[2] * g_latest_gyro_dps[2]);

    /* 主轴用于诊断显示；踏频必须使用固定安装轴的有符号角速度。
     * 三轴模长会丢失旋转符号，使正负交替振动被误判为连续踩踏。 */
    uint8_t dominant_axis = SPM_MPU6050_GYRO_AXIS;
    for (uint8_t axis = 0u; axis < 3u; ++axis) {
        if (fabsf(g_latest_gyro_dps[axis]) > fabsf(g_latest_gyro_dps[dominant_axis])) {
            dominant_axis = axis;
        }
    }
    g_active_mpu6050_axis = dominant_axis;
    const float accel_g[3] = {
        static_cast<float>(raw_accel[0]) / 4096.0f,
        static_cast<float>(raw_accel[1]) / 4096.0f,
        static_cast<float>(raw_accel[2]) / 4096.0f};
    float projected_dps = 0.0f;
    const bool bias_ready = spm_imu_prepare_rotation_sample(
        &g_runtime.imu_rotation_axis, g_latest_gyro_dps, accel_g, now_ms, &projected_dps);
    if (g_runtime.imu_rotation_axis.initialized && !g_runtime.imu_cadence.plane_initialized) {
        (void)spm_imu_cadence_set_rotation_axis(
            &g_runtime.imu_cadence, &g_runtime.imu_rotation_axis);
    }
    const spm_imu_sample_t sample = {
        accel_g[0], accel_g[1], accel_g[2],
        bias_ready ? projected_dps : 0.0f,
        spm_imu_temperature_c(g_imu_identity, raw_temperature),
        now_ms,
    };
    g_latest_imu_temperature_c = sample.temperature_c;
    g_latest_imu_temperature_valid = isfinite(sample.temperature_c);
    g_latest_imu_temperature_ms = now_ms;
    if (spm_imu_cadence_update_sample(
            &g_runtime.imu_cadence, &sample, &g_runtime.cadence_estimate)) {
        (void)spm_cadence_on_revolution(&g_runtime.cadence, now_ms);
    }
    if (!bias_ready) {
        g_runtime.cadence_estimate.moving = false;
        g_runtime.cadence_estimate.cadence_rpm = 0.0f;
        g_runtime.cadence_estimate.low_confidence = true;
    }
    /* 只保存新鲜、非冲击的正向旋转估计。停转或不可信时清除配对，
     * 下次起步不能继续乘停转之前的速度。圈计数仍走独立的踏频状态机。 */
    const spm_cadence_estimate_t &estimate = g_runtime.cadence_estimate;
    if (estimate.moving && !estimate.shock_detected &&
        g_runtime.imu_cadence.last_sample_ms == now_ms && estimate.angular_velocity_rad_s > 0.0f) {
        spm_imu_omega_push(&g_imu_omega_history, ready_observed_us, estimate.angular_velocity_rad_s);
    } else if (g_imu_omega_history.count != 0u) {
        g_imu_omega_history.count = 0u;
        memset(g_runtime.history_omega_match, 0, sizeof(g_runtime.history_omega_match));
    }
}
#endif

void service_imu_task()
{
#if SPM_HAS_MPU6050
    if (!g_imu_task_enabled) return;
    constexpr uint32_t interval_us = 1000000u / SPM_IMU_SAMPLE_RATE_HZ;
    const uint32_t now_us = micros();
    const uint32_t slots = (now_us - g_last_imu_task_us) / interval_us;
    if (slots == 0u) return;
    if (g_last_imu_service_us != 0u) {
        const uint32_t gap_us = now_us - g_last_imu_service_us;
        if (gap_us > g_max_imu_service_gap_us) g_max_imu_service_gap_us = gap_us;
    }
    g_last_imu_service_us = now_us;
    g_last_imu_attempt_ms = millis();
    g_missed_imu_slots += slots - 1u;
    g_last_imu_task_us += slots * interval_us;
    update_imu_cadence(millis());
    if (!g_mpu6050_available ||
        (millis() - g_runtime.imu_cadence.last_sample_ms) > SPM_IMU_MAX_SAMPLE_GAP_MS) {
        g_runtime.cadence_estimate = {};
        g_runtime.cadence_estimate.low_confidence = true;
        /* 断流后下一段必须重新建立相位，不能跨越缺失样本拼整圈。 */
        g_runtime.imu_cadence.angle_initialized = false;
        g_runtime.imu_cadence.gravity_aligned = false;
        g_imu_omega_history.count = 0u;
        memset(g_runtime.history_omega_match, 0, sizeof(g_runtime.history_omega_match));
    }
    /* 运动链路停转/丢失时立即撤销旧功率，不能等下一帧或旧圈周期超时。
     * 只在此前确实运动时清历史，静止预热不反复重置有效扭矩。 */
    if (g_runtime.state.is_moving &&
        (!g_mpu6050_available || !g_runtime.cadence_estimate.moving ||
         (millis() - g_runtime.imu_cadence.last_sample_ms) > SPM_IMU_MAX_SAMPLE_GAP_MS)) {
        g_runtime.state.is_moving = false;
        g_runtime.state.cadence_rpm = 0.0f;
        g_runtime.state.angular_velocity_rad_s = 0.0f;
        g_runtime.state.power_w = 0.0f;
        spm_signal_pipeline_invalidate(&g_runtime.signal_pipeline);
    }
#endif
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
    if (length != 1u) {
        queue_control_response(request_opcode, 0x03u); // Invalid Parameter
        return;
    }
    if (request_opcode != kCpsOpcodeStartOffsetCompensation) {
        queue_control_response(request_opcode, kCpsResultOpNotSupported);
        return;
    }

    const uint8_t result = request_zero_capture(false);
    if (result != kCpsResultSuccess) {
        queue_control_response(request_opcode, result);
    }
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
        const uint8_t result = request_zero_capture(false);
        if (result != kCpsResultSuccess) {
            queue_control_response(kCpsOpcodeStartOffsetCompensation, result);
        }
    }
}

uint16_t current_spm_telemetry_flags(uint32_t now_ms)
{
    uint16_t flags = 0u;
    if (g_runtime.adc_available) {
        flags |= kSpmTelemetryFlagAdcOnline;
    }
    if (g_runtime.calibration.valid) {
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
    const bool temperature_online = zero_temperature_available(now_ms);
    if (temperature_online) {
        flags |= kSpmTelemetryFlagTemperatureOnline;
    }
    if (!measurement_output_valid(now_ms)) {
        flags |= kSpmTelemetryFlagMeasurementInvalid;
    }
    if (g_runtime.signal_output.vibration_suppressed) {
        flags |= kSpmTelemetryFlagVibrationSuppressed;
    }
    if (g_runtime.signal_output.shock_rejected) {
        flags |= kSpmTelemetryFlagShockRejected;
    }
    if (!temperature_online) {
        flags |= kSpmTelemetryFlagTemperatureDegraded;
    }
    if (g_runtime.cadence_estimate.low_confidence) {
        flags |= kSpmTelemetryFlagCadenceLowConfidence;
    }
    if (g_sampling_overrun) {
        flags |= kSpmTelemetryFlagSamplingOverrun;
    }
    return flags;
}

void send_spm_control_response(
    uint16_t request_sequence,
    uint8_t opcode,
    spm_protocol_result_t result,
    uint8_t reason)
{
    if (!control_session_current()) return;
    uint8_t payload[26] = {};
    uint8_t frame[SPM_PROTOCOL_MAX_FRAME_SIZE] = {};
    payload[0] = opcode;
    payload[1] = static_cast<uint8_t>(result);
    payload[2] = reason;
    payload[3] = g_runtime.calibration_session.active ? 1u : 0u;
    put_u16_le(&payload[4], g_runtime.calibration_session.transaction_id);
    put_u16_le(&payload[6], g_runtime.audit_count);
    put_u16_le(&payload[8], current_spm_telemetry_flags(millis()));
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

    if (length == 0u) {
        return;
    }

    if (g_spm_response_count >= kSpmResponseQueueDepth) {
        spm_saturating_increment(&g_response_queue_overflows);
        Bluefruit.disconnect(g_control_connection);
        return;
    }

    SpmResponseEntry &entry = g_spm_response_queue[g_spm_response_tail];
    memcpy(entry.frame, frame, length);
    entry.length = static_cast<uint16_t>(length);
    g_spm_response_tail = (g_spm_response_tail + 1u) % kSpmResponseQueueDepth;
    ++g_spm_response_count;
}

void clear_control_response_queues()
{
    g_cps_response_head = 0u;
    g_cps_response_tail = 0u;
    g_cps_response_count = 0u;
    g_spm_response_head = 0u;
    g_spm_response_tail = 0u;
    g_spm_response_count = 0u;
}

void peripheral_connect_callback(uint16_t connection_handle)
{
    (void)connection_handle;
    clear_control_response_queues();
    publish_spm_capabilities();
}

void peripheral_disconnect_callback(uint16_t connection_handle, uint8_t reason)
{
    (void)connection_handle;
    (void)reason;

    /* 断线后禁止继续完成上一客户端发起的标定，避免零点或 ACK 串到下一条连接。 */
    g_zero_capture_active = false;
    g_zero_capture_for_candidate = false;
    g_zero_capture_count = 0u;
    g_zero_capture_started_ms = 0u;
    g_pending_zero_response = false;
    g_pending_zero_response_sequence = 0u;
    clear_control_response_queues();
    if (g_runtime.calibration_session.active) {
        spm_calibration_session_rollback(&g_runtime.calibration_session);
        invalidate_measurement_history(true);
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
    g_pending_zero_response_sequence = 0u;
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

    /* 零点采集是一笔不可分割的事务；采样结束前只允许读取审计，禁止改写、提交或回滚草稿。 */
    if (g_zero_capture_active && opcode != SPM_PROTOCOL_CONTROL_GET_AUDIT) {
        send_spm_control_response(
            request.sequence, opcode, SPM_PROTOCOL_RESULT_BUSY, 0u);
        return;
    }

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
        /* Flash 持久化不是实时操作，骑行时先拒绝，不可先改参数再丢 ACK。 */
        if (!stationary_motion_verified(millis())) {
            result = SPM_PROTOCOL_RESULT_BUSY;
            break;
        }
        spm_calibration_t committed = {};
        if (!spm_calibration_session_can_commit(&g_runtime.calibration_session)) {
            result = SPM_PROTOCOL_RESULT_QUALITY_REJECTED;
            reason = 2u;
            append_calibration_audit(result, reason, request.sequence);
            break;
        }
        const spm_calibration_t previous = g_runtime.calibration;
        const uint8_t previous_audit_count = g_runtime.audit_count;
        CalibrationAuditEntry previous_audits[kCalibrationAuditDepth] = {};
        memcpy(previous_audits, g_runtime.audits, sizeof(previous_audits));

        if (!spm_calibration_session_prepare_commit(&g_runtime.calibration_session, &committed)) {
            result = SPM_PROTOCOL_RESULT_PRECONDITION_FAILED;
        } else {
            g_runtime.calibration = committed;
            append_calibration_audit(SPM_PROTOCOL_RESULT_OK, 0u, request.sequence);
            if (!save_calibration()) {
                g_runtime.calibration = previous;
                g_runtime.audit_count = previous_audit_count;
                memcpy(g_runtime.audits, previous_audits, sizeof(previous_audits));
                result = SPM_PROTOCOL_RESULT_STORAGE_FAILED;
            } else {
                spm_calibration_session_rollback(&g_runtime.calibration_session);
                invalidate_measurement_history(true);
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
            invalidate_measurement_history(true);
            /* 回滚不改变正式标定，运动中只保留 RAM 审计，不为审计阻塞采样。 */
            if (!g_runtime.state.is_moving && !g_runtime.cadence_estimate.moving) {
                (void)save_calibration();
            }
        }
        break;

    case SPM_PROTOCOL_CONTROL_GET_AUDIT:
        break;

    default:
        result = SPM_PROTOCOL_RESULT_UNSUPPORTED;
        break;
    }

    if (result == SPM_PROTOCOL_RESULT_OK) {
        switch (opcode) {
        case SPM_PROTOCOL_CONTROL_BEGIN_CANDIDATE:
        case SPM_PROTOCOL_CONTROL_SET_ZERO:
        case SPM_PROTOCOL_CONTROL_SET_SCALE:
        case SPM_PROTOCOL_CONTROL_SET_WEIGHT:
        case SPM_PROTOCOL_CONTROL_SET_TEMPERATURE:
        case SPM_PROTOCOL_CONTROL_SET_TEMPERATURE_REFERENCE:
            // 只丢弃成功切换/修改标定前的历史；查询或被拒绝的命令不影响采样。
            invalidate_measurement_history(true);
            break;
        default:
            break;
        }
    }
    send_spm_control_response(request.sequence, opcode, result, reason);
}

/* 接收回调只做校验和固定长度复制，所有标定/Flash 操作回到主循环执行。
 * 一笔事务的额度覆盖“待执行、异步归零、排队响应、等待手机确认”四个阶段。 */
void control_write_authorize_callback(uint16_t connection_handle,
    BLECharacteristic *characteristic, ble_gatts_evt_write_t *request)
{
    const uint8_t kind = characteristic == &g_spm_control ? kControlKindPrivate :
        characteristic == &g_cps_control_point ? kControlKindCps : kControlKindLegacy;
    BLECharacteristic &response = kind == kControlKindPrivate ? g_spm_control : g_cps_control_point;
    uint16_t status = BLE_GATT_STATUS_SUCCESS;
    BLEConnection *const connection = Bluefruit.Connection(connection_handle);
    // 链路保护不等同于机主授权。未绑定的连接不能提交任何控制请求。
    if (!connection || !connection->secured()) {
        status = BLE_GATT_STATUS_ATTERR_INSUF_ENCRYPTION;
    } else if (!connection->bonded()) {
        status = BLE_GATT_STATUS_ATTERR_INSUF_AUTHENTICATION;
    } else if (request->op != BLE_GATTS_OP_WRITE_REQ || request->offset != 0u ||
        request->len == 0u || request->len > SPM_PROTOCOL_MAX_FRAME_SIZE) {
        status = BLE_GATT_STATUS_ATTERR_INVALID_ATT_VAL_LENGTH;
    } else if (!response.indicateEnabled(connection_handle)) {
        status = 0x0081u; // CPS: CCCD improperly configured。必须先订阅结果。
    } else if (kind == kControlKindPrivate &&
        connection->getMtu() < 39u) {
        /* 私有响应为 36 字节，不能拆成多个独立 indication 伪装成完整协议帧。 */
        status = BLE_GATT_STATUS_ATTERR_INVALID_ATT_VAL_LENGTH;
    }
    taskENTER_CRITICAL();
    const uint32_t generation = g_control_mailbox.generation;
    if (status == BLE_GATT_STATUS_SUCCESS) {
        if (connection_handle != g_control_connection) {
            spm_saturating_increment(&g_control_mailbox.rejected);
            status = 0x0080u;
        } else if (!spm_control_mailbox_reserve(&g_control_mailbox, generation, kind, request->data, request->len)) {
            status = 0x0080u; // Procedure already in progress，执行前拒绝新事务。
        }
    } else {
        spm_saturating_increment(&g_control_mailbox.rejected);
    }
    taskEXIT_CRITICAL();

    ble_gatts_rw_authorize_reply_params_t reply = {};
    reply.type = BLE_GATTS_AUTHORIZE_TYPE_WRITE;
    reply.params.write.gatt_status = status;
    const uint32_t result = sd_ble_gatts_rw_authorize_reply(connection_handle, &reply);
    if (status == BLE_GATT_STATUS_SUCCESS) {
        taskENTER_CRITICAL();
        if (result == NRF_SUCCESS) spm_control_mailbox_publish(&g_control_mailbox, generation);
        else spm_control_mailbox_finish(&g_control_mailbox, generation);
        taskEXIT_CRITICAL();
    }
}

void ble_event_callback(ble_evt_t *event)
{
    taskENTER_CRITICAL();
    if (event->header.evt_id == BLE_GAP_EVT_CONNECTED || event->header.evt_id == BLE_GAP_EVT_DISCONNECTED) {
        spm_control_mailbox_reset(&g_control_mailbox, g_control_mailbox.generation + 1u);
        g_control_connection = event->header.evt_id == BLE_GAP_EVT_CONNECTED
            ? event->evt.gap_evt.conn_handle : BLE_CONN_HANDLE_INVALID;
        g_indication_pending = false;
        g_indication_confirmed = false;
    } else if (event->header.evt_id == BLE_GATTS_EVT_HVC && g_indication_pending && !g_indication_confirmed &&
        event->evt.gatts_evt.conn_handle == g_control_connection &&
        event->evt.gatts_evt.params.hvc.handle == g_indication_value_handle) {
        g_indication_confirmed = true;
        /* HVC 到达即释放旧事务额度。手机可能在主循环出队前就发来下一条命令。 */
        spm_control_mailbox_finish(&g_control_mailbox, g_main_control_generation);
    }
    taskEXIT_CRITICAL();
}

void service_control_session()
{
    taskENTER_CRITICAL();
    const uint32_t generation = g_control_mailbox.generation;
    const uint16_t connection = g_control_connection;
    taskEXIT_CRITICAL();
    if (generation == g_main_control_generation) return;
    /* 连接回调不再跨 RTOS 任务改写标定状态；新连接执行任何命令前先清理旧会话。 */
    peripheral_disconnect_callback(connection, 0u);
    g_main_control_generation = generation;
    if (connection != BLE_CONN_HANDLE_INVALID) peripheral_connect_callback(connection);
}

void service_control_request()
{
    spm_control_request_t request = {};
    taskENTER_CRITICAL();
    const bool ready = g_main_control_generation == g_control_mailbox.generation &&
        spm_control_mailbox_take(&g_control_mailbox, &request);
    taskEXIT_CRITICAL();
    if (!ready || request.generation != g_main_control_generation || !control_session_current()) return;
    if (request.kind == kControlKindPrivate) {
        spm_control_write_callback(g_control_connection, &g_spm_control, request.data, request.length);
    } else if (request.kind == kControlKindCps) {
        cps_control_point_write_callback(g_control_connection, &g_cps_control_point, request.data, request.length);
    } else if (request.data[0] == kSpmCommandStartZeroCalibration) {
        spm_command_write_callback(g_control_connection, &g_spm_command, request.data, request.length);
    } else {
        queue_control_response(request.data[0], kCpsResultOpNotSupported);
    }
}

void service_control_indications()
{
    if (!control_session_current()) return;
    const uint32_t now_ms = millis();
    taskENTER_CRITICAL();
    const bool pending = g_indication_pending;
    const bool confirmed = g_indication_confirmed;
    taskEXIT_CRITICAL();
    if (pending && confirmed) {
        if (g_indication_kind == kControlKindCps && g_cps_response_count > 0u) {
            g_cps_response_head = (g_cps_response_head + 1u) % kCpsResponseQueueDepth;
            --g_cps_response_count;
        } else if (g_indication_kind == kControlKindPrivate && g_spm_response_count > 0u) {
            g_spm_response_head = (g_spm_response_head + 1u) % kSpmResponseQueueDepth;
            --g_spm_response_count;
        }
        taskENTER_CRITICAL();
        /* 额度已由 HVC 回调释放，这里只出队；不能误清同一连接的新事务。 */
        g_indication_pending = false;
        g_indication_confirmed = false;
        taskEXIT_CRITICAL();
        return;
    }
    if (pending) {
        if ((now_ms - g_indication_started_ms) >= kControlConfirmationTimeoutMs) {
            spm_saturating_increment(&g_indication_timeouts);
            g_indication_started_ms = now_ms;
            /* 结果未知时断开，禁止自动重发可能已经执行过的标定。 */
            Bluefruit.disconnect(g_control_connection);
        }
        return;
    }
    if ((now_ms - g_last_indication_attempt_ms) < 20u) return;
    uint8_t cps_response[SPM_BLE_CPS_CONTROL_RESPONSE_MAX_LEN] = {};
    const uint8_t *data = nullptr;
    uint16_t length = 0u;
    BLECharacteristic *characteristic = nullptr;
    if (g_cps_response_count > 0u) {
        const CpsResponseEntry &entry = g_cps_response_queue[g_cps_response_head];
        data = cps_response;
        length = static_cast<uint16_t>(spm_ble_cps_build_control_response(
            entry.request_opcode, entry.result, cps_response));
        characteristic = &g_cps_control_point;
        g_indication_kind = kControlKindCps;
    } else if (g_spm_response_count > 0u) {
        const SpmResponseEntry &entry = g_spm_response_queue[g_spm_response_head];
        data = entry.frame;
        length = entry.length;
        characteristic = &g_spm_control;
        g_indication_kind = kControlKindPrivate;
    } else return;

    const uint16_t connection = g_control_connection;
    if (!characteristic->indicateEnabled(connection)) {
        Bluefruit.disconnect(connection);
        return;
    }
    ble_gatts_hvx_params_t hvx = {};
    hvx.handle = characteristic->handles().value_handle;
    hvx.type = BLE_GATT_HVX_INDICATION;
    hvx.p_len = &length;
    hvx.p_data = data;
    taskENTER_CRITICAL();
    const bool current = g_main_control_generation == g_control_mailbox.generation;
    if (current) {
        g_indication_value_handle = hvx.handle;
        g_indication_confirmed = false;
        g_indication_pending = true;
    }
    taskEXIT_CRITICAL();
    if (!current) return;
    g_indication_started_ms = now_ms;
    g_last_indication_attempt_ms = now_ms;
    /* 直接提交 SoftDevice，不调用会等待 HVC 的 BLECharacteristic::indicate。 */
    const uint32_t result = sd_ble_gatts_hvx(connection, &hvx);
    if (result != NRF_SUCCESS) {
        taskENTER_CRITICAL();
        if (g_main_control_generation == g_control_mailbox.generation) g_indication_pending = false;
        taskEXIT_CRITICAL();
        if (result != NRF_ERROR_RESOURCES && result != NRF_ERROR_BUSY) Bluefruit.disconnect(connection);
    }
}

size_t build_spm_telemetry_payload(uint8_t *payload, size_t capacity)
{
    if (payload == nullptr || capacity < kSpmTelemetryPayloadLen) {
        return 0u;
    }

    const spm_calibration_t &calibration = measurement_calibration();
    const uint16_t flags = current_spm_telemetry_flags(millis());
    const bool measurement_valid = (flags & kSpmTelemetryFlagMeasurementInvalid) == 0u;

    put_u16_le(&payload[0], g_telemetry_sequence++);
    put_u16_le(&payload[2], flags);
    put_i16_le(&payload[4], measurement_valid ? clamp_i16(round_float_to_i32(g_runtime.state.power_w)) : 0);
    put_u16_le(&payload[6], clamp_u16(round_float_to_i32(g_runtime.state.cadence_rpm * 10.0f)));
    put_i16_le(&payload[8], measurement_valid ? clamp_i16(round_float_to_i32(g_runtime.state.torque_nm * 100.0f)) : 0);
    put_i16_le(&payload[10], clamp_i16(round_float_to_i32(g_runtime.state.temperature_c * 10.0f)));
    put_u16_le(&payload[12], clamp_u16(round_float_to_i32(g_runtime.state.battery_v * 1000.0f)));
    put_i32_le(&payload[14], g_runtime.state.raw_adc);
    payload[18] = calibration.channel_count;
    payload[19] = measurement_valid ? g_runtime.torque_result.used_channels : 0u;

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

    if (g_battery_service_ready && g_battery_voltage_filter.valid) {
        g_battery_level.write8(battery_percent_from_voltage(g_runtime.state.battery_v));
    }
}

void publish_spm_capabilities()
{
    uint8_t payload[12] = {};
    uint8_t frame[SPM_PROTOCOL_MAX_FRAME_SIZE] = {};
    uint32_t features = SPM_PROTOCOL_FEATURE_DIAGNOSTICS |
                        SPM_PROTOCOL_FEATURE_CANDIDATE_SESSION |
                        SPM_PROTOCOL_FEATURE_REFERENCE_GATE;
    if (is_adc_driver_ready()) {
        features |= SPM_PROTOCOL_FEATURE_ADC_ONLINE;
    }
#if SPM_HAS_MPU6050 || (SPM_HAS_TEMPERATURE_SENSOR && SPM_TEMPERATURE_SENSOR_DRIVER_READY)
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
    }
}

uint16_t current_imu_sample_age_ms(uint32_t now_ms)
{
#if SPM_HAS_MPU6050
    if (g_runtime.imu_cadence.last_sample_ms == 0u) return UINT16_MAX;
    const uint32_t age_ms = now_ms - g_runtime.imu_cadence.last_sample_ms;
    return age_ms > UINT16_MAX ? UINT16_MAX : static_cast<uint16_t>(age_ms);
#else
    (void)now_ms;
    return UINT16_MAX;
#endif
}

uint8_t current_imu_status(uint32_t now_ms)
{
    uint8_t status = 0u;
#if SPM_HAS_MPU6050
    if (g_mpu6050_available) status |= kSpmImuStatusAvailable;
    if (g_runtime.imu_cadence.calibrated && g_runtime.imu_rotation_axis.bias_calibrated) {
        status |= kSpmImuStatusCalibrated;
    }
    if (g_runtime.cadence_estimate.moving) status |= kSpmImuStatusMoving;
    if (g_runtime.cadence_estimate.shock_detected) status |= kSpmImuStatusShock;
    if (g_runtime.cadence_estimate.low_confidence) status |= kSpmImuStatusLowConfidence;
    if (current_imu_sample_age_ms(now_ms) <= SPM_IMU_MAX_SAMPLE_GAP_MS) {
        status |= kSpmImuStatusSampleFresh;
    }
    if (g_runtime.imu_rotation_axis.initialized) {
        status |= kSpmImuStatusRotationAxisLearned;
    }
    if (g_runtime.cadence_estimate.accel_fusion_active &&
        current_imu_sample_age_ms(now_ms) <= SPM_IMU_MAX_SAMPLE_GAP_MS) {
        status |= kSpmImuStatusAccelFusionActive;
    }
#else
    (void)now_ms;
#endif
    return status;
}

void publish_spm_v2_diagnostics()
{
    uint8_t payload[kSpmDiagnosticsPayloadLen] = {};
    uint8_t frame[SPM_PROTOCOL_MAX_FRAME_SIZE] = {};
    const spm_calibration_t &calibration = measurement_calibration();
    const uint32_t now_ms = millis();

    const uint16_t flags = current_spm_telemetry_flags(now_ms);
    const bool measurement_valid = (flags & kSpmTelemetryFlagMeasurementInvalid) == 0u;
    put_u16_le(&payload[0], flags);
    put_i32_le(&payload[2], static_cast<int32_t>(calibration.calibration_counter));
    put_u16_le(&payload[6], SPM_STRAIN_ADC_SAMPLE_RATE_HZ);
    put_i16_le(&payload[8], clamp_i16(round_float_to_i32(g_runtime.state.temperature_c * 10.0f)));
    put_i16_le(&payload[10], measurement_valid ? clamp_i16(round_float_to_i32(g_runtime.state.power_w)) : 0);
    put_u16_le(&payload[12], clamp_u16(round_float_to_i32(g_runtime.state.cadence_rpm * 10.0f)));
    put_i16_le(&payload[14], measurement_valid ? clamp_i16(round_float_to_i32(g_runtime.state.torque_nm * 100.0f)) : 0);
    put_u16_le(&payload[16], clamp_u16(round_float_to_i32(g_runtime.state.battery_v * 1000.0f)));
    payload[18] = calibration.channel_count;
    payload[19] = measurement_valid ? g_runtime.torque_result.used_channels : 0u;
    payload[20] = g_zero_capture_active ? 1u : 0u;
    payload[21] = g_runtime.calibration_session.active ? 1u : 0u;
    put_i32_le(&payload[22], g_runtime.state.raw_adc);
    put_i32_le(&payload[26], round_float_to_i32(g_runtime.state.filtered_adc));

#if SPM_HAS_MPU6050
    payload[30] = current_imu_status(now_ms);
    payload[31] = g_active_mpu6050_axis;
    put_i16_le(&payload[32], clamp_i16(round_float_to_i32(g_latest_gyro_dps[0] * 10.0f)));
    put_i16_le(&payload[34], clamp_i16(round_float_to_i32(g_latest_gyro_dps[1] * 10.0f)));
    put_i16_le(&payload[36], clamp_i16(round_float_to_i32(g_latest_gyro_dps[2] * 10.0f)));
    put_u16_le(&payload[38], clamp_u16(round_float_to_i32(
        g_runtime.cadence_estimate.vibration_g * 1000.0f)));
    put_i16_le(&payload[40], clamp_i16(round_float_to_i32(
        g_runtime.imu_cadence.gyro_bias_dps * 100.0f)));
    put_u16_le(&payload[42], current_imu_sample_age_ms(now_ms));
    put_u16_le(&payload[44], g_runtime.cadence.cumulative_revolutions);
    put_u16_le(&payload[46], g_runtime.cadence.last_event_time_1_1024s);
    put_u16_le(&payload[48], g_runtime.imu_cadence.angle_initialized
        ? clamp_u16(round_float_to_i32(g_runtime.cadence_estimate.angle_deg * 10.0f))
        : UINT16_MAX);
    put_u16_le(&payload[50], g_imu_observed_rate_tenths_hz);
    put_u16_le(&payload[52], static_cast<uint16_t>(
        g_missed_imu_slots > UINT16_MAX ? UINT16_MAX : g_missed_imu_slots));
#else
    put_u16_le(&payload[42], UINT16_MAX);
#endif

    size_t length = spm_protocol_build_frame(
        SPM_PROTOCOL_MESSAGE_STATUS,
        g_protocol_sequence++,
        now_ms,
        payload,
        sizeof(payload),
        frame,
        sizeof(frame));
    if (length > 0u) {
        g_spm_diagnostics.write(frame, static_cast<uint16_t>(length));
    }

    if (calibration.channel_count == 0u || calibration.channel_count > SPM_STRAIN_ADC_MAX_CHANNELS) {
        return;
    }

    const uint8_t channel = g_diagnostic_channel_index++ % calibration.channel_count;
    uint8_t channel_payload[28] = {};
    channel_payload[0] = channel;
    channel_payload[1] = measurement_valid &&
        (g_runtime.torque_result.used_channel_mask & (uint8_t)(1u << channel)) != 0u ? 1u : 0u;
    put_i32_le(&channel_payload[2], g_runtime.unfiltered_raw_counts[channel]);
    put_i32_le(&channel_payload[6], g_runtime.raw_counts[channel]);
    put_i32_le(&channel_payload[10], calibration.zero_offset[channel]);
    put_float_le(&channel_payload[14], calibration.torque_scale_nm_per_count[channel]);
    put_float_le(&channel_payload[18], calibration.channel_weight[channel]);
    put_i16_le(&channel_payload[22], clamp_i16(g_runtime.zero_quality[channel].span));
    put_u16_le(&channel_payload[24], clamp_u16(round_float_to_i32(
        g_runtime.zero_quality[channel].stddev * 10.0f)));
    put_i16_le(&channel_payload[26], measurement_valid ? clamp_i16(round_float_to_i32(
        g_runtime.torque_result.channel_torque_nm[channel] * 100.0f)) : 0);

    length = spm_protocol_build_frame(
        SPM_PROTOCOL_MESSAGE_CHANNEL,
        g_protocol_sequence++,
        millis(),
        channel_payload,
        sizeof(channel_payload),
        frame,
        sizeof(frame));
    /* 每桥独立的只读快照，不覆盖 STATUS，也不发通知。客户端每秒串行读取。
     * 轮换更新只改变本桥的快照；两桥时每个快照约 500 ms 刷新一次。 */
    if (length > 0u && channel < SPM_STRAIN_ADC_ACTIVE_CHANNELS) {
        g_spm_channel_diagnostics[channel].write(frame, static_cast<uint16_t>(length));
    }
}

void publish_runtime_diagnostics()
{
    uint8_t payload[54] = {};
    uint8_t frame[SPM_PROTOCOL_MAX_FRAME_SIZE] = {};
    payload[0] = 1u; // 独立布局版本，不改变既有 STATUS 的 54 字节布局。
    payload[1] = (g_watchdog_started ? 1u : 0u) | (g_watchdog_conflict ? 2u : 0u) |
        (SPM_PIN_BATTERY_ADC >= 0 ? 4u : 0u) | (g_battery_service_ready ? 8u : 0u) |
        (g_battery_voltage_filter.valid ? 16u : 0u);
    put_i32_le(&payload[2], static_cast<int32_t>(g_missed_sample_slots));
    put_i32_le(&payload[6], static_cast<int32_t>(g_sample_schedule.max_missed_burst));
    put_i32_le(&payload[10], static_cast<int32_t>(g_max_imu_service_gap_us));
    put_i32_le(&payload[14], static_cast<int32_t>(g_max_acquisition_us));
    put_i32_le(&payload[18], static_cast<int32_t>(g_max_loop_us));
    put_i32_le(&payload[22], static_cast<int32_t>(g_max_control_service_us));
    taskENTER_CRITICAL();
    const uint32_t rejected = g_control_mailbox.rejected;
    taskEXIT_CRITICAL();
    put_i32_le(&payload[26], static_cast<int32_t>(rejected));
    put_i32_le(&payload[30], static_cast<int32_t>(g_response_queue_overflows));
    put_i32_le(&payload[34], static_cast<int32_t>(g_indication_timeouts));
    put_i32_le(&payload[38], static_cast<int32_t>(g_cps_notify_dropped));
    put_i32_le(&payload[42], static_cast<int32_t>(g_reset_reason));
    put_i32_le(&payload[46], static_cast<int32_t>(g_runtime.total_adc_failures));
#if SPM_HAS_MPU6050
    put_i32_le(&payload[50], static_cast<int32_t>(g_missed_imu_slots));
#endif
    const size_t length = spm_protocol_build_frame(SPM_PROTOCOL_MESSAGE_RUNTIME,
        g_protocol_sequence++, millis(), payload, sizeof(payload), frame, sizeof(frame));
    if (length > 0u) g_spm_runtime_diagnostics.write(frame, static_cast<uint16_t>(length));
}

void publish_compact_cadence_diagnostics()
{
    /* 固定 20 字节，兼容 ATT_MTU=23 的手机，不依赖长包协商。 */
    uint8_t payload[20] = {};
    const uint32_t now_ms = millis();
    payload[0] = 1u;
    payload[1] = g_cadence_diagnostic_sequence++;
    payload[2] = current_imu_status(now_ms);
#if SPM_HAS_MPU6050
    payload[3] = g_active_mpu6050_axis;
    put_i16_le(&payload[4], clamp_i16(round_float_to_i32(g_latest_gyro_dps[0] * 10.0f)));
    put_i16_le(&payload[6], clamp_i16(round_float_to_i32(g_latest_gyro_dps[1] * 10.0f)));
    put_i16_le(&payload[8], clamp_i16(round_float_to_i32(g_latest_gyro_dps[2] * 10.0f)));
    put_u16_le(&payload[10], clamp_u16(round_float_to_i32(
        g_runtime.cadence_estimate.vibration_g * 1000.0f)));
    put_i16_le(&payload[12], clamp_i16(round_float_to_i32(
        g_runtime.imu_cadence.gyro_bias_dps * 100.0f)));
#endif
    put_u16_le(&payload[14], current_imu_sample_age_ms(now_ms));
    put_u16_le(&payload[16], g_runtime.cadence.cumulative_revolutions);
    put_u16_le(&payload[18], clamp_u16(round_float_to_i32(
        g_runtime.state.cadence_rpm * 10.0f)));

    g_spm_cadence_diagnostics.write(payload, sizeof(payload));
}

void setup_ble_cycling_power()
{
    Bluefruit.begin(1u, 0u);
    Bluefruit.setName(SPM_BLE_DEVICE_NAME);
    Bluefruit.setTxPower(4);
    Bluefruit.setEventCallback(ble_event_callback);
    Bluefruit.Periph.setConnIntervalMS(15u, 30u);
    Bluefruit.Periph.setConnSupervisionTimeoutMS(4000u);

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
    g_cps_feature.write32(kCpsFeatures);

    g_cps_sensor_location.setProperties(CHR_PROPS_READ);
    g_cps_sensor_location.setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
    g_cps_sensor_location.setFixedLen(sizeof(uint8_t));
    g_cps_sensor_location.begin();
    g_cps_sensor_location.write8(SPM_SENSOR_LOCATION_CRANK);

    g_cps_control_point.setProperties(CHR_PROPS_WRITE | CHR_PROPS_INDICATE);
    /* 同理，Control Point 的 indication CCCD 需要开放权限，码表才能接收校准结果。 */
    g_cps_control_point.setPermission(SECMODE_OPEN, SECMODE_ENC_NO_MITM);
    g_cps_control_point.setMaxLen(SPM_BLE_CPS_CONTROL_RESPONSE_MAX_LEN);
    g_cps_control_point.setWriteAuthorizeCallback(control_write_authorize_callback, false);
    g_cps_control_point.begin();

    /* 未接电池检测时不暴露假的 0% BAS，客户端保持“未知”。 */
    if (SPM_PIN_BATTERY_ADC >= 0 && SPM_BATTERY_SOC_PROFILE_VALIDATED &&
        g_battery_voltage_filter.valid && spm_battery_curve_valid(kBatterySocCurve,
            sizeof(kBatterySocCurve) / sizeof(kBatterySocCurve[0]))) {
        g_battery_service.begin();
        g_battery_level.setProperties(CHR_PROPS_READ);
        g_battery_level.setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
        g_battery_level.setFixedLen(sizeof(uint8_t));
        g_battery_level.begin();
        g_battery_service_ready = true;
        g_battery_level.write8(battery_percent_from_voltage(g_runtime.state.battery_v));
    }

    g_spm_service.begin();

    g_spm_telemetry.setProperties(CHR_PROPS_READ | CHR_PROPS_NOTIFY);
    g_spm_telemetry.setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
    g_spm_telemetry.setFixedLen(kSpmTelemetryPayloadLen);
    g_spm_telemetry.begin();

    g_spm_command.setProperties(CHR_PROPS_WRITE);
    g_spm_command.setPermission(SECMODE_NO_ACCESS, SECMODE_ENC_NO_MITM);
    g_spm_command.setMaxLen(20u);
    g_spm_command.setWriteAuthorizeCallback(control_write_authorize_callback, false);
    g_spm_command.begin();

    g_spm_capabilities.setProperties(CHR_PROPS_READ | CHR_PROPS_NOTIFY);
    g_spm_capabilities.setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
    g_spm_capabilities.setMaxLen(SPM_PROTOCOL_MAX_FRAME_SIZE);
    g_spm_capabilities.begin();

    g_spm_diagnostics.setProperties(CHR_PROPS_READ | CHR_PROPS_NOTIFY);
    g_spm_diagnostics.setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
    g_spm_diagnostics.setMaxLen(SPM_PROTOCOL_MAX_FRAME_SIZE);
    g_spm_diagnostics.begin();

    g_spm_control.setProperties(CHR_PROPS_WRITE | CHR_PROPS_INDICATE);
    g_spm_control.setPermission(SECMODE_OPEN, SECMODE_ENC_NO_MITM);
    g_spm_control.setMaxLen(SPM_PROTOCOL_MAX_FRAME_SIZE);
    g_spm_control.setWriteAuthorizeCallback(control_write_authorize_callback, false);
    g_spm_control.begin();

    g_spm_cadence_diagnostics.setProperties(CHR_PROPS_READ | CHR_PROPS_NOTIFY);
    g_spm_cadence_diagnostics.setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
    g_spm_cadence_diagnostics.setFixedLen(20u);
    g_spm_cadence_diagnostics.begin();
    for (uint8_t channel = 0u; channel < SPM_STRAIN_ADC_ACTIVE_CHANNELS; ++channel) {
        g_spm_channel_diagnostics[channel].setUuid(BLEUuid(kSpmChannelDiagnosticsUuid[channel]));
        g_spm_channel_diagnostics[channel].setProperties(CHR_PROPS_READ);
        g_spm_channel_diagnostics[channel].setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
        g_spm_channel_diagnostics[channel].setMaxLen(SPM_PROTOCOL_MAX_FRAME_SIZE);
        g_spm_channel_diagnostics[channel].begin();
    }
    g_spm_runtime_diagnostics.setProperties(CHR_PROPS_READ);
    g_spm_runtime_diagnostics.setPermission(SECMODE_OPEN, SECMODE_NO_ACCESS);
    g_spm_runtime_diagnostics.setMaxLen(SPM_PROTOCOL_MAX_FRAME_SIZE);
    g_spm_runtime_diagnostics.begin();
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

void update_motion_state(uint32_t now_ms)
{
    spm_cadence_update_timeout(&g_runtime.cadence, now_ms, SPM_STATIC_POWER_ZERO_TIMEOUT_MS);
#if SPM_HAS_MPU6050
    /* 陈旧数据或明确停转时禁止回退旧整圈踏频。角速度保留小数；整数
     * 踏频只是显示值，不能参与 P=T*omega。 */
    g_runtime.state.is_moving = g_mpu6050_available &&
        g_runtime.imu_rotation_axis.bias_calibrated &&
        g_runtime.imu_rotation_axis.initialized &&
        current_imu_sample_age_ms(now_ms) <= SPM_IMU_MAX_SAMPLE_GAP_MS &&
        g_runtime.cadence_estimate.moving;
    g_runtime.state.cadence_rpm = g_runtime.state.is_moving
        ? spm_cadence_resolve_rpm(g_runtime.cadence_estimate.cadence_rpm, 0.0f) : 0.0f;
    g_runtime.state.angular_velocity_rad_s = g_runtime.state.is_moving &&
        g_runtime.state.cadence_rpm > 0.0f
        ? g_runtime.cadence_estimate.angular_velocity_rad_s : 0.0f;
#else
    g_runtime.state.cadence_rpm =
        spm_cadence_resolve_rpm(0.0f, g_runtime.cadence.cadence_rpm);
    g_runtime.state.is_moving = g_runtime.state.cadence_rpm > 0.0f;
    g_runtime.state.angular_velocity_rad_s = spm_angular_velocity_from_cadence(
        g_runtime.state.cadence_rpm);
#endif
}

void update_temperature_state(uint32_t now_ms, const spm_calibration_t &calibration)
{
    /* 滤波器只认 IMU 真正读回数据的时刻。25 Hz 桥路任务可以复用缓存，
     * 但不能延长缓存寿命，也不能把同一读数反复积分为新温度。 */
    g_runtime.state.temperature_c = spm_temperature_filter_update(
        &g_runtime.temperature_filter,
        g_latest_imu_temperature_c,
        imu_temperature_sample_fresh(now_ms),
        calibration.temperature_ref_c,
        g_latest_imu_temperature_ms);
}

void record_acquisition_timing(uint32_t started_us)
{
    const uint32_t elapsed_us = micros() - started_us;
    if (elapsed_us > g_max_acquisition_us) g_max_acquisition_us = elapsed_us;
    g_sampling_overrun = elapsed_us > kSampleIntervalUs;
}

#if SPM_HAS_MPU6050
bool select_power_omega(uint8_t newest_index, float &omega)
{
    /* 转速为零时这里无需匹配旋转历史；但是否能发有效 0 W，仍由外层的运动时效等门控判定。 */
    omega = 0.0f;
    if (g_runtime.state.angular_velocity_rad_s <= 0.0f) return true;
    /* 预热不满三帧时扭矩用最新读数，角速度也用最新帧的配对。
     * 之后用三帧中间的时间槽作为名义时刻：中值按读数大小选，实际可能来自别的槽，
     * 后续扭矩低通的相位也尚未补偿，实际延迟仍需上台架测量。 */
    const uint8_t aligned_index = g_runtime.history_count == kMedianHistoryLength
        ? (newest_index + kMedianHistoryLength - 1u) % kMedianHistoryLength
        : newest_index;
    const auto match = g_runtime.history_omega_match[aligned_index];
    if (match == SPM_IMU_OMEGA_UNAVAILABLE) {
        ++g_power_alignment_misses;
        return false;
    }
    omega = g_runtime.history_omega_rad_s[aligned_index];
    if (match == SPM_IMU_OMEGA_HELD) ++g_power_alignment_holds;
    return true;
}
#endif

bool sample_and_update_power(uint32_t now_ms)
{
    const uint32_t acquisition_started_us = micros();
    bool frame_valid = true;
    const spm_calibration_t &source_calibration = measurement_calibration();
    spm_calibration_t candidate_preview = source_calibration;

    /* 首次出厂会话的 baseline 可以尚未生效。只在本帧计算副本上放开 valid，
     * 让私有 V2 遥测能够做 SRM 预览；草稿本身、Flash 和标准 CPS 均保持未生效。 */
    if (g_runtime.calibration_session.active) {
        candidate_preview.valid = true;
    }
    const spm_calibration_t &calibration = g_runtime.calibration_session.active
                                               ? candidate_preview
                                               : source_calibration;

    if (is_adc_driver_ready()) {
        set_bridge_excitation(true);
        if (!g_bridge_settled) {
            delayMicroseconds(SPM_BRIDGE_SETTLE_US);
            g_bridge_settled = true;
        }
    }

    const uint8_t newest_index = g_runtime.history_index;
#if SPM_HAS_MPU6050
    uint32_t first_bridge_us = 0u;
    uint32_t last_bridge_us = 0u;
    bool all_bridges_timed = true;
#endif
    for (uint8_t channel = 0; channel < calibration.channel_count; ++channel) {
        int32_t raw = 0;
        spm_ads1220_timing_t timing = {};
        if (!read_strain_adc(channel, &raw, &timing)) {
            frame_valid = false;
            break;
        }
        g_runtime.unfiltered_raw_counts[channel] = raw;
        g_runtime.history[channel][newest_index] = raw;
#if SPM_HAS_MPU6050
        const uint32_t midpoint = timing.started_us + (timing.ready_us - timing.started_us) / 2u;
        if (channel == 0u) first_bridge_us = midpoint;
        last_bridge_us = midpoint;
        all_bridges_timed = all_bridges_timed && timing.valid;
#endif
    }
#if SPM_ADC_BACKEND == SPM_ADC_BACKEND_ADS1220
    /* 寄存器通信正常不代表转换链路正常。双通道采集若超过一个 25 Hz 周期，
     * 该帧已经无法与 IMU 时间对齐，按 ADC 故障隔离，避免拖垮踏频任务。 */
    if (frame_valid && (micros() - acquisition_started_us) > kSampleIntervalUs) {
        frame_valid = false;
    }
#endif
    if (!SPM_SENSOR_POWER_ALWAYS_ON) {
        set_bridge_excitation(false);
        g_bridge_settled = false;
    }

    /* 协作等待可能已经取得更新的 IMU 样本。不能用采集前时间减去新时间，
     * 否则无符号回卷会把真实新鲜样本误报成 65535 ms 超时。 */
    now_ms = millis();
    update_temperature_state(now_ms, calibration);
    update_motion_state(now_ms);

    if (!frame_valid) {
#if SPM_ADC_BACKEND == SPM_ADC_BACKEND_ADS1220
        /* 一次 DRDY/转换失败后立即停止逐帧访问 ADS1220，交给低频恢复流程重配。
         * 否则每帧都会阻塞到超时，连带让独立的 MPU6050 踏频采样持续超时。 */
        g_ads1220_ready = false;
#endif
        g_runtime.adc_available = false;
        g_runtime.measurement_valid = false;
        if (g_runtime.consecutive_adc_failures < UINT16_MAX) {
            ++g_runtime.consecutive_adc_failures;
        }
        ++g_runtime.total_adc_failures;
        abort_zero_capture(static_cast<uint8_t>(0xD0u + SPM_ZERO_CAPTURE_INVALID_SAMPLE));
        invalidate_measurement_history();
        update_battery_voltage(now_ms, false);
        g_runtime.state.is_calibrated = calibration.valid;
        g_runtime.state.power_w = 0.0f;
        try_recover_adc(now_ms);
        record_acquisition_timing(acquisition_started_us);
        return false;
    }

    g_runtime.adc_available = true;
    g_runtime.consecutive_adc_failures = 0u;
#if SPM_HAS_MPU6050
    auto &match = g_runtime.history_omega_match[newest_index];
    match = SPM_IMU_OMEGA_UNAVAILABLE;
    if (all_bridges_timed && calibration.channel_count != 0u) {
        const uint32_t skew_us = last_bridge_us - first_bridge_us;
        if (skew_us > g_max_bridge_skew_us) g_max_bridge_skew_us = skew_us;
        /* ADS1220 先采桥 1、再采桥 2：各自取 START/SYNC 到观测 DRDY 的中点，
         * 再取两中点的中心查询角速度；单桥时 skew_us 为 0。这样不误用读完 ADC 时的最新速度。
         * maxBridgeSkewUs 是两桥名义时刻之差，不是传感器群延迟；无符号相减支持计时回卷。 */
        match = spm_imu_omega_at(&g_imu_omega_history, first_bridge_us + skew_us / 2u,
                                 &g_runtime.history_omega_rad_s[newest_index]);
    }
#endif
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
            g_runtime.raw_counts[channel] = g_runtime.unfiltered_raw_counts[channel];
        }
    }

    g_runtime.state.raw_adc = g_runtime.raw_counts[0];
    update_battery_voltage(now_ms, false);
    g_runtime.state.is_calibrated = calibration.valid;

    spm_signal_pipeline_input_t pipeline_input = {};
    for (uint8_t channel = 0u; channel < calibration.channel_count; ++channel) {
        pipeline_input.raw_counts[channel] = g_runtime.raw_counts[channel];
    }
    pipeline_input.channel_count = calibration.channel_count;
    pipeline_input.calibration = &calibration;
    pipeline_input.temperature_c = g_runtime.state.temperature_c;
    pipeline_input.cadence_rpm = g_runtime.state.cadence_rpm;
    pipeline_input.vibration_g = g_runtime.cadence_estimate.vibration_g;
    pipeline_input.moving = g_runtime.state.is_moving;
    pipeline_input.shock_detected = g_runtime.cadence_estimate.shock_detected;
    pipeline_input.measurement_valid = measurement_motion_ready(now_ms) &&
        measurement_temperature_ready(calibration, now_ms);
    pipeline_input.zero_tracking_allowed = !g_zero_capture_active &&
        !g_runtime.calibration_session.active && stationary_motion_verified(millis()) &&
        (!calibration_uses_temperature(calibration) || zero_temperature_available(millis()));
    pipeline_input.timestamp_ms = now_ms;
#if SPM_HAS_MPU6050
    pipeline_input.angular_velocity_valid = true;
    const bool omega_ok = select_power_omega(newest_index, pipeline_input.angular_velocity_rad_s);
    /* 转动中找不到可信配对就判测量无效，不回退到平均踏频，也不把 ADC 标成掉线。 */
    pipeline_input.measurement_valid = pipeline_input.measurement_valid && omega_ok;
#endif

    g_runtime.measurement_valid = spm_signal_pipeline_update(
        &g_runtime.signal_pipeline,
        &pipeline_input,
        &g_runtime.torque_result,
        &g_runtime.signal_output);

    if (g_runtime.measurement_valid) {
        g_runtime.state.filtered_adc = g_runtime.torque_result.fused_counts;
        g_runtime.state.torque_nm = g_runtime.signal_output.torque_nm;
        g_runtime.state.power_w = g_runtime.signal_output.published_power_w;
    } else {
        g_runtime.state.filtered_adc = 0.0f;
        g_runtime.state.torque_nm = 0.0f;
        g_runtime.state.power_w = 0.0f;
    }
    g_runtime.state.cumulative_crank_revolutions = g_runtime.cadence.cumulative_revolutions;
    g_runtime.state.last_crank_event_time_1_1024s = g_runtime.cadence.last_event_time_1_1024s;

    append_zero_sample();
    record_acquisition_timing(acquisition_started_us);
    return true;
}

void notify_cycling_power()
{
    /* 标准 CPS 测量帧没有本项目的测量无效标志；无效时不发送，别用 0 W 占位。 */
    if (!measurement_output_valid(millis()) ||
        !g_runtime.calibration.valid || g_runtime.calibration_session.active ||
        !g_cps_measurement.notifyEnabled()) {
        return;
    }

    spm_ble_cps_measurement_payload_t payload = {};
    const int16_t power_w = clamp_i16(round_float_to_i32(g_runtime.state.power_w));

    if (spm_ble_cps_build_measurement_payload(
            power_w,
            g_runtime.state.cumulative_crank_revolutions,
            g_runtime.state.last_crank_event_time_1_1024s,
            &payload)) {
        uint16_t length = payload.length;
        ble_gatts_hvx_params_t hvx = {};
        hvx.handle = g_cps_measurement.handles().value_handle;
        hvx.type = BLE_GATT_HVX_NOTIFICATION;
        hvx.p_len = &length;
        hvx.p_data = payload.bytes;
        /* 队列满就丢弃这一帧实时测量并计数，不能排旧功率或阻塞等发送额度。 */
        if (sd_ble_gatts_hvx(Bluefruit.connHandle(), &hvx) != NRF_SUCCESS) {
            spm_saturating_increment(&g_cps_notify_dropped);
        }
    }
}

void emit_periodic_status(uint32_t now_ms)
{
    if (!SPM_ENABLE_DIAGNOSTIC_LOGS) return;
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
    Serial.print(g_runtime.state.power_w, 1);
#if SPM_HAS_MPU6050
    Serial.print(" imuId=0x");
    Serial.print(g_imu_identity, HEX);
    Serial.print(" imuTempC=");
    Serial.print(g_latest_imu_temperature_valid ? g_latest_imu_temperature_c : NAN, 2);
    Serial.print(" gyroDps=");
    Serial.print(g_latest_gyro_dps[0], 1);
    Serial.print(',');
    Serial.print(g_latest_gyro_dps[1], 1);
    Serial.print(',');
    Serial.print(g_latest_gyro_dps[2], 1);
    Serial.print(" imuAxis=");
    Serial.print(g_active_mpu6050_axis);
    Serial.print(" gyroNorm=");
    Serial.print(g_latest_gyro_magnitude_dps, 1);
    Serial.print(" imuMoving=");
    Serial.print(g_runtime.cadence_estimate.moving ? "yes" : "no");
    Serial.print(" maxBridgeSkewUs=");
    Serial.print(g_max_bridge_skew_us);
    Serial.print(" alignMiss=");
    Serial.print(g_power_alignment_misses);
    Serial.print(" alignHold=");
    Serial.print(g_power_alignment_holds);
#endif
    Serial.print(" maxAcqUs=");
    Serial.print(g_max_acquisition_us);
    Serial.print(" bleConnected=");
    Serial.print(Bluefruit.connected() ? "yes" : "no");
    Serial.print(" pubUs=");
    Serial.print(g_max_telemetry_publish_us);
    Serial.print(',');
    Serial.print(g_max_v2_publish_us);
    Serial.print(',');
    Serial.print(g_max_cadence_publish_us);
    Serial.print(" missedSlots=");
    Serial.println(g_missed_sample_slots);
}

void start_watchdog()
{
#if SPM_WATCHDOG_ENABLED
    /* 只在完整 setup 后启用；不接管启动器/其他模块已经占用的 WDT。
     * WDT 启动后不能随意关闭，因此此路径独立为 opt-in 编译环境，先做实机故障注入。 */
    if (nrf_wdt_started(NRF_WDT)) {
        g_watchdog_conflict = true;
        return;
    }
    nrf_wdt_behaviour_set(NRF_WDT, NRF_WDT_BEHAVIOUR_RUN_SLEEP);
    nrf_wdt_reload_value_set(NRF_WDT,
        static_cast<uint32_t>((static_cast<uint64_t>(SPM_WATCHDOG_TIMEOUT_MS) * 32768u) / 1000u));
    nrf_wdt_reload_request_enable(NRF_WDT, NRF_WDT_RR0);
    nrf_wdt_task_trigger(NRF_WDT, NRF_WDT_TASK_START);
    g_watchdog_started = true;
#endif
}

void feed_watchdog_after_tasks()
{
#if SPM_WATCHDOG_ENABLED
#if SPM_HAS_MPU6050
    const uint32_t imu_attempt_ms = g_last_imu_attempt_ms;
#else
    const uint32_t imu_attempt_ms = 0u;
#endif
    if (g_watchdog_started && spm_watchdog_tasks_fresh(millis(), g_last_sample_ms,
        imu_attempt_ms, SPM_HAS_MPU6050 != 0, SPM_WATCHDOG_TASK_STALE_MS)) {
        nrf_wdt_reload_request_set(NRF_WDT, NRF_WDT_RR0);
    }
#endif
}

}  // namespace

void setup()
{
    g_reset_reason = NRF_POWER->RESETREAS;
    NRF_POWER->RESETREAS = g_reset_reason; // W1C：保留本次快照后清硬件粘滞位。
    Serial.begin(115200);
    pinMode(SPM_PIN_STATUS_LED, OUTPUT);
    digitalWrite(SPM_PIN_STATUS_LED, LOW);

    g_runtime.calibration = spm_calibration_default();
    spm_calibration_session_init(&g_runtime.calibration_session);
    spm_signal_pipeline_init(&g_runtime.signal_pipeline);
    spm_temperature_filter_init(
        &g_runtime.temperature_filter, SPM_DEFAULT_TEMPERATURE_REF_C);
    spm_cadence_init(&g_runtime.cadence);
    spm_imu_cadence_init(&g_runtime.imu_cadence);
    spm_imu_rotation_axis_init(&g_runtime.imu_rotation_axis);
    g_runtime.state.temperature_c = SPM_DEFAULT_TEMPERATURE_REF_C;

    g_runtime.calibration_storage_available = InternalFS.begin();
    if (g_runtime.calibration_storage_available && load_calibration()) {
        Serial.println("[SPM] Valid calibration loaded from redundant flash slots.");
    } else {
        Serial.println("[SPM] No valid calibration. BLE will not publish measurement until calibrated.");
    }

    if (SPM_PIN_BATTERY_ADC >= 0) {
        analogReadResolution(12);
        update_battery_voltage(millis(), true);
    }

#if SPM_ADC_BACKEND == SPM_ADC_BACKEND_ADS1220
    if (is_board_adc_configured() && !configure_ads1220()) {
        Serial.println("[SPM] ADS1220 init/configuration readback failed; power output is locked.");
    }
#endif

#if SPM_HAS_MPU6050
    g_mpu6050_available = configure_mpu6050();
    Serial.println(g_mpu6050_available
                       ? "[SPM] MPU6050 magnet-free cadence enabled; keep crank still for one second."
                       : "[SPM] MPU6050 not detected; cadence and power output remain zero.");
#endif

    setup_ble_cycling_power();
#if SPM_HAS_MPU6050
    g_last_imu_task_us = micros();
    g_imu_rate_window_ms = millis();
    g_imu_task_enabled = true;
#endif
    digitalWrite(SPM_PIN_STATUS_LED, HIGH);

    if (!is_board_adc_configured()) {
        Serial.println("[SPM] ADC board profile is not configured; safe idle mode is active.");
    }
    /* 从 setup 完成时建立采样相位，不把初始化耗时误计成运行中的漏采样。 */
    g_last_sample_us = micros();
    g_last_sample_ms = millis();
    start_watchdog();
}

/* 主循环先处理采样，再发布快照与控制响应。
 * micros/millis 都会回卷，间隔判断使用无符号差值，不比较绝对时间大小。
 * 过期时隙只计数并跳过，禁止连续补采“过去的数据”后误认为没有漏采。 */
void loop()
{
    const uint32_t loop_started_us = micros();
    service_control_session();
    service_imu_task();
    const uint32_t now_ms = millis();
    const uint32_t now_us = micros();
    check_zero_capture_timeout(now_ms);

    if ((now_us - g_last_sample_us) >= kSampleIntervalUs) {
        /* 保留 40 ms 相位并一次跳过全部过期时隙，避免 loop 抖动逐步拖低实际采样率。 */
        const uint32_t elapsed_us = now_us - g_last_sample_us;
        const uint32_t elapsed_slots = elapsed_us / kSampleIntervalUs;
        const bool missed_schedule_slot = elapsed_slots > 1u;
        spm_schedule_record(&g_sample_schedule, elapsed_slots);
        g_missed_sample_slots = g_sample_schedule.missed;
        g_last_sample_us += (elapsed_us / kSampleIntervalUs) * kSampleIntervalUs;
        if ((now_ms - g_last_sample_ms) > SPM_IMU_MAX_SAMPLE_GAP_MS) {
            abort_zero_capture(static_cast<uint8_t>(0xD0u + SPM_ZERO_CAPTURE_SAMPLE_GAP));
            invalidate_measurement_history();
        }
        g_last_sample_ms = now_ms;
        sample_and_update_power(now_ms);
        service_imu_task();
        if (missed_schedule_slot) g_sampling_overrun = true;
    }

    if ((now_ms - g_last_notify_ms) >= kMeasurementNotifyIntervalMs) {
        g_last_notify_ms = now_ms;
        notify_cycling_power();
        service_imu_task();
        uint32_t publish_started_us = micros();
        publish_spm_telemetry();
        service_imu_task();
        uint32_t publish_elapsed_us = micros() - publish_started_us;
        if (publish_elapsed_us > g_max_telemetry_publish_us) {
            g_max_telemetry_publish_us = publish_elapsed_us;
        }
        publish_started_us = micros();
        publish_spm_v2_diagnostics();
        publish_runtime_diagnostics();
        service_imu_task();
        publish_elapsed_us = micros() - publish_started_us;
        if (publish_elapsed_us > g_max_v2_publish_us) {
            g_max_v2_publish_us = publish_elapsed_us;
        }
        publish_started_us = micros();
        publish_compact_cadence_diagnostics();
        service_imu_task();
        publish_elapsed_us = micros() - publish_started_us;
        if (publish_elapsed_us > g_max_cadence_publish_us) {
            g_max_cadence_publish_us = publish_elapsed_us;
        }
    }

    const uint32_t control_started_us = micros();
    service_control_request();
    service_imu_task();
    service_control_indications();
    const uint32_t control_elapsed_us = micros() - control_started_us;
    if (control_elapsed_us > g_max_control_service_us) g_max_control_service_us = control_elapsed_us;
    emit_periodic_status(now_ms);
    service_imu_task();
    const uint32_t loop_elapsed_us = micros() - loop_started_us;
    if (loop_elapsed_us > g_max_loop_us) g_max_loop_us = loop_elapsed_us;
    feed_watchdog_after_tasks();
}
