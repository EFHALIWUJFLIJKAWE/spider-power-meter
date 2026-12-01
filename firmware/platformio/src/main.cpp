#include <Arduino.h>
#include <InternalFileSystem.h>
#include <bluefruit.h>

extern "C" {
#include "app_config.h"
#include "ble_cps.h"
#include "calibration.h"
#include "cadence_calc.h"
#include "filters.h"
#include "power_calc.h"
#include "power_meter_state.h"
#include "settings_storage.h"
#include "torque_calc.h"
}

#include "spm_board_profile.h"

namespace {

constexpr uint32_t kSampleIntervalMs = 1000u / SPM_STRAIN_ADC_SAMPLE_RATE_HZ;
constexpr uint32_t kMeasurementNotifyIntervalMs = 250u;
constexpr uint32_t kStatusLogIntervalMs = 5000u;
constexpr uint8_t kMedianHistoryLength = 3u;
constexpr uint32_t kCalibrationRecordMagic = 0x53434C31u;  // "SCL1"
constexpr uint16_t kCalibrationRecordVersion = 1u;

/* Cycling Power Control Point 的标准操作码与响应码。 */
constexpr uint8_t kCpsOpcodeStartOffsetCompensation = 0x0Cu;
constexpr uint8_t kCpsOpcodeResponseCode = 0x20u;
constexpr uint8_t kCpsResultSuccess = 0x01u;
constexpr uint8_t kCpsResultOpNotSupported = 0x02u;
constexpr uint8_t kCpsResultOperationFailed = 0x04u;

/* Cycling Power Feature bit 3：支持曲柄累计转数与事件时间字段。 */
constexpr uint32_t kCpsFeatureCrankRevolutionData = (1u << 3);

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
};

struct Runtime {
    spm_power_meter_state_t state;
    spm_calibration_t calibration;
    spm_lowpass_filter_t torque_filter;
    spm_cadence_tracker_t cadence;
    spm_torque_result_t torque_result;
    int32_t raw_counts[SPM_STRAIN_ADC_MAX_CHANNELS];
    int32_t history[SPM_STRAIN_ADC_MAX_CHANNELS][kMedianHistoryLength];
    uint8_t history_count;
    uint8_t history_index;
    bool adc_available;
    bool calibration_storage_available;
    uint32_t calibration_sequence;
};

Runtime g_runtime = {};

/* ISR 只记录事件。浮点计算、闪存写入和 BLE 回复都留在主循环处理，防止中断阻塞。 */
volatile bool g_cadence_event_pending = false;
volatile uint32_t g_cadence_event_ms = 0u;
volatile uint32_t g_last_cadence_edge_us = 0u;

bool g_zero_capture_active = false;
size_t g_zero_capture_count = 0u;
int32_t g_zero_samples[SPM_ZERO_CALIBRATION_SAMPLES * SPM_STRAIN_ADC_MAX_CHANNELS] = {};

bool g_control_response_pending = false;
uint8_t g_control_response_request_opcode = 0u;
uint8_t g_control_response_result = kCpsResultOperationFailed;

uint32_t g_last_sample_ms = 0u;
uint32_t g_last_notify_ms = 0u;
uint32_t g_last_status_log_ms = 0u;

BLEService g_cps_service(UUID16_SVC_CYCLING_POWER);
BLECharacteristic g_cps_measurement(UUID16_CHR_CYCLING_POWER_MEASUREMENT);
BLECharacteristic g_cps_feature(UUID16_CHR_CYCLING_POWER_FEATURE);
BLECharacteristic g_cps_sensor_location(UUID16_CHR_SENSOR_LOCATION);
BLECharacteristic g_cps_control_point(UUID16_CHR_CYCLING_POWER_CONTROL_POINT);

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
           record.calibration.valid;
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

void start_zero_capture()
{
    g_zero_capture_count = 0u;
    g_zero_capture_active = true;
}

void finish_zero_capture()
{
    const spm_calibration_t previous_calibration = g_runtime.calibration;
    spm_calibration_t candidate = g_runtime.calibration;
    spm_zero_quality_t qualities[SPM_STRAIN_ADC_MAX_CHANNELS] = {};
    const spm_calibration_status_t result = spm_calibration_update_zero_multi(
        &candidate,
        g_zero_samples,
        g_zero_capture_count,
        candidate.channel_count,
        qualities);

    g_zero_capture_active = false;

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
        g_zero_capture_count * g_runtime.calibration.channel_count];
    for (uint8_t channel = 0; channel < g_runtime.calibration.channel_count; ++channel) {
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

    /* 车在转动、ADC 离线或正在处理上一个请求时，不允许覆盖有效零点。 */
    if (!g_runtime.calibration.valid || !g_runtime.adc_available || g_zero_capture_active ||
        g_runtime.cadence.cadence_rpm > 0.5f) {
        queue_control_response(request_opcode, kCpsResultOperationFailed);
        return;
    }

    start_zero_capture();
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

    Bluefruit.Advertising.addFlags(BLE_GAP_ADV_FLAGS_LE_ONLY_GENERAL_DISC_MODE);
    Bluefruit.Advertising.addTxPower();
    Bluefruit.Advertising.addService(g_cps_service);
    Bluefruit.ScanResponse.addName();
    Bluefruit.Advertising.restartOnDisconnect(true);
    Bluefruit.Advertising.setInterval(32u, 244u);
    Bluefruit.Advertising.setFastTimeout(30u);
    Bluefruit.Advertising.start(0u);
}

bool sample_and_update_power(uint32_t now_ms)
{
    bool frame_valid = true;

    for (uint8_t channel = 0; channel < g_runtime.calibration.channel_count; ++channel) {
        int32_t raw = 0;
        if (!read_strain_adc(channel, &raw)) {
            frame_valid = false;
            break;
        }
        g_runtime.history[channel][g_runtime.history_index] = raw;
    }

    if (!frame_valid) {
        g_runtime.adc_available = false;
        g_runtime.state.power_w = 0.0f;
        return false;
    }

    g_runtime.adc_available = true;
    if (g_runtime.history_count < kMedianHistoryLength) {
        ++g_runtime.history_count;
    }
    g_runtime.history_index = (g_runtime.history_index + 1u) % kMedianHistoryLength;

    for (uint8_t channel = 0; channel < g_runtime.calibration.channel_count; ++channel) {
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
    g_runtime.state.is_calibrated = g_runtime.calibration.valid;
    spm_cadence_update_timeout(&g_runtime.cadence, now_ms, SPM_STATIC_POWER_ZERO_TIMEOUT_MS);

    if (spm_torque_from_channels(
            g_runtime.raw_counts,
            g_runtime.calibration.channel_count,
            &g_runtime.calibration,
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
    if (!g_runtime.adc_available || !g_runtime.calibration.valid ||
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
    Serial.print(g_runtime.calibration.valid ? "yes" : "no");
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
    }

    send_pending_control_response();
    emit_periodic_status(now_ms);
}
