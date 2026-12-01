(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.SpmBleReadLoop = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // 每次数据返回后再安排下一次读取，避免 Web Bluetooth 的 GATT 请求重叠。
  function start({ read, onValue, onError, intervalMs = 250, timeoutMs = 2000,
    schedule = setTimeout, cancel = clearTimeout }) {
    let active = true;
    let nextTimer;
    let deadline;
    const stop = () => {
      active = false;
      cancel(nextTimer);
      cancel(deadline);
    };
    const fail = (error) => {
      if (!active) return;
      stop();
      onError(error);
    };
    const poll = async () => {
      if (!active) return;
      deadline = schedule(() => fail(new Error("BLE 数据读取超时")), timeoutMs);
      try {
        const value = await read();
        if (!active) return;
        cancel(deadline);
        onValue(value);
        nextTimer = schedule(poll, intervalMs);
      } catch (error) { fail(error); }
    };
    nextTimer = schedule(poll, intervalMs);
    return stop;
  }
  return { start };
});
