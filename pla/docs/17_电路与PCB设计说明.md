# Rev A 电路与 PCB 设计说明

本文是当前 nRF52840 + ADS1220 + Type-C + 内置 1S LiPo 路线的电路设计基线。它用于指导正式原理图和 PCB，不等于已经完成的生产设计；充电细节同时见 `23_Type-C调试与充电设计.md`。

2026-10-21 用户再次确认保留 Type-C + 锂电池。本轮 ADC 选用真实 ADS1220IPWR/PW0016A，运动芯片主线统一为 MPU6050 无磁铁方案；新的脚位映射与封装源不代表历史 EDA 工程已同步。详见 `hardware/review/20261021_PCB续作与ADC封装修正.md`。

## 1. 电气分块

| 分块 | 主要器件 | 输入 | 输出 |
|---|---|---|---|
| USB/充电 | Type-C、BQ24074、ESD | USB 5 V、内置 LiPo | VBUS_PROT、PACK_BAT、SYS_RAW |
| 系统电源 | TPS7A02-3.0、FB1、去耦 | SYS_RAW | VDD_3V0、VBAT_A |
| 桥路激励 | Q1、R1、R2 | VBAT_A、BRIDGE_EN | BRIDGE_EXC+ |
| 应变桥 | SG1-SG8 | BRIDGE_EXC+、AGND | 两组 SIG+/- |
| 模拟采集 | ADS1220、R6-R9、C1-C2 | 两组差分信号 | SPI raw count、DRDY |
| 主控 | nRF52840-QIAA | ADC、IMU、电池 | BLE、ANT+、控制 |
| 运动/踏频 | MPU6050 | I2C、电源、规定外围 | 角速度/加速度、INT；外围和低功耗待复核 |
| 温度 | TMP117 | I2C、电源 | 温度数据 |
| 踏频 | MPU6050/6500 | 有符号角速度 | 积分圈事件与踏频 |
| 射频 | pi 网络、PCB 天线、U.FL | nRF RF | 2.4 GHz |
| 调试 | SWD 测试点 | 调试器 | 烧录、调试、量产测试 |

## 2. 电源树

```text
Type-C VBUS -> ESD/F1 -> VBUS_PROT -> BQ24074 IN
                                  +-> nRF52840 VBUS
Internal protected 1S LiPo -------> BQ24074 BAT/TS
BQ24074 OUT -> SYS_RAW -> TPS7A02-3.0 -> VDD_3V0 -> nRF52840 / I2C sensors
                                             |
PACK_BAT -> R10/R11 -> BAT_SENSE -> SAADC    +-> FB1 -> VBAT_A -> ADS1220
                                                                  |
                                                                  +-> Q1 -> BRIDGE_EXC+
```

设计要求：

- `VBUS_PROT`、`PACK_BAT`、`SYS_RAW`、`VDD_3V0` 和 `VBAT_A` 是不同电源域，但共用连续 L2 GND；禁止用分割地破坏回流。
- FB1 用于抑制数字/RF 高频噪声进入模拟电源，不允许形成无回流的分割地。
- BQ24074 和 TPS7A02 必须远离 TMP117、ADS1220 与桥路入口；充电热量不能污染温漂测量。
- 插拔 USB、BLE 发射和桥路开通瞬间都必须检查 `SYS_RAW/VDD_3V0/VBAT_A` 下陷和恢复。
- Q1 关闭时桥路不得通过 ADC 引脚、ESD 或参考引脚反向供电。
- 高阻电池分压的 RC 时间常数需在 SAADC 采样前等待；量产时用两点电压标定换算。

## 3. 两个全桥

每个全桥由四个 1 kOhm 应变片组成。实际拉压臂分配由 FEA 决定，电气抽象如下：

```text
                  BRIDGE_EXC+
                    /      \
                  SG1      SG2
                   |        |
                SIG+      SIG-
                   |        |
                  SG3      SG4
                    \      /
                      AGND
```

第二桥结构相同。八片不是“八桥”，而是两个桥、每桥四片。

关键点：

- `EXC+` 和 `EXC-` 走线承载桥路电流，`SIG+/-` 是微伏级差分信号。
- 柔板或线束必须让两桥的激励与信号都 Kelvin 返回，不能共享一根细长回线造成比例误差。
- 两桥最好对称布置，用权重融合降低链条侧向力、装配偏心和温度梯度影响。
- 每桥必须可单独查看 raw、zero、span、stddev、torque 和有效状态。

## 4. ADS1220 模拟前端

### 4.1 输入

