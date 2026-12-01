import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { nativeLine, activeRecords } from './native.mjs';

export const ADC_SOURCE = 'https://www.ti.com/lit/ds/symlink/ads1220.pdf';
export const FP_UUID = 'ad512201000040008000000000002021';
// SBAS501D，表 5-1 的 PW 列。RVA 列的编号不同，绝不可通用。
export const PW_PINS = [
  { number: 1, function: 'SCLK', net: 'ADC_SCK' },
  { number: 2, function: 'CS', net: 'ADC_CS' },
  { number: 3, function: 'CLK', net: 'GND' },
  { number: 4, function: 'DGND', net: 'GND' },
  { number: 5, function: 'AVSS', net: 'GND' },
  { number: 6, function: 'AIN3/REFN1', net: 'ADC_AIN3' },
  { number: 7, function: 'AIN2', net: 'ADC_AIN2' },
  { number: 8, function: 'REFN0', net: 'GND' },
  { number: 9, function: 'REFP0', net: 'BRIDGE_EXC+' },
  { number: 10, function: 'AIN1', net: 'ADC_AIN1' },
  { number: 11, function: 'AIN0/REFP1', net: 'ADC_AIN0' },
  { number: 12, function: 'AVDD', net: 'VBAT_A' },
  { number: 13, function: 'DVDD', net: 'VBAT_A' },
  { number: 14, function: 'DRDY', net: 'ADC_DRDY' },
  { number: 15, function: 'DOUT/DRDY', net: 'ADC_DOUT' },
  { number: 16, function: 'DIN', net: 'ADC_DIN' }
];
const mil = (mm) => Number((mm / 0.0254).toFixed(7));
const common = { partitionId: null, groupId: '', locked: false };

export function makePwFootprint(uuid = FP_UUID) {
  let ticket = 0;
  const lines = [nativeLine('DOCHEAD', null, ++ticket, { docType: 'FOOTPRINT', uuid, client: 'spm-20261021-adc-pw' })];
  const add = (type, id, body) => lines.push(nativeLine(type, id, ++ticket, body));
  add('META', 'META', { title: 'SPM_ADS1220_PW0016A_0.65_TIREV_D', tags: ['ADS1220IPWR', 'PW0016A'], source: ADC_SOURCE,
    description: 'TI PW0016A: 16 unique pads, 0.65mm pitch, 5.8mm row centers, 1.5x0.45mm lands. Not RTE/RVA. Import/assembly validation pending.' });
  add('CANVAS', 'CANVAS', { originX: 0, originY: 0, unit: 'mm', gridXSize: mil(0.05), gridYSize: mil(0.05), snapXSize: mil(0.025), snapYSize: mil(0.025), gridType: 'DOT', multiGridType: 'NONE', multiGridRatio: 5 });
  // 源码长度单位始终是 mil；CANVAS.unit 只改变界面显示单位。
  for (const [id, type, name, color] of [[1, 'TOP', 'Top Layer', '#e45a54'], [3, 'TOP_SILK', 'Top Silkscreen Layer', '#d1b561'], [5, 'TOP_SOLDER_MASK', 'Top Solder Mask Layer', '#a956b5'], [7, 'TOP_PASTE_MASK', 'Top Paste Mask Layer', '#888888'], [9, 'TOP_ASSEMBLY', 'Top Assembly Layer', '#38ab90']]) {
    add('LAYER', JSON.stringify(['LAYER', id]), { layerType: type, layerName: name, use: true, show: id !== 5 && id !== 7, locked: false, activeColor: color, inactiveColor: color, activateTransparency: 1, inactiveTransparency: 1 });
  }
  for (const pin of PW_PINS) {
    const n = pin.number;
    const left = n <= 8;
    const y = left ? 2.275 - (n - 1) * 0.65 : -2.275 + (n - 9) * 0.65;
    add('PAD', `pw-pad-${n}`, { ...common, zIndex: n, layerId: 1, netName: '', num: String(n), centerX: mil(left ? -2.9 : 2.9), centerY: mil(y), padAngle: 0,
      hole: null, defaultPad: { padType: 'RECT', width: mil(1.5), height: mil(0.45), radius: mil(0.05) }, specialPad: [],
      padOffsetX: 0, padOffsetY: 0, relativeAngle: 0, plated: true, padType: 'NORMAL',
      topSolderExpansion: null, bottomSolderExpansion: null, topPasteExpansion: 0, bottomPasteExpansion: 0,
      connectMode: null, spokeSpace: null, spokeWidth: null, spokeAngle: null, unusedInnerLayers: [], refs: [] });
  }
  const line = (id, layerId, a, b, width) => add('LINE', id, { ...common, zIndex: 30, netName: '', layerId, startX: mil(a[0]), startY: mil(a[1]), endX: mil(b[0]), endY: mil(b[1]), width: mil(width) });
  // 丝印在两排焊盘之间；Pin 1 标记不压焊盘。四角装配线表示 4.4x5.0mm 本体。
  const body = [[-2.2, -2.5], [2.2, -2.5], [2.2, 2.5], [-2.2, 2.5]];
  body.forEach((a, i) => line(`body-${i}`, 9, a, body[(i + 1) % 4], 0.1));
  line('silk-top', 3, [-1.9, 2.65], [1.9, 2.65], 0.15);
  line('silk-bottom', 3, [-1.9, -2.65], [1.9, -2.65], 0.15);
  line('pin1-a', 3, [-1.85, 1.95], [-1.5, 1.95], 0.15);
  line('pin1-b', 3, [-1.85, 1.95], [-1.85, 1.6], 0.15);
  return `${lines.join('\n')}\n`;
}

