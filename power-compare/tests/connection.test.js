import test from 'node:test';
import assert from 'node:assert/strict';
import { PowerConnection } from '../src/ble.js';

function fixture({ fail = false } = {}) {
  const characteristic = new EventTarget();
  characteristic.startNotifications = async () => { if (fail) throw new Error('subscription failed'); };
  const device = new EventTarget();device.id = 'test-device';device.name = 'Test meter';
  device.gatt = {connected:false,connect:async () => {device.gatt.connected=true;return {getPrimaryService:async()=>({getCharacteristic:async()=>characteristic})};},
    disconnect:()=>{device.gatt.connected=false;device.dispatchEvent(new Event('gattserverdisconnected'));}};
  Object.defineProperty(globalThis, 'navigator', {configurable:true,value:{bluetooth:{requestDevice:async()=>device}}});
  globalThis.window = {isSecureContext:true};
  const status = [], samples = [];
  const connection = new PowerConnection(sample => samples.push(sample), (...args) => status.push(args));
  return {device,characteristic,connection,status,samples};
}
test('连接订阅和断开后不再接收旧通知', async () => {
  const f = fixture();await f.connection.connect(null);assert.equal(f.status.at(-1)[0], 'connected');
  const v = new DataView(new ArrayBuffer(4));v.setInt16(2,200,true);f.characteristic.value=v;
  f.characteristic.dispatchEvent(new Event('characteristicvaluechanged'));assert.equal(f.samples.length,1);
  f.connection.disconnect();f.characteristic.dispatchEvent(new Event('characteristicvaluechanged'));
  assert.equal(f.samples.length,1);assert.equal(f.device.gatt.connected,false);
});
test('不能用同一设备占两个槽，不能断开另一槽', async () => {
  const f = fixture();f.device.gatt.connected = true;
  await assert.rejects(() => f.connection.connect(f.device.id), /不同/);assert.equal(f.device.gatt.connected,true);
});
test('订阅失败清理 GATT 和状态', async () => {
  const f=fixture({fail:true});await assert.rejects(()=>f.connection.connect(null),/subscription/);
  assert.equal(f.device.gatt.connected,false);assert.equal(f.connection.connecting,false);assert.equal(f.connection.characteristic,null);
});
test('设备主动断连清理旧监听并报告状态', async () => {
  const f=fixture();await f.connection.connect(null);f.device.gatt.disconnect();
  assert.equal(f.connection.characteristic,null);assert.equal(f.status.at(-1)[0],'disconnected');
});
