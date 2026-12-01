# Spider Power Meter · PlatformIO

这是 Spider Power Meter 的独立 PlatformIO 固件工程，可直接在 VS Code 的 PlatformIO IDE 中打开 `pla` 文件夹。

完整交接从 `docs/00_完整项目手册.md` 开始；电路、程序、交付索引和当前状态分别见 `docs/17_...` 至 `docs/20_...`。

## 目录

- `src/`：nRF52840、BLE CPS、ADS1220、校准和功率算法。
- `include/spm_board_profile.h`：唯一允许填写量产 PCB GPIO 的位置；默认值为安全禁用，不会产生伪造功率。
- `test/`：平台无关核心算法测试源。
- `docs/`：硬件 BOM、PCB 网络、SRM 精度闭环、量产成本门控的随项目快照。
- `miniprogram/`：可直接导入微信开发者工具的小程序工程。
- `frontend/`：网页调试台。

## 构建

```sh
pio run
pio run -e spm_nrf52840_dk_ads1220_smoke
```

2026-07-29 两个环境均已重新构建通过。主环境 Flash 143768 bytes / RAM 19076 bytes；ADS1220 冒烟环境 Flash 145992 bytes / RAM 19112 bytes。

第一个环境保持安全的未配置 ADC 模式；第二个环境仅验证 ADS1220 分支能被 nRF52840 工具链编译。两者都不是最终生产板引脚配置。

## 烧录前必须完成

1. 将原理图最终 GPIO 填入 `include/spm_board_profile.h`。
2. 在真实硬件上验证 ADS1220 寄存器、DRDY、桥路稳定时间、温度和电池分压。
3. 通过台架、温箱、SRM 对标和长期漂移测试后，才允许宣称精度指标。

微信小程序位于本项目的 `miniprogram/`，但它仍须由微信开发者工具导入；PlatformIO 只构建 `src/` 中的 nRF52840 固件，不会把小程序作为烧录内容。