export function validatePwFootprint(document) {
  const pads = activeRecords(document, 'PAD');
  const errors = [];
  const byNumber = new Map();
  for (const pad of pads) {
    const number = String(pad.body.num);
    if (byNumber.has(number)) errors.push(`Duplicate physical pad number ${number}`);
    byNumber.set(number, pad);
  }
  if (pads.length !== 16) errors.push(`Expected 16 physical pads, found ${pads.length}`);
  for (let n = 1; n <= 16; n++) {
    const pad = byNumber.get(String(n));
    if (!pad) { errors.push(`Missing pad ${n}`); continue; }
    const b = pad.body;
    const expectedX = (n <= 8 ? -2.9 : 2.9) / 0.0254;
    const expectedY = (n <= 8 ? 2.275 - (n - 1) * 0.65 : -2.275 + (n - 9) * 0.65) / 0.0254;
    if (Math.abs(b.centerX - expectedX) > 0.001 || Math.abs(b.centerY - expectedY) > 0.001) errors.push(`Pad ${n}: wrong PW row/pitch/number position`);
    if (Math.abs(b.defaultPad.width * 0.0254 - 1.5) > 0.0001 || Math.abs(b.defaultPad.height * 0.0254 - 0.45) > 0.0001) errors.push(`Pad ${n}: wrong TI PW0016A land size`);
    if (b.layerId !== 1 || b.hole && (b.hole.width > 0 || b.hole.height > 0)) errors.push(`Pad ${n}: must be top-side SMT, no drilled hole`);
    if (b.padAngle !== 0) errors.push(`Pad ${n}: unexpected rotation`);
  }
  return errors;
}

export function previewSvg() {
  const px = (x) => 400 + x * 70;
  const py = (y) => 340 - y * 70;
  const pads = PW_PINS.map((p) => {
    const left = p.number <= 8;
    const y = left ? 2.275 - (p.number - 1) * 0.65 : -2.275 + (p.number - 9) * 0.65;
    return `<rect x="${px(left ? -2.9 : 2.9) - 52.5}" y="${py(y) - 15.75}" width="105" height="31.5" rx="3.5" fill="#d2a948"/><text x="${px(left ? -1.95 : 1.95)}" y="${py(y) + 5}" font-size="14" text-anchor="${left ? 'start' : 'end'}" fill="#f0f3f6">${p.number}</text><text x="${left ? 22 : 778}" y="${py(y) + 5}" font-size="14" text-anchor="${left ? 'start' : 'end'}" fill="#ccd9e5">${p.function.replace(/&/g, '&amp;')}</text>`;
  }).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="680" viewBox="0 0 800 680"><rect width="800" height="680" fill="#182b2a"/><text x="32" y="46" fill="#fff" font-size="24">ADS1220IPWR / PW0016A</text><text x="32" y="74" fill="#bbcfc6" font-size="14">TOP VIEW - 16 UNIQUE PADS - NOT RTE/RVA</text><rect x="246" y="165" width="308" height="350" fill="#273d39" stroke="#7ab3a2"/>${pads}<path d="M270,202h22 M270,202v22" fill="none" stroke="#fff" stroke-width="4"/><text x="400" y="578" fill="#fff" text-anchor="middle" font-size="18">Pitch 0.65 mm | Row centers 5.80 mm</text><text x="400" y="608" fill="#bbcfc6" text-anchor="middle" font-size="16">Land 1.50 x 0.45 mm | Body 4.40 x 5.00 mm</text><text x="400" y="645" fill="#f0c56e" text-anchor="middle" font-size="14">Source geometry checked; native import / full-board DRC pending</text></svg>`;
}

export function generate(output) {
  fs.mkdirSync(output, { recursive: true });
  fs.writeFileSync(path.join(output, 'ADS1220IPWR_PW0016A.footprint.jsonl'), makePwFootprint());
  fs.writeFileSync(path.join(output, 'ADS1220IPWR_pinmap.csv'), 'Pin,Function,Net\n' + PW_PINS.map((p) => `${p.number},${p.function},${p.net}`).join('\n') + '\n');
  fs.writeFileSync(path.join(output, 'ADS1220IPWR_top_view.svg'), previewSvg());
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  const output = path.resolve(process.argv[2] || path.join(root, 'hardware/pcb/rework-20261021'));
  generate(output);
  console.log(`Generated real PW footprint source and pin map: ${output}`);
}
