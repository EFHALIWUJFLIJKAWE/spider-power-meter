import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { verifyStage } from './verify_adc_stage.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const stage = path.join(root, 'hardware/pcb/rework-20261021');
const review = path.join(root, 'hardware/review');
const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const checks = [];
const run = (args, expected = 0) => {
  const processResult = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 30000 });
  const okay = processResult.status === expected && !processResult.error;
  checks.push({ command: `node ${args.join(' ')}`, expectedExit: expected, actualExit: processResult.status, passed: okay,
    output: `${processResult.stdout || ''}${processResult.stderr || ''}`.slice(-18000) });
  if (!okay) throw new Error(`Verification failed: ${args.join(' ')}\n${processResult.error || checks.at(-1).output}`);
};
run(['--test', 'tests/test_eda_adc.mjs', 'tests/test_eda_stage.mjs']);
run(['tools/eda/verify_adc_stage.mjs']);
run(['tools/eda/audit_adc_native.mjs', 'eda-audit/RouteChamfer45/PM_Claw_PowerMeter_V1_Validation_RouteChamfer45_86OD54ID.epru', 'hardware/review/20261021_adc_native_audit.json'], 2);
const geometry = verifyStage(path.join(stage, 'SPM_RevA_LiPo_ADC_STAGE_NOT_FOR_FAB.epru'));
const previous = path.join(root, 'eda-audit/RouteChamfer45/PM_Claw_PowerMeter_V1_Validation_RouteChamfer45_86OD54ID.epru');
const originalPreserved = hash(previous) === 'f0c6fab1ad921a4efcc7ca80432cf2a22b3c35e8efd6d481341af1006586b21e';
if (!originalPreserved) throw new Error('Historical EPRU changed; preservation check requires review.');
let bridge;
try {
  const health = await (await fetch('http://127.0.0.1:49620/health', { signal: AbortSignal.timeout(3000) })).json();
  if (health.service !== 'easyeda-bridge') throw new Error('Wrong service');
  const windows = await (await fetch('http://127.0.0.1:49620/eda-windows', { signal: AbortSignal.timeout(3000) })).json();
  bridge = { service: health.service, windowCount: windows.count, activeWindowId: windows.activeWindowId, pendingRequests: health.pendingRequests,
    state: windows.count > 0 ? 'CONNECTED_REQUIRES_CURRENT_PROJECT_REVIEW' : 'NO_EDA_WINDOW' };
} catch (error) { bridge = { state: 'UNAVAILABLE', error: error.message }; }
const artifacts = fs.readdirSync(stage).map((name) => ({ name, sha256: hash(path.join(stage, name)), bytes: fs.statSync(path.join(stage, name)).size }));
const report = { verifiedAt: new Date().toISOString(), clientWorkDate: '2026-10-21', manufacturingRelease: 'BLOCKED', goalComplete: false,
  verificationScope: 'ADC footprint/native sublayout only. Full ring-board objective remains incomplete. No live EDA write, ERC, DRC, Gerber or bench evidence.',
  frozenPowerChoice: 'User explicitly selected Type-C + protected 1S LiPo; not CR2450.',
  checks, originalHistoricalEpruPreserved: originalPreserved,
  adcStage: { ...geometry, geometry: undefined }, bridge, artifacts,
  nextRequiredActions: ['Open user EasyEDA editor and connect existing API gateway', 'Read/backup current project before integrating or replacing anything',
    'Complete MCU, power, IMU, temperature, connectors, input ESD, MOSFET, test points, ground/power planes and RF',
    'Reconcile schematic/PCB and prove full connectivity, live ERC/DRC, assembly and manufacturing exports'] };
fs.mkdirSync(review, { recursive: true });
fs.writeFileSync(path.join(review, '20261021_rework_verification.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ sourceCheckGroups: checks.length, allSourceChecksPassed: checks.every((c) => c.passed), originalHistoricalEpruPreserved: originalPreserved,
  manufacturingRelease: report.manufacturingRelease, goalComplete: false, bridge: bridge.state, nativeImportVerified: geometry.nativeImportVerified,
  report: 'hardware/review/20261021_rework_verification.json' }, null, 2));
