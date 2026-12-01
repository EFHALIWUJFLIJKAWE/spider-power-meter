const {
  decodeLegacyTelemetry,
  decodeV2Frame,
  decodeCpsMeasurement,
  decodeCadenceDiagnostics,
  buildControlFrame
} = require("./protocol");

const DEFAULT_DEVICE_NAME = "Spider Power Meter";
const CPS_SERVICE = "00001818-0000-1000-8000-00805f9b34fb";
const CPS_MEASUREMENT = "00002a63-0000-1000-8000-00805f9b34fb";
const SPM_SERVICE = "8f4d0001-0f2a-4a90-8d4a-8c7a6b4d1000";
const SPM_TELEMETRY = "8f4d0002-0f2a-4a90-8d4a-8c7a6b4d1000";
const SPM_CAPABILITIES = "8f4d0004-0f2a-4a90-8d4a-8c7a6b4d1000";
const SPM_DIAGNOSTICS = "8f4d0005-0f2a-4a90-8d4a-8c7a6b4d1000";
const SPM_CONTROL = "8f4d0006-0f2a-4a90-8d4a-8c7a6b4d1000";
const SPM_CADENCE_DIAGNOSTICS = "8f4d0007-0f2a-4a90-8d4a-8c7a6b4d1000";

function isBluetoothAvailable() {
  return typeof wx !== "undefined" && typeof wx.openBluetoothAdapter === "function";
}

function normalizeUuid(value) {
  return String(value || "").toLowerCase().replace(/-/g, "");
}

function sameUuid(left, right) {
  const a = normalizeUuid(left);
  const b = normalizeUuid(right);
  if (a === b) return true;
  if (a.length <= 8) return b.startsWith(a.padStart(8, "0"));
  if (b.length <= 8) return a.startsWith(b.padStart(8, "0"));
  return false;
}

function callWx(method, options = {}) {
  return new Promise((resolve, reject) => {
    if (!isBluetoothAvailable() || typeof wx[method] !== "function") {
      reject(new Error(`当前环境不支持 wx.${method}`));
      return;
    }
    wx[method]({ ...options, success: resolve, fail: (error) => reject(new Error(error?.errMsg || `${method} 失败`)) });
  });
}

async function openBluetoothAdapter() {
  if (!isBluetoothAvailable()) return { ok: false, reason: "当前环境不支持微信 BLE API" };
  try {
    await callWx("openBluetoothAdapter", { mode: "central" });
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error.message };
  }
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startDiscovery(nameHint = "") {
  const adapter = await openBluetoothAdapter();
  if (!adapter.ok) return { ok: false, devices: [], reason: adapter.reason };

  const found = new Map();
  const accept = (device) => {
    const name = device.name || device.localName || "";
    const hint = String(nameHint || "").trim().toLowerCase();
    return !hint || name.toLowerCase().includes(hint) || device.deviceId === nameHint;
  };
  const onFound = (event) => (event.devices || []).forEach((device) => {
    if (device.deviceId && accept(device)) found.set(device.deviceId, device);
  });
  wx.onBluetoothDeviceFound(onFound);

  try {
    await callWx("startBluetoothDevicesDiscovery", { allowDuplicatesKey: false, powerLevel: "medium" });
    await wait(1200);
    const result = await callWx("getBluetoothDevices");
    (result.devices || []).forEach((device) => {
      if (device.deviceId && accept(device)) found.set(device.deviceId, device);
    });
    return { ok: true, devices: Array.from(found.values()) };
  } catch (error) {
    return { ok: false, devices: [], reason: error.message };
  } finally {
    try { await callWx("stopBluetoothDevicesDiscovery"); } catch (_) { /* already stopped */ }
    if (typeof wx.offBluetoothDeviceFound === "function") wx.offBluetoothDeviceFound(onFound);
  }
}

function findByUuid(items, uuid, key) {
  return (items || []).find((item) => sameUuid(item[key], uuid));
}

