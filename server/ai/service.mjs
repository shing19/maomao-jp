// 一次 AI 对话的完整账务流程（docs/state-charts/ai-credits.md 图 3a）：预扣 → 流式 → 结算 / 退款。
// 与 HTTP 解耦：输入是校验过的请求、一个 emit(事件, 数据) → 是否写成功，以及一个表示「客户端走了」的 AbortSignal。
//   首个正文送达之前失败、被过滤、用户停止 → release 全额退回（余额与发起前逐毫点相同，即使上游已经报了 usage）
//   流正常结束 → 按上游 usage 精算，min(精算, 预扣)；没有 usage → 按已送达字符估算
//   用户停止 / 流中途出错 → 只按已送达的内容结算，不超过预扣额
// 防滥用：同一设备每分钟请求数有上限；「零送达的主动断开」（发了就停，白耗上游输入）短时间连续几次进入冷却；
// 只思考不出字超过上限就中止；高价档（premium）模型只有买过点数的码才能选。
import crypto from 'node:crypto';
import { holdPoints, settleUsage, InsufficientPoints, balanceMilli } from '../store.mjs';
import { log } from '../../deploy/runtime.mjs';
import { ctx, costMicro, milliFromMicro, holdFor, estimatedCharge } from './pricing.mjs';
import { streamChat, UpstreamError } from './upstream.mjs';
import { annotateUsage } from './credits.mjs';

export class BadRequest extends Error { constructor(field) { super(`bad request: ${field}`); this.name = 'BadRequest'; this.field = field; } }

const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const isCue = (v) => v === null || (Number.isInteger(v) && v >= 1 && v <= 100000);
const str = (v, max, field, { min = 1 } = {}) => { if (typeof v !== 'string' || v.trim().length < min || v.length > max) throw new BadRequest(field); return v; };
const ZERO = { miss: 0, hit: 0, write: 0, out: 0 };

