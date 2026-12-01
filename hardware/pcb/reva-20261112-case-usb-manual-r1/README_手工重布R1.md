# 功率计环板 | 手工重布 R1

以外壳 USB-C + 0603 版为底板。重布 8 个网络，保留板框、元件、焊盘、原理图和其他网络的走线。未运行自动布线器。路径由 `tools/eda/reva_caseusb_reroute_plan.mjs` 中人工指定的层、线宽及坐标生成，再由原 `tools/eda/route_ring_fixed.mjs` 落线。

| 网络 | 改动 |
| --- | --- |
| USB D+/D− | 入口先经过 D3 数据保护焊盘，再换到底层；去掉旧的两条旁接支线。USB 主干和主控端不变。PCB 平面路径差 0.180 → 0.116 mm，不计连接器、垂直过孔或线束。 |
| VBUS_RAW | J4 到 F1 改成 0.35 mm 主线，D4 走 0.25 mm 短支路；旧主路最窄 0.13 mm。 |
| VBUS_PROT | F1 到充电芯片 U6 的主路按空间分段加宽，0.13 → 0.23–0.32 mm；其他支路保留。 |
| SYS_RAW | 两个 OUT 脚在充电芯片旁汇合，再走 0.35 mm 共用主线到 C29，替换旧的两条 0.24 mm 并行支路。 |
| BAT_NTC | 从电池端到底层直走至 U6 附近，4 → 2 个过孔，平面路径 17.85 → 16.04 mm。 |
| BR2_SIG_P/N | 收拢第二桥两根内层斜线，中心距约 0.69 → 0.51 mm；保留输入 RC、焊盘和保护器件。 |

共去掉 44 条旧铜记录、加上 39 条新铜记录；最终 769 段线、207 个过孔。这里的长度和线宽是版图量测，不是实测阻抗、噪声或载流能力。

## 复现

在 `spider-power-meter` 根目录，把同版板子用 `blank` 输出为一个单独的无走线 PCB，再执行 `apply`：

```powershell
$base = 'hardware/pcb/reva-20261112-case-usb-0603/Spider_RevA_Ring_REVIEW.kicad_pcb'
$plan = 'hardware/pcb/reva-20261112-case-usb-manual-r1/Manual_Reroute_R1.json'
node tools/eda/route_ring_fixed.mjs blank $base layout-only.kicad_pcb
node tools/eda/route_ring_fixed.mjs apply layout-only.kicad_pcb $plan rerouted.kicad_pcb
```

放入独立工程副本，以原名重铺铜并跑 DRC 与原理图一致性检查。不要把旧版覆铜套到新线形。包内保留 KiCad 8 语法，供嘉立创导入；嘉立创仍需独立核对内层铺铜和微盲孔。没有进行 USB 装壳、充电温升或桥路噪声实测。