function createBleManager(handlers = {}) {
  const state = {
    spider: null,
    reference: null,
    lastSpider: null,
    subscriptions: new Map(),
    controlSequence: 1,
    cpsHistory: new Map(),
    spiderPollTimer: null,
    spiderPollBusy: false,
    spiderPollTick: 0
  };

  const stopSpiderPolling = () => {
    if (state.spiderPollTimer) clearInterval(state.spiderPollTimer);
    state.spiderPollTimer = null;
    state.spiderPollBusy = false;
    state.spiderPollTick = 0;
  };

  const startSpiderPolling = (link) => {
    stopSpiderPolling();
    if (!link?.spm || (!link.cadenceDiagnostics && !link.telemetry)) return;
    state.spiderPollTimer = setInterval(async () => {
      if (state.spider !== link || state.spiderPollBusy) return;
      state.spiderPollBusy = true;
      try {
        const characteristic = link.cadenceDiagnostics || link.telemetry;
        await callWx("readBLECharacteristicValue", {
          deviceId: link.deviceId,
          serviceId: link.spm.uuid,
          characteristicId: characteristic.uuid
        });
        state.spiderPollTick += 1;
        if (link.telemetry && link.cadenceDiagnostics && (state.spiderPollTick % 4) === 0) {
          await callWx("readBLECharacteristicValue", {
            deviceId: link.deviceId,
            serviceId: link.spm.uuid,
            characteristicId: link.telemetry.uuid
          });
        }
      } catch (_) {
        /* 断线状态由统一连接回调处理，轮询失败不制造重复提示。 */
      } finally {
        state.spiderPollBusy = false;
      }
    }, 250);
  };

  const emitState = (kind, status, detail = "") => {
    if (typeof handlers.onState === "function") handlers.onState({ kind, status, detail });
  };

  const subscribe = async (deviceId, serviceId, characteristicId, callback) => {
    const key = `${deviceId}|${normalizeUuid(serviceId)}|${normalizeUuid(characteristicId)}`;
    await callWx("notifyBLECharacteristicValueChange", {
      deviceId,
      serviceId,
      characteristicId,
      state: true
    });
    state.subscriptions.set(key, callback);
  };

  const onCharacteristic = (event) => {
    const key = `${event.deviceId}|${normalizeUuid(event.serviceId)}|${normalizeUuid(event.characteristicId)}`;
    const callback = state.subscriptions.get(key);
    if (callback) callback(event.value, event);
  };
  if (typeof wx !== "undefined" && typeof wx.onBLECharacteristicValueChange === "function") wx.onBLECharacteristicValueChange(onCharacteristic);

  const onConnectionStateChange = (event) => {
    if (event.connected) return;
    if (state.spider?.deviceId === event.deviceId) {
      stopSpiderPolling();
      state.lastSpider = { deviceId: state.spider.deviceId, name: state.spider.name };
      Array.from(state.subscriptions.keys()).filter((key) => key.startsWith(`${event.deviceId}|`))
        .forEach((key) => state.subscriptions.delete(key));
      state.spider = null;
      emitState("spider", "lost", "Spider 链路意外断开，正在准备重连");
    }
    if (state.reference?.deviceId === event.deviceId) {
      Array.from(state.subscriptions.keys()).filter((key) => key.startsWith(`${event.deviceId}|`))
        .forEach((key) => state.subscriptions.delete(key));
      state.reference = null;
      emitState("reference", "lost", "参考功率计链路已断开");
    }
  };
  if (typeof wx !== "undefined" && typeof wx.onBLEConnectionStateChange === "function") wx.onBLEConnectionStateChange(onConnectionStateChange);

  async function discoverCharacteristics(deviceId, serviceId) {
    const result = await callWx("getBLEDeviceCharacteristics", { deviceId, serviceId });
    return result.characteristics || [];
  }

  async function connectDevice(deviceId) {
    await callWx("createBLEConnection", { deviceId, timeout: 10000 });
    if (typeof wx.setBLEMTU === "function") {
      try { await callWx("setBLEMTU", { deviceId, mtu: 128 }); } catch (_) { /* iOS/旧微信使用系统协商值 */ }
    }
    const services = await callWx("getBLEDeviceServices", { deviceId });
    return services.services || [];
  }

  async function connectSpider(device) {
    const deviceId = device?.deviceId || device?.id;
    if (!deviceId) throw new Error("没有可连接的 Spider 设备");
    emitState("spider", "connecting");
    try {
      const services = await connectDevice(deviceId);
      const spm = findByUuid(services, SPM_SERVICE, "uuid");
      const cps = findByUuid(services, CPS_SERVICE, "uuid");
      if (!spm && !cps) throw new Error("未发现 Spider 私有服务或标准 Cycling Power 服务");

      const link = { deviceId, name: device.name || device.localName || DEFAULT_DEVICE_NAME, services, spm, cps };
      if (spm) {
      const characteristics = await discoverCharacteristics(deviceId, spm.uuid);
      link.telemetry = findByUuid(characteristics, SPM_TELEMETRY, "uuid");
      link.capabilities = findByUuid(characteristics, SPM_CAPABILITIES, "uuid");
      link.diagnostics = findByUuid(characteristics, SPM_DIAGNOSTICS, "uuid");
      link.control = findByUuid(characteristics, SPM_CONTROL, "uuid");
      link.cadenceDiagnostics = findByUuid(characteristics, SPM_CADENCE_DIAGNOSTICS, "uuid");

      if (link.telemetry) await subscribe(deviceId, spm.uuid, link.telemetry.uuid, (value) => {
        const message = decodeLegacyTelemetry(value);
        if (message && typeof handlers.onSpiderMessage === "function") handlers.onSpiderMessage(message);
      });
      await Promise.all([link.capabilities, link.diagnostics, link.control].filter(Boolean).map(async (characteristic) => {
        await subscribe(deviceId, spm.uuid, characteristic.uuid, (value) => {
          const message = decodeV2Frame(value);
          if (message && typeof handlers.onSpiderMessage === "function") handlers.onSpiderMessage(message);
        });
      }));
      if (link.cadenceDiagnostics) await subscribe(deviceId, spm.uuid, link.cadenceDiagnostics.uuid, (value) => {
        const message = decodeCadenceDiagnostics(value);
        if (message && typeof handlers.onSpiderMessage === "function") handlers.onSpiderMessage(message);
      });
      }

      if (cps) {
      const characteristics = await discoverCharacteristics(deviceId, cps.uuid);
      link.cpsMeasurement = findByUuid(characteristics, CPS_MEASUREMENT, "uuid");
      if (link.cpsMeasurement) await subscribe(deviceId, cps.uuid, link.cpsMeasurement.uuid, (value) => {
        const previous = state.cpsHistory.get(`spider:${deviceId}`) || {};
        const sample = decodeCpsMeasurement(value, previous);
        if (sample) {
          state.cpsHistory.set(`spider:${deviceId}`, sample);
          if (typeof handlers.onSpiderCps === "function") handlers.onSpiderCps(sample);
        }
      });
      }

      state.spider = link;
      startSpiderPolling(link);
      state.lastSpider = { deviceId: link.deviceId, name: link.name };
      if (link.capabilities) {
        try { await callWx("readBLECharacteristicValue", { deviceId, serviceId: spm.uuid, characteristicId: link.capabilities.uuid }); } catch (_) { /* notify is sufficient */ }
      }
      emitState("spider", "connected", link.name);
      return link;
    } catch (error) {
      Array.from(state.subscriptions.keys()).filter((key) => key.startsWith(`${deviceId}|`))
        .forEach((key) => state.subscriptions.delete(key));
      try { await callWx("closeBLEConnection", { deviceId }); } catch (_) { /* connection may not exist */ }
      throw error;
    }
  }

  async function connectReference(device) {
    const deviceId = device?.deviceId || device?.id;
    if (!deviceId) throw new Error("没有可连接的参考功率计");
    emitState("reference", "connecting");
    try {
      const services = await connectDevice(deviceId);
      const cps = findByUuid(services, CPS_SERVICE, "uuid");
      if (!cps) throw new Error("参考设备未提供标准 Cycling Power 服务");
      const characteristics = await discoverCharacteristics(deviceId, cps.uuid);
      const measurement = findByUuid(characteristics, CPS_MEASUREMENT, "uuid");
      if (!measurement) throw new Error("参考设备未提供 Cycling Power Measurement 特征");

      const link = { deviceId, name: device.name || device.localName || "SRM / 参考功率计", cps, measurement };
      await subscribe(deviceId, cps.uuid, measurement.uuid, (value) => {
      const previous = state.cpsHistory.get(`reference:${deviceId}`) || {};
      const sample = decodeCpsMeasurement(value, previous);
      if (sample) {
        state.cpsHistory.set(`reference:${deviceId}`, sample);
        if (typeof handlers.onReferenceSample === "function") handlers.onReferenceSample(sample);
      }
      });
      state.reference = link;
      emitState("reference", "connected", link.name);
      return link;
    } catch (error) {
      Array.from(state.subscriptions.keys()).filter((key) => key.startsWith(`${deviceId}|`))
        .forEach((key) => state.subscriptions.delete(key));
      try { await callWx("closeBLEConnection", { deviceId }); } catch (_) { /* connection may not exist */ }
      throw error;
    }
  }

  async function sendControl(opcode, args = [], onSequence = null) {
    const link = state.spider;
    if (!link?.spm || !link?.control) throw new Error("当前 Spider 固件未提供 V2 标定控制点");
    const sequence = state.controlSequence++ & 0xffff;
    if (typeof onSequence === "function") onSequence(sequence);
    await callWx("writeBLECharacteristicValue", {
      deviceId: link.deviceId,
      serviceId: link.spm.uuid,
      characteristicId: link.control.uuid,
      value: buildControlFrame(sequence, opcode, args),
      writeType: "write"
    });
    return sequence;
  }

  async function reconnectSpider() {
    if (!state.lastSpider) throw new Error("没有可重连的 Spider 设备");
    return connectSpider(state.lastSpider);
  }

  async function disconnect(kind = "all") {
    const targets = kind === "all"
      ? [state.spider, state.reference]
      : [kind === "spider" ? state.spider : state.reference];
    if (kind === "all" || kind === "spider") state.spider = null;
    if (kind === "all" || kind === "spider") stopSpiderPolling();
    if (kind === "all" || kind === "reference") state.reference = null;
    await Promise.all(targets.filter(Boolean).map(async (link) => {
      Array.from(state.subscriptions.keys()).filter((key) => key.startsWith(`${link.deviceId}|`))
        .forEach((key) => state.subscriptions.delete(key));
      try { await callWx("closeBLEConnection", { deviceId: link.deviceId }); } catch (_) { /* already closed */ }
    }));
    emitState(kind, "disconnected");
  }

  return {
    scan: startDiscovery,
    connectSpider,
    connectReference,
    reconnectSpider,
    sendControl,
    disconnect,
    state,
    destroy() {
      stopSpiderPolling();
      if (typeof wx !== "undefined" && typeof wx.offBLECharacteristicValueChange === "function") wx.offBLECharacteristicValueChange(onCharacteristic);
      if (typeof wx !== "undefined" && typeof wx.offBLEConnectionStateChange === "function") wx.offBLEConnectionStateChange(onConnectionStateChange);
    }
  };
}

module.exports = {
  DEFAULT_DEVICE_NAME,
  CPS_SERVICE,
  CPS_MEASUREMENT,
  SPM_SERVICE,
  SPM_TELEMETRY,
  SPM_CAPABILITIES,
  SPM_DIAGNOSTICS,
  SPM_CONTROL,
  isBluetoothAvailable,
  openBluetoothAdapter,
  startDiscovery,
  createBleManager
};
