#pragma once
#include "Arduino.h"
#include <cassert>
#include <vector>
#define BLE_CONN_HANDLE_INVALID 0xffffu
#define BLE_GATT_HANDLE_INVALID 0u
#define BLE_GAP_EVT_CONNECTED 1u
#define BLE_GAP_EVT_DISCONNECTED 2u
#define BLE_GATTS_EVT_HVC 3u
#define BLE_GATTS_OP_WRITE_REQ 1u
#define BLE_GATTS_AUTHORIZE_TYPE_WRITE 1u
#define BLE_GATT_HVX_INDICATION 2u
#define BLE_GATT_HVX_NOTIFICATION 1u
#define BLE_GATT_STATUS_SUCCESS 0u
#define BLE_GATT_STATUS_ATTERR_INVALID_ATT_VAL_LENGTH 0x0du
#define BLE_GATT_STATUS_ATTERR_INSUF_AUTHENTICATION 0x0105u
#define BLE_GATT_STATUS_ATTERR_INSUF_ENCRYPTION 0x010fu
#define NRF_SUCCESS 0u
#define NRF_ERROR_RESOURCES 19u
#define NRF_ERROR_BUSY 17u
#define SECMODE_OPEN 1u
#define SECMODE_NO_ACCESS 0u
#define SECMODE_ENC_NO_MITM 0x21u
#define CHR_PROPS_READ 2u
#define CHR_PROPS_WRITE_WO_RESP 4u
#define CHR_PROPS_WRITE 8u
#define CHR_PROPS_NOTIFY 16u
#define CHR_PROPS_INDICATE 32u
#define UUID16_SVC_CYCLING_POWER 0x1818u
#define UUID16_CHR_CYCLING_POWER_MEASUREMENT 0x2a63u
#define UUID16_CHR_CYCLING_POWER_FEATURE 0x2a65u
#define UUID16_CHR_SENSOR_LOCATION 0x2a5du
#define UUID16_CHR_CYCLING_POWER_CONTROL_POINT 0x2a66u
#define UUID16_SVC_BATTERY 0x180fu
#define UUID16_CHR_BATTERY_LEVEL 0x2a19u
#define BLE_GAP_ADV_FLAGS_LE_ONLY_GENERAL_DISC_MODE 6u
struct ble_gatts_evt_write_t { uint8_t op = 1; uint16_t offset = 0, len = 0; uint8_t data[64] = {}; };
struct ble_gatts_authorize_params_t { uint16_t gatt_status = 0; };
struct ble_gatts_rw_authorize_reply_params_t { uint8_t type = 0; struct { ble_gatts_authorize_params_t write; } params; };
struct ble_gatts_hvx_params_t { uint16_t handle = 0; uint8_t type = 0; uint16_t *p_len = nullptr; const uint8_t *p_data = nullptr; };
struct ble_evt_t {
    struct { uint16_t evt_id = 0; } header;
    struct {
        struct { uint16_t conn_handle = 0; } gap_evt;
        struct { uint16_t conn_handle = 0; struct { struct { uint16_t handle = 0; } hvc; } params; } gatts_evt;
    } evt;
};
struct BLEUuid { BLEUuid() {} BLEUuid(const char*) {} BLEUuid(uint16_t) {} };
struct BLEService { bool begun = false; BLEService(BLEUuid) {} void begin() { begun = true; } };
struct BLECharacteristic {
    using Authorize = void (*)(uint16_t, BLECharacteristic*, ble_gatts_evt_write_t*);
    Authorize authorize = nullptr;
    bool begun = false, subscribed = true;
    uint8_t properties = 0;
    uint8_t read_permission = 0u, write_permission = 0u;
    uint16_t value_handle = 0;
    std::vector<uint8_t> value;
    BLECharacteristic() {}
    BLECharacteristic(BLEUuid) {}
    void setUuid(BLEUuid) {}
    void setProperties(uint8_t p) { properties = p; }
    void setPermission(uint8_t read, uint8_t write) { read_permission = read; write_permission = write; }
    void setMaxLen(uint16_t) {}
    void setFixedLen(uint16_t) {}
    void setWriteAuthorizeCallback(Authorize callback, bool) { authorize = callback; }
    void begin() { static uint16_t next = 10; begun = true; value_handle = next++; }
    uint16_t write(const void *data, uint16_t size) {
        assert(begun);
        const auto *bytes = static_cast<const uint8_t*>(data);
        value.assign(bytes, bytes + size);
        return size;
    }
    void write8(uint8_t v) { write(&v, 1u); }
    void write32(uint32_t v) { write(&v, sizeof(v)); }
    bool notifyEnabled() { return subscribed; }
    bool indicateEnabled(uint16_t = 0) { return subscribed; }
    struct Handles { uint16_t value_handle; };
    Handles handles() { return {value_handle}; }
    bool indicate(const void*, uint16_t) { assert(!"blocking indicate must not be used"); return false; }
    bool notify(const void*, uint16_t) { assert(!"blocking notify must not be used"); return false; }
};
struct BLEConnection {
    uint16_t mtu = 128u;
    bool encrypted = false, is_bonded = false;
    uint16_t getMtu() { return mtu; }
    bool secured() { return encrypted; }
    bool bonded() { return is_bonded; }
};
struct MockBluefruit {
    uint16_t conn = 1u;
    uint32_t disconnect_calls = 0u;
    BLEConnection link;
    void begin(uint8_t, uint8_t) {}
    void setName(const char*) {}
    void setTxPower(int) {}
    void setEventCallback(void (*)(ble_evt_t*)) {}
    bool connected() { return true; }
    uint16_t connHandle() { return conn; }
    BLEConnection* Connection(uint16_t) { return &link; }
    void disconnect(uint16_t) { ++disconnect_calls; }
    struct {
        void setConnIntervalMS(uint16_t, uint16_t) {}
        void setConnSupervisionTimeoutMS(uint16_t) {}
    } Periph;
    struct {
        void addFlags(uint8_t) {}
        void addTxPower() {}
        void addService(BLEService&) {}
        void restartOnDisconnect(bool) {}
        void setInterval(uint16_t, uint16_t) {}
        void setFastTimeout(uint16_t) {}
        void start(uint16_t) {}
    } Advertising;
    struct { void addName() {} } ScanResponse;
};
extern MockBluefruit Bluefruit;
extern uint16_t mock_att_status;
extern uint32_t mock_att_result, mock_hvx_result, mock_hvx_calls;
extern std::vector<uint8_t> mock_hvx_payload;
inline uint32_t sd_ble_gatts_rw_authorize_reply(uint16_t, const ble_gatts_rw_authorize_reply_params_t *reply) {
    mock_att_status = reply->params.write.gatt_status;
    return mock_att_result;
}
inline uint32_t sd_ble_gatts_hvx(uint16_t, const ble_gatts_hvx_params_t* request) {
    ++mock_hvx_calls;
    mock_hvx_payload.assign(request->p_data, request->p_data + *request->p_len);
    return mock_hvx_result;
}