```text
BR1_SIG_P -- R6 100R ----+---- AIN0
                         |
                       C1 1nF C0G
                         |
BR1_SIG_N -- R7 100R ----+---- AIN1

BR2_SIG_P -- R8 100R ----+---- AIN2
                         |
                       C2 1nF C0G
                         |
BR2_SIG_N -- R9 100R ----+---- AIN3
```

- R6-R9 选 0.1% 薄膜，同桥成对同批次。
- C1/C2 紧贴 ADC，引线对称；电容使用 C0G/NP0，避免压电和温漂。
- 输入保护应位于线束入口，不要在 ADC 高阻输入后放大漏电器件。
- 差分对不能靠近 SCK、晶振、天线或 DC/DC 电感。

### 4.2 比率参考

```text
ADS1220 REFP0 <---------- BRIDGE_EXC+ 实际节点
ADS1220 REFN0 <---------- AGND
```

这样 ADC 读数主要取决于桥路输出与激励的比例。3.0 V 电源变化和 Q1 压降在一阶近似下会被抵消。若把参考改成内部固定电压，桥路激励变化会直接进入扭矩误差。

### 4.3 数字接口

| ADS1220 | nRF52840 | 约束 |
|---|---|---|
| SCLK | `SPM_PIN_ADC_SCK` | SPI mode 1，基线 1 MHz |
| DIN | `SPM_PIN_ADC_MOSI` | 远离模拟输入 |
| DOUT | `SPM_PIN_ADC_MISO` | SPI 数据输出 |
| CS | `SPM_PIN_ADC_CS` | 独立 GPIO |
| DRDY | `SPM_PIN_ADC_DRDY` | 专用可中断 GPIO |
| CLK（PW pin 3） | GND | 内部振荡器模式；不是 SPI SCLK |

ADS1220 没有独立的 RESET 或 START 引脚，复位/启动用 SPI 命令。不得照旧导出的 `ADC_RESET`、`ADC_START` 假网络接线。PW 的 SCLK=1、CS=2、CLK=3、DGND=4、AVSS=5、AIN3=6、AIN2=7、REFN0=8、REFP0=9、AIN1=10、AIN0=11、AVDD=12、DVDD=13、DRDY=14、DOUT=15、DIN=16；RVA 封装编号不同。

当前固件配置流程：复位、写 4 个寄存器、完整读回比较、选择通道、START/SYNC、等待 DRDY、RDATA、24 位符号扩展。任一步失败都锁住本帧功率。

## 5. nRF52840 最小系统

正式原理图必须直接基于 nRF52840-QIAA 官方参考设计逐脚复核：

- 所有 VDD/VSS、DEC1/DEC2/DEC3/DEC4、DCC、DCCH。
- 32 MHz 晶振、负载电容和紧凑回路。
- 32.768 kHz 晶振和负载电容。
- DC/DC 电感和电容。
- SWDIO、SWDCLK、RESET 测试点。
- RF 输出、匹配网络、参考地过孔和天线净空。
- 未使用 GPIO、NFC 引脚和调试状态的明确处理。
- nRF 专用 `D+ / D- / VBUS / DECUSB`，其中 `DECUSB` 紧贴 4.7 µF 有效电容；USB 数据脚不是 P0.24/P0.25。

生产 GPIO 尚未冻结，`pla/include/spm_board_profile.h` 中真实引脚保持 `-1`。这是一项安全机制，不是遗漏。

## 6. I2C 传感器

```text
VDD_3V0 -- R3 4.7k -- I2C_SCL --+-- MPU6050 SCL
                             +-- TMP117 SCL

VDD_3V0 -- R4 4.7k -- I2C_SDA --+-- MPU6050 SDA
                             +-- TMP117 SDA
```

- MPU6050 INT 预留可唤醒中断 GPIO。MPU6050 不是 LIS2DW12 的同封装替换；其 REGOUT/CPOUT/VLOGIC 规定外围、保留脚和上电顺序必须另按官方图复核。
- TMP117 放在 ADC/桥路接线区附近，但避开 nRF、DC/DC、电池和 RF 热源。
- I2C 地址选择脚必须在原理图上明确，避免冲突。
- 传感器去耦距离电源脚不超过约 2 mm。
- 当前固件只预留接口，真实驱动与功耗模式仍待实现。

## 7. IMU 踏频

- 仅使用 MPU6050/6500 陀螺仪的有符号角速度积分生成圈事件。
- 必须验证安装轴、静止零偏、往复振动抑制和动态踏频。
- 当前验证接线见 platformio.ini；量产 IMU 接口及低功耗唤醒仍需硬件验证。

## 8. 射频网络

```text
nRF RF -- C_RF1(shunt) -- L_RF(series) -- C_RF2(shunt) -- PCB antenna
                                         |
                                      U.FL test option
```

实际拓扑必须以 Nordic 参考图和选定天线为准，以上只表示保留可调 pi 网络。

