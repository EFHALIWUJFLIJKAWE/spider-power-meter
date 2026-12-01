import {mkdir,readFile,writeFile,copyFile} from 'node:fs/promises';
const destination=new URL('../diagnostics/',import.meta.url);
await mkdir(destination,{recursive:true});
for(const name of ['styles.css','app.js','ble-read-loop.js']) await copyFile(new URL(`../../frontend/${name}`,import.meta.url),new URL(name,destination));
// 仅修改随桌面包复制的 HTML，原项目诊断文件完全保留；图标库随包携带，断网也可打开。
const html=await readFile(new URL('../../frontend/index.html',import.meta.url),'utf8');
const remote='https://unpkg.com/lucide@0.468.0/dist/umd/lucide.min.js';
if(!html.includes(remote))throw new Error('Diagnostic icon reference changed; review before packaging');
await writeFile(new URL('index.html',destination),html.replace(remote,'./lucide.min.js').replace('</body>','<script src="./desktop-picker.js"></script></body>'));
await copyFile(new URL('../desktop/picker-ui.js',import.meta.url),new URL('desktop-picker.js',destination));
await copyFile(new URL('../node_modules/lucide/dist/umd/lucide.min.js',import.meta.url),new URL('lucide.min.js',destination));
console.log('Bundled offline diagnostics without modifying frontend/');
