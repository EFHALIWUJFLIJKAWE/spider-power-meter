const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

async function main() {
  const directory = path.join(__dirname, "../miniprogram/utils");
  const uuid = (id) => `0000${id}-0000-1000-8000-00805f9b34fb`;
  const timers = new Map();
  const writes = [];
  let receive;
  let nextTimer = 0;
  const ok = (o) => o.success({});
  const wx = {
    openBluetoothAdapter: ok, createBLEConnection: ok, closeBLEConnection: ok,
    getBLEDeviceServices: (o) => o.success({ services: [{ uuid: uuid("1818") }] }),
    getBLEDeviceCharacteristics: (o) => o.success({ characteristics: [
      { uuid: uuid("2a63"), properties: { notify: true } },
      { uuid: uuid("2a66"), properties: { write: true, indicate: true } }
    ] }),
    notifyBLECharacteristicValueChange: ok,
    onBLECharacteristicValueChange: (callback) => { receive = callback; },
    writeBLECharacteristicValue: (o) => { writes.push(...new Uint8Array(o.value)); ok(o); }
  };
  const context = { wx, module: { exports: {} }, require: (file) => require(path.join(directory, file)),
    setTimeout(fn, ms) { const id = ++nextTimer; timers.set(id, { fn, ms }); return id; },
    clearTimeout(id) { timers.delete(id); }
  };
  vm.runInNewContext(readFileSync(path.join(directory, "ble.js"), "utf8"), context);
  const manager = context.module.exports.createBleManager();
  const response = (...bytes) => receive({
    deviceId: "fixture", serviceId: uuid("1818"), characteristicId: uuid("2a66"),
    value: Uint8Array.from(bytes).buffer
  });
  await manager.connectSpider({ deviceId: "fixture" });
  const first = manager.zeroOffset();
  await assert.rejects(manager.zeroOffset(), /正在校准/);
  response(0x20, 0x01, 1, 0xff, 0xff);
  response(0x20, 0x0c, 1);
  assert.ok(manager.state.zeroPending);
  response(0x20, 0x0c, 1, 0xff, 0xff);
  assert.equal((await first).success, true);
  const second = assert.rejects(manager.zeroOffset(), /结果未知/);
  [...timers.values()].find((timer) => timer.ms === 16000).fn();
  await second;
  response(0x20, 0x0c, 1, 0xff, 0xff);
  await assert.rejects(manager.zeroOffset(), /重连/);
  assert.deepEqual(writes, [0x0c, 0x0c]);
  await manager.disconnect();
  assert.equal(timers.size, 0);
  console.log("Mini program zero: matching indication, no duplicate write, unknown outcome requires reconnect");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
