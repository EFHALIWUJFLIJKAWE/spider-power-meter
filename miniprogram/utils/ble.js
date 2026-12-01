const DEFAULT_DEVICE_NAME = "SPM-BCD110-042";

// 微信开发者工具和部分桌面环境没有完整 BLE 能力；这里先做能力探测，
// 页面层只关心结果，不需要知道当前是真机蓝牙还是模拟回退。
function isBluetoothAvailable() {
  return typeof wx !== "undefined" &&
    typeof wx.openBluetoothAdapter === "function" &&
    typeof wx.startBluetoothDevicesDiscovery === "function";
}

function openBluetoothAdapter() {
  return new Promise((resolve) => {
    if (!isBluetoothAvailable()) {
      resolve({
        ok: false,
        reason: "当前环境不支持微信 BLE API，已进入模拟模式"
      });
      return;
    }

    wx.openBluetoothAdapter({
      mode: "central",
      success: () => resolve({ ok: true }),
      fail: (error) => resolve({
        ok: false,
        reason: error && error.errMsg ? error.errMsg : "蓝牙初始化失败"
      })
    });
  });
}

function startDiscovery() {
  return new Promise((resolve) => {
    if (!isBluetoothAvailable()) {
      // 没有 BLE API 时返回一台模拟功率计，让 UI、交互和后续演示都能继续走完。
      resolve({
        ok: false,
        devices: [{
          name: DEFAULT_DEVICE_NAME,
          deviceId: "SIMULATED-SPM-042",
          RSSI: -48
        }],
        reason: "模拟设备"
      });
      return;
    }

    wx.startBluetoothDevicesDiscovery({
      allowDuplicatesKey: false,
      powerLevel: "medium",
      success: () => {
        setTimeout(() => {
          wx.getBluetoothDevices({
            success: (res) => resolve({
              ok: true,
              devices: (res.devices || []).filter((device) => {
                const name = device.name || device.localName || "";
                // 量产固件建议统一广播名前缀，例如 SPM-型号-序列号，方便售后和工厂测试筛选。
                return name.includes("SPM") || name.includes("Power");
              })
            }),
            fail: (error) => resolve({
              ok: false,
              devices: [],
              reason: error && error.errMsg ? error.errMsg : "读取蓝牙设备失败"
            })
          });
        }, 900);
      },
      fail: (error) => resolve({
        ok: false,
        devices: [],
        reason: error && error.errMsg ? error.errMsg : "搜索蓝牙设备失败"
      })
    });
  });
}

module.exports = {
  DEFAULT_DEVICE_NAME,
  openBluetoothAdapter,
  startDiscovery
};
