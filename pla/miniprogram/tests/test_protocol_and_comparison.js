const assert = require("assert");
const {
  MESSAGE,
  CONTROL,
  buildControlFrame,
  parseFrame,
  decodeLegacyTelemetry,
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
  view.setUint16(0, 1 << 3, true);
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
testStableComparison();
testComparisonQualityGateMatchesFirmware();
testProtocolFrameSizeGate();
testCsvParser();
console.log("miniprogram protocol/comparison tests passed");
