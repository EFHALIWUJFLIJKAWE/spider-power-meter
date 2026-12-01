import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { makePwFootprint, FP_UUID, PW_PINS } from './ads1220_pw.mjs';
import { nativeLine } from './native.mjs';

export const STAGE_PCB = 'ad512201000040008000000000002022';
export const STAGE_BOARD = 'ad512201000040008000000000002023';
const PASSIVE_FP = 'ad512201000040008000000000002024';
const ADC_DEV = 'ad512201000040008000000000002025';
const RES_DEV = 'ad512201000040008000000000002026';
const CAP_DEV = 'ad512201000040008000000000002027';
const mil = (mm) => Number((mm / 0.0254).toFixed(7));
const common = { partitionId: null, groupId: '', locked: false };

// 独立重建板稿，不覆盖、不导入旧错误工程。仅 ADC/RC 子布局，整板尚未完成。
export function buildAdcStage() {
  const lines = [makePwFootprint().trimEnd()];
  let ticket = 0;
  const add = (type, id, body) => lines.push(nativeLine(type, id, ++ticket, body));
  const doc = (type, uuid) => { ticket = 0; add('DOCHEAD', null, { docType: type, uuid, client: 'spm-rebuild-20261021' }); };
  doc('FOOTPRINT', PASSIVE_FP);
  add('META', 'META', { title: 'SPM_0402_1005_0p6x0p55_generic', tags: [], source: '', description: 'Generic prototype lands; final selected resistor/capacitor manufacturer drawing review still required.' });
  for (const n of [1, 2]) add('PAD', `p${n}`, { ...common, zIndex: n, layerId: 1, netName: '', num: String(n), centerX: mil(n === 1 ? -0.5 : 0.5), centerY: 0, padAngle: 0,
    hole: null, defaultPad: { padType: 'RECT', width: mil(0.6), height: mil(0.55), radius: mil(0.04) }, specialPad: [], padOffsetX: 0, padOffsetY: 0, relativeAngle: 0,
    plated: true, padType: 'NORMAL', topSolderExpansion: null, bottomSolderExpansion: null, topPasteExpansion: 0, bottomPasteExpansion: 0,
    connectMode: null, spokeSpace: null, spokeWidth: null, spokeAngle: null, unusedInnerLayers: [], refs: [] });
  for (const [uuid, name, footprint] of [[ADC_DEV, 'ADS1220IPWR', FP_UUID], [RES_DEV, '100R 0.1%', PASSIVE_FP], [CAP_DEV, '1nF C0G 2%', PASSIVE_FP]]) {
    doc('DEVICE', uuid);
    add('META', 'META', { title: name, tags: [], source: '', images: [], attributes: { Name: name, Symbol: '', Footprint: footprint, Designator: 'U?', 'Add into BOM': 'yes', Description: 'INCOMPLETE RevA ADC layout stage; schematic/native library validation pending.' } });
  }
  doc('BOARD', STAGE_BOARD);
  add('META', 'META', { title: 'SPM_RevA_LiPo_REBUILD_INCOMPLETE', zIndex: 0 });
  doc('PCB', STAGE_PCB);
  add('META', 'META', { title: 'SPM_RevA_LiPo_ADC_STAGE_NOT_FOR_FAB', name: 'SPM_RevA_LiPo_ADC_STAGE_NOT_FOR_FAB', board: STAGE_BOARD, parent: '', source: '', zIndex: 0,
    description: '86OD/54ID four-layer provisional ring. Only ADC+4R+2C are present. No MCU, charging, IMU, RF, planes or full schematic yet. No live ERC/DRC.' });
  add('CANVAS', 'CANVAS', { originX: 0, originY: 0, unit: 'mm', gridXSize: mil(0.1), gridYSize: mil(0.1), snapXSize: mil(0.025), snapYSize: mil(0.025), gridType: 'DOT', multiGridType: 'NONE', multiGridRatio: 5 });
  // EPCB_LayerId: TOP=1, INNER_1=15, INNER_2=16, BOTTOM=2。这里只定义层，不伪造已覆铜。
  for (const [id, type, name, color] of [[1, 'TOP', 'L1_SIGNAL', '#e45a54'], [15, 'PLANE', 'L2_GND', '#34ac8a'], [16, 'PLANE', 'L3_POWER', '#d8a445'], [2, 'BOTTOM', 'L4_SIGNAL', '#5a8ed4'],
    [3, 'TOP_SILK', 'Top Silkscreen Layer', '#d1b561'], [4, 'BOT_SILK', 'Bottom Silkscreen Layer', '#79ba90'], [5, 'TOP_SOLDER_MASK', 'Top Solder Mask Layer', '#a956b5'], [6, 'BOT_SOLDER_MASK', 'Bottom Solder Mask Layer', '#a956b5'],
    [7, 'TOP_PASTE_MASK', 'Top Paste Mask Layer', '#888888'], [8, 'BOT_PASTE_MASK', 'Bottom Paste Mask Layer', '#888888'], [9, 'TOP_ASSEMBLY', 'Top Assembly Layer', '#38ab90'], [11, 'OUTLINE', 'Board Outline Layer', '#be68d2'], [13, 'DOCUMENT', 'Document Layer', '#bbbbbb']]) {
    add('LAYER', JSON.stringify(['LAYER', id]), { layerType: type, layerName: name, use: true, show: [1, 3, 11].includes(id), locked: false, activeColor: color, inactiveColor: color, activateTransparency: 1, inactiveTransparency: 1 });
  }
  add('ACTIVE_LAYER', 'ACTIVE_LAYER', { layerId: 1 });
  // 256 段/圈，最大弦高约 3.24um。尺寸是现有 86/54mm 基线，安装孔及仓体尚未冻结。
  for (const [name, radius] of [['outer', 43], ['inner', 27]]) for (let i = 0; i < 256; i++) {
    const a = 2 * Math.PI * i / 256;
    const b = 2 * Math.PI * (i + 1) / 256;
    add('LINE', `${name}-${i}`, { ...common, locked: true, zIndex: 1, netName: '', layerId: 11,
      startX: mil(radius * Math.cos(a)), startY: mil(radius * Math.sin(a)), endX: mil(radius * Math.cos(b)), endY: mil(radius * Math.sin(b)), width: mil(0.05) });
  }
  const components = [];
  const component = (ref, device, fp, name, x, y, angle, nets) => {
    const id = `stage-${ref}`;
    add('COMPONENT', id, { ...common, zIndex: 10, layerId: 1, x: mil(x), y: mil(y), angle, attrs: { 'Unique ID': id }, specialColor: null, footprintPrimitives: false, pinSwap: false });
    for (const [key, value] of [['Device', device], ['FootprintName', fp], ['Name', name], ['Designator', ref]]) add('ATTR', `${id}-${key}`, { ...common, zIndex: 15, parentId: id, layerId: 3, key, value,
      keyVisible: false, valueVisible: key === 'Designator', x: mil(x), y: mil(y + (ref === 'U2' ? 3.2 : 0.65)), angle: 0, origin: 'CENTER_MIDDLE', fontFamily: 'default', fontSize: mil(0.65), strokeWidth: mil(0.1), italic: false, expansion: 0, reverse: false, mirror: false, specialColor: null });
    for (const [number, net] of Object.entries(nets)) {
      const padId = fp === FP_UUID ? `pw-pad-${number}` : `p${number}`;
      add('PAD_NET', JSON.stringify(['PAD_NET', id, number, padId]), { padNet: net, padLen: null, propagationDelay: null });
    }
    components.push({ ref, id, x, y, angle, footprint: fp, nets });
  };
  component('U2', ADC_DEV, FP_UUID, 'ADS1220IPWR', -35, 0, 0, Object.fromEntries(PW_PINS.map((p) => [p.number, p.net])));
  component('R6', RES_DEV, PASSIVE_FP, '100R 0.1%', -29.1, -0.8, 180, { 1: 'BR1_SIG_P', 2: 'ADC_AIN0' });
  component('R7', RES_DEV, PASSIVE_FP, '100R 0.1%', -29.1, -1.8, 180, { 1: 'BR1_SIG_N', 2: 'ADC_AIN1' });
  component('R8', RES_DEV, PASSIVE_FP, '100R 0.1%', -40.9, -1.8, 0, { 1: 'BR2_SIG_P', 2: 'ADC_AIN2' });
  component('R9', RES_DEV, PASSIVE_FP, '100R 0.1%', -40.9, -0.8, 0, { 1: 'BR2_SIG_N', 2: 'ADC_AIN3' });
  component('C1', CAP_DEV, PASSIVE_FP, '1nF C0G 2%', -30.6, -1.3, 90, { 1: 'ADC_AIN1', 2: 'ADC_AIN0' });
  component('C2', CAP_DEV, PASSIVE_FP, '1nF C0G 2%', -39.4, -1.3, 90, { 1: 'ADC_AIN2', 2: 'ADC_AIN3' });
  const routes = [
    { net: 'ADC_AIN0', points: [[-32.1, -0.975], [-31.2, -0.975], [-31.025, -0.8], [-29.6, -0.8]] },
    { net: 'ADC_AIN1', points: [[-32.1, -1.625], [-31.2, -1.625], [-31.025, -1.8], [-29.6, -1.8]] },
    { net: 'ADC_AIN2', points: [[-37.9, -1.625], [-38.8, -1.625], [-38.975, -1.8], [-40.4, -1.8]] },
    { net: 'ADC_AIN3', points: [[-37.9, -0.975], [-38.8, -0.975], [-38.975, -0.8], [-40.4, -0.8]] }
  ];
  for (const route of routes) route.points.slice(1).forEach((b, index) => {
    const a = route.points[index];
    add('LINE', `track-${route.net}-${index}`, { ...common, zIndex: 20, netName: route.net, layerId: 1,
      startX: mil(a[0]), startY: mil(a[1]), endX: mil(b[0]), endY: mil(b[1]), width: mil(0.15) });
  });
  const netNames = [...new Set(components.flatMap((c) => Object.values(c.nets)))];
  netNames.forEach((name) => add('NET', JSON.stringify(['NET', name]), { netType: null, specialColor: null, retLine: true, differentialName: null, isPositiveNet: false, equalLengthGroupName: null }));
  doc('CONFIG', 'ad512201000040008000000000002028');
  add('META', 'META', { name: 'SPM_RevA_LiPo_ADC_STAGE_NOT_FOR_FAB', default_sheet: STAGE_PCB });
  return { source: `${lines.join('\n')}\n`, components, routes, remaining: ['MCU and Nordic reference circuitry', 'MPU6050 and TMP117', 'BQ24074 and Type-C/USB power path', 'FPC and input ESD', 'Bridge MOSFET and Kelvin reference', 'Decoupling, vias, full continuous GND plane and power distribution', 'Antenna and final RF stack-up', 'Complete schematic/PCB synchronization and live ERC/DRC', 'Mechanical mounting and full assembly check'] };
}

export function generateStage(output) {
  const result = buildAdcStage();
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, 'SPM_RevA_LiPo_ADC_STAGE_NOT_FOR_FAB.epru'), result.source);
  fs.writeFileSync(path.join(output, 'adc_stage_layout.json'), JSON.stringify({ status: 'INCOMPLETE_NOT_FOR_FAB', unit: 'mm', provisionalOutline: { outerDiameter: 86, innerDiameter: 54 }, ...result, source: undefined }, null, 2) + '\n');
  fs.writeFileSync(path.join(output, 'project2.json'), JSON.stringify({ title: 'SPM_RevA_LiPo_ADC_STAGE_NOT_FOR_FAB', cbb_project: false, editorVersion: '3.2.135', description: 'INCOMPLETE ADC/RC sublayout only. Do not fabricate.', tags: '[]' }, null, 2) + '\n');
  return result;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const result = generateStage(path.resolve(process.argv[2] || path.join(root, 'hardware/pcb/rework-20261021')));
  console.log(`Generated INCOMPLETE clean four-layer ring stage: ${result.components.length} placed components, ${result.routes.length} locally routed input nets; remaining ${result.remaining.length} work groups.`);
}
