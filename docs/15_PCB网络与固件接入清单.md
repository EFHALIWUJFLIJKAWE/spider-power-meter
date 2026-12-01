# PCB 网络与固件接入清单（Rev A）

这份清单把 `14_PCB_RevA_BOM.md` 的器件变成原理图网络。先按网络名画图，再在 nRF52840 QIAA 引脚表中分配 GPIO；不要从开发板示例直接抄引脚号。

## 必须存在的网络

| 网络名 | 原理图端点 | 固件宏 / 约束 |
|---|---|---|
| `VBUS_RAW/VBUS_PROT` | Type-C VBUS → D4/F1 → U6 IN 与 nRF VBUS | 5 V 接口域；禁止直接接 `VDD_3V0`。 |
| `USB_CC1/USB_CC2` | Type-C CC1/CC2 → 各自 5.1 kΩ → GND | 两颗独立 Rd，不做 USB-PD。 |
| `USB_DP/USB_DM` | Type-C D+/D− → D3 → nRF 专用 D+/D− | 90 Ω 差分对；不是 GPIO，不占 P0.24/P0.25。 |
| `PACK_BAT/BAT_NTC` | 内置 1S LiPo → U6 BAT/TS | 带保护板和电芯 NTC；约 3.0–4.2 V。 |
| `SYS_RAW` | U6 OUT → U7 IN/EN | power-path 输出；插 USB 时最高约 4.4 V。 |
| `VDD_3V0` | U7 OUT → nRF、传感器、数字上拉 | 系统稳压 3.0 V；不与 `PACK_BAT` 直连。 |
| `VBAT_A` | VDD_3V0 → FB1 → ADS1220 AVDD/DVDD、ADC 去耦 | ADC 旁放 C9，保持模拟安静。 |
| `AGND` | 两个桥 `EXC−`、ADS1220 REFN0、输入 RC | 在 ADC 安静区域与连续 L2 GND 单点汇接；不可切断 RF 回流。 |
| `BRIDGE_EN` | nRF GPIO → Q1 栅极网络 | 推挽 GPIO；Rev A 定义低电平打开 P-MOS。 |
| `BRIDGE_EXC+` | Q1 后、两桥 EXC+、ADS1220 REFP0 | 必须从 Q1 后 Kelvin 回采到 REFP0，保证比率测量。 |
| `BR1_SIG_P/N` | 全桥 1 信号对 → R6/R7 → AIN0/AIN1 | 差分成对、等长、远离 SPI/RF。 |
| `BR2_SIG_P/N` | 全桥 2 信号对 → R8/R9 → AIN2/AIN3 | 差分成对、等长、远离 SPI/RF。 |
| `ADC_SCK/DIN/DOUT/CS` | nRF SPI ↔ ADS1220 | 其中 `CS` 必须单独 GPIO；SPI 模式 1，目标 1 MHz。 |
| `ADC_DRDY` | ADS1220 DRDY → nRF GPIO | 专用可中断 GPIO；在 330 SPS 时单次转换超时设 6 ms。 |
| `I2C_SCL/SDA` | nRF ↔ LIS2DW12、TMP117 | 4.7 kΩ 上拉到 `VDD_3V0`；同一总线。 |
| `IMU_INT1` | LIS2DW12 INT1 → nRF GPIO | 可中断 GPIO，用于唤醒。 |
| `BAT_SENSE` | R10/R11 中点 → nRF SAADC 输入 | 必须选择 SAADC 模拟脚；按 2.2 MΩ/680 kΩ 使用分压系数 4.2352941。 |
| `CHARGE_EN1` | nRF GPIO → U6 EN1，R18 下拉 | 复位保持 USB100；USB 栈确认允许后才切 USB500。 |
| `CHARGE_STATUS/USB_POWER_GOOD` | U6 CHG/PGOOD → nRF GPIO | 开漏低有效，100 kΩ 上拉到 `VDD_3V0`。 |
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
#define SPM_PIN_BATTERY_ADC    /* BAT_SENSE 对应 SAADC 引脚 */
#define SPM_PIN_CHARGE_500MA   /* CHARGE_EN1 对应 GPIO */
#define SPM_PIN_CHARGE_STATUS  /* CHG 对应 GPIO */
#define SPM_PIN_USB_POWER_GOOD /* PGOOD 对应 GPIO */
```

在实物 GPIO 未冻结前，以上宏必须维持 `-1` 与 `SPM_ADC_BACKEND_NONE`。这是故意的安全机制：ADC 配置寄存器读回不正确、DRDY 超时或桥路没有激励时，固件会锁住功率输出。

## 首板上电顺序

1. 不装电池和应变片，以限流 USB 5 V 上电，确认 `VBUS_PROT/SYS_RAW/VDD_3V0` 无短路、无反灌。
2. 通过 SWD 首烧，确认时钟、BLE、nRF VBUS/DECUSB 和 Type-C 正反插枚举。
3. 用电池模拟器覆盖 3.0–4.2 V，验证插拔 USB 不复位，再连接合格的带 NTC 内置 LiPo。
4. 接 ADS1220 前，用逻辑分析仪检查 `CS/SCK/DIN/DOUT/DRDY`；先确认寄存器读回。
5. 接两个等效 1 kΩ 电桥或精密电阻网络，确认 `BRIDGE_EN` 脉冲、`BRIDGE_EXC+` 稳定时间和 24 位符号。
6. 最后才贴应变片并做零点、挂重、温箱、充电热耦合与 SRM 对标；任何一步失败都不能对外输出可信功率。

## 已实现的固件保护

- `ads1220.c` 使用 ADS1220 复位、寄存器写入/读回、DRDY 超时与 24 位二补码符号扩展。
- Rev A 采用外部参考模式：`REFP0 = BRIDGE_EXC+`，从而将桥路激励变化从比例测量中抵消。
- 每个采样帧只开启桥路、等待 `SPM_BRIDGE_SETTLE_US`、读取两桥、随后关闭桥路。
- `spm_nrf52840_dk_ads1220_smoke` 是实际 ADS1220 分支的编译冒烟目标；它的 GPIO 只用于编译验证，不是 PCB 引脚表。
