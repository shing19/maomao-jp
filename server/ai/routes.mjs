// AI 对话与点数的 HTTP 路由：
//   GET  /api/ai/state     余额、可选模型、是否 mock、试看是否可领
//   POST /api/ai/trial     领取试看点数（建内部激活码并绑定本设备，设 cookie）
//   POST /api/ai/chat      提问；SSE：meta / delta / usage / done / error，每 15 秒一条 ": ping"
//   GET  /api/ai/request   按 request_id 查结算结果（停止或刷新后补读「本次 X 点」）
//   GET  /api/credits      余额与扣费流水
// 日志与响应里不出现问答正文、Authorization、cookie、任何 Key 字段；请求体里多余的字段（含误传的 api_key）一律不读。
import { invariant, log } from '../../deploy/runtime.mjs';
import { deviceSession } from '../store.mjs';
import { decide } from '../access.mjs';
import { holdFor } from './pricing.mjs';
import { balanceMilli, grantTrial, ledgerItems, usageByRequest } from './credits.mjs';
import { BadRequest } from './service.mjs';

const JSON_HEAD = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const SSE_HEAD = { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store, no-transform', 'x-accel-buffering': 'no', connection: 'keep-alive' };
const TYPICAL_INPUT_TOKENS = 6600;   // 设计文档 §3.2 的平均输入，用来在没有具体问题时估「一次提问大约预扣多少」

export function createAiRoutes({ db, cfg, config = null, service, cookieOf, setCookie, trustProxy = '', pingMs = 15000, now = Date.now }) {
  invariant(['', 'cloudflare', 'xff'].includes(trustProxy), 'trustProxy 只能是空、cloudflare 或 xff');
  const ipHits = new Map();   // 试看领取的单 IP 频率限制：只在内存里，不写库、不进日志
  const sendJson = (res, code, obj, extra = {}) => { res.writeHead(code, { ...JSON_HEAD, ...extra }); res.end(JSON.stringify(obj)); };
  // 客户端 IP：默认只信任 TCP 对端地址（Unix socket 没有对端地址，所有人归为同一个桶，宁严勿松）。
  // 只有部署方显式设了 MAOMAO_TRUST_PROXY（cloudflare | xff），并且连接来自本机（Unix socket 或回环——即隧道进程），才采信 CF-Connecting-IP / X-Forwarded-For，
  // 否则任何人带个随机的伪造头就能绕过限频、领空每日试看池。
  const peer = (req) => req.socket?.remoteAddress;
  const fromTunnel = (req) => { const a = peer(req); return a === undefined || a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1'; };
  const ipOf = (req) => {
    if (trustProxy && fromTunnel(req)) {
      const h = trustProxy === 'cloudflare' ? req.headers['cf-connecting-ip'] : String(req.headers['x-forwarded-for'] ?? '').split(',').pop().trim();
      if (h) return String(h).slice(0, 64);
    }
    return peer(req) ?? 'unix';
  };
  const session = (req) => deviceSession(db, cookieOf(req));
  const defaultModel = cfg.models[cfg.defaultModel];

  function readJson(req, limit) {
    return new Promise((resolve, reject) => {
      let body = '', over = false;
      req.on('data', (c) => { if (over) return; body += c; if (body.length > limit) { over = true; reject(new BadRequest('too_large')); } });
      req.on('end', () => { if (over) return; try { resolve(JSON.parse(body || '{}')); } catch { reject(new BadRequest('json')); } });
      req.on('error', reject);
    });
  }

  function state(req, res) {
    const s = session(req);
    const holdTypical = holdFor(cfg, defaultModel, TYPICAL_INPUT_TOKENS).milli;
    sendJson(res, 200, {
      session: !!s, balance_milli: s ? balanceMilli(db, s.codeId) : 0,
      models: service.models.map(([key, m]) => ({ key, label: m.label, default: key === cfg.defaultModel, premium: !!m.premium, mock: service.isMock(key) })),
      default_model: cfg.defaultModel, mock: service.isMock(cfg.defaultModel),
      low_milli: Math.round(cfg.lowBalancePoints * 1000), hold_typical_milli: holdTypical, hold_min_milli: service.minHold(cfg.defaultModel),
      trial: { available: !s, points: cfg.trial.points },
    });
  }

  function trial(req, res) {
    const s = session(req);
    if (s) return sendJson(res, 200, { status: 'exists', balance_milli: balanceMilli(db, s.codeId) });
    const ip = ipOf(req), t = now(), hits = (ipHits.get(ip) ?? []).filter((x) => t - x < 3600_000);
    if (ipHits.size > 2000) for (const [k, v] of ipHits) if (!v.some((x) => t - x < 3600_000)) ipHits.delete(k);   // 淘汰过期的键，防止伪造来源把内存撑大
    if (hits.length >= cfg.trial.perIpPerHour) return sendJson(res, 429, { status: 'rate_limited' });
    const r = grantTrial(db, { points: cfg.trial.points, dailyCapMilli: Math.round(cfg.trial.dailyCapPoints * 1000), deviceName: String(req.headers['user-agent'] ?? '').slice(0, 60) });
    if (r.status === 'cap') return sendJson(res, 429, { status: 'cap' });
    hits.push(t); ipHits.set(ip, hits);
    sendJson(res, 200, { status: 'ok', balance_milli: balanceMilli(db, r.codeId) }, { 'set-cookie': setCookie(r.deviceToken) });
  }

  async function chat(req, res) {
    const s = session(req);
    if (!s) return sendJson(res, 401, { error: 'no_session' });
    let input;
    try { input = service.validate(await readJson(req, 65536)); }
    catch (e) { if (e instanceof BadRequest) return sendJson(res, e.field === 'too_large' ? 413 : 400, { error: 'bad_request', field: e.field }); throw e; }

    // 按集校验权益：每季第 1 集谁都能问；其余集必须持有该季权益（与视频同一个 decide()），否则试看码能借 AI 套出付费集的字幕与知识卡
    const m = /^S(\d{2})E(\d{2})$/.exec(input.episode);
    if (config) {
      if (!m) return sendJson(res, 400, { error: 'bad_request', field: 'episode' });   // 非标准集号不许绕过权益校验
      const v = decide(db, config, { deviceToken: cookieOf(req), season: +m[1], episode: +m[2] });
      if (!v.allowed) return sendJson(res, v.reason === 'not_found' ? 404 : 403, { error: v.reason === 'not_found' ? 'not_found' : 'locked' });
    }
    res.writeHead(200, SSE_HEAD);
    const ac = new AbortController();
    let ended = false;
    res.on('close', () => { if (!ended) ac.abort(); });   // 用户点停止、关页面、断网：断开上游并按已送达结算
    const emit = (event, data) => {
      if (ended || res.destroyed || res.writableEnded || ac.signal.aborted) return false;
      try { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); } catch { return false; }   // 连接已坏：当作没送达，不抛给账务流程
      return true;
    };
    const ping = setInterval(() => { if (!ended && !res.destroyed && !res.writableEnded) { try { res.write(': ping\n\n'); } catch { /* 下一次 emit 会发现 */ } } }, pingMs); ping.unref?.();
    try { await service.run({ session: s, input, emit, signal: ac.signal }); }
    finally { clearInterval(ping); ended = true; if (!res.destroyed && !res.writableEnded) res.end(); }
  }

  function requestResult(req, res, url) {
    const s = session(req);
    if (!s) return sendJson(res, 401, { error: 'no_session' });
    const u = usageByRequest(db, s.codeId, url.searchParams.get('id') ?? '');
    sendJson(res, u ? 200 : 404, u ?? { error: 'not_found' });
  }

  function credits(req, res, url) {
    const s = session(req);
    if (!s) return sendJson(res, 200, { session: false, balance_milli: 0, items: [], more: false });
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 50));
    const before = url.searchParams.get('before') === null ? null : Number(url.searchParams.get('before'));
    sendJson(res, 200, { session: true, ...ledgerItems(db, s.codeId, { limit, before: Number.isFinite(before) ? before : null }) });
  }

  const matches = (p) => p.startsWith('/api/ai/') || p === '/api/credits';
  function handle(req, res, p) {
    const url = new URL(req.url, 'http://x');
    const get = req.method === 'GET' || req.method === 'HEAD', post = req.method === 'POST';
    const fail = (e) => { log('api_error', { route: p, error: e?.name ?? 'Error' }); if (!res.headersSent) sendJson(res, 500, { error: 'internal' }); else res.destroy(); };
    try {
      if (p === '/api/ai/state' && get) state(req, res);
      else if (p === '/api/ai/trial' && post) trial(req, res);
      else if (p === '/api/ai/chat' && post) chat(req, res).catch(fail);
      else if (p === '/api/ai/request' && get) requestResult(req, res, url);
      else if (p === '/api/credits' && get) credits(req, res, url);
      else sendJson(res, 404, { error: 'not_found' });
    } catch (e) { fail(e); }
  }
  return { handle, matches };
}
