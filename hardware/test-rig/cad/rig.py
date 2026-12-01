"""连续扭矩标定台概念装配。单位 mm，+Z 向上，传动轴沿 +X。

这是布置和运动验证模型，不是按实物测绘的加工模型。
盘爪、减速电机、卡钳和传感器均为明确标记的参数化包络替身。
特别注意：外圈输出夹具不连接输入轮毂，避免绕过盘爪敏感梁。
"""

import math
import build123d as bd
from cad import model
from cad.ap242 import configuration_sequence, mechanism_state
from cad.gltf import animation

AXIS_Y = 60.0
AXIS_Z = 220.0
ARM_MM = 300.0
BASE_X = 800.0
BASE_Y = 600.0
STEEL = "#646F79"
FRAME = "#D9DFE2"
MOTOR = "#2E7770"
BLUE = "#2582B7"
ORANGE = "#E99938"
RED = "#BB4C4F"
BLACK = "#293135"
SILVER = "#B9C6CD"


def finish(shape, label, color):
    shape.label = label
    shape.color = color
    return shape


def box(label, size, center, color=STEEL):
    return finish(bd.Pos(*center) * bd.Box(*size), label, color)


def cylinder_x(radius, length, x, y=AXIS_Y, z=AXIS_Z):
    return bd.Pos(x, y, z) * bd.Rot(0, 90, 0) * bd.Cylinder(radius, length)


def ring_x(label, outer, inner, length, x, y=AXIS_Y, z=AXIS_Z, color=SILVER):
    solid = cylinder_x(outer, length, x, y, z) - cylinder_x(inner, length + 2, x, y, z)
    return finish(solid, label, color)


def bolt_z(label, x, y, z, diameter=8, length=16):
    shank = bd.Pos(x, y, z) * bd.Cylinder(diameter / 2, length)
    head = bd.Pos(x, y, z + length / 2 + 2.5) * bd.Cylinder(diameter * 0.85, 5)
    return finish(shank + head, label, BLACK)


def pedestal(label, x, y, height, width=70, depth=100):
    base = bd.Pos(x, y, 57) * bd.Box(width + 35, depth + 25, 10)
    web = bd.Pos(x, y, 62 + height / 2) * bd.Box(width, depth, height)
    return finish(base + web, label, FRAME)


