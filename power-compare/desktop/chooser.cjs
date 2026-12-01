class BluetoothChooser {
  pending = null;
  update(devices, callback, notify) {
    // 扫描会多次更新列表。只允许明确选择列表中的设备，绝不默认选第一台。
    const list = devices.map(d => ({id:d.deviceId,name:d.deviceName || '未命名功率计'}));
    if (!this.pending) this.pending = {callback,notify,devices:list,timer:setTimeout(() => this.finish(''),60000)};
    else { this.pending.callback=callback; this.pending.devices=list; }
    this.pending.notify({devices:list,open:true});
  }
  finish(id) {
    const pending = this.pending;
    if (!pending) return false;
    if (id !== '' && !pending.devices.some(d => d.id === id)) return false;
    this.pending = null; clearTimeout(pending.timer);
    pending.notify({devices:[],open:false});
    pending.callback(id); return true;
  }
}
module.exports = { BluetoothChooser };
