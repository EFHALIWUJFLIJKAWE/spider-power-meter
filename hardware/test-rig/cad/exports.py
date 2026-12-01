"""重建并导出本项目交付件。STEP 不携带 SW 原生配合，GLB 携带动画。"""

from pathlib import Path
from cad import export
from rig import torque_calibration_rig, fixed_group, rotor_group, reaction_group

ROOT = Path(__file__).resolve().parent

if __name__ == "__main__":
    export(torque_calibration_rig(), ROOT / "exports/Spider_Torque_Rig.step", ROOT / "exports/Spider_Torque_Rig.glb", ROOT / "exports/Spider_Torque_Rig.xbf")
    for name, fn in [("Fixed_Frame", fixed_group), ("Rotating_Train", rotor_group), ("Floating_Reaction", reaction_group)]:
        export(fn(), ROOT / f"exports/{name}.step")
