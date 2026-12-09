// 一次 AI 对话的完整账务流程（docs/state-charts/ai-credits.md 图 3a）：预扣 → 流式 → 结算 / 退款。
// 与 HTTP 解耦：输入是校验过的请求、一个 emit(事件, 数据) → 是否写成功，以及一个表示「客户端走了」的 AbortSignal。
//   首个 token 前失败或用户停止 → release 全额退回（余额与发起前逐毫点相同）
//   流正常结束 → 按上游 usage 精算，min(精算, 预扣)；没有 usage → 按已送达字符估算
//   用户停止 / 流中途出错 → 只按已送达的内容结算，不超过预扣额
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

export function createChatService({ db, cfg, episodes, upstreamFor, timeoutMs = 120000 }) {
  const inflight = new Set();
  const models = Object.entries(cfg.models).filter(([, m]) => m.enabled);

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
      return { cue: h.cue ?? null, q: str(h.q, ctx.MAX_QUESTION_CHARS, 'history.q'), a: str(h.a, 4000, 'history.a', { min: 0 }) };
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
    return { code: 'internal', message: '出错了' };
  };

  // session: { codeId, deviceId }；input 来自 validate；返回本次结局摘要（测试用，HTTP 层不用）。
  async function run({ session, input, emit, signal, layout = 'designed' }) {
    const modelKey = input.model, model = cfg.models[modelKey];
    const prep = episodes.get(input.episode);
    const { messages, block, systemPrefix } = ctx.buildMessages(prep, { cue: input.cue, t: input.t, question: input.question, history: input.history, layout });
    const inputEst = messages.reduce((n, m) => n + ctx.estimateTokens(m.content) + 4, 0);
    const hold = holdFor(cfg, model, inputEst);
    const lock = session.deviceId ?? `code:${session.codeId}`;
    if (inflight.has(lock)) { emit('error', { code: 'busy', message: '上一条还在回复中', refunded_milli: 0 }); return { outcome: 'busy' }; }
    const up = upstreamFor(modelKey);
    if (!up) { emit('error', { code: 'not_configured', message: '这个模型暂时不可用', refunded_milli: 0 }); return { outcome: 'not_configured' }; }

    let usageId;
    try { usageId = holdPoints(db, { codeId: session.codeId, deviceId: session.deviceId ?? null, model: modelKey, holdMilli: hold.milli }); }
    catch (e) {
      if (e instanceof InsufficientPoints) { emit('error', { code: 'insufficient', message: '余额不足', need_milli: hold.milli, balance_milli: balanceMilli(db, session.codeId), refunded_milli: 0 }); return { outcome: 'insufficient', holdMilli: hold.milli }; }
      throw e;
    }
    inflight.add(lock);
    const requestId = 'r_' + crypto.randomBytes(8).toString('hex');
    const t0 = Date.now();
    annotateUsage(db, usageId, { request_id: requestId, episode: input.episode, cue: input.cue, block, turn_index: input.history.length + 1, provider: model.provider, channel: model.channel,
      layout, prefix_hash: sha(systemPrefix).slice(0, 16), prefix_tokens_est: ctx.estimateTokens(systemPrefix), price_version: cfg.version });

    emit('meta', { request_id: requestId, model: modelKey, hold_milli: hold.milli, balance_milli: balanceMilli(db, session.codeId) });

    const ac = new AbortController(); let timedOut = false;
    const onAbort = () => ac.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => { timedOut = true; ac.abort(); }, timeoutMs);
    let delivered = 0, ttft = null, usage = null, finish = null, err = null, clientGone = !!signal?.aborted, settled = null;

    const finalize = (status, tokens, estimated, extra = {}) => {
      const raw = milliFromMicro(cfg, costMicro(model, tokens));
      const charged = status === 'failed' ? 0 : Math.min(raw, hold.milli);
      const r = settleUsage(db, usageId, { status, chargedMilli: charged, inputMissTokens: tokens.miss, inputHitTokens: tokens.hit, outputTokens: tokens.out, estimated });
      if (r.settled) annotateUsage(db, usageId, { cache_write_tokens: tokens.write ?? 0, reasoning_tokens: extra.reasoning ?? 0, over_hold: status !== 'failed' && raw > hold.milli ? 1 : 0,
        cost_cny_micro: status === 'failed' ? 0 : costMicro(model, tokens), cost_cny_nocache_micro: status === 'failed' ? 0 : costMicro(model, { miss: tokens.miss + tokens.hit + (tokens.write ?? 0), out: tokens.out }),
        ttft_ms: ttft, total_ms: Date.now() - t0, upstream_status: extra.upstreamStatus ?? null });
      settled = { status, chargedMilli: r.chargedMilli ?? charged, refundedMilli: hold.milli - (r.chargedMilli ?? charged) };
      return settled;
    };

    try {
      const body = { model: model.upstreamModel, messages, stream: true, stream_options: { include_usage: true }, max_tokens: hold.out, ...model.extra };
      try {
        for await (const ev of streamChat({ fetchImpl: up.fetchImpl, baseUrl: model.baseUrl, apiKey: up.apiKey, body, signal: ac.signal, usageStyle: model.usageStyle })) {
          if (ev.type === 'delta') {
            if (!emit('delta', { text: ev.text })) { clientGone = true; ac.abort(); break; }   // 已送达 = 服务端写给客户端成功的部分
            delivered += [...ev.text].length; ttft ??= Date.now() - t0;
          } else if (ev.type === 'usage') usage = ev.usage;
          else if (ev.type === 'finish') finish = ev.reason;
        }
      } catch (e) { err = e; }
      if (signal?.aborted) clientGone = true;

      if (clientGone && !(finish && usage)) {                                             // 用户停止 / 关页面
        if (delivered === 0) finalize('failed', { miss: 0, hit: 0, write: 0, out: 0 }, false);   // 什么都没送达：全额退回
        else { const e = estimatedCharge(cfg, model, hold, delivered); finalize('stopped', e.tokens, true); }
        return { outcome: 'stopped', usageId, requestId, ...settled };
      }
      if (err && !finish) {                                                               // 流出错
        const info = errorOf(err, timedOut);
        if (delivered === 0) finalize('failed', { miss: 0, hit: 0, write: 0, out: 0 }, false, { upstreamStatus: info.status });
        else { const e = estimatedCharge(cfg, model, hold, delivered); finalize('failed_partial', e.tokens, true, { upstreamStatus: info.status }); }
        emit('error', { code: info.code, message: info.message, charged_milli: settled.chargedMilli, refunded_milli: settled.refundedMilli, balance_milli: balanceMilli(db, session.codeId) });
        return { outcome: delivered === 0 ? 'failed' : 'failed_partial', usageId, requestId, errorCode: info.code, ...settled };
      }
      // 正常结束
      if (delivered === 0 && !usage) {
        finalize('failed', { miss: 0, hit: 0, write: 0, out: 0 }, false);
        emit('error', { code: 'empty', message: '模型没有返回内容', refunded_milli: settled.refundedMilli, balance_milli: balanceMilli(db, session.codeId) });
        return { outcome: 'failed', usageId, requestId, errorCode: 'empty', ...settled };
      }
      const estimated = !usage;
      const tokens = usage ? { miss: usage.miss, hit: usage.hit, write: usage.write, out: usage.out } : estimatedCharge(cfg, model, hold, delivered).tokens;
      finalize('settled', tokens, estimated, { reasoning: usage?.reasoning });
      emit('usage', { input: tokens.miss + tokens.hit + tokens.write, cached: tokens.hit, cache_write: tokens.write, output: tokens.out, charged_milli: settled.chargedMilli, refunded_milli: settled.refundedMilli, balance_milli: balanceMilli(db, session.codeId), estimated });
      emit('done', { finish_reason: finish ?? 'stop' });
      return { outcome: 'settled', usageId, requestId, tokens, estimated, ...settled };
    } catch (e) {
      if (!settled) { try { settleUsage(db, usageId, { status: 'failed' }); } catch {} }   // 任何没预料到的异常：预扣整笔退回，不留在途
      log('ai_internal_error', { error: e?.name ?? 'Error' });
      emit('error', { code: 'internal', message: '出错了，已退回点数', refunded_milli: hold.milli, balance_milli: balanceMilli(db, session.codeId) });
      return { outcome: 'internal', usageId, requestId };
    } finally {
      clearTimeout(timer); signal?.removeEventListener('abort', onAbort); inflight.delete(lock);
      log('ai_chat', { model: modelKey, outcome: settled?.status ?? 'unsettled', charged_milli: settled?.chargedMilli ?? null, ttft_ms: ttft, ms: Date.now() - t0 });
    }
  }

  const isMock = (modelKey) => upstreamFor(modelKey)?.mock ?? false;
  return { validate, run, models, isMock, inflight };
}
