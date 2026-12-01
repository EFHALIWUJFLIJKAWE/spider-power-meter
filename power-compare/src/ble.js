// Bluetooth SIG Cycling Power Measurement (0x2A63)。解析与蓝牙连接分离，便于离线测试。
export function parseMeasurement(view) {
  if (view.byteLength < 4) throw new Error('CPS 数据包短于 4 字节');
  const flags = view.getUint16(0, true), power = view.getInt16(2, true);
  const result = { power, crank: null, eventTime: null };
  let offset = 4;
  for (const [bit, size] of [[0, 1], [2, 2], [4, 6], [5, 4], [6, 4], [7, 4], [8, 3], [9, 2], [10, 2], [11, 2]]) {
    if (!(flags & (1 << bit))) continue;
    if (offset + size > view.byteLength) throw new Error('CPS 可选字段不完整');
    if (bit === 5) { result.crank = view.getUint16(offset, true); result.eventTime = view.getUint16(offset + 2, true); }
    offset += size;
  }
  return result;
}

export class CadenceTracker {
  previous = null;
  last = null;
  lastChange = 0;
  update(packet, now) {
    if (packet.crank === null) return null;
    const before = this.previous;
    this.previous = { ...packet, received: now };
    if (before && now - before.received < 5) {
      const revolutions = (packet.crank - before.crank + 65536) % 65536;
      const ticks = (packet.eventTime - before.eventTime + 65536) % 65536;
      const rpm = ticks ? revolutions * 60 * 1024 / ticks : null;
      if (revolutions > 0 && rpm > 0 && rpm <= 250) { this.last = rpm; this.lastChange = now; }
    } else { this.last = null; }
    return now - this.lastChange <= 3 ? this.last : (this.last === null ? null : 0);
  }
}

export class PowerConnection {
  device = null;
  characteristic = null;
  generation = 0;
  connecting = false;
  onSample;
  onStatus;
  listener;
  disconnected;
  constructor(onSample, onStatus) { this.onSample = onSample; this.onStatus = onStatus; }
  async connect(otherId) {
    if (!navigator.bluetooth || !window.isSecureContext) throw new Error('请用电脑 Chrome/Edge 在 localhost 或 HTTPS 页面连接蓝牙');
    if (this.connecting || this.device?.gatt.connected) return;
    this.connecting = true;
    const generation = ++this.generation;
    let device;
    try {
      device = await navigator.bluetooth.requestDevice({ filters: [{ services: [0x1818] }] });
      if (device.id === otherId) throw new Error('A 和 B 必须是两台不同的功率计');
      if (generation !== this.generation) return;
      this.device = device;
      this.disconnected = () => { this.cleanup(); this.onStatus('disconnected'); };
      device.addEventListener('gattserverdisconnected', this.disconnected);
      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(0x1818);
      const characteristic = await service.getCharacteristic(0x2a63);
      if (generation !== this.generation) { device.gatt.disconnect(); return; }
      this.characteristic = characteristic;
      const cadence = new CadenceTracker();
      this.listener = event => {
        if (generation !== this.generation) return;
        try {
          const packet = parseMeasurement(event.target.value), now = performance.now() / 1000;
          this.onSample({ power: packet.power, cadence: cadence.update(packet, now) });
        } catch (error) { this.onStatus('packet-error', error.message); }
      };
      characteristic.addEventListener('characteristicvaluechanged', this.listener);
      await characteristic.startNotifications();
      if (generation !== this.generation || !device.gatt.connected) return;
      this.onStatus('connected', device.name || '未命名功率计');
    } catch (error) {
      // 选择了另一槽已连接的设备时，不能断开另一槽的 GATT。
      if (device?.id !== otherId) this.disconnect();
      throw error;
    } finally { this.connecting = false; }
  }
  cleanup() {
    this.generation++;
    this.characteristic?.removeEventListener('characteristicvaluechanged', this.listener);
    this.device?.removeEventListener('gattserverdisconnected', this.disconnected);
    this.characteristic = null;
  }
  disconnect() { const device = this.device; this.cleanup(); if (device?.gatt.connected) device.gatt.disconnect(); this.onStatus('disconnected'); }
}
