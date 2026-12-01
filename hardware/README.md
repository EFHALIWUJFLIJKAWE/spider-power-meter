# 硬件交付入口

本目录把 Rev A 的电子物料和网络表整理成可交给硬件工程师的结构化文件。

## 当前结论

- 当前硬件主线是 `nRF52840-QIAA-R + ADS1220IRTER + LIS2DW12TR + TMP117 + Type-C + BQ24074 + TPS7A02-3.0 + 内置 1S LiPo`。
- 8 个应变片的基线连接为两个独立四有源臂全桥，每桥占 ADS1220 一组差分输入。
- `bom/SpiderPowerMeter_RevA_BOM.csv` 是采购和原理图录入基线。
- `interfaces/RevA_Net_Mapping.csv` 是原理图网络命名和固件 GPIO 映射基线。
- `bom/SpiderPowerMeter_RevA_BOM.csv` 已包含 Type-C、充电、电源路径、稳压和内置锂电的完整主线物料。
- 完整说明见 `../docs/17_电路与PCB设计说明.md`。
- Type-C 主线说明见 `../docs/23_Type-C调试与充电设计.md`。

## 重要限制

当前还没有冻结的 nRF52840 Rev A 生产原理图、Gerber、钻孔、坐标、钢网和 ERC/DRC 放行报告。`../eda-audit/` 是 nRF52832 + 锂电充电旧验证版，只能用于历史审计，不能直接下单。
