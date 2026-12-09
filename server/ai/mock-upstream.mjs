// 本地 mock 模型：一个和真实上游同协议的 fetch 实现（OpenAI 兼容 /chat/completions，SSE 流式），
// 没有真实 Key 时所有通道都走它，测试与预览也走它——适配层（streamChat）因此在每次测试里都是真实代码路径。
// 能模拟：流式、慢速（便于点「停止」）、HTTP 失败、流中途断开、没有 usage、缓存命中字段（两种厂商格式）。
// 场景由最后一条用户消息里的标记触发（线上没有人会输入这些标记；真实通道不经过本文件）：
//   [[mock:slow]] 慢速长回复   [[mock:long]] 很长的回复   [[mock:fail]] 首个 token 前 HTTP 500   [[mock:429]] 限流
//   [[mock:error-mid]] 流到一半断开   [[mock:no-usage]] 不给 usage
//   [[mock:filter]] 只有思考、没有正文，finish=content_filter 且带 usage（内容安全过滤）   [[mock:think]] 只思考不出字（大量 reasoning_content）
import { ctx } from './pricing.mjs';

const enc = new TextEncoder();
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason);
  const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
  const onAbort = () => { clearTimeout(t); reject(signal.reason); };
  signal?.addEventListener('abort', onAbort, { once: true });
});

const render = (messages) => messages.map((m) => `\u0001${m.role}\u0002${m.content}`).join('');
const lastUser = (messages) => [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
const currentSentence = (text) => /【当前句】[^\n]*\n([^\n]*)/.exec(text)?.[1] ?? null;
const questionOf = (text) => /<user_question>\n([\s\S]*?)\n<\/user_question>/.exec(text)?.[1] ?? '';

export function mockAnswer(text, { long = false } = {}) {
  const sentence = currentSentence(text), q = questionOf(text).replace(/\[\[mock:[^\]]*\]\]/g, '').trim();
  const head = sentence ? `这句「${sentence}」里，` : '这里没有对应的字幕句，';
  const body = `${head}你问的是「${q.slice(0, 60)}」。这是演示用 mock 模型的固定讲解：先看句子的结构，再看说话人的语气，最后和字幕里相邻的句子对照。真实回答由所选模型生成，这段文字只用来验证流式、扣点和缓存字段。`;
  return long ? (body + '补充一点：同一个语法点在不同语气下可以换成更随意或更礼貌的说法，这里只做占位。').repeat(5) : body;
}

// opts: { delayMs, cache: true|false, minCacheTokens, onRequest(info) }
export function createMockUpstream({ delayMs = 12, cache = true, minCacheTokens = 256, onRequest = null } = {}) {
  const seen = [];   // 以前见过的完整提示词（渲染成字符串），用来模拟前缀缓存：与任一旧请求的最长公共前缀 = 命中
  const stats = { requests: 0 };

  async function mockFetch(url, init = {}) {
    const signal = init.signal;
    const body = JSON.parse(init.body);
    const user = lastUser(body.messages);
    const tag = (n) => user.includes(`[[mock:${n}]]`);
    stats.requests++;
    onRequest?.({ url: String(url), model: body.model, messages: body.messages, authorization: init.headers?.authorization ?? init.headers?.Authorization ?? null });
    if (tag('429')) return new Response('{"error":"rate"}', { status: 429, headers: { 'content-type': 'application/json' } });
    if (tag('fail')) return new Response('{"error":"boom"}', { status: 500, headers: { 'content-type': 'application/json' } });

    const prompt = render(body.messages);
    let hitChars = 0;
    if (cache) { for (const old of seen) { let i = 0; const n = Math.min(old.length, prompt.length); while (i < n && old[i] === prompt[i]) i++; hitChars = Math.max(hitChars, i); } seen.push(prompt); if (seen.length > 300) seen.shift(); }
    const promptTokens = ctx.estimateTokens(prompt) + 4 * body.messages.length;
    let cached = cache ? Math.floor(ctx.estimateTokens(prompt.slice(0, hitChars)) / 64) * 64 : 0;
    if (cached < minCacheTokens) cached = 0;
    cached = Math.min(cached, promptTokens);

    const text = tag('slow') ? mockAnswer(user, { long: true }).slice(0, 400) : mockAnswer(user, { long: tag('long') });
    const pieces = []; for (let i = 0; i < text.length; i += 3) pieces.push(text.slice(i, i + 3));
    const pace = tag('slow') ? 70 : delayMs;
    const style = body.__usageStyle ?? (String(body.model).startsWith('deepseek') ? 'deepseek' : 'openai');
    const usage = { prompt_tokens: promptTokens, completion_tokens: Math.ceil(text.length * 0.7), total_tokens: 0 };
    usage.total_tokens = usage.prompt_tokens + usage.completion_tokens;
    if (style === 'deepseek') { usage.prompt_cache_hit_tokens = cached; usage.prompt_cache_miss_tokens = promptTokens - cached; }
    else usage.prompt_tokens_details = { cached_tokens: cached };
    const chunk = (delta, finish = null, extra = {}) => `data: ${JSON.stringify({ id: 'mock-1', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`;

    const reasoningChunk = (n) => chunk({ reasoning_content: '思'.repeat(n) });
    const stream = new ReadableStream({
      async start(c) {
        const abort = () => { try { c.error(signal.reason ?? new DOMException('aborted', 'AbortError')); } catch {} };
        if (signal?.aborted) return abort();
        signal?.addEventListener('abort', abort, { once: true });
        try {
          c.enqueue(enc.encode(chunk({ role: 'assistant', content: '' })));
          if (tag('filter') || tag('think')) {
            const n = tag('think') ? 40 : 2;
            for (let i = 0; i < n; i++) { await sleep(pace, signal); c.enqueue(enc.encode(reasoningChunk(300))); }
            c.enqueue(enc.encode(chunk({}, tag('filter') ? 'content_filter' : 'length')));
            c.enqueue(enc.encode(`data: ${JSON.stringify({ id: 'mock-1', object: 'chat.completion.chunk', model: body.model, choices: [], usage })}\n\n`));
            c.enqueue(enc.encode('data: [DONE]\n\n')); return c.close();
          }
          for (let i = 0; i < pieces.length; i++) {
            await sleep(pace, signal);
            if (tag('error-mid') && i === Math.floor(pieces.length / 2)) return c.error(new Error('connection reset'));
            c.enqueue(enc.encode(chunk({ content: pieces[i] })));
          }
          await sleep(pace, signal);
          c.enqueue(enc.encode(chunk({}, 'stop')));
          if (!tag('no-usage')) c.enqueue(enc.encode(`data: ${JSON.stringify({ id: 'mock-1', object: 'chat.completion.chunk', model: body.model, choices: [], usage })}\n\n`));
          c.enqueue(enc.encode('data: [DONE]\n\n'));
          c.close();
        } catch { /* 已由 abort 处理 */ }
      },
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }
  return { fetch: mockFetch, stats, seen };
}
