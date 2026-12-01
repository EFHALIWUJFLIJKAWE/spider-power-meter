import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readNativeFile, activeRecords, componentAttributes, componentPadNets } from './native.mjs';
import { validatePwFootprint, PW_PINS, ADC_SOURCE } from './ads1220_pw.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const source = path.resolve(process.argv[2] || path.join(root, 'eda-audit/RouteChamfer45/PM_Claw_PowerMeter_V1_Validation_RouteChamfer45_86OD54ID.epru'));
const documents = readNativeFile(source);
const findings = [];
for (const pcb of documents.values()) {
  if (pcb.type !== 'PCB') continue;
  for (const component of activeRecords(pcb, 'COMPONENT')) {
    const attrs = componentAttributes(pcb, component.id);
    if (attrs.Designator !== 'U2') continue;
    const footprintUuid = attrs.FootprintName || attrs.Footprint;
    const footprint = documents.get(`FOOTPRINT:${footprintUuid}`);
    const nets = componentPadNets(pcb, component.id).filter((p) => p.number);
    const errors = validatePwFootprint(footprint);
    for (const pin of PW_PINS) {
      const attached = nets.filter((p) => p.number === String(pin.number));
      if (attached.length !== 1) errors.push(`PW pin ${pin.number} (${pin.function}): expected one mapped physical pad, found ${attached.length}`);
      else if (attached[0].net !== pin.net) errors.push(`PW pin ${pin.number} (${pin.function}): expected ${pin.net}, actual ${attached[0].net || '(empty)'}`);
    }
    findings.push({ pcb: pcb.uuid, componentId: component.id, name: attrs.Name, footprintUuid, physicalPads: activeRecords(footprint, 'PAD').length,
      uniquePadNumbers: new Set(activeRecords(footprint, 'PAD').map((p) => p.body.num)).size, nativeNets: nets, errors });
  }
}
const report = { auditedAt: new Date().toISOString(), source, sha256: crypto.createHash('sha256').update(fs.readFileSync(source)).digest('hex'),
  authority: `${ADC_SOURCE} - SBAS501D table 5-1 PW column and PW0016A land drawing`,
  scope: 'Local export reconstruction and exact selected PW pin map only; NOT live EDA/ERC/DRC, full net connectivity, clearance, impedance or manufacture approval.',
  manufacturingRelease: 'BLOCKED', findings,
  missingEvidence: ['Current live EDA project state', 'Correct nRF52840/MPU6050/BQ24074 libraries and synchronized schematic', 'Full-board ERC/DRC/connectivity', 'Final stack-up and RF tuning', 'Assembly and bench validation'] };
if (process.argv[3]) { const output = path.resolve(process.argv[3]); fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n'); }
console.log(JSON.stringify({ manufacturingRelease: report.manufacturingRelease, sha256: report.sha256, adcInstances: findings.length,
  findings: findings.map((f) => ({ pcb: f.pcb, componentId: f.componentId, physicalPads: f.physicalPads, uniquePadNumbers: f.uniquePadNumbers, errorCount: f.errors.length, firstErrors: f.errors.slice(0, 4) })) }, null, 2));
// 0 仅说明这项脚位检查通过，2 明确表明缺失/错误；绝不据此放行整板。
process.exitCode = findings.length && findings.every((f) => f.errors.length === 0) ? 0 : 2;