export function createChatService({ db, cfg, episodes, upstreamFor, timeoutMs = 120000, now = Date.now }) {
  const inflight = new Set();
  const models = Object.entries(cfg.models).filter(([, m]) => m.enabled);
  const lim = cfg.chat ?? {}, abort = lim.zeroDeliveryAborts ?? { max: 3, windowSeconds: 60, cooldownSeconds: 120 };
  const recent = new Map();   // 设备锁键 → { reqs: [时间戳], zero: [时间戳], coolUntil }

  // 不信客户端：只认字段白名单；history 里的 q/a 是用户自己的对话，限长；其余一律忽略（含任何 key / authorization 字段）。
  function validate(body) {
    if (!body || typeof body !== 'object') throw new BadRequest('body');
    const episode = str(body.episode, 16, 'episode');
    if (!episodes.has(episode)) throw new BadRequest('episode');
    if (!isCue(body.cue ?? null)) throw new BadRequest('cue');
    const t = body.t === undefined ? 0 : body.t;
    if (!Number.isFinite(t) || t < 0 || t > 86400) throw new BadRequest('t');
    const question = str(body.question, ctx.MAX_QUESTION_CHARS, 'question').trim();
    const rawHist = body.history ?? [];
    if (!Array.isArray(rawHist) || rawHist.length > 50) throw new BadRequest('history');
    const history = rawHist.slice(-ctx.HISTORY_TURNS).map((h) => {
      if (!h || typeof h !== 'object' || !isCue(h.cue ?? null)) throw new BadRequest('history');
      return { cue: h.cue ?? null, q: str(h.q, ctx.MAX_QUESTION_CHARS, 'history.q'), a: str(h.a, ctx.MAX_HISTORY_ANSWER_CHARS, 'history.a', { min: 0 }) };
    });
    const model = body.model === undefined || body.model === null ? cfg.defaultModel : body.model;
    if (typeof model !== 'string' || !cfg.models[model]?.enabled) throw new BadRequest('model');
    return { episode, cue: body.cue ?? null, t, question, history, model };
  }

  const errorOf = (e, timedOut) => {
    if (timedOut) return { code: 'timeout', message: '模型响应超时' };
    if (e instanceof UpstreamError) {
      if (e.kind === 'rate_limited') return { code: 'rate_limited', message: '现在人多，稍后再试', status: e.status };
      if (e.kind === 'http') return { code: e.status >= 500 ? 'upstream_5xx' : 'upstream_4xx', message: '模型服务出错了', status: e.status };
      if (e.kind === 'network') return { code: 'upstream_unreachable', message: '连不上模型服务' };
      return { code: 'upstream_protocol', message: '模型返回了无法识别的内容' };
    }
    if (e?.code === 'reasoning_overflow') return { code: 'upstream_protocol', message: '模型迟迟没有给出回答，已退回点数' };
    return { code: 'internal', message: '出错了' };
  };

  const hasPurchased = (codeId) => !!db.prepare("SELECT 1 FROM points_ledger WHERE code_id = ? AND kind = 'purchase' LIMIT 1").get(codeId);
  // 淘汰：超过 5,000 个桶时，删掉「最近一次请求已超过 60 秒、不在冷却中」的。注意 reqs 只在同一设备再次请求时才会被清理，
  // 所以不能用 !reqs.length 判断闲置（只来过一次的设备它永远非空）。
  const evictIdle = () => { const t = now(); for (const [k, v] of recent) if ((!v.reqs.length || t - v.reqs[v.reqs.length - 1] >= 60000) && t >= v.coolUntil) recent.delete(k); };
  const bucket = (key) => { let b = recent.get(key); if (!b) { if (recent.size >= 5000) evictIdle(); b = { reqs: [], zero: [], coolUntil: 0 }; recent.set(key, b); } return b; };   // 先淘汰再插入：新桶此时 reqs 为空，不能被自己的淘汰删掉
  // 发请求前的限流：返回 null = 放行，否则是 { code, retryAfter }
  function throttle(key) {
    const t = now(), b = bucket(key);
    if (t < b.coolUntil) return { code: 'cooldown', retryAfter: Math.ceil((b.coolUntil - t) / 1000) };
    b.reqs = b.reqs.filter((x) => t - x < 60000);
    if (b.reqs.length >= (lim.perMinute ?? 20)) return { code: 'rate_limited', retryAfter: 60 };
    b.reqs.push(t); return null;
  }
  function noteZeroDelivery(key) {
    const t = now(), b = bucket(key);
    b.zero = b.zero.filter((x) => t - x < abort.windowSeconds * 1000); b.zero.push(t);
    if (b.zero.length >= abort.max) { b.coolUntil = t + abort.cooldownSeconds * 1000; b.zero = []; }
  }

  // session: { codeId, deviceId }；input 来自 validate；返回本次结局摘要（测试用，HTTP 层不用）。
  async function run({ session, input, emit, signal, layout = 'designed' }) {
    const modelKey = input.model, model = cfg.models[modelKey];
    const prep = episodes.get(input.episode);
    const { messages, block, systemPrefix } = ctx.buildMessages(prep, { cue: input.cue, t: input.t, question: input.question, history: input.history, layout });
    const inputEst = messages.reduce((n, m) => n + ctx.estimateTokens(m.content) + 4, 0);
    const hold = holdFor(cfg, model, inputEst);
    const lock = session.deviceId ?? `code:${session.codeId}`;
    if (inflight.has(lock)) { emit('error', { code: 'busy', message: '上一条还在回复中', refunded_milli: 0 }); return { outcome: 'busy' }; }
    const th = throttle(lock);
    if (th) { emit('error', { code: th.code, message: th.code === 'cooldown' ? '请求太频繁，请稍后再试' : '提问太快了，请稍后再试', retry_after_s: th.retryAfter, refunded_milli: 0 }); return { outcome: th.code }; }
    if (model.premium && !hasPurchased(session.codeId)) { emit('error', { code: 'premium_required', message: '这个模型需要购买点数后使用', refunded_milli: 0 }); return { outcome: 'premium_required' }; }
    const up = upstreamFor(modelKey);
    if (!up) { emit('error', { code: 'not_configured', message: '这个模型暂时不可用', refunded_milli: 0 }); return { outcome: 'not_configured' }; }

    let usageId;
    try { usageId = holdPoints(db, { codeId: session.codeId, deviceId: session.deviceId ?? null, model: modelKey, holdMilli: hold.milli }); }
    catch (e) {
      if (e instanceof InsufficientPoints) { emit('error', { code: 'insufficient', message: '余额不足', need_milli: hold.milli, balance_milli: balanceMilli(db, session.codeId), refunded_milli: 0 }); return { outcome: 'insufficient', holdMilli: hold.milli }; }
      throw e;
    }

    // 预扣成功之后的一切（锁、元数据、meta 事件、上游流、结算）都在同一个 try/finally 里：任何一步抛错，锁必释放、预扣必退回。
    let settled = null, requestId = null, ttft = null;
    const t0 = Date.now();
    const ac = new AbortController(); let timedOut = false, timer = null;
    const onAbort = () => ac.abort();
    inflight.add(lock);
    try {
      requestId = 'r_' + crypto.randomBytes(8).toString('hex');
      annotateUsage(db, usageId, { request_id: requestId, episode: input.episode, cue: input.cue, block, turn_index: input.history.length + 1, provider: model.provider, channel: model.channel,
        layout, prefix_hash: sha(systemPrefix).slice(0, 16), prefix_tokens_est: ctx.estimateTokens(systemPrefix), price_version: cfg.version });
      emit('meta', { request_id: requestId, model: modelKey, hold_milli: hold.milli, balance_milli: balanceMilli(db, session.codeId) });

      signal?.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => { timedOut = true; ac.abort(); }, timeoutMs);
      let delivered = 0, usage = null, finish = null, err = null, clientGone = !!signal?.aborted, reasoningChars = 0;

      // 先结算（settled 立刻赋值），再补分析字段——分析字段写失败不能让已经扣完的款被误报成「已退回」。
      const finalize = (status, tokens, estimated, extra = {}) => {
        const raw = milliFromMicro(cfg, costMicro(model, tokens));
        const charged = status === 'failed' ? 0 : Math.min(raw, hold.milli);
        const r = settleUsage(db, usageId, { status, chargedMilli: charged, inputMissTokens: tokens.miss, inputHitTokens: tokens.hit, outputTokens: tokens.out, estimated });
        const final = r.chargedMilli ?? charged;
        settled = { status, chargedMilli: final, refundedMilli: hold.milli - final };
        if (r.settled) {
          const cost = extra.costTokens ?? tokens;   // 失败但上游报了 usage（被过滤、纯思考）：成本照实记下供监控，用户不付
          try {
            annotateUsage(db, usageId, { cache_write_tokens: tokens.write ?? 0, reasoning_tokens: extra.reasoning ?? 0, over_hold: status !== 'failed' && raw > hold.milli ? 1 : 0,
              cost_cny_micro: costMicro(model, cost), cost_cny_nocache_micro: costMicro(model, { miss: cost.miss + cost.hit + (cost.write ?? 0), out: cost.out }),
              ttft_ms: ttft, total_ms: Date.now() - t0, upstream_status: extra.upstreamStatus ?? null });
          } catch (e) { log('ai_annotate_error', { error: e?.name ?? 'Error' }); }
        }
        return settled;
      };

      const body = { model: model.upstreamModel, messages, stream: true, stream_options: { include_usage: true }, max_tokens: hold.out, ...model.extra };
      try {
        for await (const ev of streamChat({ fetchImpl: up.fetchImpl, baseUrl: model.baseUrl, apiKey: up.apiKey, body, signal: ac.signal, usageStyle: model.usageStyle })) {
          if (ev.type === 'delta') {
            if (!emit('delta', { text: ev.text })) { clientGone = true; ac.abort(); break; }   // 已送达 = 服务端写给客户端成功的部分
            delivered += [...ev.text].length; ttft ??= Date.now() - t0;
          } else if (ev.type === 'reasoning') {
            reasoningChars += ev.chars;
            if (delivered === 0 && reasoningChars > (lim.maxReasoningChars ?? 6000)) { const e = new Error('reasoning'); e.code = 'reasoning_overflow'; throw e; }
          } else if (ev.type === 'usage') usage = ev.usage;
          else if (ev.type === 'finish') finish = ev.reason;
        }
      } catch (e) { err = e; ac.abort(); }
      if (signal?.aborted) clientGone = true;

      if (clientGone && !(finish && usage && delivered > 0)) {                            // 用户停止 / 关页面
        if (delivered === 0) { finalize('failed', ZERO, false, { costTokens: usage ? { miss: usage.miss, hit: usage.hit, write: usage.write, out: usage.out } : ZERO }); noteZeroDelivery(lock); }
        else { const e = estimatedCharge(cfg, model, hold, delivered); finalize('stopped', e.tokens, true); }
        return { outcome: 'stopped', usageId, requestId, ...settled };
      }
      if (err && !finish) {                                                               // 流出错
        const info = errorOf(err, timedOut);
        if (delivered === 0) finalize('failed', ZERO, false, { upstreamStatus: info.status });
        else { const e = estimatedCharge(cfg, model, hold, delivered); finalize('failed_partial', e.tokens, true, { upstreamStatus: info.status }); }
        emit('error', { code: info.code, message: info.message, charged_milli: settled.chargedMilli, refunded_milli: settled.refundedMilli, balance_milli: balanceMilli(db, session.codeId) });
        return { outcome: delivered === 0 ? 'failed' : 'failed_partial', usageId, requestId, errorCode: info.code, ...settled };
      }
      // 上游正常收尾，但用户一个字也没看到（内容安全过滤、纯思考被截断、空回复）：全额退回，哪怕上游报了 usage——用户看到的部分才计费。
      if (delivered === 0) {
        const real = usage ? { miss: usage.miss, hit: usage.hit, write: usage.write, out: usage.out } : ZERO;
        finalize('failed', ZERO, false, { costTokens: real, reasoning: usage?.reasoning });
        const filtered = finish === 'content_filter';
        emit('error', { code: filtered ? 'content_filtered' : 'empty', message: filtered ? '触发了内容安全过滤，已退回点数' : '模型没有返回内容，已退回点数', refunded_milli: settled.refundedMilli, balance_milli: balanceMilli(db, session.codeId) });
        return { outcome: 'failed', usageId, requestId, errorCode: filtered ? 'content_filtered' : 'empty', ...settled };
      }
      const estimated = !usage;
      const tokens = usage ? { miss: usage.miss, hit: usage.hit, write: usage.write, out: usage.out } : estimatedCharge(cfg, model, hold, delivered).tokens;
      finalize('settled', tokens, estimated, { reasoning: usage?.reasoning });
      emit('usage', { input: tokens.miss + tokens.hit + tokens.write, cached: tokens.hit, cache_write: tokens.write, output: tokens.out, charged_milli: settled.chargedMilli, refunded_milli: settled.refundedMilli, balance_milli: balanceMilli(db, session.codeId), estimated });
      emit('done', { finish_reason: finish ?? 'stop' });
      return { outcome: 'settled', usageId, requestId, tokens, estimated, ...settled };
    } catch (e) {
      // 没预料到的异常（写事件失败、数据库错误…）：还没结算就把预扣整笔退回；已经结算的不动
      if (!settled) { try { settleUsage(db, usageId, { status: 'failed' }); settled = { status: 'failed', chargedMilli: 0, refundedMilli: hold.milli }; } catch { /* 清扫任务兜底 */ } }
      log('ai_internal_error', { error: e?.name ?? 'Error' });
      try { emit('error', { code: 'internal', message: settled?.chargedMilli ? '出错了' : '出错了，已退回点数', refunded_milli: settled?.refundedMilli ?? hold.milli, balance_milli: balanceMilli(db, session.codeId) }); } catch { /* 连接已坏 */ }
      return { outcome: 'internal', usageId, requestId };
    } finally {
      clearTimeout(timer); signal?.removeEventListener('abort', onAbort); inflight.delete(lock);
      log('ai_chat', { model: modelKey, outcome: settled?.status ?? 'unsettled', charged_milli: settled?.chargedMilli ?? null, ttft_ms: ttft, ms: Date.now() - t0 });
    }
  }

  const isMock = (modelKey) => upstreamFor(modelKey)?.mock ?? false;
  // 一次提问最少要预扣多少：第 0 块前缀 + 最短的问题（前端发送前的预检下界；真正的预扣额由服务端按实际上下文算）
  const minHold = (modelKey, episode) => {
    const model = cfg.models[modelKey], prep = episodes.get(episode ?? [...episodes.keys()][0]);
    const { messages } = ctx.buildMessages(prep, { cue: null, t: 0, question: '？' });
    return holdFor(cfg, model, messages.reduce((n, m) => n + ctx.estimateTokens(m.content) + 4, 0)).milli;
  };
  return { validate, run, models, isMock, inflight, minHold, throttle, limiterSize: () => recent.size };
}
