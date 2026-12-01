# PCB 网络与固件接入清单（Rev A）

这份清单把 `14_PCB_RevA_BOM.md` 的器件变成原理图网络。先按网络名画图，再在 nRF52840 QIAA 引脚表中分配 GPIO；不要从开发板示例直接抄引脚号。

## 必须存在的网络

| 网络名 | 原理图端点 | 固件宏 / 约束 |
|---|---|---|
| `VBAT` | CR2450 正极、nRF 电源、RF/数字去耦 | 允许电压范围必须覆盖电池全寿命。 |
| `VBAT_A` | FB1 后、ADS1220 AVDD/DVDD、ADC 去耦 | 与 `VBAT` 通过 FB1 相连；ADC 旁边放 C9。 |
| `AGND` | 两个桥 `EXC−`、ADS1220 REFN0、输入 RC | 在 ADC 安静区域与连续 L2 GND 单点汇接；不可切断 RF 回流。 |
| `BRIDGE_EN` | nRF GPIO → Q1 栅极网络 | 推挽 GPIO；Rev A 定义低电平打开 P-MOS。 |
| `BRIDGE_EXC+` | Q1 后、两桥 EXC+、ADS1220 REFP0 | 必须从 Q1 后 Kelvin 回采到 REFP0，保证比率测量。 |
| `BR1_SIG_P/N` | 全桥 1 信号对 → R6/R7 → AIN0/AIN1 | 差分成对、等长、远离 SPI/RF。 |
| `BR2_SIG_P/N` | 全桥 2 信号对 → R8/R9 → AIN2/AIN3 | 差分成对、等长、远离 SPI/RF。 |
| `ADC_SCK/DIN/DOUT/CS` | nRF SPI ↔ ADS1220 | 其中 `CS` 必须单独 GPIO；SPI 模式 1，目标 1 MHz。 |
| `ADC_DRDY` | ADS1220 DRDY → nRF GPIO | 专用可中断 GPIO；在 330 SPS 时单次转换超时设 6 ms。 |
| `I2C_SCL/SDA` | nRF ↔ LIS2DW12、TMP117 | 4.7 kΩ 上拉到 VBAT；同一总线。 |
| `IMU_INT1` | LIS2DW12 INT1 → nRF GPIO | 可中断 GPIO，用于唤醒。 |
| `HALL_OUT` | DRV5032 OUT → nRF GPIO | 可中断 GPIO；每圈一次磁铁事件。 |
| `BAT_SENSE` | R10/R11 中点 → nRF SAADC 输入 | 必须选择 SAADC 模拟脚；按 2.2 MΩ/680 kΩ 使用分压系数 4.2352941。 |
| `SWDIO/SWDCLK/RESET` | 测试焊盘 ↔ nRF | 保留，不与业务 GPIO 共用。 |
| `RF_ANT` | nRF RF → π 网络 → PCB 天线/U.FL | 50 Ω 受控阻抗；天线区四层禁铜。 |

## 固件填表

原理图完成 GPIO 分配后，只改 [spm_board_profile.h](../firmware/platformio/src/spm_board_profile.h) 的这些宏：

```c
#define SPM_ADC_BACKEND SPM_ADC_BACKEND_ADS1220
#define SPM_PIN_ADC_SCK        /* ADC_SCK 对应 GPIO */
#define SPM_PIN_ADC_MOSI       /* ADC_DIN 对应 GPIO */
#define SPM_PIN_ADC_MISO       /* ADC_DOUT 对应 GPIO */
#define SPM_PIN_ADC_CS         /* ADC_CS 对应 GPIO */
#define SPM_PIN_ADC_DRDY       /* ADC_DRDY 对应 GPIO */
#define SPM_PIN_BRIDGE_EN      /* BRIDGE_EN 对应 GPIO */
#define SPM_PIN_CADENCE        /* HALL_OUT 对应 GPIO */
#define SPM_PIN_BATTERY_ADC    /* BAT_SENSE 对应 SAADC 引脚 */
```

在实物 GPIO 未冻结前，以上宏必须维持 `-1` 与 `SPM_ADC_BACKEND_NONE`。这是故意的安全机制：ADC 配置寄存器读回不正确、DRDY 超时或桥路没有激励时，固件会锁住功率输出。

## 首板上电顺序

1. 不接应变片与电池，限流电源从 3.0 V 上电，确认 nRF 静态电流和 SWD。
2. 确认 32 MHz/32.768 kHz 时钟、BLE 广播和 RF 匹配预留位。
3. 接 ADS1220 前，用逻辑分析仪检查 `CS/SCK/DIN/DOUT/DRDY`；先确认寄存器读回。
4. 接两个等效 1 kΩ 电桥或精密电阻网络，确认 `BRIDGE_EN` 脉冲、`BRIDGE_EXC+` 稳定时间和 24 位符号。
5. 最后才贴应变片并做零点、挂重、温箱与 SRM 对标；任何一步失败都不能对外输出可信功率。

## 已实现的固件保护

- `ads1220.c` 使用 ADS1220 复位、寄存器写入/读回、DRDY 超时与 24 位二补码符号扩展。
- Rev A 采用外部参考模式：`REFP0 = BRIDGE_EXC+`，从而将桥路激励变化从比例测量中抵消。
- 每个采样帧只开启桥路、等待 `SPM_BRIDGE_SETTLE_US`、读取两桥、随后关闭桥路。
- `spm_nrf52840_dk_ads1220_smoke` 是实际 ADS1220 分支的编译冒烟目标；它的 GPIO 只用于编译验证，不是 PCB 引脚表。
