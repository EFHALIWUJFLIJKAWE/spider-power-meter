import {readFile,writeFile,mkdir,stat} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const release=new URL('../release/Spider-Compare-0.2.0-Windows-x64.exe',import.meta.url);
const verification=new URL('../../outputs/power-compare-20261102/verification.json',import.meta.url);
const bytes=await readFile(release),check=JSON.parse(await readFile(verification,'utf8'));
if(check.tests.exitCode!==0 || check.build.exitCode!==0 || check.audit.exitCode!==0)throw new Error('Required software checks did not pass');
const sha256=createHash('sha256').update(bytes).digest('hex');
const manifest={version:'0.2.0',builtAt:(await stat(release)).mtime.toISOString(),bytes:bytes.length,sha256,
  file:'Spider-Compare-0.2.0-Windows-x64.exe',codeSigned:false,
  testsPassed:Number(check.tests.stdout.match(/pass\s+(\d+)/)?.[1]),productionAuditExit:check.audit.exitCode,toolchainAuditExit:check.toolchainAudit.exitCode,
  realDualBluetoothVerified:false,hardwareAccuracyVerified:false,
  nativeSmokeEvidence:'output/playwright/spider-compare-windows.png',
  limitations:['Unsigned engineering build','Build toolchain has moderate minimatch/glob advisories; not included in runtime','No two-real-device or riding accuracy qualification']};
const output=new URL('../../outputs/power-compare-20261102/',import.meta.url);
await mkdir(output,{recursive:true});
await writeFile(new URL('desktop-release.json',output),JSON.stringify(manifest,null,2));
await writeFile(new URL('../release/Spider-Compare-0.2.0-Windows-x64.exe.sha256',import.meta.url),`${sha256}  ${manifest.file}\n`);
console.log(JSON.stringify(manifest,null,2));
