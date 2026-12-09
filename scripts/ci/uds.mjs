// 测试用：全程走 Unix socket、不碰 TCP 端口——既不会和别的进程抢端口，也能在禁止回环连接的开发机上跑（docs/remote-dev.md）。
// base 形如 `<socket 路径>#`，shim 和 fetch 一样用 `base + 路径` 拼地址，只实现用到的那部分。
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const sockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mm-sock-'));
let sockN = 0;
export const newSock = () => path.join(sockDir, `p${process.pid}-${sockN++}.sock`);

export const fetch = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const i = url.indexOf('#');
  // 写接口只收 application/json（CSRF 防护）：测试里带 body 的 POST 默认就是 JSON，要发表单的自己带 content-type
  if (method === 'POST' && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers = { ...headers, 'content-type': 'application/json' };
  const req = http.request({ socketPath: url.slice(0, i), path: url.slice(i + 1), method, headers }, (res) => {
    const chunks = []; res.on('data', (c) => chunks.push(c));
    res.on('end', () => {
      const buf = Buffer.concat(chunks);
      resolve({
        status: res.statusCode,
        headers: { get: (k) => { const v = res.headers[k.toLowerCase()]; return v === undefined ? null : Array.isArray(v) ? v.join(', ') : v; }, getSetCookie: () => res.headers['set-cookie'] ?? [] },
        arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length),
        text: async () => buf.toString(), json: async () => JSON.parse(buf.toString()),
      });
    });
  });
  req.on('error', reject); req.end(body);
});

export function listen(handler) {
  return new Promise((ok) => { const srv = http.createServer(handler), sock = newSock(); srv.listen(sock, () => ok({ srv, base: sock + '#' })); });
}
