# Rev A LiPo 环形 PCB 重建阶段稿

**未完成、不可打样。** 这是完整 PCB 目标的 ADC/RC 阶段，不是最终 PCB，不替代原始工程。Type-C + LiPo 路线已由用户确认，但本稿尚未放置充电、主控、IMU、温度、射频和连接器。

- `SPM_RevA_LiPo_ADC_STAGE_NOT_FOR_FAB.epru`：新的独立原生源码板稿；86/54 mm 暂定环形，7 个真实分立实例，4 层定义，4 个模拟输入网络已局部布线。尚未通过编辑器实际导入。
- `ADS1220IPWR_PW0016A.footprint.jsonl`：真正 PW TSSOP-16 的封装源，用于后续原生库更新，不是借用其他芯片改名。
- `ADS1220IPWR_pinmap.csv`：TI PW 脚号、功能与本板目标网名；不是已同步到活体 PCB 的证明。
- `adc_stage_source_checks.json`：独立读取 EPRU 的检查结果；字段明确记录 `nativeImportVerified=false`、`fullBoardComplete=false`。
- `ADC_stage_source_preview.png`：从原生源码解析后的几何渲染；不是 EDA 现场截图。
- `adc_stage_layout.json`：方便续作的毫米单位坐标与剩余工作组。

复现命令，在 `spider-power-meter` 主项目根目录运行（不是 `pla` 子目录）：

```powershell
node tools/eda/ads1220_pw.mjs
node tools/eda/build_adc_stage.mjs
node tests/test_eda_adc.mjs
node tools/eda/verify_adc_stage.mjs
& .\tools\eda\render_adc_stage.ps1
node tools/eda/verify_rework.mjs
```

当前输入对每根约 2.5725 mm，不同网铜皮间距约 0.200 mm；这是源文件子布局检查，不是整板 ERC/DRC。最终阻焊、锡膏、选定 0402 厂商推荐焊盘、贴装与板厂工艺仍需复核。

详细要求和未完成项见 `../../review/20261021_PCB续作与ADC封装修正.md`。需要在连接用户 EDA 后读回当前工程、备份、导入验证并继续整板；禁止直接据本目录下单。
