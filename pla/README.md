# Spider Power Meter · PlatformIO

当前固件为 **0.3.4 软件验证候选版**，SRM 对照、独立 IMU 采样、三轴零偏、角度融合、诊断与验证边界见 [本轮更新记录](docs/27_SRM对照与0.3.4运动链路优化.md)。既有归零与温补改进见 [0.3.3 记录](docs/26_厂商方案借鉴与零点可靠性改进.md)，长骑计时见 [0.3.2 记录](docs/25_固件0.3.2连续采样与长骑计时优化.md)。

这是 Spider Power Meter 的独立 PlatformIO 固件工程，可直接在 VS Code 的 PlatformIO IDE 中打开 `pla` 文件夹。

完整交接从 `docs/00_完整项目手册.md` 开始；电路、程序、交付索引和当前状态分别见 `docs/17_...` 至 `docs/20_...`。

当前硬件主线已改为 Type-C + 内置 1S LiPo，电源路径与布局规则见 `docs/23_Type-C调试与充电设计.md`。

## 目录

- `src/`：nRF52840、BLE CPS、ADS1220、校准和功率算法。
- `include/spm_board_profile.h`：唯一允许填写量产 PCB GPIO 的位置；默认值为安全禁用，不会产生伪造功率。
- `test/`：平台无关核心算法测试源。
- `docs/`：硬件 BOM、PCB 网络、SRM 精度闭环、量产成本门控的随项目快照。
- `miniprogram/`：可直接导入微信开发者工具的小程序工程。
- `frontend/`：网页调试台。

## 构建

```sh
pio run
pio run -e spm_promicro_nrf52840_ads1220
pio run -e spm_nrf52840_dk_ads1220_smoke
```

默认环境是 ProMicro nRF52840 / nice!nano 兼容板 + ADS1220 技术验证配置。8 个应变片组成两个全桥，分别接 ADS1220 的 AIN0/AIN1 与 AIN2/AIN3。

`spm_nrf52840_dk` 保持安全未配置模式；`spm_nrf52840_dk_ads1220_smoke` 仅做编译验证。ProMicro 配置用于散件技术验证，不是最终生产 PCB。

## ProMicro 技术验证接线

| ProMicro 引脚 | nRF GPIO | ADS1220/模块 |
|---|---|---|
| D4 | P0.22 | SCK |
| D5 | P0.24 | DIN/MOSI |
| D6 | P1.00 | DOUT/MISO |
| D7 | P0.11 | CS |
| D8 | P1.04 | DRDY |
| D23 / VCC_ENABLE | P0.13 | 模块/桥路电源使能 |
| D2 | P0.17 | MPU6050 SDA |
| D18 | P1.15 | MPU6050 SCL |

桥1：4片全桥接 AIN0/AIN1；桥2：4片全桥接 AIN2/AIN3。两桥共用激励，ADS1220 使用实际桥路激励作为外部比率参考。验证阶段 `VCC_ENABLE` 常开，不做每帧断电。

不使用磁铁或霍尔。MPU6050 默认读取 Z 轴陀螺仪，积分 360 度生成一圈踏频事件；上电后曲柄需静止约 1 秒完成零偏校准。若模块安装方向不同，修改 `SPM_MPU6050_GYRO_AXIS` 为 0/1/2。

当前固件以低功耗 25 Hz 采集双桥和 IMU，踏频按 20-200 rpm 范围输出整数；连续角速度负责起步估计，可信整圈事件可用后以圈周期踏频为准。功率使用按 25 Hz 重整的自适应扭矩滤波和最近约 120 ms 滚动平均，并以 250 ms 周期上报。MPU6050 内部温度仅作为验证板温度代理，温补系数默认为零，未经冷热台架或温箱标定不得启用非零系数。

## 烧录前必须完成

1. 将原理图最终 GPIO 填入 `include/spm_board_profile.h`。
2. 在真实硬件上验证 ADS1220 寄存器、DRDY、桥路稳定时间、温度和电池分压。
3. 通过台架、温箱、SRM 对标和长期漂移测试后，才允许宣称精度指标。

微信小程序位于本项目的 `miniprogram/`，但它仍须由微信开发者工具导入；PlatformIO 只构建 `src/` 中的 nRF52840 固件，不会把小程序作为烧录内容。
