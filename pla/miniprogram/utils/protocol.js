const PROTOCOL_VERSION = 2;
const HEADER_SIZE = 8;
const CRC_SIZE = 2;
const MAX_FRAME_SIZE = 64;
const MAX_PAYLOAD_SIZE = MAX_FRAME_SIZE - HEADER_SIZE - CRC_SIZE;

const MESSAGE = {
  CAPABILITIES: 0x01,
  STATUS: 0x02,
  CHANNEL: 0x03,
  RUNTIME: 0x04,
  CONTROL_REQUEST: 0x10,
  CONTROL_RESPONSE: 0x11
};

const CONTROL = {
  BEGIN_CANDIDATE: 0x10,
  SET_ZERO: 0x11,
  SET_SCALE: 0x12,
  SET_WEIGHT: 0x13,
  SET_TEMPERATURE: 0x14,
  SET_TEMPERATURE_REFERENCE: 0x15,
  START_ZERO: 0x16,
  SUBMIT_REFERENCE_RESULT: 0x17,
  COMMIT_CANDIDATE: 0x18,
  ROLLBACK_CANDIDATE: 0x19,
  GET_AUDIT: 0x1a
};

const RESULT = {
  OK: 0,
  INVALID_FRAME: 1,
  UNSUPPORTED: 2,
  INVALID_ARGUMENT: 3,
  PRECONDITION_FAILED: 4,
  QUALITY_REJECTED: 5,
  STORAGE_FAILED: 6,
  BUSY: 7
};

const FLAG = {
  ADC_ONLINE: 1 << 0,
  CALIBRATED: 1 << 1,
  MOVING: 1 << 2,
  ZERO_CAPTURE: 1 << 3,
  STORAGE_ONLINE: 1 << 4,
  CHANNEL_SATURATED: 1 << 5,
  NO_VALID_CHANNEL: 1 << 6,
  OVERRANGE: 1 << 7,
  CANDIDATE_ACTIVE: 1 << 8,
  TEMPERATURE_ONLINE: 1 << 9,
  MEASUREMENT_INVALID: 1 << 10,
  VIBRATION_SUPPRESSED: 1 << 11,
  SHOCK_REJECTED: 1 << 12,
  TEMPERATURE_DEGRADED: 1 << 13,
  CADENCE_LOW_CONFIDENCE: 1 << 14,
  SAMPLING_OVERRUN: 0x8000
};

const IMU_STATUS = {
  AVAILABLE: 1 << 0,
  CALIBRATED: 1 << 1,
  MOVING: 1 << 2,
  SHOCK: 1 << 3,
  LOW_CONFIDENCE: 1 << 4,
  SAMPLE_FRESH: 1 << 5,
  ROTATION_AXIS_LEARNED: 1 << 6,
  ACCEL_FUSION_ACTIVE: 1 << 7
};

function bytesFromBuffer(buffer) {
  if (buffer instanceof Uint8Array) return buffer;
  return new Uint8Array(buffer);
}

