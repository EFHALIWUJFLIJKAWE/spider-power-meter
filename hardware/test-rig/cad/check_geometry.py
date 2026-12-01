"""检查可动组与其他组的几何干涉，不替代强度/温升/实际配合验收。"""
import json
from pathlib import Path
import build123d as bd
from cad.ap242 import posed
from cad.geometry import overlap_volume
from rig import torque_calibration_rig


def world_parts(node, parent=None):
    here = (bd.Location() if parent is None else parent) * node.location
    if node.children:
        for child in node.children:
            yield from world_parts(child, here)
    else:
        yield node.located(here)


def broadphase(a, b):
    aa, bb = a.bounding_box(), b.bounding_box()
    return all(getattr(aa.min, axis) < getattr(bb.max, axis) - 1e-6 and getattr(bb.min, axis) < getattr(aa.max, axis) - 1e-6 for axis in ("X", "Y", "Z"))


if __name__ == "__main__":
    doc = torque_calibration_rig()
    results = []
    for angle, reaction in [(a, 0) for a in (0, 45, 90, 135, 180, 225, 270, 315)] + [(45, .08), (315, -.08)]:
        tree = posed(doc, {"shaft_rotation": angle, "reaction_pivot": reaction})
        groups = [list(world_parts(group, tree.location)) for group in tree.children]
        collisions = []
        checks = 0
        for first, second in ((0, 1), (1, 2), (0, 2)):
            for a in groups[first]:
                for b in groups[second]:
                    if not broadphase(a, b):
                        continue
                    checks += 1
                    volume = sum(overlap_volume(sa, sb) for sa in a.solids() for sb in b.solids())
                    if volume > .01:
                        collisions.append({"a": a.label, "b": b.label, "mm3": round(volume, 5)})
        results.append({"angle": angle, "reactionDegrees": reaction, "broadphasePairs": checks, "collisions": collisions})
    zero = {p.label: p for p in world_parts(posed(doc, {"shaft_rotation": 0}))}
    quarter = {p.label: p for p in world_parts(posed(doc, {"shaft_rotation": 90}))}
    start = zero["rotor_rotation_witness"].center()
    end = quarter["rotor_rotation_witness"].center()
    moved_mm = (end - start).length
    assert moved_mm > 100, moved_mm
    fixed_delta = (zero["motor_1p5kW_S1_ENVELOPE"].center() - quarter["motor_1p5kW_S1_ENVELOPE"].center()).length
    assert fixed_delta < 1e-6, fixed_delta
    shaft = zero["input_spindle_CONCEPT"].center()
    pin = zero["sensor_pin_CONCEPT"].center()
    arm_mm = ((pin.Y - shaft.Y) ** 2 + (pin.Z - shaft.Z) ** 2) ** .5
    assert abs(arm_mm - 300) < 1e-5, arm_mm
    report = {"scope": "10 discrete poses, including 2 reaction limits; not continuous swept-volume or FEA", "poses": results, "witnessMotionMmAt90Degrees": moved_mm, "stationaryMotorDeltaMm": fixed_delta, "measuredEffectiveArmMm": arm_mm, "physicalValidation": False}
    out = Path(__file__).resolve().parent / "geometry-verification.json"
    out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    assert not any(p["collisions"] for p in results), "Cross-group collisions remain; see geometry-verification.json"