@model
def fixed_group():
    parts = []
    # 焊接矩形钢架采用简化实心外观；质量/焊缝不能由这个包络模型确定。
    for y in (-280, 280):
        parts.append(box(f"base_long_rail_{y}", (800, 40, 40), (0, y, 30), FRAME))
    for x in (-380, -110, 120, 380):
        parts.append(box(f"base_cross_rail_{x}", (40, 520, 40), (x, 0, 30), FRAME))
    for x in (-350, 350):
        for y in (-250, 250):
            parts.append(finish(bd.Pos(x, y, 5) * bd.Cylinder(24, 10), f"foot_{x}_{y}", BLACK))
    parts.append(box("motor_mount_plate", (330, 220, 12), (-225, AXIS_Y, 58), STEEL))
    for x in (-330, -175):
        parts.append(pedestal(f"motor_riser_{x}", x, AXIS_Y, 68, 42, 145))

    # 尚未选定具体厂家，电机和同轴减速箱只表示安装空间，不伪装成采购件 STEP。
    parts.append(finish(cylinder_x(72, 175, -286), "motor_1p5kW_S1_ENVELOPE", MOTOR))
    for x in range(-365, -205, 13):
        parts.append(ring_x(f"motor_cooling_fin_{x}", 79, 72, 3, x, color=MOTOR))
    parts.append(finish(cylinder_x(80, 16, -382), "motor_fan_cover_ENVELOPE", BLACK))
    parts.append(box("motor_terminal_box", (70, 80, 38), (-280, AXIS_Y, 309), MOTOR))
    gear = box("reducer_15_to_1_ENVELOPE", (112, 148, 150), (-140, AXIS_Y, AXIS_Z), MOTOR)
    parts.append(gear)
    parts.append(ring_x("reducer_output_nose", 48, 17, 12, -78, color=STEEL))
    for dx in (-355, -190):
        for dy in (-17, 137):
            parts.append(bolt_z(f"motor_mount_bolt_{dx}_{dy}", dx, dy, 77, 10, 28))

    # 输入侧固定轴承独立落在地架；输出侧所有轴承则必须跟随浮动反力载体。
    parts.append(pedestal("input_fixed_pedestal", 25, AXIS_Y, 113, 50, 90))
    support = box("input_fixed_bearing_housing", (42, 80, 80), (25, AXIS_Y, AXIS_Z), BLUE)
    support = support - cylinder_x(27, 46, 25)
    parts.append(finish(support, "input_fixed_bearing_housing", BLUE))
    parts.append(ring_x("input_bearing_ENVELOPE", 26, 12.7, 18, 25, color=SILVER))

    # 固定静止套筒托住反力载体，而不是托在盘爪输入旋转轴上。
    parts.append(box("pivot_fixed_foot", (36, 135, 10), (382, AXIS_Y, 57), FRAME))
    parts.append(box("fixed_coaxial_pivot_pedestal", (20, 110, 101), (389, AXIS_Y, 112.5), FRAME))
    fixed_ring = ring_x("fixed_pivot_housing", 61, 35, 28, 378, color=BLUE)
    parts.append(fixed_ring)
    parts.append(ring_x("stationary_hollow_pivot_sleeve", 34, 24, 45, 372, color=STEEL))
    # 轴向止推垫圈仅为原理包络，预紧/摩擦必须在实物中校验。
    parts.append(ring_x("pivot_axial_retainer", 47, 34.2, 3, 343, color=SILVER))

    # 300mm 参考力臂终点：传感器固定端只有一端落在钢架，受力端由连杆加载。
    sy = AXIS_Y - ARM_MM
    parts.append(box("sensor_mount_plate", (120, 115, 12), (304, sy, 58), STEEL))
    parts.append(box("sensor_fixed_end_block", (45, 55, 28), (279, sy, 78), FRAME))
    loadcell = box("reference_50kg_C3_ENVELOPE", (108, 32, 24), (310, sy, 104), ORANGE)
    for x in (296, 315):
        relief = bd.Pos(x, sy, 104) * bd.Rot(90, 0, 0) * bd.Cylinder(7, 36)
        loadcell = loadcell - relief
    parts.append(finish(loadcell, "reference_50kg_C3_ENVELOPE", ORANGE))
    for x in (267, 284):
        parts.append(bolt_z(f"loadcell_fixed_bolt_{x}", x, sy, 96, 6, 32))
    # 此连杆为刚体示意；真实传感器挠度、球铰及限位间隙未定义。
    rod = bd.Pos(338, sy, 163.5) * bd.Cylinder(4, 95)
    parts.append(finish(rod, "sensor_vertical_link_CONCEPT", SILVER))
    parts.append(ring_x("sensor_top_rod_eye", 9, 4, 6, 338, sy, 220, SILVER))
    parts.append(finish(cylinder_x(3.5, 18, 346, sy, 220), "sensor_pin_CONCEPT", SILVER))
    parts.append(box("overload_stop_bracket_CONCEPT", (24, 28, 125), (350, sy - 35, 118), FRAME))

    # 强制送风和急停盒固定在地架；防护框架有意留可视窗口便于检查运动。
    fan = box("independent_cooling_blower_ENVELOPE", (118, 100, 104), (228, 228, 108), BLACK)
    fan = fan - cylinder_x(40, 124, 228, 228, 108)
    parts.append(finish(fan, "independent_cooling_blower_ENVELOPE", BLACK))
    parts.append(box("blower_duct_NON_LOAD_CONCEPT", (95, 25, 48), (220, 205, 109), BLUE))
    parts.append(box("safety_electrical_box_ENVELOPE", (140, 100, 65), (-286, -175, 94), BLACK))
    parts.append(finish(bd.Pos(-312, -176, 139) * bd.Cylinder(18, 25), "hardwired_ESTOP_ENVELOPE", RED))
    parts.append(finish(bd.Pos(-255, -176, 130) * bd.Cylinder(10, 12), "power_isolator_ENVELOPE", SILVER))
    parts.append(box("independent_DAQ_case_PRINTABLE_CONCEPT", (100, 70, 40), (160, -174, 80), BLUE))
    for x in (-45, 320):
        for y in (-70, 185):
            parts.append(box(f"guard_post_{x}_{y}", (12, 12, 325), (x, y, 217), STEEL))
    for y in (-70, 185):
        parts.append(box(f"guard_top_long_{y}", (377, 12, 12), (137.5, y, 379), STEEL))
    for x in (-45, 320):
        parts.append(box(f"guard_top_cross_{x}", (12, 267, 12), (x, 57.5, 379), STEEL))
    # 这里只画护罩框架；未画封闭金属/透明板，展示状态严禁通电运行。
    tree = bd.Compound(children=parts, label="01_FIXED_FRAME_AND_MOTOR")
    bb = tree.bounding_box()
    assert abs(bb.size.X - BASE_X) < 1e-5, bb.size
    assert abs(bb.size.Y - BASE_Y) < 1e-5, bb.size
    return tree


