const assert = require("node:assert/strict");
const { createInitialTelemetry } = require("../utils/telemetry");
const { MESSAGE, buildFrame, decodeV2Frame, decodeCadenceDiagnostics } = require("../utils/protocol");

let page;
const previousPage = global.Page;
global.Page = (definition) => { page = definition; };
try { require("../pages/dashboard/dashboard"); }
finally { global.Page = previousPage; }

const context = {
  data: structuredClone(page.data),
  setData(update) { Object.assign(this.data, update); }
};
context.data.telemetry = createInitialTelemetry();
context.data.connected = true;
const payload = new Uint8Array(54);
const view = new DataView(payload.buffer);
payload[30] = 0xe7;
view.setUint16(42, 5, true);
view.setUint16(48, 1275, true);
view.setUint16(50, 1985, true);
view.setUint16(52, 7, true);
context.data.telemetry.sensor = decodeV2Frame(buildFrame(MESSAGE.STATUS, 1, 1000, payload)).sensor;
assert.equal(buildFrame(MESSAGE.STATUS, 1, 1000, payload).byteLength, 64);
assert.equal(decodeV2Frame(buildFrame(MESSAGE.STATUS, 1, 1000, payload.slice(0, 30))).sensor, null);
const compact = new Uint8Array(20);
compact[0] = 1;
compact[2] = 0xe7;
assert.equal(decodeCadenceDiagnostics(compact).sensor.accelFusionActive, true);
const row = (label) => context.data.sensorRows.find((item) => item.label === label);
page.refreshRows.call(context);
assert.equal(row("角度修正").value, "重力融合");
assert.equal(row("相对相位").value, "127.5 °");
assert.equal(row("IMU 实测速率").value, "198.5 Hz");
assert.equal(row("IMU 漏调度累计").tone, "warn-text");

context.data.telemetry.sensor.sampleFresh = false;
page.refreshRows.call(context);
assert.equal(row("角度修正").value, "无新鲜数据");
assert.equal(row("相对相位").value, "--");
assert.equal(row("IMU 实测速率").value, "--");

context.data.telemetry.sensor = decodeV2Frame(buildFrame(MESSAGE.STATUS, 2, 1000, payload.slice(0, 48))).sensor;
page.refreshRows.call(context);
assert.equal(row("IMU 实测速率").value, "--");
assert.equal(row("相对相位").value, "--");
assert.equal(row("IMU 漏调度累计").value, "--");
view.setUint16(48, 0xffff, true);
assert.equal(decodeV2Frame(buildFrame(MESSAGE.STATUS, 3, 1000, payload)).sensor.angleDeg, null);
console.log("Sensor diagnostics tests passed: extension, stale masking, legacy compatibility");
