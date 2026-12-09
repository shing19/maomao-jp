// 猫猫陪你学日语 · 本机学习站。仅监听 127.0.0.1；视频与学习数据不出本机。
// 只提供 deploy/site-files.json 里的文件（与公网同一份白名单），本机能打开的文件线上也一定有。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRange, UNSATISFIABLE } from './deploy/range.mjs';
import { nonEmpty, portFrom, log, reqFields, rangeKind, cspFor } from './deploy/runtime.mjs';
const root = path.dirname(fileURLToPath(import.meta.url));
const PORT = portFrom(process.env.PORT, 4517);
// MAOMAO_SOCKET：改听 Unix socket（远端开发机禁止 TCP 回环，只能这样预览；Mac 上用 ssh -L 端口:socket 路径 访问）
const SOCKET = process.env.MAOMAO_SOCKET === undefined ? null : nonEmpty(process.env.MAOMAO_SOCKET, 'MAOMAO_SOCKET');
if (SOCKET) fs.rmSync(SOCKET, { force: true }); // 上次异常退出残留的 socket 文件会让 listen 报 EADDRINUSE
const VIDEO = process.env.VIDEO === undefined ? path.join(root, 'video', '01.mp4') : nonEmpty(process.env.VIDEO, 'VIDEO');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
const siteFiles = JSON.parse(fs.readFileSync(path.join(root, 'deploy', 'site-files.json'), 'utf8'));
const routes = new Map(siteFiles.map((name) => ['/' + name, path.join(root, name.startsWith('data/') ? '' : 'public', name)]));
routes.set('/', routes.get('/index.html')); routes.set('/ep01', routes.get('/index.html'));
// 配了 MAOMAO_DATA_DIR 才挂载 API 与分集付费视频（node:sqlite 动态加载：不配时和以前完全一样，CI 冒烟不受影响）
const api = process.env.MAOMAO_DATA_DIR === undefined ? null : (await import('./server/index.mjs')).apiFromEnv();
api?.startSweeper();
const known = (p) => p === '/video/01.mp4' || routes.has(p) || (api?.known(p) ?? false);
const send = (res, code, body, type = 'text/plain; charset=utf-8') => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); };
function serveVideo(req, res) {
  let size;
  try { size = fs.statSync(VIDEO).size; } catch (e) { log('video_missing', { video: path.basename(VIDEO), code: e.code }); return send(res, 503, 'video missing: set VIDEO'); } // 原先直接抛出，整个进程崩溃
  const head = { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const r = req.method !== 'GET' || req.headers.range === undefined ? null : parseRange(req.headers.range, size); // RFC 9110：Range 只对 GET 有定义
  if (req.method === 'GET' && req.headers.range !== undefined) res.rangeKind = rangeKind(r);
  if (r === UNSATISFIABLE) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return res.end(); }
  if (!r) { res.writeHead(200, { ...head, 'content-length': size }); return req.method === 'HEAD' ? res.end() : stream(req, res); }
  res.writeHead(206, { ...head, 'content-range': `bytes ${r.start}-${r.end}/${size}`, 'content-length': r.end - r.start + 1 });
  stream(req, res, r);
}
// stat 之后文件可能被移走或无权限：读流出错只断这一条连接并记一行，不让进程退出
const stream = (req, res, r) => fs.createReadStream(VIDEO, r || {}).on('error', (e) => { log('stream_error', { ...reqFields(req, known, res.rangeKind), code: e.code }); res.destroy(); }).pipe(res);
http.createServer((req, res) => {
  // 安全响应头（和公网包 deploy/server.mjs 一致；二维码由 public/qrcode.js 在页面里自己画，不加载任何外部图片）
  res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  res.on('finish', () => { if (res.statusCode >= 400 && res.statusCode !== 404) log('http', { ...reqFields(req, known, res.rangeKind), status: res.statusCode }); });
  let p;
  try { p = new URL(req.url, 'http://x').pathname; } catch { return send(res, 400, 'bad request'); } // 如 `GET http://[`，否则整个进程崩溃
  res.setHeader('content-security-policy', cspFor(p));   // 与公网同一套策略：本机能跑的，线上不会被 CSP 拦
  res.setHeader('x-content-type-options', 'nosniff'); res.setHeader('referrer-policy', 'same-origin');
  if (api?.handle(req, res)) return;
  if (p === '/video/01.mp4') return serveVideo(req, res);
  const f = routes.get(p);
  let body;
  try { body = f && fs.readFileSync(f); } catch {}
  if (!body) return send(res, 404, 'not found');
  if (api && path.basename(f) === 'index.html') body = Buffer.from(String(body).replace('<meta name="jpl-paywall" content="off">', '<meta name="jpl-paywall" content="on">'));   // 告诉页面有后端可用，付费墙才出现
  send(res, 200, body, types[path.extname(f)] || 'application/octet-stream');
}).listen(...(SOCKET ? [SOCKET] : [PORT, '127.0.0.1']), () => {
  console.log(SOCKET ? `unix:${SOCKET}` : `http://127.0.0.1:${PORT}/`);
  let video = null; try { video = fs.statSync(VIDEO).size; } catch {}
  log('start', { server: 'local', listen: SOCKET ? 'unix' : PORT, files: siteFiles.length, missing: siteFiles.filter((n) => !fs.existsSync(routes.get('/' + n))), video: path.basename(VIDEO), video_bytes: video });
});
