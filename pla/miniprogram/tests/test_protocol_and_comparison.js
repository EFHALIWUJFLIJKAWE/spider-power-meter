const assert = require("assert");
const {
  MESSAGE,
  CONTROL,
  buildControlFrame,
  buildFrame,
  parseFrame,
  decodeLegacyTelemetry,
  decodeV2Frame,
  decodeCadenceDiagnostics,
  MAX_PAYLOAD_SIZE
} = require("../utils/protocol");
const { compareSeries, parseCsv } = require("../utils/comparison");

function testProtocolRoundTrip() {
  const frame = buildControlFrame(23, CONTROL.BEGIN_CANDIDATE);
  const parsed = parseFrame(frame);
  assert(parsed);
  assert.strictEqual(parsed.type, MESSAGE.CONTROL_REQUEST);
  assert.strictEqual(parsed.sequence, 23);
  assert.strictEqual(parsed.payload[0], CONTROL.BEGIN_CANDIDATE);

  const corrupted = new Uint8Array(frame.slice(0));
  corrupted[5] ^= 0x80;
  assert.strictEqual(parseFrame(corrupted.buffer), null);
}

function testLegacyTelemetry() {
  const bytes = new Uint8Array(20);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, 7, true);
  view.setUint16(2, 0x0003, true);
  view.setInt16(4, 250, true);
  view.setUint16(6, 905, true);
  view.setInt16(8, 2543, true);
  view.setInt16(10, 252, true);
  view.setUint16(12, 3721, true);
  view.setInt32(14, 123456, true);
  bytes[18] = 2;
  bytes[19] = 2;
  const decoded = decodeLegacyTelemetry(bytes.buffer);
  assert(decoded);
  assert.strictEqual(decoded.power, 250);
  assert.strictEqual(decoded.cadence, 90.5);
  assert.strictEqual(decoded.torque, 25.43);
  assert(decoded.flags.adcOnline && decoded.flags.calibrated);
}

function testCpsCrankFlag() {
  const bytes = new Uint8Array(8);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, 1 << 5, true);
  view.setInt16(2, 250, true);
  view.setUint16(4, 12, true);
  view.setUint16(6, 2048, true);
  const { decodeCpsMeasurement } = require("../utils/protocol");
  const decoded = decodeCpsMeasurement(bytes.buffer);
  assert(decoded);
  assert.strictEqual(decoded.revolutions, 12);
  assert.strictEqual(decoded.eventTime, 2048);
}

function testInvalidMeasurementFlag() {
  const bytes = new Uint8Array(20);
  const view = new DataView(bytes.buffer);
  view.setUint16(2, 1 << 10, true);
  const decoded = decodeLegacyTelemetry(bytes.buffer);
  assert(decoded.flags.measurementInvalid);
}

function testExtendedImuDiagnostics() {
  const payload = new Uint8Array(48);
  const view = new DataView(payload.buffer);
  view.setUint16(0, (1 << 14) | 0x8000, true);
  view.setUint16(12, 875, true);
  payload[30] = 0x67; // 在线、已校准、转动、采样新鲜、旋转轴已学习
  payload[31] = 1;
  view.setInt16(32, 31, true);
  view.setInt16(34, 5250, true);
  view.setInt16(36, -12, true);
  view.setUint16(38, 24, true);
  view.setInt16(40, 135, true);
  view.setUint16(42, 8, true);
  view.setUint16(44, 123, true);
  view.setUint16(46, 4096, true);

  const decoded = decodeV2Frame(buildFrame(MESSAGE.STATUS, 9, 1000, payload));
  assert(decoded?.sensor);
  assert.strictEqual(decoded.cadence, 87.5);
  assert.strictEqual(decoded.sensor.online, true);
  assert.strictEqual(decoded.sensor.calibrated, true);
  assert.strictEqual(decoded.sensor.moving, true);
  assert.strictEqual(decoded.sensor.sampleFresh, true);
  assert.strictEqual(decoded.sensor.rotationAxisLearned, true);
  assert.strictEqual(decoded.sensor.activeAxis, 1);
  assert.strictEqual(decoded.sensor.gyroDps.y, 525);
  assert.strictEqual(decoded.sensor.vibrationG, 0.024);
  assert.strictEqual(decoded.sensor.gyroBiasDps, 1.35);
  assert.strictEqual(decoded.sensor.revolutions, 123);
  assert.strictEqual(decoded.flags.cadenceLowConfidence, true);
  assert.strictEqual(decoded.flags.samplingOverrun, true);
}

