# Spider Rev A 四层环形 PCB：可编辑审查稿

日期：2026-11-11。基线为 Type-C、受保护 1S LiPo 与电芯 NTC、nRF52840、ADS1220 双全桥、MPU6050 无磁踏频、TMP117。原始 BOM、旧 EPRU 和固件均未覆盖。

## 嘉立创 EDA 导入

专业版「文件 → 导入 → KiCad」，选择同目录的 `Spider_RevA_KiCad_Import.zip`。ZIP 内含 KiCad 8 格式的 PCB、同名原理图和工程、封装与符号库。若客户端不接受整包，解压后按其导入对话框选择同名 `.kicad_pcb` 与 `.kicad_sch`，不要只导 Gerber。

本机未发现可操作的嘉立创 EDA 客户端窗口，**没有做嘉立创导入回读**。已用 KiCad CLI 读取交付文件。导入后核对 81 个元件实例、四层、外径 86mm/内径 54mm、U1 EP 和 U2 1–16 脚，并重铺内层地、重跑 DRC。盘爪安装孔、电子仓与接口开口未冻结，未虚构安装孔位置。

## 设计依据与 BOM 差异

- 右侧 nRF52840 使用真实 aQFN-73 焊盘，按 [Nordic QIAA 参考布局 v1.3](https://www.nordicsemi.com/Products/nRF52840/Compatible-downloads) 的 Config. 3 核对 VDD/VDDH、DEC、USB 和晶振拓扑。L1/L2 是可选 DC/DC 外围，默认 DNI；启用前须按 Nordic 参考复核布线、器件和固件。C20 是否 DNI 取决于实际芯片 build code。
- 左侧是 ADS1220IPWR 的 PW0016A（TSSOP-16），不是旧错误封装。两对差分 RC 使用原有经核对的短路径，入口与电阻后网名分离。参考正端在实际激励网上，参考负端接地；Kelvin 支路仍待完成。依据 [ADS1220EVM](https://www.ti.com/lit/ug/sbau203/sbau203.pdf) 与 [TI PW 封装资料](https://www.ti.com/lit/ds/symlink/ads1220.pdf)。
- 上侧 Type-C 采用 GCT USB4105-GF-A 系列 16 接点焊盘；两颗独立 CC 下拉。充电器 BQ24074 使用真实 16 脚和接地散热盘，按 [TI 数据手册](https://www.ti.com/lit/ds/symlink/bq24074.pdf) 将 R17 改为实装，因为 ILIM 悬空禁充。F1 是 0Ω 跳线选项，**不是保险丝**。电芯规格、插拔、限流、过温和实际充电电流仍须验证。
- J1 用清单允许的 10 芯柔板直焊方案，**不是** FH34SRJ 插座，须按 `PCB_Pad_Net_Map.csv` 做柔板。J5 为电池线束焊盘，顺序 BAT+、GND、NTC；电芯不装在 PCB 上。J2 是 SWD 接触焊盘。
- U.FL 是外接天线版本，不声称有板载天线或已达到 50Ω；C36/L3/C37 对应旧 BOM 的 C_RF1/L_RF/C_RF2。外置天线安装须远离盘爪金属，射频匹配待叠层/台架确认。
- 底部 MPU6050 包含 REGOUT、CPOUT、VLOGIC 外围，按 [TDK 典型电路](https://invensense.tdk.com/wp-content/uploads/2015/02/MPU-6000-Datasheet.pdf) 核对；TMP117 按 [TI DRV 封装](https://www.ti.com/lit/ds/symlink/tmp117.pdf) 放置。原型开发板的供电引脚逻辑不是这块板的逻辑：本板 Q1 低电平开启，现有 ProMicro 固件不能直接当作本板目标固件。

## 检查及未完成项

- `PCB_BOM_Placed.csv` 是实际放置清单，含 DNI/待调值，不是采购放行单。原理图为脚网审查图，符号使用通用电气类型；ERC 无报告项不等于电气设计签核。
- `pcb-drc.json` 为内层地覆铜重建后检查；`delivery-verification.json` 为同一 PCB 文件的 SHA-256、数量和检查范围。PCB 与原理图脚网比对为零差异，ADC 电阻后四网无未连项。
- 未完成：跨区电源/SPI/I2C、QIAA 内排扇出与散热焊盘接地、USB 差分和 RF 受控阻抗、Kelvin 回采。报告中未连项仍在；USB-C 定位孔对邻近焊盘触发四条保守孔间距规则，U.FL 有一条库一致性提示。不能打样。
- `PCB_top.png` 为放置预览；横跨中孔的灰线是尚未布通的飞线，不是铜线。无 Gerber、无贴装下单文件、未做上电或实骑。
- 内嵌标准封装来自 KiCad 8.0.9 库（路径逐项见放置清单），自建封装按相关厂家封装图；未打包 3D 模型。
