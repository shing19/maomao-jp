// 猫猫陪你学日语 · 本机学习站。仅监听 127.0.0.1；视频与学习数据不出本机。
// 只提供 deploy/site-files.json 里的文件（与公网同一份白名单），本机能打开的文件线上也一定有。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseRange, UNSATISFIABLE } from './deploy/range.mjs';
const root = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4517);
const VIDEO = process.env.VIDEO || path.join(root, 'video', '01.mp4');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
const siteFiles = JSON.parse(fs.readFileSync(path.join(root, 'deploy', 'site-files.json'), 'utf8'));
const routes = new Map(siteFiles.map((name) => ['/' + name, path.join(root, name.startsWith('data/') ? '' : 'public', name)]));
routes.set('/', routes.get('/index.html')); routes.set('/ep01', routes.get('/index.html'));
const send = (res, code, body, type = 'text/plain; charset=utf-8') => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); };
function serveVideo(req, res) {
  const size = fs.statSync(VIDEO).size;
  const head = { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  const r = req.method !== 'GET' || req.headers.range === undefined ? null : parseRange(req.headers.range, size); // RFC 9110：Range 只对 GET 有定义
  if (r === UNSATISFIABLE) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return res.end(); }
  if (!r) { res.writeHead(200, { ...head, 'content-length': size }); return req.method === 'HEAD' ? res.end() : fs.createReadStream(VIDEO).pipe(res); }
  res.writeHead(206, { ...head, 'content-range': `bytes ${r.start}-${r.end}/${size}`, 'content-length': r.end - r.start + 1 });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(VIDEO, r).on('error', () => res.destroy()).pipe(res);
}
http.createServer((req, res) => {
  let p;
  try { p = new URL(req.url, 'http://x').pathname; } catch { return send(res, 400, 'bad request'); } // 如 `GET http://[`，否则整个进程崩溃
  if (p === '/video/01.mp4') return serveVideo(req, res);
  const f = routes.get(p);
  let body;
  try { body = f && fs.readFileSync(f); } catch {}
  if (!body) return send(res, 404, 'not found');
  send(res, 200, body, types[path.extname(f)] || 'application/octet-stream');
}).listen(PORT, '127.0.0.1', () => console.log(`http://127.0.0.1:${PORT}/`));
