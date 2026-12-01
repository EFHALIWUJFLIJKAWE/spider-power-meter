const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const MIME = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json','.png':'image/png','.ico':'image/x-icon','.svg':'image/svg+xml'};
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

function resolveAsset(base, requestPath) {
  let decoded;
  try { decoded = decodeURIComponent(requestPath.split('?')[0]); } catch { return null; }
  if (decoded.includes('\\') || decoded.includes('\0') || decoded.split('/').includes('..')) return null;
  const diagnostic = decoded.startsWith('/device/');
  const root = path.resolve(base, diagnostic ? 'diagnostics' : 'dist');
  const relative = diagnostic ? decoded.slice(8) || 'index.html' : decoded === '/' ? 'index.html' : decoded.slice(1);
  if (diagnostic && !['index.html','styles.css','app.js','ble-read-loop.js','lucide.min.js','desktop-picker.js'].includes(relative)) return null;
  const file = path.resolve(root, relative);
  if (!file.startsWith(root + path.sep) || !MIME[path.extname(file)]) return null;
  return {file,type:MIME[path.extname(file)]};
}

function startServer(base) {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', CSP);
      res.setHeader('Cache-Control', 'no-store');
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
      // 检查 Host，拒绝把本机服务用作任意域名的 DNS rebinding 入口。
      if (req.headers.host !== `127.0.0.1:${server.address().port}`) { res.writeHead(403); res.end(); return; }
      const asset = resolveAsset(base, req.url || '/');
      if (!asset) { res.writeHead(404); res.end(); return; }
      fs.stat(asset.file, (error, stat) => {
        if (error || !stat.isFile()) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, {'Content-Type':asset.type,'Content-Length':stat.size});
        if (req.method === 'HEAD') { res.end(); return; }
        const stream = fs.createReadStream(asset.file); stream.on('error', () => res.destroy()); stream.pipe(res);
      });
    });
    server.once('error', reject);
    // 系统分配空闲端口，只绑定回环地址；与网页版或其他设备软件不争抢固定端口。
    server.listen(0, '127.0.0.1', () => resolve({server,origin:`http://127.0.0.1:${server.address().port}`}));
  });
}
module.exports = { resolveAsset, startServer, CSP };
