"""Direct the KiCad router by circuit block, keeping L2 free of long runs."""
import sys

from cad import kicad_pcb
from cad.kicad import route


TOP = {"F.Cu": 1}
LOCAL = {"F.Cu": 1, "B.Cu": 1.55, "In2.Cu": 2.1, "In1.Cu": 3.4}
LONG = {"F.Cu": 1.1, "B.Cu": 1, "In2.Cu": 1.25}


def entry(net, layers, width=0.145, vias=None):
    return {"net": "/" + net, "width": width, "layers": layers, "vias": vias}


PASSES = {
    "usb-reference": [
        entry("USB_POWER_GOOD", {"F.Cu": 1, "B.Cu": 1.25, "In1.Cu": 2}),
        entry("CHARGE_EN1", {"F.Cu": 1, "B.Cu": 1.25, "In1.Cu": 3}),
    ],
    "mcu": [entry(n, TOP, vias=0) for n in (
        "DEC1", "DEC3", "DEC5", "XC1", "XC2", "XL1", "XL2", "REG1_L",
        "DEC2", "DECUSB", "SWDIO", "DEBUG_LED",
    )] + [entry("REG1_DCC", LOCAL), entry("SWDCLK", LOCAL), entry("DEC46", LOCAL, .18)],
    "power": [entry(n, LOCAL, w) for n, w in (
        ("USB_CC1", .15), ("USB_CC2", .15), ("CHG_TMR", .15), ("CHG_ISET", .15),
        ("CHG_ILIM", .15), ("BAT_NTC", .145), ("VBUS_RAW", .3), ("VBUS_PROT", .35),
        ("PACK_BAT", .35), ("SYS_RAW", .35),
        ("BRIDGE_GATE", .15), ("BRIDGE_EXC+", .22), ("VBAT_A", .22), ("IMU_REGOUT", .15),
    )],
    "logic": [entry(n, LONG) for n in (
        "CHARGE_STATUS", "I2C_SDA", "IMU_INT1", "ADC_DRDY", "RESET", "BRIDGE_EN", "ADC_SCK", "ADC_DIN", "ADC_DOUT", "ADC_CS",
        "I2C_SCL", "BAT_SENSE", "CHARGE_EN1",
        "USB_POWER_GOOD", "NRF_VBUS",
    )] + [entry("VDD_3V0", LONG, .145)],
    "bridge": [
        {"pads": pads, "width": .145, "layers": {"F.Cu": 1, layer: 1.02}, "vias": 2}
        for pads, layer in (
            (("J1.5", "D1.3"), "B.Cu"), (("J1.6", "D1.4"), "B.Cu"),
            (("D1.1", "R6.1"), "B.Cu"), (("D1.6", "R7.1"), "B.Cu"),
            (("D1.3", "R8.1"), "In2.Cu"), (("D1.4", "R9.1"), "In2.Cu"),
        )
    ],
}

if __name__ == "__main__":
    target, phase = sys.argv[1:3]
    plan = PASSES.get(phase)
    if phase == "custom":
        import json
        with open(sys.argv[3], encoding="utf-8-sig") as source:
            plan = json.load(source)
    if not plan:
        raise SystemExit(f"No routing plan for {phase!r}")
    if phase == "bridge":
        # These are DC bridge conductors with shunt protection branches, not
        # impedance-coupled differential lanes. Route each protected branch explicitly.
        from cad.kicad import _route
        complement = _route.complement
        _route.complement = lambda net: None if net.startswith(("/BR1_SIG_", "/BR2_SIG_")) else complement(net)
    with kicad_pcb.edit(target) as board:
        result = route(board, plan, layers=LOCAL, via_cost=3.5)
        print("\n".join(result.human_lines()), flush=True)
