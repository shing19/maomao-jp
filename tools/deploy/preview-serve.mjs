// 视觉预览站的静态服务器：只读 <根目录> 下的文件，监听 127.0.0.1:<端口>，不连任何外部服务。
// 用法：node preview-serve.mjs <根目录> <端口>
// 每个响应都带 X-Robots-Tag: noindex, nofollow；/robots.txt 全站禁止抓取。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2] || 'public');
const port = Number(process.argv[3] || 24190);
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8',
  '.mp4': 'video/mp4', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};
const BASE = {
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-cache',
};

function send(res, code, headers, body) {
  res.writeHead(code, { ...BASE, ...headers });
  res.end(body);
}

const server = http.createServer((req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { Allow: 'GET, HEAD' }, 'Method Not Allowed');
  let pathname;
  try { pathname = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { return send(res, 400, {}, 'Bad Request'); }
  if (pathname.includes('\0')) return send(res, 400, {}, 'Bad Request');
  if (pathname === '/robots.txt') return send(res, 200, { 'Content-Type': TYPES['.txt'] }, req.method === 'HEAD' ? '' : 'User-agent: *\nDisallow: /\n');
  let file = path.join(root, pathname);
  if (file !== root && !file.startsWith(root + path.sep)) return send(res, 403, {}, 'Forbidden');
  let st;
  try { st = fs.statSync(file); } catch { return send(res, 404, { 'Content-Type': TYPES['.txt'] }, 'Not Found'); }
  if (st.isDirectory()) {
    if (!pathname.endsWith('/')) return send(res, 301, { Location: pathname + '/' }, '');
    file = path.join(file, 'index.html');
    try { st = fs.statSync(file); } catch { return send(res, 404, { 'Content-Type': TYPES['.txt'] }, 'Not Found'); }
  }
  const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
  // 单段 Range（视频跳转需要）；其他写法一律忽略并返回整文件
  const m = /^bytes=(\d*)-(\d*)$/i.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    let start = m[1] ? Number(m[1]) : st.size - Number(m[2]);
    let end = m[1] && m[2] ? Number(m[2]) : st.size - 1;
    if (!m[1] && Number(m[2]) > st.size) start = 0;
    if (start >= st.size || start > end) return send(res, 416, { 'Content-Range': `bytes */${st.size}` }, '');
    end = Math.min(end, st.size - 1);
    res.writeHead(206, { ...BASE, 'Content-Type': type, 'Accept-Ranges': 'bytes', 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...BASE, 'Content-Type': type, 'Content-Length': st.size, 'Accept-Ranges': 'bytes' });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
});
server.listen(port, '127.0.0.1', () => console.log(`preview-serve: ${root} on 127.0.0.1:${port}`));
