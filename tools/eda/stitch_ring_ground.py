"""Connect unstitched F.Cu ground groups to the internal GND planes."""
import math
import sys

from cad import kicad_pcb
from cad.kicad._route import _rules, _wants, _write
from cad.kicad._routing.board import read_copper
from cad.kicad._routing.plan import Router, _islands, _nm


with kicad_pcb.edit(sys.argv[1]) as board:
    mask = board.get_design_rules().rules.solder_mask_paste.mask_to_copper_clearance / 1_000_000
    copper = read_copper(board.get_as_string(), mask_to_copper=mask)
    names = sorted({pad.net for pad in copper.pads if pad.net})
    rules, _ = _rules(board, names)
    wants = _wants([{"net": "/GND", "layers": ["F.Cu", "In1.Cu"], "width": .145}], copper, rules)
    router = Router(copper, rules, wants)
    want = wants[0]
    net = router.net_id[want.net]
    layer = router.layer_of["F.Cu"]
    clear = router._clear(want, net, layer, None, None)
    solderable_ground = [shape for item in router._own[want.net] if item.kind == "pad"
                         and "F.Cu" in item.layers for shape in item.shapes]
    dirs = [(math.cos(k * math.pi / 4), math.sin(k * math.pi / 4)) for k in range(8)]
    for island in _islands(router._own[want.net]):
        if any("In1.Cu" in item.layers for item in island):
            continue
        starts = [(anchor, item.name or item.kind) for item in island for anchor in item.anchors]
        found = False
        for radius in (.52, .62, .72, .85, 1.00, 1.15, 1.3, 1.5, 1.75, 2.0, 2.4):
            for anchor, name in starts:
                if found:
                    break
                a = _nm(anchor)
                for dx, dy in dirs:
                    pt = (anchor[0] + dx * radius, anchor[1] + dy * radius)
                    at = _nm(pt)
                    if any(shape.segment_distance(pt, pt) < want.via_diameter / 2 + .04
                           for shape in solderable_ground):
                        continue
                    if any(math.dist(pt, v.at) < .61 for v in copper.vias) or any(
                        math.dist(pt, (v.at[0] / 1e6, v.at[1] / 1e6)) < .61 for v in router.vias
                    ):
                        continue
                    if clear(a, at) and router._via_clear(want, net, at):
                        router._commit(want, net, [(0, [a, at])], [at], [layer], (name, "ground planes"))
                        print(f"{name}: {pt[0]:.3f}, {pt[1]:.3f}")
                        found = True
                        break
            if found:
                break
        if not found:
            print("NO VIA:", ", ".join(name for _, name in starts))
    _write(board, router.tracks, router.vias, router.copper)