def spider_concept():
    # 五爪仅为展示拓扑；不得将这个孔阵列当成用户盘爪的真实 BCD/花键。
    s = cylinder_x(27, 8, 118) + ring_x("temporary_ring", 67, 53, 8, 118)
    for i in range(5):
        a = i * 72.0
        beam = bd.Pos(118, AXIS_Y + 40, AXIS_Z) * bd.Box(8, 36, 12)
        beam = beam.rotate(bd.Axis((118, AXIS_Y, AXIS_Z), (1, 0, 0)), a)
        s = s + beam
    s = s - cylinder_x(9, 12, 118)
    for i in range(5):
        a = math.radians(i * 72.0)
        s = s - cylinder_x(3, 12, 118, AXIS_Y + 59 * math.cos(a), AXIS_Z + 59 * math.sin(a))
    return finish(s, "DUT_SPIDER_INTERFACE_NOT_MEASURED", ORANGE)


@model
def rotor_group():
    parts = []
    parts.append(ring_x("input_coupling_half", 28, 12.5, 23, -58, color=STEEL))
    parts.append(ring_x("coupling_elastomer_ENVELOPE", 27, 13, 8, -42.5, color=RED))
    parts.append(ring_x("output_coupling_half", 28, 12.5, 23, -27, color=STEEL))
    parts.append(finish(cylinder_x(12.5, 126, 36), "input_spindle_CONCEPT", SILVER))
    parts.append(finish(cylinder_x(25, 15, 106.5), "input_hub_INTERFACE_TBD", BLUE))
    parts.append(spider_concept())
    # 后侧转接盘通过外圈五根支柱连接盘爪；中心留空，输入轮毂止于盘爪前侧。
    parts.append(ring_x("output_outer_adapter_INTERFACE_TBD", 67, 21, 10, 150, color=BLUE))
    for i in range(5):
        a = math.radians(i * 72.0)
        yy, zz = AXIS_Y + 59 * math.cos(a), AXIS_Z + 59 * math.sin(a)
        parts.append(finish(cylinder_x(5, 23, 133.5, yy, zz), f"outer_bolt_spacer_{i}", SILVER))
        parts.append(finish(cylinder_x(5, 4, 112, yy, zz), f"outer_bolt_head_{i}", BLACK))
    parts.append(finish(cylinder_x(26, 14, 162), "output_flange_hub", BLUE))
    parts.append(finish(cylinder_x(12.5, 182, 260), "output_load_shaft", SILVER))
    parts.append(ring_x("rotor_hub_ENVELOPE", 42, 12.5, 35, 254, color=STEEL))
    # 简化通风盘：双摩擦环和分离通风肋，不代表任何指定车型的盘厚。
    for x in (244, 264):
        parts.append(ring_x(f"brake_friction_ring_{x}", 113, 57, 7, x, color=STEEL))
    for i in range(16):
        a = i * 22.5
        vane = bd.Pos(254, AXIS_Y + 85, AXIS_Z) * bd.Box(13, 54, 4)
        vane = vane.rotate(bd.Axis((254, AXIS_Y, AXIS_Z), (1, 0, 0)), a)
        parts.append(finish(vane, f"ventilation_vane_{i}", STEEL))
    for i in range(5):
        a = math.radians(i * 72)
        parts.append(finish(cylinder_x(4.5, 28, 254, AXIS_Y + 49 * math.cos(a), AXIS_Z + 49 * math.sin(a)), f"brake_drive_spoke_{i}", BLUE))
        spoke = bd.Pos(254, AXIS_Y + 49, AXIS_Z) * bd.Box(13, 27, 8)
        parts.append(finish(spoke.rotate(bd.Axis((254, AXIS_Y, AXIS_Z), (1, 0, 0)), i * 72), f"brake_hat_web_{i}", BLUE))
    encoder = ring_x("encoder_disc_60PPR_CONCEPT", 37, 13, 2, 302, color=BLACK)
    holes = []
    for i in range(60):
        a = math.radians(i * 6)
        holes.append(cylinder_x(1.3, 4, 302, AXIS_Y + 31 * math.cos(a), AXIS_Z + 31 * math.sin(a)))
    encoder = encoder.cut(*holes)
    parts.append(finish(encoder, "encoder_disc_60PPR_CONCEPT", BLACK))
    # 非对称标记让圆盘旋转在视觉上明确；仅作涂色/装配方向标识。
    parts.append(box("rotor_rotation_witness", (0.5, 25, 8), (268, AXIS_Y + 89, AXIS_Z), RED))
    return bd.Compound(children=parts, label="02_ROTATING_TORQUE_PATH")


