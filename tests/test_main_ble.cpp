/* 编译实际 main.cpp，只有硬件/SoftDevice 是替身。这里不模拟射频或真实 I2C 时序。 */
#include <cassert>
#include <cstdio>
#include "../pla/src/main.cpp"

uint32_t mock_us = 100000u;
MockSerial Serial;
MockWire Wire;
MockPower mock_power;
MockFs InternalFS;
MockBluefruit Bluefruit;
uint16_t mock_att_status = 0u;
uint32_t mock_att_result = NRF_SUCCESS, mock_hvx_result = NRF_SUCCESS, mock_hvx_calls = 0u;
std::vector<uint8_t> mock_hvx_payload;

static void connection_event(uint16_t id)
{
    ble_evt_t event = {};
    event.header.evt_id = id;
    event.evt.gap_evt.conn_handle = 1u;
    ble_event_callback(&event);
    service_control_session();
}

static void authorize_private(uint8_t opcode)
{
    ble_gatts_evt_write_t request = {};
    request.len = static_cast<uint16_t>(spm_protocol_build_frame(SPM_PROTOCOL_MESSAGE_CONTROL_REQUEST,
        17u, millis(), &opcode, 1u, request.data, sizeof(request.data)));
    control_write_authorize_callback(1u, &g_spm_control, &request);
}

static void confirm(uint16_t handle)
{
    ble_evt_t event = {};
    event.header.evt_id = BLE_GATTS_EVT_HVC;
    event.evt.gatts_evt.conn_handle = 1u;
    event.evt.gatts_evt.params.hvc.handle = handle;
    ble_event_callback(&event);
}

static void stage_preview_power()
{
    assert(spm_calibration_session_begin(&g_runtime.calibration_session, &g_runtime.calibration, 42u));
    g_runtime.adc_available = g_runtime.measurement_valid = true;
    g_runtime.history_count = 3u;
    g_runtime.state.power_w = 640.0f;
}

static void observe_fresh_imu()
{
    g_mpu6050_available = true;
    g_runtime.imu_cadence.calibrated = true;
    g_runtime.imu_cadence.last_sample_ms = millis();
    g_runtime.imu_rotation_axis.bias_calibrated = true;
}

static void test_power_uses_median_frame_omega()
{
    float omega = 0.0f;
    g_runtime.state.angular_velocity_rad_s = 10.0f;
    g_runtime.history_count = 2u;
    g_runtime.history_omega_rad_s[0] = 8.0f;
    g_runtime.history_omega_match[0] = SPM_IMU_OMEGA_MATCHED;
    assert(select_power_omega(0u, omega) && omega == 8.0f);
    g_runtime.history_count = kMedianHistoryLength;
    g_runtime.history_omega_rad_s[2] = 6.0f;
    g_runtime.history_omega_match[2] = SPM_IMU_OMEGA_HELD;
    assert(select_power_omega(0u, omega) && omega == 6.0f && g_power_alignment_holds == 1u);
    g_runtime.history_omega_match[2] = SPM_IMU_OMEGA_UNAVAILABLE;
    assert(!select_power_omega(0u, omega) && g_power_alignment_misses == 1u);
    g_runtime.state.angular_velocity_rad_s = 0.0f;
    assert(select_power_omega(0u, omega) && omega == 0.0f);
    invalidate_measurement_history();
    puts("MEDIAN_FRAME_OMEGA_PASS");
}

