import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { parseMeasurement } from "../power-compare/src/ble.js";
import mini from "../miniprogram/utils/protocol.js";
import plaMini from "../pla/miniprogram/utils/protocol.js";

const frames = readFileSync(process.argv[2], "utf8");
const hex = /^CPS ([0-9a-f]+)$/m.exec(frames)?.[1];
assert.equal(hex, "2000410145238967", "Use the golden frame emitted by actual main.cpp");
const packet = Buffer.from(hex, "hex");
const expected = { power: 321, crank: 0x2345, eventTime: 0x6789 };
assert.deepEqual(parseMeasurement(packet), expected);
assert.throws(() => parseMeasurement(packet.subarray(0, 7)));
for (const module of [mini, plaMini]) {
  assert.deepEqual(module.decodeCpsMeasurement(packet),
    { power: expected.power, flags: 0x20, revolutions: expected.crank, eventTime: expected.eventTime });
  assert.equal(module.decodeCpsMeasurement(packet.subarray(0, 7)), null);
}
for (const directory of ["frontend", "pla/frontend"]) {
  const source = readFileSync(new URL(`../${directory}/cps-wire.js`, import.meta.url), "utf8");
  const browser = { ArrayBuffer, DataView };
  vm.runInNewContext(source, browser);
  assert.deepEqual({ ...browser.SpmCpsWire.parseMeasurement(packet) }, { flags: 0x20, ...expected });
  assert.equal(browser.SpmCpsWire.parseMeasurement(packet.subarray(0, 7)), null);
}
console.log("CPS wire: actual firmware frame and truncated frame agree across all clients");
