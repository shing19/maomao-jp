// 猫猫陪你学日语 · 本机学习站。仅监听 127.0.0.1；视频与学习数据不出本机。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const root = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 4517);
const VIDEO = process.env.VIDEO || path.join(root, 'video', '01.mp4');
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml' };
const send = (res, code, body, type = 'text/plain; charset=utf-8') => { res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' }); res.end(body); };
function serveVideo(req, res) {
  const size = fs.statSync(VIDEO).size; const range = req.headers.range;
  const head = { 'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'cache-control': 'no-store' };
  if (!range) { res.writeHead(200, { ...head, 'content-length': size }); return req.method === 'HEAD' ? res.end() : fs.createReadStream(VIDEO).pipe(res); }
  const m = /bytes=(\d*)-(\d*)/.exec(range); let s = m[1] ? +m[1] : size - +m[2]; let e = m[1] && m[2] ? +m[2] : size - 1;
  if (!(s >= 0 && s < size && e >= s)) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return res.end(); }
  e = Math.min(e, size - 1);
  res.writeHead(206, { ...head, 'content-range': `bytes ${s}-${e}/${size}`, 'content-length': e - s + 1 });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(VIDEO, { start: s, end: e }).on('error', () => res.destroy()).pipe(res);
}
http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x'); let p = decodeURIComponent(u.pathname);
  if (p === '/video/01.mp4') return serveVideo(req, res);
  if (p === '/data/subs.json' || p === '/data/cards.json' || p === '/data/zh-top.json') return send(res, 200, fs.readFileSync(path.join(root, p)), types['.json']);
  if (p === '/' || p === '/ep01') p = '/index.html';
  const f = path.join(root, 'public', p);
  if (!f.startsWith(path.join(root, 'public')) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) return send(res, 404, 'not found');
  send(res, 200, fs.readFileSync(f), types[path.extname(f)] || 'application/octet-stream');
}).listen(PORT, '127.0.0.1', () => console.log(`http://127.0.0.1:${PORT}/`));
