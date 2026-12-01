(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (typeof module !== "object" || !module.exports) root.SpmCpsWire = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const fields = [[0, 1], [2, 2], [4, 6], [5, 4], [6, 4], [7, 4], [8, 3], [9, 2], [10, 2], [11, 2]];
  function dataView(buffer) {
    if (ArrayBuffer.isView(buffer)) return new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
    return buffer instanceof ArrayBuffer ? new DataView(buffer) : null;
  }

  // 通用 CPS 严格使用 bit5；bit3 只描述累计扭矩的来源，不占字节。
  function parseMeasurement(buffer) {
    const view = dataView(buffer);
    if (!view || view.byteLength < 4) return null;
    const flags = view.getUint16(0, true);
    const sample = { flags, power: view.getInt16(2, true), crank: null, eventTime: null };
    let offset = 4;
    for (const [bit, size] of fields) {
      if (!(flags & (1 << bit))) continue;
      if (offset + size > view.byteLength) return null;
      if (bit === 5) {
        sample.crank = view.getUint16(offset, true);
        sample.eventTime = view.getUint16(offset + 2, true);
      }
      offset += size;
    }
    return sample;
  }

  function crankDelta(current, previous) {
    if (current?.crank == null || previous?.crank == null ||
        current.eventTime == null || previous.eventTime == null) return null;
    const rev = (current.crank - previous.crank) & 0xffff;
    const ticks = (current.eventTime - previous.eventTime) & 0xffff;
    return rev && ticks ? rev * 60 * 1024 / ticks : null;
  }

  return { dataView, parseMeasurement, crankDelta };
});
