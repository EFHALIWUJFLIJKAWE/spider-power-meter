# Firmware CMake / Compatibility Mirror

> 固件唯一主线是 `../pla/`。本目录保留 CMake 主机测试入口和历史路径兼容，公共算法、测试和 PlatformIO 入口从 `pla/` 同步；不要在两个目录各自开发同一功能。

This firmware tree is split into hardware-facing adapters and platform-independent power meter logic.

The current code is a host-buildable baseline for:

- zero calibration
- hanging-weight scale calculation
- low-pass filtering
- cadence event calculation
- torque and power calculation
- BLE Cycling Power payload and private V2 protocol builders
- ANT+ Bicycle Power page builder (the ANT+ stack is still not integrated)

Hardware work that remains intentionally incomplete:

- final production PCB and GPIO map
- final nRF52840 pin map
- LIS2DW12/TMP117 real drivers and wake interrupt setup
- real-hardware flash power-loss testing
- ANT+ SDK/Network Key integration

## PlatformIO 主程序

`platformio.ini` 默认使用 ProMicro nRF52840 / nice!nano 兼容板、ADS1220 和 MPU6050。8 个应变片组成两个全桥；踏频由陀螺仪积分检测，不需要磁铁或霍尔。nRF52840-DK 环境继续保留作兼容构建。

主程序入口是 `platformio/src/main.cpp`，它具备以下产品级行为边界：

- 固定 80 Hz 非阻塞采样调度，不使用演示性质的十次循环。
- 踏频 GPIO 中断只记录时间戳，计算和 BLE 操作留给主循环，避免 ISR 阻塞。
- 多通道中值预处理、温补/扭矩/功率计算，以及 BLE Cycling Power Measurement 通知。
- 码表发起 `Start Offset Compensation` 时，静止采满 128 个样本，质量不合格或写入失败就拒绝更新零点。
- LittleFS 双槽位保存标定数据，并使用核心模块 CRC 进行开机恢复校验。
- 未确定 ADC 型号或 PCB 引脚时进入安全待配置模式，输出功率固定为零，不伪造测量值。
- 新设备必须先写入经挂重/台架确认的出厂斜率标定；只有已有有效标定的设备才接受码表零点校准。

在 VS Code 中打开工作区后，安装推荐的 **PlatformIO IDE**，运行任务 `SPM: PlatformIO 编译 nRF52840 主程序` 即可构建。

> 量产 PCB 还必须在 `platformio/src/spm_board_profile.h` 填写实际引脚，并在实板验证 ADS1220 的寄存器、DRDY、桥路稳定时间和噪声。当前原理图尚未锁定这些条件，因此这里不能也不应假装已经可直接量产烧录。

Build from this directory:

```sh
cmake -S . -B build
cmake --build build
ctest --test-dir build --output-on-failure
```
