# 连续扭矩标定台：可运动结构模型

日期：2026-11-07。状态：概念装配，可视化运动验证，尚未加工/热试验/计量验收。

## 已完成的交付类型

- `rig.py`：参数化实体模型，中文注释，坐标单位 mm，传动轴沿 X，Z 向上。
- `exports/Spider_Torque_Rig.step`：带层级、颜色和实体的中性装配，供 SolidWorks 导入。**STEP 不带 SW 原生配合或运动研究**。
- `exports/Spider_Torque_Rig.glb`：带三个动画片段的三维展示文件，旋转、微小反力摆动、爆炸/合拢。不是纯图片，也不是转动整个相机冒充机构运动。
- `exports/Spider_Torque_Rig.xbf`：保留几何、两处转动关节、状态和序列的 CAD 文档。
- `exports/Fixed_Frame.step`、`Rotating_Train.step`、`Floating_Reaction.step`：三个机构刚体组，便于 SW 重新加配合。
- `check_geometry.py` / `geometry-verification.json`：离散姿态几何检查，范围以报告为准，不能说成完整运动包络或实际加工公差检验。

## SolidWorks 本机障碍

本机检测到 `E:/sw/SOLIDWORKS/SLDWORKS.exe`，版本目录为 SolidWorks 2026，但实际启动失败：

> 无法获得下列许可 SOLIDWORKS Design Standard。无效的（不一致的）使用许可号码。(-8,544,0)

因此**没有生成或验证 `.SLDASM` / `.SLDPRT` 原生文件**，没有擅自修改许可、激活或安全设置。

`BuildSolidWorks.cs` 是预备的官方 COM API 生成脚本，已经编译；运行被许可错误阻断，后续导入、配合、运动研究代码尚未经过本机运行验证。不能把脚本存在说成原生装配已成功。

获得有效许可并能正常打开 SW 后，可运行生成工具。工具仅新建本项目文件，不关闭其他用户文档；临时导入选项在 finally 中恢复。它计划导入三个刚体组，创建两组“同轴＋轴向基准重合”配合，添加 15rpm 慢动作动画并检查零件变换是否实际变化。最终以成功输出的 `solidworks/verification.json` 为准。

若不运行脚本，在 SW 中手动导入三个组也可按相同方式配合：固定 `Fixed_Frame`；`Rotating_Train` 与输入轴承内圆同轴，并用两件的 YZ 基准面重合锁住轴向位置，保留绕 X 转动；`Floating_Reaction` 与固定空心套筒同轴，轴向锁住，仅保留微小摆动。不要锁死主轴转角，不要把外圈输出夹具配合到输入轮毂造成传扭旁路。

## 结构与颜色

- 绿色：1.5kW S1 电机与约 15:1 减速器的**待选型包络**，不是已采购型号的真实外形。
- 橙色盘爪：被测件拓扑示意。五爪、孔位、厚度、中心接口都未按用户实物测绘，**严禁直接加工**。
- 蓝色转动法兰：盘爪外圈输出夹具；与输入轮毂没有跨过敏感梁的刚性连接。
- 灰色双环：通风制动盘原理包络；红色为卡钳。两者均需匹配厂家实物重新测绘。
- 蓝色静止载体：卡钳及输出轴两座轴承整体浮动，由同轴固定静止套筒支承，不落在输入旋转轴上。
- 前侧蓝色钢力臂：300mm 垂直有效力臂；橙色长条为 50kg 参考力传感器包络。
- 黑色：独立散热风机、硬接线急停/电气箱；小蓝盒为独立采集盒概念。

## 运动含义

1. `shaft_slow_motion`：传动轴、盘爪、外圈夹具、输出轴、制动转子和 60 孔码盘同步转动。8 秒转两圈，仅为看清结构，不代表目标试验 95rpm。
2. `load_reaction_micro_motion`：浮动制动模块只作 0.05° 微小摆动示意，随后回零。角度是展示参数，不是已计算的传感器挠度，也不是力学求解结果。
3. `assembly_exploded`：整体旋转组上移、浮动组侧移后复位，只用于理解装配，不是真实滑动自由度。此段保存在 GLB，不作为 STEP 机构关节。

CAD 模型页的 Motion/运动面板可播放前两段；GLB 动画页可播放全部三段，也可暂停和拖动时间轴。

本次实际检查：139 个带标签的装配项目、两个转动关节；10 个离散姿态（含反力摆动两个极限）未发现刚体组之间超过 0.01mm³ 的实体交叠。主轴转 90° 时方向标记移动 125.865mm，电机外壳位移为 0；从实际模型量得有效力臂 300mm。GLB 含三个非空动画片段；浏览器播放/暂停测试中时间轴从 0.85s 前进到 1.67s。以上不涵盖同组内部每个简化件的连接强度，也不是连续扫掠干涉或公差认证。

## 尚未放行的设计

- 外形约 800 × 600 × 385mm，轴高 220mm，只是本次布置参数。
- 没有完整封闭防护板，图中展示的是护罩框架。**不能按展示状态通电运行**。
- 参考传感器、连杆、过载限位为安装原理；没有给未测挠度指定可加工限位间隙。
- 未计算焊缝、主轴/键槽、紧固件疲劳、制动温升、盘/卡钳材料限制和整机测量不确定度。
- 微小反力运动没有弹性传感器闭环或液压/摩擦动力学求解。
- 1000 元仍是条件性成本目标；CAD 外观不是采购报价或连续 1000W 以上通过证据。
- 任何承载或传扭件都不能从这个概念模型直接改成打印塑料件。

采购件模型查找：本次访问 `https://api.step.parts/v1/parts`，`gearmotor 1500`、`YL90L`、`induction motor`、`L6C`、`6205` 均返回 total=0。因此使用明确命名为 ENVELOPE/CONCEPT 的简化包络；这不表示市场没有该零件。

## 重建

```powershell
cad run hardware/test-rig/cad/rig.py
cad run hardware/test-rig/cad/check_geometry.py
cad run hardware/test-rig/cad/exports.py
```

SW API 参考：
- [装配配合 API](https://help.solidworks.com/2026/English/api/sldworksapi/SolidWorks.Interop.sldworks~SolidWorks.Interop.sldworks.IAssemblyDoc_members.html)
- [运动研究马达定义](https://help.solidworks.com/2026/English/api/swmotionstudyapi/SolidWorks.Interop.swmotionstudy~SolidWorks.Interop.swmotionstudy.IMotionStudy~CreateDefinition.html)
- [马达方向参考](https://help.solidworks.com/2021/english/api/sldworksapi/SolidWorks.Interop.sldworks~SolidWorks.Interop.sldworks.ISimulationMotorFeatureData~DirectionReference.html)