int main()
{
    test_power_uses_median_frame_omega();
    g_runtime.calibration = spm_calibration_default();
    spm_calibration_session_init(&g_runtime.calibration_session);
    setup_ble_cycling_power();
    assert(!g_battery_service.begun); // 未接检测线不能把 0% 当作实测电量。
    assert(g_spm_control.authorize && g_cps_control_point.authorize && g_spm_command.authorize);
    g_runtime.unfiltered_raw_counts[0] = 1111;
    g_runtime.unfiltered_raw_counts[1] = -2222;
    publish_spm_v2_diagnostics();
    publish_spm_v2_diagnostics();
    spm_protocol_frame_t parsed = {};
    for (uint8_t channel = 0u; channel < 2u; ++channel) {
        const auto &characteristic = g_spm_channel_diagnostics[channel];
        assert(characteristic.properties == CHR_PROPS_READ);
        assert(spm_protocol_parse_frame(characteristic.value.data(), characteristic.value.size(), &parsed));
        assert(parsed.type == SPM_PROTOCOL_MESSAGE_CHANNEL && parsed.payload[0] == channel);
        assert(get_i32_le(parsed.payload + 2) == (channel == 0u ? 1111 : -2222));
        printf("CHANNEL%u ", channel);
        for (const auto byte : characteristic.value) printf("%02x", byte);
        printf("\n");
    }
    assert(spm_protocol_parse_frame(g_spm_diagnostics.value.data(), g_spm_diagnostics.value.size(), &parsed));
    assert(parsed.type == SPM_PROTOCOL_MESSAGE_STATUS); // CHANNEL 不能覆盖 STATUS。
    g_sample_schedule.max_missed_burst = 3u;
    publish_runtime_diagnostics();
    assert(spm_protocol_parse_frame(g_spm_runtime_diagnostics.value.data(), g_spm_runtime_diagnostics.value.size(), &parsed));
    assert(parsed.type == SPM_PROTOCOL_MESSAGE_RUNTIME && parsed.payload_length == 54u);

    connection_event(BLE_GAP_EVT_CONNECTED);
    assert(g_cps_measurement.read_permission == SECMODE_OPEN);
    assert((g_cps_feature.value == std::vector<uint8_t>{0x08, 0x02, 0x11, 0x00}));
    for (BLECharacteristic *control : {&g_spm_control, &g_cps_control_point, &g_spm_command}) {
        assert(control->write_permission == SECMODE_ENC_NO_MITM);
        ble_gatts_evt_write_t req = {};
        req.len = 1u;
        control->authorize(1u, control, &req);
        assert(mock_att_status == BLE_GATT_STATUS_ATTERR_INSUF_ENCRYPTION && !g_control_mailbox.busy);
    }
    Bluefruit.link.encrypted = true;
    for (BLECharacteristic *control : {&g_spm_control, &g_cps_control_point, &g_spm_command}) {
        ble_gatts_evt_write_t req = {};
        req.len = 1u;
        control->authorize(1u, control, &req);
        assert(mock_att_status == BLE_GATT_STATUS_ATTERR_INSUF_AUTHENTICATION && !g_control_mailbox.busy);
    }
    Bluefruit.link.is_bonded = true;
    authorize_private(SPM_PROTOCOL_CONTROL_BEGIN_CANDIDATE);
    assert(mock_att_status == BLE_GATT_STATUS_SUCCESS);
    assert(!g_runtime.calibration_session.active); // BLE 回调不能提前执行标定。
    service_control_request();
    assert(g_runtime.calibration_session.active && g_spm_response_count == 1u);
    authorize_private(SPM_PROTOCOL_CONTROL_ROLLBACK_CANDIDATE);
    assert(mock_att_status == 0x80u);
    service_control_request();
    assert(g_runtime.calibration_session.active && g_spm_response_count == 1u);

    mock_hvx_result = NRF_ERROR_RESOURCES;
    service_control_indications();
    assert(!g_indication_pending && g_control_mailbox.busy && g_spm_response_count == 1u);
    mock_hvx_result = NRF_SUCCESS;
    mock_us += 21000u;
    const uint32_t before = mock_us;
    service_control_indications();
    assert(mock_us == before && g_indication_pending);
    confirm(999u);
    service_control_indications();
    assert(g_control_mailbox.busy && g_spm_response_count == 1u);
    confirm(g_spm_control.handles().value_handle);
    // 手机确认后可能立刻发送下一条命令，不能因主循环尚未出队而误报 BUSY。
    authorize_private(SPM_PROTOCOL_CONTROL_GET_AUDIT);
    assert(mock_att_status == BLE_GATT_STATUS_SUCCESS);
    service_control_request();
    assert(g_spm_response_count == 2u);
    service_control_indications();
    assert(g_control_mailbox.busy && g_spm_response_count == 1u);
    mock_us += 21000u;
    service_control_indications();
    confirm(g_spm_control.handles().value_handle);
    service_control_indications();
    assert(!g_control_mailbox.busy && g_spm_response_count == 0u);

    Bluefruit.link.mtu = 23u;
    authorize_private(SPM_PROTOCOL_CONTROL_ROLLBACK_CANDIDATE);
    assert(mock_att_status == BLE_GATT_STATUS_ATTERR_INVALID_ATT_VAL_LENGTH && !g_control_mailbox.busy);
    Bluefruit.link.mtu = 128u;
    g_spm_control.subscribed = false;
    authorize_private(SPM_PROTOCOL_CONTROL_ROLLBACK_CANDIDATE);
    assert(mock_att_status == 0x81u && g_runtime.calibration_session.active);
    g_spm_control.subscribed = true;
    mock_att_result = 1u;
    authorize_private(SPM_PROTOCOL_CONTROL_ROLLBACK_CANDIDATE);
    assert(!g_control_mailbox.busy);
    service_control_request();
    assert(g_runtime.calibration_session.active); // ATT 授权回复失败，不能执行请求。
    mock_att_result = NRF_SUCCESS;

    authorize_private(SPM_PROTOCOL_CONTROL_GET_AUDIT);
    service_control_request();
    mock_us += 21000u;
    service_control_indications();
    mock_us += 4001000u;
    service_control_indications();
    assert(g_indication_timeouts == 1u && Bluefruit.disconnect_calls == 1u);
    assert(g_control_mailbox.busy); // 结果未知不自动重发、不释放新事务。
    connection_event(BLE_GAP_EVT_DISCONNECTED);
    connection_event(BLE_GAP_EVT_CONNECTED);
    assert(!g_runtime.calibration_session.active && !g_control_mailbox.busy && g_spm_response_count == 0u);
    authorize_private(SPM_PROTOCOL_CONTROL_BEGIN_CANDIDATE);
    connection_event(BLE_GAP_EVT_DISCONNECTED);
    connection_event(BLE_GAP_EVT_CONNECTED);
    service_control_request();
    assert(!g_runtime.calibration_session.active); // 旧连接已接收但未执行的请求必须丢弃。

    // 断线发生在采集末尾时，旧归零也不能等下一轮主循环才停止。
    start_zero_capture(false);
    ble_evt_t disconnected = {};
    disconnected.header.evt_id = BLE_GAP_EVT_DISCONNECTED;
    disconnected.evt.gap_evt.conn_handle = 1u;
    ble_event_callback(&disconnected);
    finish_zero_capture();
    assert(!g_zero_capture_active && g_zero_capture_count == 0u);
    service_control_session();

    g_runtime.adc_available = g_runtime.measurement_valid = g_runtime.calibration.valid = true;
    observe_fresh_imu();
    mock_hvx_result = NRF_ERROR_RESOURCES;
    notify_cycling_power();
    assert(g_cps_notify_dropped == 1u);

    // 重连、主动回滚都可能发生在 BLE 发布前，不能发送候选标定下的旧功率。
    connection_event(BLE_GAP_EVT_CONNECTED);
    stage_preview_power();
    connection_event(BLE_GAP_EVT_DISCONNECTED);
    connection_event(BLE_GAP_EVT_CONNECTED);
    uint32_t hvx_before = mock_hvx_calls;
    notify_cycling_power();
    const bool disconnect_safe = mock_hvx_calls == hvx_before &&
        !g_runtime.measurement_valid && g_runtime.history_count == 0u;

    stage_preview_power();
    authorize_private(SPM_PROTOCOL_CONTROL_ROLLBACK_CANDIDATE);
    assert(mock_att_status == BLE_GATT_STATUS_SUCCESS);
    service_control_request();
    hvx_before = mock_hvx_calls;
    notify_cycling_power();
    const bool rollback_safe = !g_runtime.calibration_session.active &&
        mock_hvx_calls == hvx_before && !g_runtime.measurement_valid;

    // 温度采样时刻允许为 0，重复使用缓存不能推迟 100 ms 过期时间。
    mock_us = 0u;
    g_runtime.calibration.zero_temp_coeff_count_per_c[0] = 4.0f;
    g_latest_imu_temperature_c = 26.0f;
    g_latest_imu_temperature_valid = true;
    update_temperature_state(millis(), g_runtime.calibration);
    mock_us = SPM_IMU_MAX_SAMPLE_GAP_MS * 1000u;
    update_temperature_state(millis(), g_runtime.calibration);
    assert(zero_temperature_available(millis()));
    mock_us += 1000u;
    g_runtime.measurement_valid = true;
    g_runtime.state.power_w = 321.0f;
    g_runtime.state.torque_nm = 20.0f;
    observe_fresh_imu();
    hvx_before = mock_hvx_calls;
    notify_cycling_power();
    publish_spm_telemetry();
    const bool temperature_publish_safe = mock_hvx_calls == hvx_before &&
        (get_u16_le(g_spm_telemetry.value.data() + 2) & kSpmTelemetryFlagMeasurementInvalid) != 0u &&
        get_u16_le(g_spm_telemetry.value.data() + 4) == 0u &&
        get_u16_le(g_spm_telemetry.value.data() + 8) == 0u;
    update_temperature_state(millis(), g_runtime.calibration);
    const bool temperature_cache_safe = !zero_temperature_available(millis()) &&
        g_runtime.temperature_filter.stale && g_runtime.temperature_filter.last_valid_ms == 0u;
    printf("REGRESSION disconnect=%d rollback=%d temp_publish=%d temp_cache=%d\n",
        disconnect_safe, rollback_safe, temperature_publish_safe, temperature_cache_safe);
    assert(disconnect_safe && rollback_safe && temperature_publish_safe && temperature_cache_safe);

    // 未启用温补的标定仍可使用；温度过期不能无条件锁住全部输出。
    g_runtime.calibration.zero_temp_coeff_count_per_c[0] = 0.0f;
    mock_hvx_result = NRF_SUCCESS;
    g_runtime.state.cumulative_crank_revolutions = 0x12345u;
    g_runtime.state.last_crank_event_time_1_1024s = 0x6789u;
    hvx_before = mock_hvx_calls;
    notify_cycling_power();
    assert(mock_hvx_calls == hvx_before + 1u);
    assert((mock_hvx_payload == std::vector<uint8_t>{0x20, 0, 0x41, 1, 0x45, 0x23, 0x89, 0x67}));
    printf("CPS ");
    for (const auto byte : mock_hvx_payload) printf("%02x", byte);
    printf("\n");
    g_runtime.torque_result.used_channels = 2u;
    g_runtime.torque_result.used_channel_mask = 0x03u;
    publish_spm_telemetry();
    assert(g_spm_telemetry.value.at(19) == 2u); // byte19 是数量，不是 0x03。
    publish_spm_v2_diagnostics();
    assert(spm_protocol_parse_frame(g_spm_diagnostics.value.data(), g_spm_diagnostics.value.size(), &parsed));
    assert(parsed.type == SPM_PROTOCOL_MESSAGE_STATUS && parsed.payload[19] == 2u);

    // 新读数恢复温补；用真实采样时刻跨过 uint32_t 回卷测试。
    g_runtime.calibration.zero_temp_coeff_count_per_c[0] = 4.0f;
    spm_temperature_filter_init(&g_runtime.temperature_filter, 25.0f);
    g_latest_imu_temperature_ms = UINT32_MAX - 10u;
    update_temperature_state(10u, g_runtime.calibration);
    assert(measurement_temperature_ready(g_runtime.calibration, 10u));
    assert(g_runtime.temperature_filter.last_valid_ms == UINT32_MAX - 10u);
    assert(!measurement_temperature_ready(g_runtime.calibration, 90u));

    g_latest_imu_temperature_ms = millis();
    update_temperature_state(millis(), g_runtime.calibration);
    assert(measurement_temperature_ready(g_runtime.calibration, millis()));
    hvx_before = mock_hvx_calls;
    notify_cycling_power();
    assert(mock_hvx_calls == hvx_before + 1u);

    // 即使 ADC 与标定仍有效，IMU 消失/过期也不能作为可信 0 W 发布。
    g_runtime.calibration.zero_temp_coeff_count_per_c[0] = 0.0f;
    g_runtime.state.power_w = 0.0f;
    hvx_before = mock_hvx_calls;
    g_mpu6050_available = false;
    notify_cycling_power();
    publish_spm_telemetry();
    assert(mock_hvx_calls == hvx_before && g_runtime.adc_available);
    assert((get_u16_le(g_spm_telemetry.value.data() + 2) & kSpmTelemetryFlagMeasurementInvalid) != 0u);
    g_mpu6050_available = true;
    mock_us += (SPM_IMU_MAX_SAMPLE_GAP_MS + 1u) * 1000u;
    notify_cycling_power();
    assert(mock_hvx_calls == hvx_before);
    observe_fresh_imu();
    notify_cycling_power();
    assert(mock_hvx_calls == hvx_before + 1u);
    puts("IMU_INVALID_ZERO_PASS");
    puts("MAIN_BLE_PASS");
    return 0;
}
