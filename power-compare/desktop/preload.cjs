const {contextBridge,ipcRenderer} = require('electron');

// 渲染器只能访问固定通道，不暴露 fs、shell、任意 IPC 或原始 Electron 对象。
contextBridge.exposeInMainWorld('spiderDesktop', {
  version: '0.2.0',
  onBluetoothList: callback => {
    const listener = (_event, data) => callback(data);
    ipcRenderer.on('spider:bluetooth-list', listener);
    return () => ipcRenderer.removeListener('spider:bluetooth-list', listener);
  },
  chooseBluetooth: id => ipcRenderer.invoke('spider:bluetooth-select', id),
});
