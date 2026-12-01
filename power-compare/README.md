# Spider Compare 0.2

独立的功率计对比工具。基于公开页面的 REA 静态分析与功能观察重新实现，不拷贝对方界面、代码、商标；不是照片中未知软件的反编译恢复。只增加本目录及研究记录，不改动 `pla/`、`firmware/`、小程序和设备标定。

## 运行

### Windows 桌面版

免安装软件：`release/Spider-Compare-0.2.0-Windows-x64.exe`，双击运行。它携带独立运行环境，不要求目标电脑安装 Node.js、VSCode，也不需要启动 Vite 或打开浏览器。解包目录版在 `release/win-unpacked/Spider Compare.exe`，使用目录版时请保留同目录的全部文件。

新版布局：左侧设备与导航，中央功率曲线/误差图；踏频和分段放在独立页；分析参数可以收起。切换页面、收起参数不会清空已记录数据。Windows 窗口保留系统的移动、最大化、最小化和关闭操作。

桌面蓝牙使用软件内的设备选择弹窗，必须点选具体设备，不自动连接第一台；支持取消、60 秒超时和常见确认/PIN 核对，暂不支持需要手工提供 PIN 的设备。诊断页也随包携带，可在独立窗口离线打开。数据导出通过 Windows 保存对话框选择位置。

软件暂未购买代码签名证书，Windows 可能显示“未知发布者”。不要关闭系统安全功能或绕过拦截；出现拦截时先核对来源/哈希，再交由用户决定。当前提供的是工程验证软件，不等于商业硬件认证。

重建桌面软件：

```powershell
npm.cmd ci
node node_modules/electron/install.js
powershell -NoProfile -ExecutionPolicy Bypass -File tools/make-icon.ps1
npm.cmd run desktop:pack
```

`node .../install.js` 用于当前电脑 npm 关闭安装脚本时显式准备 Electron；不修改全局 npm 设置。图标文件已经放在 `assets/`，不改图标时无需重新生成。

### 保留网页版

当前本地地址：<http://127.0.0.1:5181/>。

双击 `Start-Compare.cmd`，或在本目录执行：

```powershell
npm.cmd ci
npm.cmd run dev
```

VSCode 打开本目录后可运行 `Compare: Run`、`Compare: Test`、`Compare: Build`。默认只监听本机，不上传骑行记录。构建产物在 `dist/`，不能直接以 `file://` 打开模块应用，使用本地服务。

## 两种数据来源

1. 文件：分别向 A（被测）和 B（参考）导入 FIT 或 CSV。FIT 由 Garmin 官方 SDK 校验 CRC 后解码；不接受损坏文件。CSV 推荐列名 `time_s,power_w,cadence_rpm`，踏频可以缺省。支持有时区的 ISO 时间或 Unix 秒/毫秒 `timestamp`。空功率行丢弃并计数，不变成零功率。
2. 蓝牙：Windows 上使用支持 Web Bluetooth 的 Chrome/Edge，分别点“连接 A”和“连接 B”，在系统选择框选择两台不同的 BLE Cycling Power 设备，随后开始记录。不能把同一台设备占两个槽。本版没有 ANT+ 接收器支持，没有 FTMS-only 骑行台解析；普通 iOS 浏览器不能据此认定可连接。

蓝牙权限选择必须由用户确认，程序不会静默配对附近设备。连接代码及模拟连接测试已完成，**尚未连接两台真实功率计完成实骑验收**。一台设备断开会停止并保留已收数据；长时间没有新包显示数据过期。页面刷新可能丢失未导出的记录，离开蓝牙记录页面会弹出浏览器提醒。

“载入示例”是确定性的模拟数据，不是当前硬件读数。示例包含 3 秒延迟、比例偏差和 6 秒缺测，自动对齐应得到 B 偏移 +3 秒。模拟数据不会与真实数据混合统计。

## 分析口径

