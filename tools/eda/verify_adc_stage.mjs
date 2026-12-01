import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readNativeFile, activeRecords, componentAttributes, componentPadNets } from './native.mjs';
import { validatePwFootprint, PW_PINS } from './ads1220_pw.mjs';

const mm = (value) => value * 0.0254;
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const pointSegmentDistance = (p, a, b) => {
  const length2 = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
  const t = length2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / length2)) : 0;
  return distance(p, [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
};
const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
export function segmentDistance(a, b, c, d) {
  const abC = cross(a, b, c), abD = cross(a, b, d), cdA = cross(c, d, a), cdB = cross(c, d, b);
  if (((abC > 0 && abD < 0) || (abC < 0 && abD > 0)) && ((cdA > 0 && cdB < 0) || (cdA < 0 && cdB > 0))) return 0;
  return Math.min(pointSegmentDistance(a, c, d), pointSegmentDistance(b, c, d), pointSegmentDistance(c, a, b), pointSegmentDistance(d, a, b));
}
const edges = (polygon) => polygon.map((p, i) => [p, polygon[(i + 1) % polygon.length]]);
function inside(point, polygon) {
  let sign = 0;
  for (const [a, b] of edges(polygon)) {
    const z = cross(a, b, point);
    if (Math.abs(z) < 1e-8) continue;
    const next = Math.sign(z);
    if (sign && sign !== next) return false;
    sign = next;
  }
  return true;
}
function shapeDistance(a, b) {
  if (a.polygon && b.polygon) {
    if (inside(a.polygon[0], b.polygon) || inside(b.polygon[0], a.polygon)) return 0;
    return Math.min(...edges(a.polygon).flatMap(([p, q]) => edges(b.polygon).map(([r, s]) => segmentDistance(p, q, r, s))));
  }
  if (!a.polygon && !b.polygon) return segmentDistance(a.a, a.b, b.a, b.b) - a.radius - b.radius;
  const polygon = a.polygon ? a : b;
  const line = a.polygon ? b : a;
  if (inside(line.a, polygon.polygon) || inside(line.b, polygon.polygon)) return -line.radius;
  return Math.min(...edges(polygon.polygon).map(([p, q]) => segmentDistance(p, q, line.a, line.b))) - line.radius;
}

export function stageGeometry(file) {
  const documents = readNativeFile(file);
  const boards = [...documents.values()].filter((d) => d.type === 'PCB' && activeRecords(d).length);
  assert.equal(boards.length, 1);
  const pcb = boards[0];
  const pads = [];
  const components = [];
  for (const c of activeRecords(pcb, 'COMPONENT')) {
    const attrs = componentAttributes(pcb, c.id);
    const footprint = documents.get(`FOOTPRINT:${attrs.FootprintName}`);
    assert.ok(footprint, `missing footprint for ${attrs.Designator}`);
    if (attrs.Designator === 'U2') assert.deepEqual(validatePwFootprint(footprint), []);
    const nets = componentPadNets(pcb, c.id);
    const rad = c.body.angle * Math.PI / 180;
    const transform = (x, y) => [mm(c.body.x + x * Math.cos(rad) - y * Math.sin(rad)), mm(c.body.y + x * Math.sin(rad) + y * Math.cos(rad))];
    components.push({ id: c.id, ref: attrs.Designator, x: mm(c.body.x), y: mm(c.body.y), angle: c.body.angle });
    for (const p of activeRecords(footprint, 'PAD')) {
      const b = p.body;
      const net = nets.find((n) => n.padId === p.id);
      assert.ok(net, `missing PAD_NET for ${attrs.Designator}.${b.num}`);
      if (attrs.Designator === 'U2') assert.equal(net.net, PW_PINS.find((pin) => pin.number === Number(b.num)).net);
      assert.equal(b.defaultPad.padType, 'RECT', 'this checker deliberately only supports rectangular pads in this stage');
      assert.equal(b.padAngle, 0, 'rotated master pad not supported by this limited checker');
      const w = b.defaultPad.width / 2, h = b.defaultPad.height / 2;
      // 按完整矩形保守检查圆角焊盘，不能用较小的等效圆漏检角部间距。
      const polygon = [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => transform(b.centerX + x, b.centerY + y));
      pads.push({ ref: attrs.Designator, number: b.num, net: net.net, center: transform(b.centerX, b.centerY), polygon });
    }
  }
  const lines = activeRecords(pcb, 'LINE').map((l) => ({ id: l.id, net: l.body.netName, layer: l.body.layerId,
    a: [mm(l.body.startX), mm(l.body.startY)], b: [mm(l.body.endX), mm(l.body.endY)], radius: mm(l.body.width) / 2 }));
  return { components, pads, tracks: lines.filter((l) => l.layer === 1), outline: lines.filter((l) => l.layer === 11),
    layers: activeRecords(pcb, 'LAYER').map((l) => ({ id: JSON.parse(l.id)[1], type: l.body.layerType, name: l.body.layerName })) };
}

export function verifyStage(file) {
  const geometry = stageGeometry(file);
  assert.equal(geometry.components.length, 7);
  assert.equal(geometry.pads.length, 28);
  assert.equal(geometry.outline.length, 512);
  assert.equal(geometry.tracks.length, 12);
  assert.deepEqual(geometry.layers.filter((l) => ['TOP', 'BOTTOM', 'PLANE'].includes(l.type)).map((l) => l.id), [1, 15, 16, 2]);
  const round = (x) => x.toFixed(6);
  const vertices = new Map();
  for (const line of geometry.outline) {
    for (const p of [line.a, line.b]) {
      const r = Math.hypot(...p);
      assert.ok(Math.min(Math.abs(r - 27), Math.abs(r - 43)) < 1e-6);
      const key = p.map(round).join(','); vertices.set(key, (vertices.get(key) || 0) + 1);
    }
  }
  assert.equal(vertices.size, 512);
  assert.ok([...vertices.values()].every((degree) => degree === 2), 'each ring vertex must have degree 2');
  const copper = [...geometry.pads, ...geometry.tracks];
  let minimumClearance = Infinity;
  for (let i = 0; i < copper.length; i++) for (let j = i + 1; j < copper.length; j++) {
    if (copper[i].net === copper[j].net) continue;
    const clearance = shapeDistance(copper[i], copper[j]);
    minimumClearance = Math.min(minimumClearance, clearance);
    assert.ok(clearance >= 0.15 - 1e-6, `copper spacing <0.15mm: ${JSON.stringify(copper[i])} vs ${JSON.stringify(copper[j])}: ${clearance}`);
  }
  const routeLengths = {};
  for (const net of ['ADC_AIN0', 'ADC_AIN1', 'ADC_AIN2', 'ADC_AIN3']) {
    const tracks = geometry.tracks.filter((t) => t.net === net);
    const pads = geometry.pads.filter((p) => p.net === net);
    assert.equal(tracks.length, 3);
    assert.equal(pads.length, 3, `${net} must join ADC, resistor ADC-side and capacitor`);
    tracks.slice(1).forEach((track, i) => assert.ok(distance(tracks[i].b, track.a) < 1e-6));
    pads.forEach((pad) => assert.ok(tracks.some((t) => pointSegmentDistance(pad.center, t.a, t.b) < 1e-6), `${pad.ref}.${pad.number} must lie on correct routed path`));
    routeLengths[net] = tracks.reduce((sum, track) => sum + distance(track.a, track.b), 0);
  }
  const mismatch1 = Math.abs(routeLengths.ADC_AIN0 - routeLengths.ADC_AIN1);
  const mismatch2 = Math.abs(routeLengths.ADC_AIN2 - routeLengths.ADC_AIN3);
  assert.ok(mismatch1 < 0.001 && mismatch2 < 0.001);
  const allPoints = copper.flatMap((s) => s.polygon || [s.a, s.b]);
  const edgeMargin = Math.min(...copper.flatMap((shape) => geometry.outline.map((edge) => shapeDistance(shape, { ...edge, radius: 0 }))));
  assert.ok(edgeMargin > 0.3);
  allPoints.forEach((point) => assert.ok(Math.hypot(...point) > 27.3 && Math.hypot(...point) < 42.7, 'copper must stay on annulus, not in central cutout'));
  return { status: 'LIMITED_SOURCE_CHECKS_PASS_NOT_FULL_BOARD_DRC', components: 7, physicalPads: 28,
    routedInputNets: 4, routeLengthsMm: routeLengths, pairMismatchMm: [mismatch1, mismatch2], minimumDifferentNetCopperClearanceMm: minimumClearance,
    minimumOutlineMarginMm: edgeMargin, provisionalRingMm: { outerDiameter: 86, innerDiameter: 54 }, copperLayers: 4,
    nativeImportVerified: false, fullBoardComplete: false, manufacturingRelease: 'BLOCKED',
    scope: 'Independent reconstruction of generated native file. Rectangular pad envelopes plus straight 0.15mm tracks in this ADC stage only. No vias/planes/other components exist yet. Not a substitute for live ERC/DRC or the full board.', geometry };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const directory = path.resolve(process.argv[2] || path.join(root, 'hardware/pcb/rework-20261021'));
  const report = verifyStage(path.join(directory, 'SPM_RevA_LiPo_ADC_STAGE_NOT_FOR_FAB.epru'));
  fs.writeFileSync(path.join(directory, 'adc_stage_source_checks.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ ...report, geometry: undefined }, null, 2));
}
