import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'eda-audit/RouteChamfer45/PM_Claw_PowerMeter_V1_Validation_RouteChamfer45_86OD54ID.epru');
const text = fs.readFileSync(source, 'utf8');
const documents = new Map();
let current;
let client;
// 嘉立创EDA V3 是增量 JSON 日志，不是 ZIP；按 ticket/client 还原，不能直接数行。
for (const [index, line] of text.split(/\r?\n/).entries()) {
  if (!line.trim()) continue;
  const split = line.indexOf('||');
  if (split < 0) throw new Error(`Unsupported EDA record at line ${index + 1}`);
  const head = JSON.parse(line.slice(0, split));
  const body = JSON.parse(line.slice(split + 2).replace(/\|$/, ''));
  if (head.type === 'DOCHEAD') {
    const key = `${body.docType}:${body.uuid}`;
    if (!documents.has(key)) documents.set(key, { type: body.docType, uuid: body.uuid, records: new Map() });
    current = documents.get(key);
    client = body.client || '';
    continue;
  }
  if (!current) throw new Error('Missing DOCHEAD');
  const key = `${head.type}:${head.id ?? ''}`;
  const previous = current.records.get(key);
  const ticket = head.ticket ?? 0;
  if (!previous || ticket > previous.ticket || (ticket === previous.ticket && client < previous.client)) {
    current.records.set(key, { type: head.type, id: head.id, ticket, client, body });
  }
}

const pcbs = [];
for (const doc of documents.values()) {
  if (doc.type !== 'PCB' || doc.records.get('DELETE_DOC:')?.body?.isDelete) continue;
  const records = [...doc.records.values()].filter((r) => r.body !== '');
  const counts = {};
  records.forEach((r) => { counts[r.type] = (counts[r.type] || 0) + 1; });
  const components = records.filter((r) => r.type === 'COMPONENT').map((component) => {
    const attrs = Object.fromEntries(records.filter((r) => r.type === 'ATTR' && r.body.parentId === component.id)
      .map((r) => [r.body.key, r.body.value]));
    return { id: component.id, name: attrs.Name || '', designator: attrs.Designator || '', footprint: attrs.FootprintName || '' };
  });
  pcbs.push({ uuid: doc.uuid, counts, components });
}
if (!pcbs.length) throw new Error('No active PCB in source');
const names = pcbs.flatMap((pcb) => pcb.components.map((c) => c.name));
const blockers = [];
if (!names.some((name) => /MPU[-_ ]?6050/i.test(name))) blockers.push('PCB does not list the MPU6050 required by the active firmware.');
if (names.some((name) => /LIS2DH12/i.test(name))) blockers.push('PCB lists LIS2DH12, an accelerometer, not the gyro used by the cadence firmware.');
if (names.some((name) => /MCP73831/i.test(name))) blockers.push('PCB lists MCP73831; USB power-path design notes specify BQ24074. These are different circuits.');
const bom = fs.readFileSync(path.join(root, 'hardware/bom/SpiderPowerMeter_RevA_BOM.csv'), 'utf8');
// 这里只检测明确的不兼容料号；不修改历史 CSV，也不把标签当成封装/焊盘验证。
if (bom.includes('ADS1220IRTER')) blockers.push('Historical BOM contains ADS1220IRTER / 3x3 RTE; see TI PW or RVA package drawings and ECO.');
if (bom.includes('DRV5032') || bom.includes('NdFeB')) blockers.push('Historical BOM still requires Hall/magnet cadence, contrary to the no-magnet baseline.');
blockers.push('No live ERC/DRC, pin-to-pad, impedance, power-path or bench verification was performed by this static audit.');
const report = {
  auditedAt: new Date().toISOString(),
  source: path.relative(root, source),
  sha256: crypto.createHash('sha256').update(text).digest('hex'),
  scope: 'Static reconstruction of this local export only; not a live EDA project or DRC result.',
  manufacturingRelease: 'BLOCKED',
  blockers, pcbs
};
const output = process.argv[2];
if (output) {
  const destination = path.resolve(output);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, JSON.stringify(report, null, 2) + '\n');
}
console.log(JSON.stringify({ manufacturingRelease: report.manufacturingRelease, sha256: report.sha256,
  pcbCount: pcbs.length, components: pcbs.reduce((n, pcb) => n + pcb.components.length, 0), blockers }, null, 2));
process.exitCode = 2;
