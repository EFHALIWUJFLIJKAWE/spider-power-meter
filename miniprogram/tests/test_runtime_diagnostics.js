const assert = require("node:assert/strict");
const fs = require("node:fs");
const { MESSAGE, buildFrame, decodeV2Frame } = require("../utils/protocol");
const { buildRuntimeRows } = require("../utils/runtime_diagnostics");

const payload = new Uint8Array(54);
const view = new DataView(payload.buffer);
payload[0] = 1;
payload[1] = 1 | 4;
for (let offset = 2; offset < 54; offset += 4) view.setUint32(offset, 0xffffffff, true);
view.setUint32(10, 6000, true);
view.setUint32(14, 41000, true);
const message = decodeV2Frame(buildFrame(MESSAGE.RUNTIME, 7, 1234, payload));
assert.equal(message.kind, "runtime");
assert.equal(message.missedBridgeSlots, 0xffffffff);
assert.equal(message.maxMissedBridgeBurst, 0xffffffff);
assert.equal(message.resetReason, 0xffffffff);
assert.equal(message.watchdogEnabled, true);
assert.equal(message.watchdogConflict, false);
assert.equal(message.batteryAdcConfigured, true);
assert.equal(message.batterySocValidated, false);
assert.equal(message.batteryReadingValid, false);
const snapshot = { ...message, receivedAt: 1000 };
const rows = buildRuntimeRows(snapshot, true, 1500);
assert.equal(rows.find((row) => row.label === "采集最大耗时").value, "41.00 ms");
assert.equal(rows.find((row) => row.label === "IMU 最大服务间隔").tone, "warn-text");
assert.equal(rows.find((row) => row.label === "电量曲线").value, "未验证 · 不发布百分比");
assert.deepEqual(buildRuntimeRows(snapshot, false, 1500), []);
assert.deepEqual(buildRuntimeRows(snapshot, true, 6001), []);
assert.deepEqual(buildRuntimeRows(null, true), []);
assert.equal(decodeV2Frame(buildFrame(MESSAGE.RUNTIME, 7, 1234, payload.slice(0, 53))).kind, "unknown");
payload[0] = 2;
assert.equal(decodeV2Frame(buildFrame(MESSAGE.RUNTIME, 7, 1234, payload)).kind, "unknown");

if (process.argv[2]) {
  const output = fs.readFileSync(process.argv[2], "utf8");
  assert(output.includes("MAIN_BLE_PASS"));
  const channels = [...output.matchAll(/^CHANNEL(\d) ([a-f0-9]+)$/gm)].map((match) => {
    const decoded = decodeV2Frame(Buffer.from(match[2], "hex"));
    assert.equal(decoded.kind, "channel");
    assert.equal(decoded.channel, Number(match[1]));
    return decoded;
  });
  assert.deepEqual(channels.map((channel) => channel.rawAdc), [1111, -2222]);
}
console.log("Runtime diagnostics passed: unsigned counters, layout guards, stale masking, optional actual-firmware frames");