@model
def reaction_group():
    parts = []
    # 输出轴两座轴承和卡钳整体浮动，才能把这些反力送到参考传感器。
    for y in (0, 120):
        parts.append(box(f"floating_lower_rail_{y}", (198, 22, 20), (271, y, 89), BLUE))
    for x in (187, 325):
        parts.append(box(f"floating_cross_tie_{x}", (30, 142, 20), (x, AXIS_Y, 89), BLUE))
        parts.append(box(f"floating_bearing_pedestal_{x}", (32, 52, 82), (x, AXIS_Y, 140), BLUE))
        housing = box(f"output_bearing_housing_{x}", (30, 76, 80), (x, AXIS_Y, AXIS_Z), BLUE)
        housing = housing - cylinder_x(26.5, 34, x)
        parts.append(finish(housing, f"output_bearing_housing_{x}", BLUE))
        parts.append(ring_x(f"output_bearing_{x}_ENVELOPE", 26, 12.7, 16, x, color=SILVER))
    # 后部反力板连接静止套筒外面的浮动轴承；输出轴端不穿过这个支点。
    parts.append(ring_x("floating_coaxial_pivot_ring", 48, 34.5, 12, 357, color=BLUE))
    parts.append(box("floating_rear_vertical_web", (12, 40, 86), (355, AXIS_Y, 136), BLUE))
    parts.append(box("floating_rear_cross_member", (14, 142, 20), (358, AXIS_Y, 89), BLUE))

    # 盘在中心转，卡钳在其后上侧；两个摩擦块留展示间隙，不声称实物配合公差。
    caliper_y, caliper_z = AXIS_Y + 78, AXIS_Z + 68
    for x in (231, 277):
        parts.append(box(f"brake_caliper_jaw_{x}_ENVELOPE", (16, 43, 42), (x, caliper_y, caliper_z), RED))
    parts.append(box("caliper_bridge_ENVELOPE", (62, 25, 25), (254, caliper_y + 28, caliper_z + 20), RED))
    parts.append(box("caliper_mount_upright", (22, 22, 181), (296, 133, 190), BLUE))
    parts.append(box("caliper_mount_top", (30, 22, 20), (285, 133, 280), BLUE))
    parts.append(box("floating_hydraulic_master_ENVELOPE", (65, 32, 28), (274, 154, 91), BLACK))
    parts.append(finish(bd.Pos(275, 154, 116) * bd.Cylinder(13, 22), "floating_brake_reservoir_ENVELOPE", SILVER))
    # 40mm 为弯曲方向高度，10mm 为轴向厚度，长度只是初步截面假设。
    sy = AXIS_Y - ARM_MM
    arm = box("reference_torque_arm_300mm_CONCEPT", (10, 260, 40), (350, AXIS_Y - 170, AXIS_Z), BLUE)
    root = ring_x("arm_root", 48, 34.7, 10, 350, color=BLUE)
    arm = arm + root
    arm = arm - cylinder_x(4, 14, 350, sy, AXIS_Z)
    parts.append(finish(arm, "reference_torque_arm_300mm_CONCEPT", BLUE))
    parts.append(box("arm_root_to_cradle_web", (10, 20, 112), (350, AXIS_Y - 43, 146), BLUE))
    pickup = box("encoder_pickup_ENVELOPE", (12, 18, 18), (302, AXIS_Y + 36, AXIS_Z), ORANGE)
    pickup = pickup - box("pickup_air_slot", (4, 26, 24), (302, AXIS_Y + 36, AXIS_Z))
    parts.append(finish(pickup, "encoder_pickup_ENVELOPE", ORANGE))
    return bd.Compound(children=parts, label="03_FLOATING_BRAKE_AND_REACTION_ARM")


