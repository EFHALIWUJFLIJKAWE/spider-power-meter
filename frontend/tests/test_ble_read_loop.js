const assert = require("node:assert/strict");
const { start } = require("../ble-read-loop");

async function main() {
  const timers = new Map();
  let id = 0;
  let finish;
  let calls = 0;
  const values = [];
  const errors = [];
  const options = {
    read: () => { calls += 1; return new Promise((resolve) => { finish = resolve; }); },
    onValue: (value) => values.push(value), onError: (error) => errors.push(error),
    schedule: (fn, delay) => { timers.set(++id, { fn, delay }); return id; },
    cancel: (key) => timers.delete(key)
  };
  const fire = (delay) => {
    const [key, timer] = [...timers.entries()].find(([, item]) => item.delay === delay);
    timers.delete(key);
    return timer.fn();
  };
  const stop = start(options);
  let reading = fire(250);
  assert.equal(calls, 1);
  assert.equal([...timers.values()].some((t) => t.delay === 250), false);
  finish(123);
  await reading;
  assert.deepEqual(values, [123]);
  reading = fire(250);
  stop();
  finish(456);
  await reading;
  assert.deepEqual(values, [123], "断线后不接受旧异步结果");
  assert.equal(timers.size, 0);

  start(options);
  reading = fire(250);
  fire(2000);
  assert.equal(errors.length, 1);
  assert.equal(timers.size, 0, "超时的底层读取不能取消，必须停止而不是重叠重试");
  finish(789);
  await reading;
  assert.deepEqual(values, [123]);
  start({ ...options, read: async () => { throw new Error("disconnected"); } });
  await fire(250);
  assert.equal(errors.length, 2);
  assert.equal(timers.size, 0);
  console.log("Web BLE read-loop tests passed: refresh, serialization, disconnect, timeout, read failure");
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
