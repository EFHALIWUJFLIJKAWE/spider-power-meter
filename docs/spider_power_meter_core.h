{
  "project": "盘爪式自行车功率计 / Spider Power Meter",
  "final_direction": "nRF52840裸芯片 + 8应变片 + 低噪声ADC + 加速度计 + BLE Cycling Power + ANT+ Bicycle Power",
  "not_final": [
    "HX711最终版",
    "MPU6050最终版",
    "曲柄臂贴片最终版",
    "只支持BLE的自定义服务"
  ],
  "target_head_units": [
    "Magene C506SE",
    "Garmin",
    "ANT+码表",
    "BLE功率计客户端"
  ],
  "mechanical": {
    "type": "spider/盘爪",
    "interface_notes": [
      "BCD110",
      "EASTON接口"
    ],
    "material": "7075-T6铝合金",
    "manufacturing": "CNC",
    "notes": [
      "局部敏感区",
      "圆角过渡",
      "电子区内置",
      "防水防震"
    ]
  },
  "firmware_modules": [
    "strain_adc",
    "filters",
    "calibration",
    "cadence_calc",
    "power_calc",
    "ble_cps",
    "ant_bpwr",
    "accel",
    "battery",
    "settings_storage"
  ]
}