@model
def torque_calibration_rig():
    fixed = fixed_group().shape
    rotating = rotor_group().shape
    reaction = reaction_group().shape
    axis = bd.Axis((0, AXIS_Y, AXIS_Z), (1, 0, 0))
    plane = bd.Plane(origin=axis.position, z_dir=axis.direction).location
    bd.RevoluteJoint("shaft_rotation", fixed, axis=axis, angular_range=(0, 1080))
    bd.RigidJoint("shaft_rotation", rotating, plane)
    fixed.joints["shaft_rotation"].connect_to(rotating.joints["shaft_rotation"], angle=0)
    bd.RevoluteJoint("reaction_pivot", fixed, axis=axis, angular_range=(-0.08, 0.08))
    bd.RigidJoint("reaction_pivot", reaction, plane)
    fixed.joints["reaction_pivot"].connect_to(reaction.joints["reaction_pivot"], angle=0)
    assembly = bd.Compound(children=[fixed, rotating, reaction], label="SPIDER_CONTINUOUS_TORQUE_RIG_CONCEPT")
    mechanism_state(assembly, "unloaded", shaft_rotation=0, reaction_pivot=0)
    mechanism_state(assembly, "loaded_illustrative", shaft_rotation=45, reaction_pivot=0.05)
    # 慢动作仅为查看结构；并非实机 95rpm 的实时播放，更不是力学仿真。
    configuration_sequence(assembly, "shaft_slow_motion", [(0, {"shaft_rotation": 0}), (4, {"shaft_rotation": 360}), (8, {"shaft_rotation": 720})], ease="linear")
    configuration_sequence(assembly, "load_reaction_micro_motion", [(0, "unloaded"), (2, "loaded_illustrative"), (4, "unloaded")], ease="linear")
    # 爆炸只影响 GLB 展示，不给真实机构增加虚构滑动自由度。
    show = animation(assembly, "assembly_exploded", duration=6)
    show.translation("02_ROTATING_TORQUE_PATH", by=(0, 0, 230), start=0, end=3)
    show.translation("03_FLOATING_BRAKE_AND_REACTION_ARM", by=(120, 0, 65), start=0, end=3)
    show.translation("02_ROTATING_TORQUE_PATH", by=(0, 0, -230), start=3, end=6)
    show.translation("03_FLOATING_BRAKE_AND_REACTION_ARM", by=(-120, 0, -65), start=3, end=6)
    return assembly


if __name__ == "__main__":
    torque_calibration_rig()
