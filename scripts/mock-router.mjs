// 开发与测试工具：一个假的「用户自己的 Router」（OpenAI 兼容 /v1/chat/completions，带 CORS），
// 背后是和站内 mock 通道同一个本地 mock 模型。用来验证「自定义 Router」：浏览器直连它、Key 只发给它、不经猫猫后端、不扣点。
//   PORT=15500 node scripts/mock-router.mjs                       监听 127.0.0.1:15500
//   MOCK_ROUTER_SOCKET=/run/user/…/x.sock node scripts/mock-router.mjs   监听 Unix socket（远端开发机禁止 TCP 回环，用 ssh -L 转出来）
//   MOCK_ROUTER_KEY=sk-test    设了就校验 Authorization，不对返回 401
// GET /__seen 返回收到过的请求摘要（只有 Key 的后 4 位，用来在验收里证明 Key 到了这里）。
import http from 'node:http';
import fs from 'node:fs';
import { createMockUpstream } from '../server/ai/mock-upstream.mjs';

export function createMockRouter({ key = process.env.MOCK_ROUTER_KEY ?? '' } = {}) {
  const mock = createMockUpstream({ delayMs: 25 });
  const seen = [];
  const cors = (req) => ({ 'access-control-allow-origin': req.headers.origin ?? '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-max-age': '600', vary: 'Origin' });
  const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (req.method === 'OPTIONS') { res.writeHead(204, cors(req)); return res.end(); }
    if (p === '/__seen') { res.writeHead(200, { 'content-type': 'application/json', ...cors(req) }); return res.end(JSON.stringify(seen)); }
    if (p === '/v1/models') { res.writeHead(200, { 'content-type': 'application/json', ...cors(req) }); return res.end('{"data":[{"id":"mock-router-model"}]}'); }
    if (p !== '/v1/chat/completions' || req.method !== 'POST') { res.writeHead(404, cors(req)); return res.end(); }
    const auth = req.headers.authorization ?? '';
    let body = ''; req.on('data', (c) => { body += c; });
    req.on('end', async () => {
      const parsed = JSON.parse(body || '{}');
      seen.push({ at: new Date().toISOString(), key_last4: auth.slice(-4), origin: req.headers.origin ?? null, model: parsed.model, stream: !!parsed.stream, messages: parsed.messages?.length ?? 0 });
      if (!auth.startsWith('Bearer ') || (key && auth !== 'Bearer ' + key)) { res.writeHead(401, { 'content-type': 'application/json', ...cors(req) }); return res.end('{"error":"bad key"}'); }
      if (!parsed.stream) { res.writeHead(200, { 'content-type': 'application/json', ...cors(req) }); return res.end('{"choices":[{"message":{"role":"assistant","content":"pong"}}]}'); }
      const ac = new AbortController(); res.on('close', () => ac.abort());
      const up = await mock.fetch('http://router/v1/chat/completions', { method: 'POST', body, signal: ac.signal, headers: {} });
      res.writeHead(up.status, { 'content-type': up.headers.get('content-type') ?? 'text/event-stream', 'cache-control': 'no-store', ...cors(req) });
      const reader = up.body.getReader();
      try { for (;;) { const { done, value } = await reader.read(); if (done) break; res.write(value); } } catch { /* 客户端断开 */ }
      res.end();
    });
  });
  return { server, seen };
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  const { server } = createMockRouter();
  const sock = process.env.MOCK_ROUTER_SOCKET;
  if (sock) { fs.rmSync(sock, { force: true }); server.listen(sock, () => console.log(`mock router on unix:${sock}`)); }
  else { const port = Number(process.env.PORT ?? 15500); server.listen(port, '127.0.0.1', () => console.log(`mock router on http://127.0.0.1:${port}/v1`)); }
}
