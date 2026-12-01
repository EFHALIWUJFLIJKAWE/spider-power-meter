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
const SPM_CHANNEL_DIAGNOSTICS = ["8", "9", "a", "b"].map((n) => `8f4d000${n}-0f2a-4a90-8d4a-8c7a6b4d1000`);
const SPM_RUNTIME_DIAGNOSTICS = "8f4d000c-0f2a-4a90-8d4a-8c7a6b4d1000";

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
    spiderPollTick: 0,
    spiderPollEpoch: 0,
    pendingReads: new Map()
  };

  const stopSpiderPolling = () => {
    state.spiderPollEpoch += 1;
    if (state.spiderPollTimer) clearInterval(state.spiderPollTimer);
    state.spiderPollTimer = null;
    state.spiderPollBusy = false;
    state.spiderPollTick = 0;
    Array.from(state.pendingReads.values()).forEach((pending) => pending.finish(new Error("读取已取消")));
  };

  const readCharacteristic = (link, characteristic) => new Promise((resolve, reject) => {
    const key = `${link.deviceId}|${normalizeUuid(link.spm.uuid)}|${normalizeUuid(characteristic.uuid)}`;
    if (state.pendingReads.has(key)) { reject(new Error("读取尚未完成")); return; }
    const pending = {
      timer: null,
      finish(error) {
        if (state.pendingReads.get(key) !== pending) return;
        clearTimeout(pending.timer);
        state.pendingReads.delete(key);
        if (error) reject(error); else resolve();
      }
    };
    state.pendingReads.set(key, pending);
    pending.timer = setTimeout(() => pending.finish(new Error("传感器数据读取超时")), 2000);
    /* wx 的 success 只说明读取请求成功；收到 value change 才算拿到数据。
     * 同时设截止时间，避免手机漏回调后轮询永久停住。 */
    callWx("readBLECharacteristicValue", {
      deviceId: link.deviceId,
      serviceId: link.spm.uuid,
      characteristicId: characteristic.uuid
    }).catch((error) => pending.finish(error));
  });

  const startSpiderPolling = (link) => {
    stopSpiderPolling();
    if (!link?.spm || (!link.cadenceDiagnostics && !link.telemetry)) return;
    const epoch = state.spiderPollEpoch;
    const isCurrent = () => state.spider === link && state.spiderPollEpoch === epoch;
    state.spiderPollTimer = setInterval(async () => {
      if (!isCurrent() || state.spiderPollBusy) return;
      state.spiderPollBusy = true;
      try {
        const characteristic = link.cadenceDiagnostics || link.telemetry;
        await readCharacteristic(link, characteristic);
        if (!isCurrent()) return;
        state.spiderPollTick += 1;
        if (link.telemetry && link.cadenceDiagnostics) {
          await readCharacteristic(link, link.telemetry);
        }
        /* 固件不再周期 notify，完整传感器状态也必须主动读取。 */
        if (isCurrent() && link.diagnostics && (state.spiderPollTick % 4) === 0) {
          await readCharacteristic(link, link.diagnostics);
          // 新固件每桥有独立快照；逐个读，不能用 notify 或并发 ATT 挤占踏频服务。
          for (const diagnostic of [...(link.channelDiagnostics || []), link.runtimeDiagnostics].filter(Boolean)) {
            if (!isCurrent()) break;
            await readCharacteristic(link, diagnostic);
          }
        }
      } catch (_) {
        /* 断线状态由统一连接回调处理，轮询失败不制造重复提示。 */
      } finally {
        /* 旧连接 finally 不能释放新连接的 busy 标志。 */
        if (isCurrent()) state.spiderPollBusy = false;
      }
    }, 250);
  };

  const emitState = (kind, status, detail = "") => {
    if (typeof handlers.onState === "function") handlers.onState({ kind, status, detail });
  };

  const subscribe = async (deviceId, serviceId, characteristicId, callback, readOnly = false) => {
    const key = `${deviceId}|${normalizeUuid(serviceId)}|${normalizeUuid(characteristicId)}`;
    state.subscriptions.set(key, callback);
    if (!readOnly) {
      await callWx("notifyBLECharacteristicValueChange", {
        deviceId, serviceId, characteristicId, state: true
      });
    }
  };

  const onCharacteristic = (event) => {
    const key = `${event.deviceId}|${normalizeUuid(event.serviceId)}|${normalizeUuid(event.characteristicId)}`;
    const callback = state.subscriptions.get(key);
    try {
      if (callback) callback(event.value, event);
    } finally {
      const pending = state.pendingReads.get(key);
      if (pending) pending.finish();
    }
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
      link.channelDiagnostics = SPM_CHANNEL_DIAGNOSTICS.map((id) => findByUuid(characteristics, id, "uuid"))
        .filter((item) => item?.properties?.read);
      link.runtimeDiagnostics = findByUuid(characteristics, SPM_RUNTIME_DIAGNOSTICS, "uuid");

      if (link.telemetry) await subscribe(deviceId, spm.uuid, link.telemetry.uuid, (value) => {
        const message = decodeLegacyTelemetry(value);
        if (message && typeof handlers.onSpiderMessage === "function") handlers.onSpiderMessage(message);
      }, link.telemetry.properties?.read === true);
      /* 串行配置 CCCD，兼容不能同时处理多个 ATT 请求的手机。 */
      for (const characteristic of [link.capabilities, link.diagnostics, link.control,
        ...link.channelDiagnostics, link.runtimeDiagnostics].filter(Boolean)) {
        await subscribe(deviceId, spm.uuid, characteristic.uuid, (value) => {
          const message = decodeV2Frame(value);
          if (message && typeof handlers.onSpiderMessage === "function") handlers.onSpiderMessage(message);
        }, characteristic !== link.control && characteristic.properties?.read === true);
      }
      if (link.cadenceDiagnostics) await subscribe(deviceId, spm.uuid, link.cadenceDiagnostics.uuid, (value) => {
        const message = decodeCadenceDiagnostics(value);
        if (message && typeof handlers.onSpiderMessage === "function") handlers.onSpiderMessage(message);
      }, link.cadenceDiagnostics.properties?.read === true);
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
      state.lastSpider = { deviceId: link.deviceId, name: link.name };
      if (link.capabilities) {
        try { await readCharacteristic(link, link.capabilities); } catch (_) { /* 基础读数仍可使用 */ }
      }
      if (state.spider !== link) throw new Error("连接在初始化期间断开");
      startSpiderPolling(link);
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
      state.spider = null;
      state.reference = null;
      state.subscriptions.clear();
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
