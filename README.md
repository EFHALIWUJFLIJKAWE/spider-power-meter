# 盘爪式自行车功率计 / Spider Power Meter

> **严禁商用 / COMMERCIAL USE PROHIBITED**。本项目为非商业源码公开，并非 OSI 开源；研究、复制和再分发条件见 [LICENSE](LICENSE)。

这是当前工程源码与可确认历史版本的公开副本，不包括私有开发资料。

[历史版本总表](HISTORY.md) · [第三方许可与发布范围](PUBLICATION.md)

这是一个面向商业成品原型的自行车盘爪功率计项目。目标是在盘爪局部敏感区布置 8 个金属箔式应变片，采集盘爪受力形变并换算扭矩，结合踏频计算功率，通过标准 BLE Cycling Power 发送给支持该协议的码表。ANT+ 目前仍是预留，未实现。

## 先从这里开始

- [0.3.8 多厂对标与测量时序](docs/29_固件0.3.8多厂对标与测量时序.md)：按桥路采样时刻配对角速度，加强自动零点带载保护，IMU 无效时不发伪 0 W。主机测试及两套板级编译已通过，未上板验收。
- [0.3.7 BLE 与前端验证版](docs/18_程序架构与协议说明.md#11-ble-标准服务)：修正 CPS 曲柄位和归零应答，控制写入要求加密与绑定，无效功率不计入网页统计。尚需码表和手机真机验证。

- [0.3.5 诊断与控制事务修正](docs/28_固件0.3.5诊断与控制事务修正.md)：两桥只读快照、非阻塞 BLE、控制背压、时序统计、电池模型与可选 WDT；实机测试边界和验证入口见文内。
- [0.3.4 SRM 对照与运动链路优化](docs/27_SRM对照与0.3.4运动链路优化.md)：独立 IMU、三轴零偏、融合与连续角速度；软件候选版，尚未烧录或证明商用精度。
- [完整项目手册](docs/00_完整项目手册.md)：电路、器件、程序、协议、标定、测试和当前边界。
- [电路与 PCB 说明](docs/17_电路与PCB设计说明.md)：Rev A 连接、布局、上电与 EDA 审计。
- [程序与协议说明](docs/18_程序架构与协议说明.md)：固件模块、算法、BLE、私有 V2 和 ANT+ 状态。
- [交付文件索引](docs/19_交付清单与文件索引.md)：哪些是主线、镜像、历史和生成文件。
- [当前状态与下一步](docs/20_工程状态与下一步.md)：完成度、风险和 EVT/DVT/PVT 顺序。
- [Type-C 调试与充电设计](docs/23_Type-C调试与充电设计.md)：当前主线的 USB、内置锂电、充电和 PCB 约束。
- `hardware/`：结构化 BOM 和网络映射表。

> 当前是面向商用的工程原型，不是已完成 SRM 精度验证的量产产品。`eda-audit/` 是 nRF52832 旧验证版，禁止直接下单；当前 nRF52840 Rev A 仍需正式原理图、PCB 和实物验证。

## 当前主线

- 机械：盘爪 / Spider 结构，不是轴心、锁踏或曲柄臂贴片方案
- 接口：保留 BCD110 / EASTON 方向
- 材料：7075-T6 铝合金，CNC 加工
- 传感：8 个金属箔式应变片，桥路拓扑待定
- 采集：低噪声 24 位 ADC，最终版不以 HX711 为主线
- 主控：Nordic nRF52840 裸芯片
- 无线：BLE Cycling Power + ANT+ Bicycle Power
- 运动检测：低功耗三轴加速度计，用于唤醒、休眠和踏频辅助
- 电源：内置 1S LiPo、Type-C 充电、power-path、3.0 V 低功耗稳压，自动休眠 / 自动唤醒

## 目录

```text
docs/                 原始交接文档、硬件方案、固件需求和任务清单
firmware/             固件工程骨架
  app/                应用入口、配置
  drivers/            ADC、加速度计、电池、引脚抽象
  power_meter/        滤波、标定、踏频、扭矩、功率核心算法
  wireless/           BLE CPS 和 ANT+ BPWR 接口占位
  storage/            标定参数存储接口
  tests/              主机端核心算法测试
frontend/             移动优先调试前端
miniprogram/          微信小程序调试台，iOS 风格页面，可直接导入微信开发者工具
project_context.json  项目摘要
```

## 统一 PlatformIO 项目

`pla/` 是唯一固件主线和独立交付项目：其中 `src/` 为可直接构建的 nRF52840 固件，`include/` 为板级配置，且已收录 `docs/`、`miniprogram/` 和 `frontend/`。在 VS Code 中打开 `spider-power-meter.code-workspace` 后，选择 **Spider Power Meter PlatformIO**，或直接打开 `pla/`。

```sh
cd pla
pio run
pio run -e spm_nrf52840_dk_ads1220_smoke
```

## 第一阶段目标

1. 建立可维护的固件工程结构。
2. 先跑通 `ADC raw -> filter -> zero -> torque -> cadence -> power` 数据链路。
3. 支持串口日志和命令触发零点校准。
4. 先实现 BLE Cycling Power，再接 ANT+ Bicycle Power。
5. 静止状态强制避免假踏频和假功率。

## 商用品质路线

代码已经从单通道 demo 公式升级到多通道应变桥模型，支持通道级零点、标定系数、权重融合、温度补偿、零点稳定性判定和 ADC 饱和诊断。详细路线见 `docs/10_商用精度路线图.md`。

## 前端调试台

已新增 `frontend/`，覆盖参考图里的设备连接、实时数据、诊断、校准和模式切换能力，但信息层级更适合商用调试。直接打开 `frontend/index.html` 即可预览。

## 微信小程序

已新增 `miniprogram/`，这是给手机端调试和后续商用 App 原型准备的微信小程序工程。界面采用浅色 iOS 风格分组列表，不复刻参考图的深色工业面板视觉；当前包含设备连接、实时功率、踏频、扭矩、原始信号、标定控制、诊断和桥路一致性页面。

导入方式见 `docs/12_微信小程序导入说明.md`。蓝牙真机联调前，页面会使用模拟遥测数据保持可预览状态；后续只需要把 `miniprogram/utils/ble.js` 内的占位接口替换为功率计实际 GATT 服务和特征值。

## 待确认

- ADC 最终型号：ADS1220 / ADS1232 / NAU7802 或其他低噪声 24 位 ADC
- 8 个应变片桥路拓扑：两个全桥、四个半桥、多通道融合或其他方案
- 内置锂电外形、容量、防水塞和电子仓尺寸
- 协议栈路线：nRF5 SDK + S332 SoftDevice 或 nRF Connect SDK / Zephyr
- ANT+ Network Key 和目标码表测试顺序
- BCD110 / EASTON 结构尺寸、电子仓和电池仓细节

## 功率计对比实验室（2026-11-02）

Windows 桌面工具发布源码，不附带安装包。构建、使用与第三方依赖说明见 [power-compare/README.md](power-compare/README.md)。

新增独立 `power-compare/`：支持双 BLE CPS 数据采集、FIT/CSV 导入、时间对齐、散点回归、Bland–Altman、功率/踏频曲线、误差分段和报告导出。保留旧设备诊断页面，不修改固件。运行 `power-compare/Start-Compare.cmd`，打开 <http://127.0.0.1:5181/>。中文操作/分析口径见 `power-compare/README.md`，第三方应用研究材料不随本仓库分发。

软件验证不等于真实硬件精度认证；双真实功率计蓝牙/实骑仍需验收。

## 主机端验证

`pla/` 是算法源码真值；`tools/run_host_tests.ps1` 使用宿主 GCC 以 `-Werror` 直接编译 `pla/test` 与 `pla/src`，随后再编译 `firmware/` 兼容模拟入口。它不会替代 nRF52840 工程，只作为算法、协议和镜像边界的可运行基线。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\tools\run_host_tests.ps1
```
