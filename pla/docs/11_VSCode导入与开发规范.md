# VSCode 导入与开发规范

## 打开方式

推荐打开工作区文件：

```powershell
code <LOCAL_HOME>\Documents\Codex\2026-06-19\new-chat\spider-power-meter\spider-power-meter.code-workspace
```

也可以直接打开项目目录：

```powershell
code <LOCAL_HOME>\Documents\Codex\2026-06-19\new-chat\spider-power-meter
```

## 推荐插件

VSCode 会自动提示安装以下插件：

- PlatformIO IDE：nRF52840 主程序编译、串口监视、烧录和调试入口；本项目默认固件目标在 `firmware/platformio.ini`。
- C/C++：代码跳转、语法检查、调试入口
- CMake Tools：后续安装 CMake 后用于配置和构建
- CMake：CMake 语法高亮
- Markdown All in One：文档编辑

微信小程序本身建议用微信开发者工具导入 `miniprogram/` 目录；VSCode 主要负责编辑 `.js`、`.wxml`、`.wxss` 和文档。

## 常用任务

在 VSCode 中按 `Ctrl+Shift+P`，输入 `Tasks: Run Task`：

- `SPM: 静态结构检查`：不需要 C 编译器，用来确认工程文件和 include 是否完整。
- `SPM: PlatformIO 编译 nRF52840 主程序`：当前推荐的固件编译入口，已在本机用 nRF52840-DK (Adafruit BSP) 成功构建。
- `SPM: CMake 配置`：需要本机已安装 CMake。
- `SPM: CMake 构建`：需要本机已安装 CMake 和 C 编译器。
- `SPM: 运行核心测试`：构建后运行核心算法测试。

## PlatformIO 量产板接入顺序

不要直接把开发板目标烧录到未确认引脚的量产 PCB。按下面顺序接入：

1. 打开 `firmware/platformio/src/spm_board_profile.h`，填写最终 PCB 的 SPI、DRDY、踏频和电池检测引脚。
2. 由已选 ADC 的数据手册实现 `firmware/platformio/src/main.cpp` 中的 `read_strain_adc()`；必须对 DRDY 超时、符号扩展和配置寄存器读回做失败处理。
3. 烧录后先看 115200 串口，确认 `adc=online`，用挂重/台架写入出厂斜率标定后，再允许码表做零点校准。
4. 用 nRF Connect 验证 `0x1818` Cycling Power Service，确认 `0x2A63` 通知、`0x2A65` 特征和 `0x2A66` 校准响应正确。
5. 最后再做 Magene / Garmin 的实际骑行、温箱、振动和续航验证；未完成这些测试不能宣称达到 SRM 级精度或量产状态。

## 中文注释要求

本项目后续代码注释统一使用中文，重点解释：

- 为什么这样处理信号，而不是只描述代码做了什么。
- 标定参数的物理意义。
- 单位，例如 `Nm`、`count`、`degC`、`rpm`。
- 商用品质相关边界，例如饱和、温漂、零点漂移、静止假功率。
- 协议字段含义，例如 BLE CPS / ANT+ BPWR 的 payload 字节。

不建议写空泛注释，例如“这里赋值”“这里循环”。注释要帮硬件、固件和后续调试人员理解设计意图。

## 前端优化约定

你后续提供参考图或参考项目后，前端按以下标准推进：

- 首屏直接是可用工具，不做空泛宣传页。
- 界面要适合功率计开发：标定、实时数据、连接状态、温度、电池、诊断 flag 都要清晰。
- 移动端和桌面端都不能重叠、溢出或难以扫描。
- 视觉质量至少不低于参考，并优先做得更像商业调试工具，而不是普通 demo。
- 视觉语言必须和参考图拉开：采用独立 iOS 风格，不照搬深色面板、按钮排布和页面节奏。

## 微信小程序约定

- 小程序主目录为 `miniprogram/`，导入说明见 `docs/12_微信小程序导入说明.md`。
- 页面层只接收结构化遥测字段，不直接解析 BLE 二进制数据。
- BLE 连接、服务发现、特征值订阅和命令写入统一收敛到 `miniprogram/utils/ble.js`。
- 模拟数据保留在 `miniprogram/utils/telemetry.js`，用于没有硬件时做 UI 回归和交互演示。
