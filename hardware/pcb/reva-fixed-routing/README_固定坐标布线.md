# 功率计环板：固定坐标布线

这不是自动布线，也不是重新规划全板走线。两份 JSON 是从各自已有 PCB 提取的固定路径，保留每个网络的线宽、层、端点、过孔类型和尺寸。脚本不用寻路、避障或推挤算法；它逐条写入表里的线和过孔，给后续手工改路径使用。

| 版本 | 布线表 | 对应项目目录 |
| --- | --- | --- |
| 嘉立创中已有的 Rev A Routed | `RevA_Routed_Fixed.json` | `../reva-20261111-routing` |
| 外壳 USB-C + 0603 | `RevA_CaseUSB_0603_Fixed.json` | `../reva-20261112-case-usb-0603` |

两版不能混用。脚本会核对板框、网络、焊盘及其他非布线数据的指纹；输入版图不匹配就停止。输入和输出必须是不同文件，且不会覆盖已有输出。

## 数据行

- `segments`：`[层, 线宽, 起点X, 起点Y, 终点X, 终点Y, UUID]`
- `vias`：`[类型, X, Y, 外径, 钻径, 起层, 止层, UUID]`。类型为 `through` 或 `micro`，不能互换。
- 尺寸全部为 mm，坐标以原 KiCad 板为准。每条线和每个孔的 UUID 必须唯一；修改既有路径时可保留其 UUID。

## 从空走线副本生成

在 `spider-power-meter` 根目录，以最新外壳 USB-C 版为例。下列命令只新建临时 PCB；要做原理图一致性检查，须把生成文件以原名放进一个独立的项目副本，保留原项目文件、原理图和库。

```powershell
$src = 'hardware/pcb/reva-20261112-case-usb-0603/Spider_RevA_Ring_REVIEW.kicad_pcb'
$plan = 'hardware/pcb/reva-fixed-routing/RevA_CaseUSB_0603_Fixed.json'
node tools/eda/route_ring_fixed.mjs blank $src layout-only.kicad_pcb
node tools/eda/route_ring_fixed.mjs apply layout-only.kicad_pcb $plan fixed-routed.kicad_pcb
kicad-cli pcb drc --refill-zones --exit-code-violations fixed-routed.kicad_pcb
```

改线时先复制 JSON，手工编辑对应网络的路径，再对无走线副本执行 `apply`。有几何变化的板必须重铺铜、跑 DRC 和原理图一致性检查，不能沿用旧覆铜。只原样重放时，可直接把已有走线的同版 PCB 作为输入，脚本验证每条记录完全相同后才保留覆铜。脚本写回原 KiCad 8 语法，嘉立创导入结果需单独核对。

旧版仍存在 4 条 USB-C 定位孔间距问题；恢复其走线不会修复这 4 条。新版 USB 焊盘的实物烧录、天线性能和装壳测试不由本脚本验证。
