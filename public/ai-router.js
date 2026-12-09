// 自定义 Router：用户填 Base URL、Model、API Key，浏览器直接请求用户填的地址（OpenAI 兼容 /chat/completions，SSE 流式）。
// 不经猫猫的后端、不扣点、不会因失败回退到站内点数（docs/state-charts/ai-credits.md 不变量 4）。
// Key 只存在本浏览器：默认 localStorage，勾选「仅本次会话」改存 sessionStorage；不写 Cookie、不写日志、不进任何发往猫猫域名的请求，
// 界面只显示后 4 位。本文件里没有 console 调用，错误信息也不带 Key 和对方的响应正文。
(function (g) {
  'use strict';
  const KEY = 'jpl.router';
  const str = (v) => (typeof v === 'string' ? v : '');
  const area = (session) => { try { return session ? g.sessionStorage : g.localStorage; } catch { return null; } };

  function load() {
    for (const session of [false, true]) {
      try {
        const raw = area(session)?.getItem(KEY);
        if (!raw) continue;
        const o = JSON.parse(raw);
        if (o && typeof o === 'object') return { baseUrl: str(o.baseUrl), model: str(o.model), apiKey: str(o.apiKey), session };
      } catch { /* 存储不可用或内容损坏：当作没配置 */ }
    }
    return { baseUrl: '', model: '', apiKey: '', session: false };
  }
  function clear() { for (const session of [false, true]) { try { area(session)?.removeItem(KEY); } catch {} } }
  function save(cfg) {
    clear();
    const a = area(!!cfg.session);
    if (!a) throw new Error('浏览器不允许保存（可能是隐私模式或禁用了本地存储）');
    a.setItem(KEY, JSON.stringify({ baseUrl: cfg.baseUrl, model: cfg.model, apiKey: cfg.apiKey }));
  }
  const configured = (c) => !!(c && c.baseUrl && c.model && c.apiKey);
  const mask = (k) => (k ? '••••' + k.slice(-4) : '');

  // 保存前的只读校验：必须 https（本机回环的 http 例外）、不带用户名密码、不是猫猫自己的域名。
  function validateBaseUrl(raw, ownHost = '') {
    let u; try { u = new URL(String(raw).trim()); } catch { return { ok: false, error: '地址格式不对，应类似 https://api.deepseek.com/v1' }; }
    const loop = ['localhost', '127.0.0.1'].includes(u.hostname);   // 和 CSP 的 connect-src 一致：不含 [::1]
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loop)) return { ok: false, error: '必须是 https:// 地址（本机的 http://localhost 除外）' };
    if (u.username || u.password) return { ok: false, error: '地址里不能带用户名和密码，Key 请填在下面的 API Key 里' };
    if (u.search || u.hash) return { ok: false, error: '地址里不要带 ? 或 # 参数' };
    if (ownHost && u.host === ownHost) return { ok: false, error: '这是猫猫自己的地址，请填你自己的服务商地址' };
    return { ok: true, baseUrl: (u.origin + u.pathname).replace(/\/+$/, '') };
  }
  // 两个地址的来源（协议 + 主机 + 端口）是否相同；任何一个解析不了都算不同
  function sameOrigin(a, b) { try { return new URL(a).origin === new URL(b).origin; } catch { return false; } }
  const chatUrl = (base) => base.replace(/\/+$/, '') + '/chat/completions';

  // 把 SSE 响应切成事件：{ event, data }；兼容 \r\n；data 多行用 \n 连接。
  async function readSse(res, onEvent) {
    const reader = res.body.getReader(), dec = new TextDecoder();
    let buf = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let m;
        while ((m = /\r?\n\r?\n/.exec(buf))) {
          const block = buf.slice(0, m.index); buf = buf.slice(m.index + m[0].length);
          let event = 'message'; const data = [];
          for (const line of block.split(/\r?\n/)) {
            if (line.startsWith('event:')) event = line.slice(6).trim();
            else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
          }
          if (data.length) onEvent({ event, data: data.join('\n') });
        }
      }
    } finally { reader.cancel().catch(() => {}); }   // onEvent 抛错（坏 JSON）或被取消时释放流
  }

  // 面向用户的错误：只给原因，不带 Key、不带对方响应正文。
  class RouterError extends Error {
    constructor(kind, status = null) { super(RouterError.text(kind, status)); this.name = 'RouterError'; this.kind = kind; this.status = status; }
    static text(kind, status) {
      if (kind === 'network') return '连不上这个地址，或被浏览器拦截。常见原因：地址写错、对方没有开放跨域（CORS）、证书无效、本机服务没启动。';
      if (kind === 'http') {
        if (status === 401 || status === 403) return `对方拒绝了请求（${status}）：Key 无效或没有这个模型的权限。`;
        if (status === 404) return '对方返回 404：Base URL 或模型名可能不对。';
        if (status === 429) return '对方限流了（429），稍后再试，或检查额度。';
        if (status >= 500) return `对方服务出错了（${status}）。`;
        return `对方返回了错误（${status}）。`;
      }
      if (kind === 'protocol') return '对方返回的内容不是 OpenAI 兼容的流式格式。';
      return '出错了。';
    }
  }

  // 流式请求用户的 Router。onDelta(text)；返回 { usage, finish }。取消时抛 name === 'AbortError'。
  async function stream({ cfg, messages, signal, fetchImpl = g.fetch.bind(g), onDelta = () => {} }) {
    let res;
    try {
      res = await fetchImpl(chatUrl(cfg.baseUrl), {
        method: 'POST', signal, credentials: 'omit', referrerPolicy: 'no-referrer',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + cfg.apiKey },
        body: JSON.stringify({ model: cfg.model, messages, stream: true, stream_options: { include_usage: true } }),
      });
    } catch (e) { if (e?.name === 'AbortError' || signal?.aborted) throw e; throw new RouterError('network'); }
    if (!res.ok) { try { await res.body?.cancel(); } catch {} throw new RouterError('http', res.status); }
    let usage = null, finish = null, seenDone = false;
    try {
      await readSse(res, ({ data }) => {
        if (data.trim() === '[DONE]') { seenDone = true; return; }
        let j; try { j = JSON.parse(data); } catch { throw new RouterError('protocol'); }
        const ch = j.choices?.[0];
        if (typeof ch?.delta?.content === 'string' && ch.delta.content) onDelta(ch.delta.content);
        if (ch?.finish_reason) finish = ch.finish_reason;
        if (j.usage) usage = j.usage;
      });
    } catch (e) { if (e?.name === 'AbortError' || signal?.aborted) throw e; if (e instanceof RouterError) throw e; throw new RouterError('network'); }
    if (!seenDone && !finish) throw new RouterError('protocol');
    return { usage, finish };
  }

  // 「测试连接」：发一条最小的非流式请求（max_tokens 1）。返回 { ok, message }。
  async function test(cfg, { fetchImpl = g.fetch.bind(g), signal } = {}) {
    try {
      const res = await fetchImpl(chatUrl(cfg.baseUrl), {
        method: 'POST', signal, credentials: 'omit', referrerPolicy: 'no-referrer',
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + cfg.apiKey },
        body: JSON.stringify({ model: cfg.model, messages: [{ role: 'user', content: 'ping' }], max_tokens: 1 }),
      });
      if (!res.ok) { try { await res.body?.cancel(); } catch {} return { ok: false, message: RouterError.text('http', res.status) }; }
      let j = null; try { j = await res.json(); } catch { /* 不是 JSON */ }
      return Array.isArray(j?.choices) ? { ok: true, message: '连接成功。' } : { ok: false, message: '对方返回了内容，但不是 OpenAI 兼容的聊天格式（可能填成了网页地址或登录页）。' };
    } catch (e) { return { ok: false, message: e?.name === 'AbortError' ? '已取消。' : RouterError.text('network') }; }
  }

  g.JplRouter = { KEY, load, save, clear, configured, mask, sameOrigin, validateBaseUrl, chatUrl, readSse, stream, test, RouterError };
})(typeof window !== 'undefined' ? window : globalThis);
