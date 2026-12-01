const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { MESSAGE, buildFrame } = require("../utils/protocol");

async function main() {
  let onValue;
  let onConnection;
  let tick;
  let intervalActive = false;
  let pending = 0;
  let maxPending = 0;
  const reads = [];
  const notifications = [];
  const messages = [];
  const uuid = (suffix) => `8f4d000${suffix}-0f2a-4a90-8d4a-8c7a6b4d1000`;
  let modern = true;
  const wx = {
    openBluetoothAdapter: (o) => o.success({}),
    createBLEConnection: (o) => o.success({}),
    closeBLEConnection: (o) => o.success({}),
    getBLEDeviceServices: (o) => o.success({ services: [{ uuid: uuid(1) }] }),
    getBLEDeviceCharacteristics: (o) => o.success({ characteristics:
      (modern ? [2, 5, 6, 7, 8, 9, "c"] : [2, 5, 6, 7]).map((n) => ({
        uuid: uuid(n), properties: { read: n !== 6, indicate: n === 6 }
      })) }),
    notifyBLECharacteristicValueChange: (o) => { notifications.push(o.characteristicId); o.success({}); },
    readBLECharacteristicValue: (o) => {
      reads.push(o.characteristicId);
      pending += 1;
      maxPending = Math.max(maxPending, pending);
      o.success({});
      Promise.resolve().then(() => {
        let value = new ArrayBuffer(0);
        if ([uuid(8), uuid(9)].includes(o.characteristicId)) {
          const payload = new Uint8Array(28);
          payload[0] = o.characteristicId === uuid(8) ? 0 : 1;
          new DataView(payload.buffer).setInt32(2, 1200 + payload[0], true);
          value = buildFrame(MESSAGE.CHANNEL, payload[0], 1000, payload);
        }
        pending -= 1;
        onValue({ deviceId: o.deviceId, serviceId: o.serviceId,
          characteristicId: o.characteristicId, value });
      });
    },
    onBLECharacteristicValueChange: (cb) => { onValue = cb; },
    onBLEConnectionStateChange: (cb) => { onConnection = cb; },
    offBLECharacteristicValueChange() {},
    offBLEConnectionStateChange() {}
  };
  const sandbox = { wx, module: { exports: {} },
    require: (name) => require(path.join(__dirname, "../utils", name)),
    setTimeout, clearTimeout,
    setInterval: (cb) => { tick = cb; intervalActive = true; return 1; },
    clearInterval: () => { intervalActive = false; }
  };
  const source = process.env.SPM_BLE_SOURCE || path.join(__dirname, "../utils/ble.js");
  vm.runInNewContext(fs.readFileSync(source, "utf8"), sandbox);
  const manager = sandbox.module.exports.createBleManager({ onSpiderMessage: (m) => messages.push(m) });
  await manager.connectSpider({ deviceId: "modern" });
  for (let i = 0; i < 4; ++i) await tick();
  assert(reads.includes(uuid(8)) && reads.includes(uuid(9)), "两桥独立只读快照都必须轮询");
  assert(reads.includes(uuid("c")), "时序与队列诊断必须轮询");
  assert.deepEqual(messages.filter((m) => m.kind === "channel").map((m) => m.rawAdc), [1200, 1201]);
  assert.equal(maxPending, 1, "低速诊断不能并行发起 ATT 读取");
  assert.deepEqual(notifications, [uuid(6)], "只订阅控制响应，不订阅高频诊断");

  onConnection({ deviceId: "modern", connected: false });
  assert.equal(intervalActive, false);
  modern = false;
  reads.length = 0;
  await manager.connectSpider({ deviceId: "legacy" });
  for (let i = 0; i < 4; ++i) await tick();
  assert(!reads.includes(uuid(8)) && !reads.includes(uuid("c")), "旧固件不应读取不存在的特征");
  manager.destroy();
  assert.equal(intervalActive, false);
  console.log("Channel polling passed: two bridges, runtime, serialized ATT, legacy fallback, disconnect");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
