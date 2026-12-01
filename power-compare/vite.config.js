import { defineConfig } from 'vite';
import { createReadStream } from 'node:fs';
import { fileURLToPath } from 'node:url';

// 只映射已有诊断台的四个静态文件，不开放项目目录，更不读取/修改固件与标定文件。
const mime = { 'index.html': 'text/html', 'app.js': 'text/javascript',
  'ble-read-loop.js': 'text/javascript', 'styles.css': 'text/css' };
function diagnosticRoute(server) {
  server.middlewares.use((request, response, next) => {
    const path = request.url.split('?')[0];
    if (!path.startsWith('/device/')) return next();
    const name = path.slice('/device/'.length) || 'index.html';
    if (!Object.hasOwn(mime, name)) { response.statusCode = 404; response.end(); return; }
    const file = fileURLToPath(new URL(`../frontend/${name}`, import.meta.url));
    response.setHeader('Content-Type', `${mime[name]}; charset=utf-8`);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    const stream = createReadStream(file);
    stream.on('error', () => { response.statusCode = 404; response.end(); });
    stream.pipe(response);
  });
}
export default defineConfig({ plugins: [{ name: 'spider-existing-diagnostics', configureServer: diagnosticRoute, configurePreviewServer: diagnosticRoute }] });