function testCompactCadenceDiagnostics() {
  const bytes = new Uint8Array(20);
  const view = new DataView(bytes.buffer);
  bytes[0] = 1;
  bytes[1] = 17;
  bytes[2] = 0x67;
  bytes[3] = 2;
  view.setInt16(4, 12, true);
  view.setInt16(6, -8, true);
  view.setInt16(8, 5400, true);
  view.setUint16(10, 18, true);
  view.setInt16(12, -25, true);
  view.setUint16(14, 9, true);
  view.setUint16(16, 44, true);
  view.setUint16(18, 900, true);
  const decoded = decodeCadenceDiagnostics(bytes.buffer);
  assert(decoded?.sensor);
  assert.strictEqual(decoded.sequence, 17);
  assert.strictEqual(decoded.cadence, 90);
  assert.strictEqual(decoded.sensor.activeAxis, 2);
  assert.strictEqual(decoded.sensor.gyroDps.z, 540);
  assert.strictEqual(decoded.sensor.sampleAgeMs, 9);
  assert.strictEqual(decoded.sensor.rotationAxisLearned, true);
  assert.strictEqual(decoded.sensor.revolutions, 44);
}

function testStableComparison() {
  const spider = [];
  const reference = [];
  for (let second = 0; second < 40; second += 1) {
    spider.push({ time: second * 1000, power: 250, cadence: 90 });
    reference.push({ time: second * 1000, power: 249, cadence: 90 });
  }
  const report = compareSeries(spider, reference, 0);
  assert.strictEqual(report.stableSegmentCount, 4);
  assert(report.maePercent < 0.5);
  assert.strictEqual(report.passed, true);
}

function testComparisonQualityGateMatchesFirmware() {
  const spider = [];
  const reference = [];
  for (let second = 0; second < 40; second += 1) {
    spider.push({ time: second * 1000, power: 252, cadence: 90 });
    reference.push({ time: second * 1000, power: 250, cadence: 90 });
  }
  const report = compareSeries(spider, reference, 0);
  assert.strictEqual(report.maePercent > 0, true);
  assert.strictEqual(report.passed, false);
  assert.strictEqual(report.reason, "平均偏差超过 0.5%");
}

function testProtocolFrameSizeGate() {
  assert.throws(() => buildControlFrame(
    1,
    CONTROL.BEGIN_CANDIDATE,
    new Array(MAX_PAYLOAD_SIZE + 1).fill(0)
  ));
  const oversized = new Uint8Array(65);
  oversized[0] = 2;
  assert.strictEqual(parseFrame(oversized.buffer), null);
}

function testCsvParser() {
  const samples = parseCsv("timestamp,power_w,cadence_rpm\n0,200,85\n1000,210,86\n");
  assert.strictEqual(samples.length, 2);
  assert.strictEqual(samples[1].power, 210);
}

testProtocolRoundTrip();
testLegacyTelemetry();
testCpsCrankFlag();
testInvalidMeasurementFlag();
testExtendedImuDiagnostics();
testCompactCadenceDiagnostics();
testStableComparison();
testComparisonQualityGateMatchesFirmware();
testProtocolFrameSizeGate();
testCsvParser();
console.log("miniprogram protocol/comparison tests passed");
