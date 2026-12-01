# 硬件交付入口

本目录把 Rev A 的电子物料和网络表整理成可交给硬件工程师的结构化文件。

## 当前结论

- 当前硬件主线是 `nRF52840-QIAA-R + ADS1220IRTER + LIS2DW12TR + TMP117 + DRV5032 + CR2450`。
- 8 个应变片的基线连接为两个独立四有源臂全桥，每桥占 ADS1220 一组差分输入。
- `bom/SpiderPowerMeter_RevA_BOM.csv` 是采购和原理图录入基线。
- `interfaces/RevA_Net_Mapping.csv` 是原理图网络命名和固件 GPIO 映射基线。
- 完整说明见 `../docs/17_电路与PCB设计说明.md`。

## 重要限制

当前还没有冻结的 nRF52840 Rev A 生产原理图、Gerber、钻孔、坐标、钢网和 ERC/DRC 放行报告。`../eda-audit/` 是 nRF52832 + 锂电充电旧验证版，只能用于历史审计，不能直接下单。

