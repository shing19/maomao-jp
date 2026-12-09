// 薄适配层：对 OpenAI 兼容的 /chat/completions 发流式请求，解析 SSE，抽出文本增量和 usage（含各家的缓存命中字段）。
// 三个函数就是全部：构造请求、解析流、归一化 usage（docs/ai-chat-design.md §2.3）。fetch 可注入，测试与 mock 通道都走这条真实代码路径。
// 错误里不带上游响应正文、不带请求头：Key 只出现在 Authorization 头里，不进任何异常、日志或事件。

export class UpstreamError extends Error {
  constructor(kind, status = null, message = '') { super(message || kind); this.name = 'UpstreamError'; this.kind = kind; this.status = status; }
}

const nn = (v) => (Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

// 各家 usage 字段不同：DeepSeek 用 prompt_cache_hit_tokens；千问/Kimi 用 prompt_tokens_details.cached_tokens；写入有 cache_write_tokens 或 cache_creation_input_tokens。
// 返回 null = 上游没给可用的 usage（调用方改按估算结算）。
export function normalizeUsage(u, style = 'openai', headerWrite = 0) {
  if (!u || !Number.isFinite(u.prompt_tokens) || !Number.isFinite(u.completion_tokens)) return null;
  const input = nn(u.prompt_tokens), out = nn(u.completion_tokens);
  const d = u.prompt_tokens_details ?? {};
  let hit = style === 'deepseek' ? nn(u.prompt_cache_hit_tokens) : nn(d.cached_tokens);
  // 缓存写入：明细里的 cache_write_tokens / cache_creation_input_tokens，或顶层同名字段，或 Kimi 的响应头（5m + 1h 之和）；取其中最大的一个来源，不叠加
  let write = style === 'deepseek' ? 0 : Math.max(nn(d.cache_write_tokens ?? d.cache_creation_input_tokens), nn(u.cache_write_tokens), nn(u.cache_creation_input_tokens), nn(headerWrite));
  hit = Math.min(hit, input); write = Math.min(write, input - hit);
  return { input, hit, write, miss: input - hit - write, out, reasoning: nn(u.completion_tokens_details?.reasoning_tokens) };
}

// Kimi：Msh-Usage-Cache-Write-Tokens-5m / -1h 响应头（流式时 usage 里可能没有写入字段）。
export const writeTokensFromHeaders = (headers) => {
  const g = (k) => nn(Number(headers?.get?.(k)));
  return g('msh-usage-cache-write-tokens-5m') + g('msh-usage-cache-write-tokens-1h');
};

// 逐块解析 SSE 文本：返回 { events: [string 数据], rest }，事件之间以空行分隔（兼容 \r\n）。
export function splitSse(buffer) {
  const events = []; let rest = buffer, m;
  while ((m = /\r?\n\r?\n/.exec(rest))) {
    const block = rest.slice(0, m.index); rest = rest.slice(m.index + m[0].length);
    const data = block.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
    if (data !== '') events.push(data);
  }
  return { events, rest };
}

export async function* streamChat({ fetchImpl = globalThis.fetch, baseUrl, apiKey, body, signal, usageStyle = 'openai' }) {
  let res;
  try {
    res = await fetchImpl(baseUrl.replace(/\/+$/, '') + '/chat/completions', {
      method: 'POST', signal,
      headers: { 'content-type': 'application/json', accept: 'text/event-stream', authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
    });
  } catch { throw new UpstreamError(signal?.aborted ? 'aborted' : 'network', null, signal?.aborted ? 'aborted' : 'network error'); }
  if (!res.ok) { try { await res.body?.cancel(); } catch {} throw new UpstreamError(res.status === 429 ? 'rate_limited' : 'http', res.status, `upstream ${res.status}`); }
  const reader = res.body.getReader(), dec = new TextDecoder();
  const headerWrite = writeTokensFromHeaders(res.headers);
  let buf = '', finished = false;
  try {
    for (;;) {
      let chunk;
      try { chunk = await reader.read(); } catch { throw new UpstreamError(signal?.aborted ? 'aborted' : 'network', null, signal?.aborted ? 'aborted' : 'stream broken'); }
      if (chunk.done) break;
      buf += dec.decode(chunk.value, { stream: true });
      const { events, rest } = splitSse(buf); buf = rest;
      for (const data of events) {
        if (data.trim() === '[DONE]') { finished = true; return; }
        let j; try { j = JSON.parse(data); } catch { throw new UpstreamError('protocol', null, 'bad stream chunk'); }
        if (j.error) throw new UpstreamError('http', nn(j.error.code) || 500, 'upstream stream error');
        const ch = j.choices?.[0];
        const text = ch?.delta?.content;
        if (typeof text === 'string' && text !== '') yield { type: 'delta', text };
        const rc = ch?.delta?.reasoning_content;
        if (typeof rc === 'string' && rc !== '') yield { type: 'reasoning', chars: rc.length };   // 思考内容不转发，只报长度，让调用方能限制「只思考不出字」的空耗
        if (ch?.finish_reason) { finished = true; yield { type: 'finish', reason: ch.finish_reason }; }
        if (j.usage) yield { type: 'usage', usage: normalizeUsage(j.usage, usageStyle, headerWrite) };
      }
    }
    if (!finished) throw new UpstreamError('protocol', null, 'stream ended early');
  } finally { reader.cancel().catch(() => {}); }   // 流已出错时 cancel() 返回被拒绝的 promise，不接住会变成未处理的拒绝
}
