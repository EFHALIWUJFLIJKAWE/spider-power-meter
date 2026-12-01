import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';
const root = fileURLToPath(new URL('../', import.meta.url));
const output = fileURLToPath(new URL('../../outputs/power-compare-20261102/', import.meta.url));
mkdirSync(output, { recursive: true });
const report = { timestamp: new Date().toISOString(), project: root, realDualBluetoothVerified: false, hardwareAccuracyVerified: false };
for (const [name, command] of [['tests', 'npm.cmd test'], ['build', 'npm.cmd run build'], ['audit', 'npm.cmd audit --omit=dev --registry=https://registry.npmjs.org'], ['toolchainAudit', 'npm.cmd audit --registry=https://registry.npmjs.org']]) {
  // 固定命令列表，不接收用户拼接参数；分别捕获 stdout/stderr，警告不代替真实退出码。
  const result = spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', command], { cwd: root, encoding: 'utf8', windowsHide: true });
  report[name] = { exitCode: result.status, stdout: result.stdout || '', stderr: result.stderr || '', error: result.error?.message || null };
  process.stdout.write(result.stdout || ''); process.stderr.write(result.stderr || '');
}
writeFileSync(`${output}/verification.json`, JSON.stringify(report, null, 2));
console.log(`Report: ${output}verification.json`);
process.exitCode = ['tests', 'build', 'audit'].every(name => report[name].exitCode === 0) ? 0 : 1;
if(report.toolchainAudit.exitCode!==0)console.warn('Build-tool dependency advisories remain; see toolchainAudit. These tools are not included in the desktop runtime.');
