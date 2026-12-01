const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

async function flush() { for (let i = 0; i < 12; i += 1) await Promise.resolve(); }

async function main() {
  const intervals = new Map();
  const timeouts = new Map();
  const reads = [];
  const notifications = [];
  let nextTimer = 1;
  let onValue;
  let onConnection;
  const uuid = (part) => `8f4d000${part}-0f2a-4a90-8d4a-8c7a6b4d1000`;
  const wx = {
    openBluetoothAdapter: (o) => o.success({}),
    createBLEConnection: (o) => o.success({}),
    closeBLEConnection: (o) => o.success({}),
    getBLEDeviceServices: (o) => o.success({ services: [{ uuid: uuid(1) }] }),
    getBLEDeviceCharacteristics: (o) => o.success({ characteristics: [2, 5, 6, 7].map((n) => ({
      uuid: uuid(n), properties: { read: n !== 6, notify: true }
    })) }),
    notifyBLECharacteristicValueChange: (o) => { notifications.push(o.characteristicId); o.success({}); },
    readBLECharacteristicValue: (o) => { reads.push(o); o.success({}); },
    onBLECharacteristicValueChange: (callback) => { onValue = callback; },
    onBLEConnectionStateChange: (callback) => { onConnection = callback; },
    offBLECharacteristicValueChange() {},
    offBLEConnectionStateChange() {}
  };
  const sandbox = {
    wx, module: { exports: {} }, require: (name) => require(path.join(__dirname, "../utils", name)),
    setInterval: (fn) => { const id = nextTimer++; intervals.set(id, fn); return id; },
    clearInterval: (id) => intervals.delete(id),
    setTimeout: (fn) => { const id = nextTimer++; timeouts.set(id, fn); return id; },
    clearTimeout: (id) => timeouts.delete(id)
  };
  const source = process.env.SPM_BLE_SOURCE || path.join(__dirname, "../utils/ble.js");
  vm.runInNewContext(fs.readFileSync(source, "utf8"), sandbox);
  const manager = sandbox.module.exports.createBleManager();
  const tick = () => [...intervals.values()][0]();
  const deliver = (request) => onValue({
    deviceId: request.deviceId, serviceId: request.serviceId,
    characteristicId: request.characteristicId, value: new ArrayBuffer(0)
  });

  await manager.connectSpider({ deviceId: "first" });
  assert.deepEqual(notifications, [uuid(6)], "可读私有特征不应重复订阅 notify");
  const firstTick = tick();
  await flush();
  assert.equal(reads.length, 1);
  await tick();
  assert.equal(reads.length, 1, "wx success 不是数据到达，不能提前释放读取锁");
  deliver(reads[0]);
  await flush();
  assert.equal(reads[1].characteristicId, uuid(2));
  deliver(reads[1]);
  await firstTick;
  for (let cycle = 2; cycle <= 4; cycle += 1) {
    const running = tick();
    await flush();
    deliver(reads.at(-1));
    await flush();
    deliver(reads.at(-1));
    await flush();
    if (cycle === 4) {
      assert.equal(reads.at(-1).characteristicId, uuid(5), "完整状态必须轮询");
      deliver(reads.at(-1));
    }
    await running;
  }
  const timedOut = tick();
  await flush();
  [...timeouts.values()].forEach((fn) => fn());
  await timedOut;
  assert.equal(manager.state.spiderPollBusy, false, "丢失回调后必须释放锁");

  const staleTick = tick();
  await flush();
  const staleRequest = reads.at(-1);
  onConnection({ deviceId: "first", connected: false });
  await manager.connectSpider({ deviceId: "second" });
  const newTick = tick();
  await flush();
  await staleTick;
  deliver(staleRequest);
  assert.equal(manager.state.spiderPollBusy, true, "旧轮询不能解锁新连接");
  const count = reads.length;
  await tick();
  assert.equal(reads.length, count);
  manager.destroy();
  await newTick;
  assert.equal(intervals.size, 0);
  assert.equal(timeouts.size, 0);
  assert.equal(manager.state.pendingReads.size, 0);
  console.log("BLE polling tests passed: serialized reads, status refresh, timeout, reconnect, cleanup");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