- RF 线短、直、同层、连续参考地。
- RF 两侧布地过孔围栏，但天线辐射区按参考设计禁铜。
- 环形金属盘爪、内置电池、Type-C 外壳、螺钉、灌封和外壳都会改变匹配，VNA 必须在最终装配状态测。
- U.FL 仅调试，可在量产设 DNI；焊盘保留。

## 9. PCB 叠层与布局

推荐首板：

| 层 | 用途 |
|---|---|
| L1 | 器件、短模拟信号、RF、关键高速信号 |
| L2 | 完整连续 GND |
| L3 | VBUS_PROT/PACK_BAT/SYS_RAW/VDD_3V0/VBAT_A 电源分配 |
| L4 | 低速数字、测试与辅助信号 |

布局顺序：

1. 固定盘爪机械孔、PCB 外形、电池仓、螺钉和天线禁布区。
2. 放置 nRF、晶振、DC/DC、RF 匹配和天线。
3. 放置 J1、ESD、ADC、输入 RC 和 Q1，形成模拟安静区。
4. 放置 TMP117、IMU 接口、电池检测和测试点。
5. 先布差分输入和 RF，再布时钟/SPI/I2C，最后铺电源与地。
6. 做回流审查、串扰审查、阻抗审查、ERC/DRC 与制造审查。

## 10. 测试点

至少保留：

- `VBUS_PROT`、`PACK_BAT`、`SYS_RAW`、`VDD_3V0`、`VBAT_A`、`GND`。
- `BRIDGE_EN`、`BRIDGE_EXC+`。
- `BR1_SIG_P/N`、`BR2_SIG_P/N`。
- `ADC_CS`、`ADC_SCK`、`ADC_DIN`、`ADC_DOUT`、`ADC_DRDY`。
- `I2C_SCL/SDA`、`IMU_INT1`、`BAT_SENSE`。
- `SWDIO/SWDCLK/RESET`。
- RF U.FL 或可探测匹配节点。

## 11. 首板上电流程

1. 目检、阻值检查和电源对地短路检查。
2. 不装电池和应变片，限流 USB 5 V 上电，检查 `VBUS_PROT/SYS_RAW/VDD_3V0/VBAT_A` 和 nRF 电流。
3. 通过 SWD 识别芯片，验证 32 MHz/32.768 kHz 和 BLE 广播。
4. 读写 ADS1220 寄存器，确认 SPI mode、DRDY 和符号扩展。
5. 接精密电阻桥模拟器，测 Q1、桥路上升时间、纹波和两通道噪声。
6. 验证 TMP117、IMU 和 BAT_SENSE。
7. 做天线回波损耗、发射功率、连接距离与金属装配影响测试。
8. 最后接真实应变片，做零点、挂重、侧向载荷、温箱和 SRM 对标。

## 12. EDA 现状审计

### 12.1 旧可编辑导出

`eda-audit/` 两个 `.epru` 解析到 SCH、PCB、25 个器件、39 个网络、134 个焊盘、走线和过孔，说明它们不是空文件。但元件包括：

- nRF52832-QFAA。
- ADS1220IPW。
- LIS2DH12TR。
- MCP73831 充电器（当前主线已改为 BQ24074，不能复用该电源页）。
- TPS7A02-3.3。
- 1S LiPo、充电接口和旧电源网络。

虽然旧工程同样出现 LiPo/TPS7A02，但 MCU、充电器、USB、电源路径和传感器均与当前 Rev A 不一致，禁止作为生产文件。

### 12.2 新路线过程截图

`docs/assets/eda/` 中可见：

- 新建 ADS1220 16 引脚符号和引脚审计。
- nRF52840、ADS1220、LIS2DW12 等器件放置探索。
- 86/54 mm 环形四层 PCB 外形草案。
- 原理图清理和 DRC 过程。

截图中仍可见未连接、元件在板外、符号/封装审计和 DRC 警告，因此它们仅是过程证据。正式 Rev A 必须重新导出完整 EDA 工程并形成版本化放行包。

## 13. 生产文件放行清单

以下文件全部齐全且评审通过后，才允许下单：

- 原理图 PDF 与可编辑源文件。
- PCB 可编辑源文件与 3D 装配检查。
- Gerber/ODB++、NC Drill、板框和阻抗表。
- BOM、位号坐标、贴片图、钢网层。
- ERC/DRC 0 error 报告和已接受 warning 列表。
- GPIO/网络表与 `spm_board_profile.h` 一致性记录。
- 天线净空、50 Ohm 计算与 RF 调试方案。
- 应变片贴片图、柔板图、胶和防潮工艺卡。
- 硬件版本、固件版本和生产测试程序对应关系。