- 将每台设备同一秒内的有效功率求均值，进行 1 Hz 配对；缺测不插值、不前向填充、不补零。
- FIT 和带日期 CSV 使用共同绝对时钟；纯相对秒数 CSV 以各自文件起点为零，需要核对/调整偏移。两种时钟不能混用。
- 蓝牙两设备使用共同的单调接收时钟。接收时间不等于传感器内部采样时间，仍可能有设备传输和滤波延迟。
- B 偏移为正表示将 B 向时间轴后方移动。自动对齐在 ±60 秒内搜索局部 Pearson 相关，要求至少 30 个重叠秒、60% 的较短记录有效秒数及足够明显的候选优势。恒定功率或重复模式可能无法可靠对齐，拒绝时保留人工调整。
- 统计区间由起点/终点指定；默认排除 B < 20 W 的配对。缺测与低功率排除分开计数。
- 平均偏差为 `mean(A-B)`，相对偏差为 `mean(A-B)/mean(B)`，MAE 为平均绝对差，RMSE 为差值均方根。
- 回归为 `A = k*B + b`；r 是 Pearson 相关，R² 是该一元带截距回归的相关系数平方。恒定信号不给出虚假拟合。
- Bland–Altman 使用差值样本标准差（分母 n-1），显示均值及 `bias ± 1.96*SD`。少于 3 秒不显示界限。它们是描述性一致性界限，**不是均值置信区间、准确度等级或通过认证的证明**。骑行连续样本的自相关、比例偏差、异方差需进一步研究，不自动给出量产合格结论。
- 容差内比例按 `abs(A-B) <= max(固定W, abs(B)*百分比)`，默认 max(5 W, 2%)；仅供用户定义的筛查，不是厂商认证条件。
- 图线平滑只影响功率图，统计始终基于未平滑的逐秒配对。分段按 B 的 100 W 区间统计。
- 原始 CSV 可重新导入；配对 CSV 包含有效配对行；JSON 报告记录来源、模拟标志、过滤条件、缺测数、统计口径和限制。报告不保存全部原始数据，原始 CSV 需分别导出。

## 代码位置

- `src/analysis.js`：分桶、配对、统计、对齐、功率区间、确定性示例。
- `src/importers.js`：Papa Parse CSV、Garmin FIT SDK 适配和 CSV 导出。
- `src/ble.js`：CPS 字节解析、踏频计数回绕、蓝牙连接生命周期。
- `src/charts.js`：ECharts 时间曲线、散点回归、Bland–Altman、踏频图。
- `src/main.js`：采集会话、来源隔离、页面更新和报告导出。
- `vite.config.js`：保留设备诊断页入口，仅白名单映射旧前端的四个静态文件。
- `tests/`：数学、文件导入、协议和模拟连接回归测试。

## 验证

```powershell
npm.cmd test
npm.cmd run build
npm.cmd audit --registry=https://registry.npmjs.org
```

2026-11-02 本机验证：42 项测试通过，网页和桌面目录版构建通过。生产依赖审计未报告已知漏洞；新引入的 electron-builder 构建工具链在全依赖审计中有 15 项中危提示，主要是 minimatch/glob 的拒绝服务风险。这些开发工具不进入桌面运行包，仍需要在后续发布维护中跟踪升级；没有执行可能破坏打包器的强制降级。构建有约 1 MB 的 JS 大包提示（主要含图表和 FIT profile），不是编译失败。

浏览器已核对：空白初始状态、示例自动对齐 +3s、平滑不改变统计、CSV 导入、无效文件不覆盖正常数据、A/B 交换、报告/CSV 下载、1440px 与 390px 排版、4 个非空 Canvas。另用模拟 GATT 在完整页面检查双连接、开始采集、10W 配对偏差、断连停止、保留记录和报告中断标志。真实蓝牙链路、长时间记录、ANT+、实骑与绝对硬件精度未通过本次软件测试证明。

可运行 `tools/verify.ps1` 重跑测试、构建及 npm 审计，并生成项目 `outputs/power-compare-20261102/verification.json`。报告区分生产依赖审计与 `toolchainAudit`，后者的遗留警告不会伪装成零漏洞。浏览器模拟脚本为 `tests/browser-ble-scenario.js`，需以单行脚本文本传给 `playwright-cli run-code`；不要将该模拟浏览器当成真实硬件连接。

桌面验证还覆盖：实际启动打包的 exe、沙箱与渲染器无 Node.js 权限、三张主要图在默认窗口同屏显示、参数收起/恢复、视图切换保留筛选、内置诊断窗口、真实蓝牙选择弹窗与取消恢复。蓝牙扫描弹窗能运行不等于两台真实设备链路已验收。

桌面实现参考：[Electron 设备接口](https://www.electronjs.org/docs/latest/tutorial/devices)、[Electron 安全建议](https://www.electronjs.org/docs/latest/tutorial/security)。渲染器仅通过固定 IPC 通道选择已发现设备；本地静态服务使用系统分配端口、只绑定回环地址、校验 Host、拒绝目录穿越，并限制页面导航和外部网络请求。

截图与实际下载的示例报告在项目 `output/playwright/`。详细 REA 来源、哈希和覆盖边界在 `research/power-compare-20261102/README.md`。