function crc16(bytes, length = bytes.length) {
  let crc = 0xffff;
  for (let index = 0; index < length; index += 1) {
    crc ^= bytes[index] << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function buildFrame(type, sequence, timestampMs, payload = []) {
  const body = bytesFromBuffer(payload);
  if (body.length > MAX_PAYLOAD_SIZE) throw new Error("SPM payload 超过 54 字节限制");
  const bytes = new Uint8Array(HEADER_SIZE + body.length + CRC_SIZE);
  const view = new DataView(bytes.buffer);
  bytes[0] = PROTOCOL_VERSION;
  bytes[1] = type;
  view.setUint16(2, sequence & 0xffff, true);
  view.setUint32(4, timestampMs >>> 0, true);
  bytes.set(body, HEADER_SIZE);
  view.setUint16(bytes.length - CRC_SIZE, crc16(bytes, bytes.length - CRC_SIZE), true);
  return bytes.buffer;
}

function parseFrame(buffer) {
  const bytes = bytesFromBuffer(buffer);
  if (bytes.length < HEADER_SIZE + CRC_SIZE || bytes.length > MAX_FRAME_SIZE ||
      bytes[0] !== PROTOCOL_VERSION) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const storedCrc = view.getUint16(bytes.length - CRC_SIZE, true);
  if (storedCrc !== crc16(bytes, bytes.length - CRC_SIZE)) return null;

  return {
    version: bytes[0],
    type: bytes[1],
    sequence: view.getUint16(2, true),
    timestampMs: view.getUint32(4, true),
    payload: bytes.slice(HEADER_SIZE, bytes.length - CRC_SIZE)
  };
}

function decodeFlags(value = 0) {
  return {
    adcOnline: Boolean(value & FLAG.ADC_ONLINE),
    calibrated: Boolean(value & FLAG.CALIBRATED),
    moving: Boolean(value & FLAG.MOVING),
    zeroCapture: Boolean(value & FLAG.ZERO_CAPTURE),
    storageOnline: Boolean(value & FLAG.STORAGE_ONLINE),
    channelSaturated: Boolean(value & FLAG.CHANNEL_SATURATED),
    noValidChannel: Boolean(value & FLAG.NO_VALID_CHANNEL),
    overrange: Boolean(value & FLAG.OVERRANGE),
    candidateActive: Boolean(value & FLAG.CANDIDATE_ACTIVE),
    temperatureOnline: Boolean(value & FLAG.TEMPERATURE_ONLINE),
    measurementInvalid: Boolean(value & FLAG.MEASUREMENT_INVALID),
    vibrationSuppressed: Boolean(value & FLAG.VIBRATION_SUPPRESSED),
    shockRejected: Boolean(value & FLAG.SHOCK_REJECTED),
    temperatureDegraded: Boolean(value & FLAG.TEMPERATURE_DEGRADED),
    cadenceLowConfidence: Boolean(value & FLAG.CADENCE_LOW_CONFIDENCE),
    samplingOverrun: Boolean(value & FLAG.SAMPLING_OVERRUN)
  };
}

function decodeLegacyTelemetry(buffer) {
  const bytes = bytesFromBuffer(buffer);
  if (bytes.length !== 20) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flagsValue = view.getUint16(2, true);
  return {
    kind: "legacy",
    sequence: view.getUint16(0, true),
    flagsValue,
    flags: decodeFlags(flagsValue),
    power: view.getInt16(4, true),
    cadence: view.getUint16(6, true) / 10,
    torque: view.getInt16(8, true) / 100,
    temperature: view.getInt16(10, true) / 10,
    batteryVoltage: view.getUint16(12, true) / 1000,
    rawAdc: view.getInt32(14, true),
    channelCount: bytes[18],
    usedChannels: bytes[19]
  };
}

function decodeV2Frame(buffer) {
  const frame = parseFrame(buffer);
  if (!frame) return null;
  const payload = frame.payload;
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);

  if (frame.type === MESSAGE.CAPABILITIES && payload.length >= 12) {
    return {
      kind: "capabilities",
      ...frame,
      features: view.getUint32(0, true),
      channelCount: payload[4],
      maxChannelCount: payload[5],
      sampleRateHz: view.getUint16(6, true),
      firmware: `${payload[8]}.${payload[9]}.${payload[10]}`,
      protocolVersion: payload[11]
    };
  }

  if (frame.type === MESSAGE.STATUS && payload.length >= 30) {
    const flagsValue = view.getUint16(0, true);
    const imuFlags = payload.length >= 48 ? payload[30] : 0;
    const sampleAgeMs = payload.length >= 48 ? view.getUint16(42, true) : 0xffff;
    return {
      kind: "status",
      ...frame,
      flagsValue,
      flags: decodeFlags(flagsValue),
      calibrationCounter: view.getInt32(2, true),
      sampleRateHz: view.getUint16(6, true),
      temperature: view.getInt16(8, true) / 10,
      power: view.getInt16(10, true),
      cadence: view.getUint16(12, true) / 10,
      torque: view.getInt16(14, true) / 100,
      batteryVoltage: view.getUint16(16, true) / 1000,
      channelCount: payload[18],
      usedChannels: payload[19],
      zeroCaptureActive: Boolean(payload[20]),
      candidateActive: Boolean(payload[21]),
      rawAdc: view.getInt32(22, true),
      filteredAdc: view.getInt32(26, true),
      sensor: payload.length >= 48 ? {
        online: Boolean(imuFlags & IMU_STATUS.AVAILABLE),
        calibrated: Boolean(imuFlags & IMU_STATUS.CALIBRATED),
        moving: Boolean(imuFlags & IMU_STATUS.MOVING),
        shock: Boolean(imuFlags & IMU_STATUS.SHOCK),
        lowConfidence: Boolean(imuFlags & IMU_STATUS.LOW_CONFIDENCE),
        sampleFresh: Boolean(imuFlags & IMU_STATUS.SAMPLE_FRESH),
        rotationAxisLearned: Boolean(imuFlags & IMU_STATUS.ROTATION_AXIS_LEARNED),
        accelFusionActive: Boolean(imuFlags & IMU_STATUS.ACCEL_FUSION_ACTIVE),
        // 0.3.4 只追加尾部；旧 48 字节帧返回 null，不能伪装为实测 200 Hz。
        angleDeg: payload.length >= 54 && view.getUint16(48, true) !== 0xffff
          ? view.getUint16(48, true) / 10 : null,
        observedRateHz: payload.length >= 54 ? view.getUint16(50, true) / 10 : null,
        missedImuSlots: payload.length >= 54 ? view.getUint16(52, true) : null,
        activeAxis: payload[31],
        gyroDps: {
          x: view.getInt16(32, true) / 10,
          y: view.getInt16(34, true) / 10,
          z: view.getInt16(36, true) / 10
        },
        vibrationG: view.getUint16(38, true) / 1000,
        gyroBiasDps: view.getInt16(40, true) / 100,
        sampleAgeMs: sampleAgeMs === 0xffff ? null : sampleAgeMs,
        revolutions: view.getUint16(44, true),
        lastEventTime: view.getUint16(46, true)
      } : null
    };
  }

  if (frame.type === MESSAGE.CHANNEL && payload.length >= 28) {
    return {
      kind: "channel",
      ...frame,
      channel: payload[0],
      used: Boolean(payload[1]),
      rawAdc: view.getInt32(2, true),
      filteredAdc: view.getInt32(6, true),
      zeroOffset: view.getInt32(10, true),
      scale: view.getFloat32(14, true),
      weight: view.getFloat32(18, true),
      zeroSpan: view.getInt16(22, true),
      zeroStddev: view.getUint16(24, true) / 10,
      torque: view.getInt16(26, true) / 100
    };
  }

  if (frame.type === MESSAGE.RUNTIME && payload.length === 54 && payload[0] === 1) {
    return {
      kind: "runtime", ...frame,
      watchdogEnabled: Boolean(payload[1] & 1),
      watchdogConflict: Boolean(payload[1] & 2),
      batteryAdcConfigured: Boolean(payload[1] & 4),
      batterySocValidated: Boolean(payload[1] & 8),
      batteryReadingValid: Boolean(payload[1] & 16),
      missedBridgeSlots: view.getUint32(2, true),
      maxMissedBridgeBurst: view.getUint32(6, true),
      maxImuServiceGapUs: view.getUint32(10, true),
      maxAcquisitionUs: view.getUint32(14, true),
      maxLoopUs: view.getUint32(18, true),
      maxControlServiceUs: view.getUint32(22, true),
      rejectedControlRequests: view.getUint32(26, true),
      responseQueueOverflows: view.getUint32(30, true),
      indicationTimeouts: view.getUint32(34, true),
      droppedCpsNotifications: view.getUint32(38, true),
      resetReason: view.getUint32(42, true),
      adcFailures: view.getUint32(46, true),
      missedImuSlots: view.getUint32(50, true)
    };
  }

  if (frame.type === MESSAGE.CONTROL_RESPONSE && payload.length >= 10) {
    return {
      kind: "controlResponse",
      ...frame,
      opcode: payload[0],
      result: payload[1],
      reason: payload[2],
      candidateActive: Boolean(payload[3]),
      transactionId: view.getUint16(4, true),
      auditCount: view.getUint16(6, true),
      flagsValue: view.getUint16(8, true),
      flags: decodeFlags(view.getUint16(8, true)),
      lastAudit: payload.length >= 26 ? {
        calibrationCounter: view.getInt32(10, true),
        transactionId: view.getUint16(14, true),
        stableSegments: view.getUint16(16, true),
        maePercent: view.getInt16(18, true) / 100,
        biasPercent: view.getInt16(20, true) / 100,
        rmsePercent: view.getInt16(22, true) / 100,
        result: payload[24],
        reason: payload[25]
      } : null
    };
  }

  return { kind: "unknown", ...frame };
}

function decodeCpsMeasurement(buffer, previous = {}) {
  const bytes = bytesFromBuffer(buffer);
  if (bytes.length < 4) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const flags = view.getUint16(0, true);
  const sample = { power: view.getInt16(2, true), flags };
  /* Cycling Power Measurement bit3 表示 Crank Revolution Data Present。 */
  if (flags & (1 << 3)) {
    if (bytes.length < 8) return null;
    const revolutions = view.getUint16(4, true);
    const eventTime = view.getUint16(6, true);
    sample.revolutions = revolutions;
    sample.eventTime = eventTime;
    if (Number.isFinite(previous.revolutions) && Number.isFinite(previous.eventTime)) {
      const deltaRevs = (revolutions - previous.revolutions + 0x10000) & 0xffff;
      const deltaTicks = (eventTime - previous.eventTime + 0x10000) & 0xffff;
      if (deltaRevs > 0 && deltaTicks > 0) sample.cadence = (deltaRevs * 60 * 1024) / deltaTicks;
    }
  }
  return sample;
}

function decodeCadenceDiagnostics(buffer) {
  const bytes = bytesFromBuffer(buffer);
  if (bytes.length !== 20 || bytes[0] !== 1) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const status = bytes[2];
  const sampleAgeMs = view.getUint16(14, true);
  return {
    kind: "cadenceSensor",
    sequence: bytes[1],
    cadence: view.getUint16(18, true) / 10,
    sensor: {
      online: Boolean(status & IMU_STATUS.AVAILABLE),
      calibrated: Boolean(status & IMU_STATUS.CALIBRATED),
      moving: Boolean(status & IMU_STATUS.MOVING),
      shock: Boolean(status & IMU_STATUS.SHOCK),
      lowConfidence: Boolean(status & IMU_STATUS.LOW_CONFIDENCE),
      sampleFresh: Boolean(status & IMU_STATUS.SAMPLE_FRESH),
      rotationAxisLearned: Boolean(status & IMU_STATUS.ROTATION_AXIS_LEARNED),
      accelFusionActive: Boolean(status & IMU_STATUS.ACCEL_FUSION_ACTIVE),
      activeAxis: bytes[3],
      gyroDps: {
        x: view.getInt16(4, true) / 10,
        y: view.getInt16(6, true) / 10,
        z: view.getInt16(8, true) / 10
      },
      vibrationG: view.getUint16(10, true) / 1000,
      gyroBiasDps: view.getInt16(12, true) / 100,
      sampleAgeMs: sampleAgeMs === 0xffff ? null : sampleAgeMs,
      revolutions: view.getUint16(16, true)
    }
  };
}

function floatBytes(value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setFloat32(0, Number(value), true);
  return Array.from(bytes);
}

function int32Bytes(value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setInt32(0, Number(value), true);
  return Array.from(bytes);
}

function uint16Bytes(value) {
  const bytes = new Uint8Array(2);
  new DataView(bytes.buffer).setUint16(0, Number(value), true);
  return Array.from(bytes);
}

function buildControlFrame(sequence, opcode, args = []) {
  return buildFrame(MESSAGE.CONTROL_REQUEST, sequence, Date.now(), [opcode, ...args]);
}

module.exports = {
  PROTOCOL_VERSION,
  MAX_FRAME_SIZE,
  MAX_PAYLOAD_SIZE,
  MESSAGE,
  CONTROL,
  RESULT,
  FLAG,
  IMU_STATUS,
  crc16,
  buildFrame,
  parseFrame,
  decodeFlags,
  decodeLegacyTelemetry,
  decodeV2Frame,
  decodeCpsMeasurement,
  decodeCadenceDiagnostics,
  buildControlFrame,
  floatBytes,
  int32Bytes,
  uint16Bytes
};
