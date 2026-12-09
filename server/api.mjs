// HTTP API 层：/api/health、/api/catalog、/api/me、POST /api/activate|unbind|recover、订单 /api/orders、支付回调 /pay/alipay/notify 与 /pay/stripe/webhook、
// 付费视频 /video/s{季}/e{集}/hevc.mp4（第 1 季起只有 HEVC 一份，见 decisions D18）。
// 做成「处理函数工厂」，不绑死某个服务：本机 server.mjs 与 deploy/server.mjs 都可以在自己的路由前调用 handle(req, res)，
// 返回 true 表示已处理。数据目录（视频、数据库）只走环境变量，不进仓库。
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream';
import { parseRange, UNSATISFIABLE } from '../deploy/range.mjs';
import { log, reqFields, rangeKind } from '../deploy/runtime.mjs';
import { latestVersion, schemaVersion } from './db.mjs';
import { decide } from './access.mjs';
import { newToken, activate, audit, balanceMilli, deviceSession, entitledSeasons, listDevices, rebindUsage, recoverByOrder, touchDevice, unbindDevice } from './store.mjs';
import { publicCatalog } from './plans.mjs';
import { abandon, channelOf, createCheckout, defaultMethod, enabledChannels, handleNotify, pollOrder, sweepPending } from './orders.mjs';
import { chargeFor } from './plans.mjs';
import * as limiter from './ratelimit.mjs';
import { createAiRuntime } from './ai/index.mjs';

const COOKIE = 'maomao_device', VID = 'maomao_vid';   // VID：未绑定时也有的浏览器标识，只用于错误次数限频
const ORDER_RE = /^\/api\/orders\/([0-9A-HJKMNP-TV-Z]{12})(\/abandon)?$/;
const MIN = 60_000;
const DATA_RE = /^\/api\/data\/s([1-9]\d?)\/e(\d{2})\/(subs|cards|zh-top)\.json$/;   // 第 2 集起的字幕、知识卡：和视频同一套权益校验
// 只有 hevc.mp4 是正式源：h264 路径不匹配，落到外层服务得 404
const VIDEO_RE = /^\/video\/s([1-9]\d?)\/e(\d{2})\/(hevc)\.mp4$/;
const JSON_HEAD = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

export const videoPath = (dataDir, season, episode, codec) => path.join(dataDir, 'video', `s${season}`, `e${String(episode).padStart(2, '0')}`, `${codec}.mp4`);
const cookieNamed = (req, name) => { const m = new RegExp(`(?:^|;\\s*)${name}=([A-Za-z0-9_-]{1,64})(?=\\s*(?:;|$))`).exec(req.headers.cookie ?? ''); return m ? m[1] : null; };
const cookieOf = (req) => cookieNamed(req, COOKIE);

// 设备名：「Chrome · macOS」之类，只用来让用户在设备列表里认出哪台
export function deviceNameFromUa(ua = '') {
  const b = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '浏览器';
  const o = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return o ? `${b} · ${o}` : b;
}
// 按字节累计（跨包的多字节 UTF-8 不会被拆坏）；超限不断连，读完后拒绝，调用方才有机会回 413
const readBody = (req, limit = 4096) => new Promise((resolve, reject) => {
  const chunks = []; let n = 0, over = false;
  req.on('data', (c) => { n += c.length; if (n > limit) over = true; else chunks.push(c); });
  req.on('end', () => (over ? reject(Object.assign(new Error('body too large'), { code: 'E2BIG' })) : resolve(Buffer.concat(chunks).toString('utf8'))));
  req.on('error', reject);
});
const readJson = async (req) => { try { const j = JSON.parse(await readBody(req)); return j !== null && typeof j === 'object' && !Array.isArray(j) ? j : null; } catch { return null; } };

// pay = paymentFromEnv() 的结果；publicUrl 用来拼回调地址；clock 可注入（测试控制时间）；trustProxy：隧道后面信任 CF-Connecting-IP 来取客户端 IP
export function createApi({ db, config, dataDir, secureCookie = false, pay = { mode: 'off', channels: new Map(), fakes: null, channel: null, fake: null }, publicUrl = 'http://mock.invalid', clock = Date.now, trustProxy = false, onAlert, aiEnv = {}, aiTimers = false, aiOpts = {} }) {
  // aiEnv：AI 对话的环境变量（默认空 = 全部走本地 mock，不碰任何 Key）；aiTimers：是否起过期预扣清扫定时器（只有真实服务需要）；aiOpts：测试注入 mock / 超时 / ping 间隔
  const aiRuntime = createAiRuntime({ db, env: aiEnv, config, cookieOf, setCookie: (t) => setCookie(t), timers: aiTimers, ...aiOpts });
  const known = (p) => p.startsWith('/api/') || p.startsWith('/pay/') || VIDEO_RE.test(p);
  const base = publicUrl.replace(/\/+$/, '');
  const ctx = { db, config, pay, notifyUrl: (ch) => base + ch.notifyPath, returnUrl: `${base}/?pay=return`, cancelUrl: `${base}/?pay=cancel`, now: clock, onAlert };
  const lim = config.limits;
  // 隧道后面只信 CF-Connecting-IP（X-Forwarded-For 客户端可以伪造）；没设信任时用 socket 对端地址，Unix socket 上没有就都算 'local'（所以生产要设 MAOMAO_TRUST_PROXY=1）
  const ipOf = (req) => (trustProxy ? String(req.headers['cf-connecting-ip'] ?? '') : '') || req.socket?.remoteAddress || 'local';
  const publicOrigin = (() => { try { return new URL(publicUrl).origin; } catch { return null; } })();
  // CSRF：浏览器发的 POST 一定带 Origin（和 Sec-Fetch-Site）；跨站的一律拒。不带 Origin 的是非浏览器客户端（curl、测试），放行——它们拿不到受害者的 cookie
  const originOk = (req) => {
    const site = req.headers['sec-fetch-site'], o = req.headers.origin;
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return false;
    if (o === undefined) return true;
    try { const u = new URL(o); return u.host === req.headers.host || u.origin === publicOrigin; } catch { return false; }
  };
  const ipKey = (req) => limiter.keyOf('ip:' + ipOf(req));
  const limited = (res, r, extra = {}) => sendJson(res, 429, { status: 'limited', retry_after: Math.max(1, Math.ceil(r.retryAfterMs / 1000)), ...extra });
  const sendJson = (res, code, obj, extra = {}) => { res.writeHead(code, { ...JSON_HEAD, ...extra }); res.end(JSON.stringify(obj)); };
  const cookieAttrs = `Path=/; HttpOnly; SameSite=Lax${secureCookie ? '; Secure' : ''}`;
  const setCookie = (token) => `${COOKIE}=${token}; ${cookieAttrs}; Max-Age=31536000`;
  const clearCookie = () => `${COOKIE}=; ${cookieAttrs}; Max-Age=0`;
  // 浏览器标识：第一次来就发一个；只用于「同一浏览器连续输错」的限频，和权益无关
  const vidOf = (req) => { const v = cookieNamed(req, VID); return v ? { vid: v, set: [] } : (() => { const n = newToken(); return { vid: n, set: [`${VID}=${n}; ${cookieAttrs}; Max-Age=31536000`] }; })(); };

  function health(res) {
    let dbOk = false, version = null;
    try { db.prepare('SELECT 1').get(); version = schemaVersion(db); dbOk = version === latestVersion(); } catch {}
    const files = (codec) => { let n = 0; for (const s of config.seasons) for (let e = 1; e <= s.episodes; e++) if (fs.existsSync(videoPath(dataDir, s.id, e, codec))) n++; return n; };
    const body = { ok: dbOk, db: dbOk ? 'ok' : 'error', schema_version: version, schema_latest: latestVersion(), video: { hevc: files('hevc') } };
    sendJson(res, dbOk ? 200 : 503, body);
  }

  // 结账框用：有哪些支付方式、默认哪个、每个方式的扣款币种（Stripe 可能折算成美元，页面据此显示）
  function paymentInfo() {
    const chs = enabledChannels(ctx);
    return { enabled: chs.length > 0, mock: pay.mode === 'mock', default: defaultMethod(ctx),
      methods: chs.map((c) => ({ id: c.name, label: c.label, flow: c.capabilities.flows.includes('qr') ? 'qr' : 'redirect', currency: chargeFor(config, c.name, 100).currency, cnyPerUsd: config.payment?.stripe?.cnyPerUsd ?? null })) };
  }

  function catalog(res) {
    sendJson(res, 200, { seasons: config.seasons.map((s) => ({ id: s.id, status: s.status, episodes: s.status === 'live' ? Array.from({ length: s.episodes }, (_, i) => ({ episode: i + 1, free: i + 1 === config.freeEpisode })) : [] })), prices: config.prices, status: config.status,
      freeEpisode: config.freeEpisode, deviceLimit: config.deviceLimit, rebind: config.rebind, catalog: publicCatalog(config),
      payment: paymentInfo() });
  }

  function me(req, res) {
    const s = deviceSession(db, cookieOf(req));
    if (!s) return sendJson(res, 200, { activated: false, seasons: [] });
    touchDevice(db, s.deviceId, clock());
    sendJson(res, 200, {
      activated: true, seasons: entitledSeasons(db, s.codeId), points: balanceMilli(db, s.codeId) / config.points.milliPerPoint,
      devices: listDevices(db, s.codeId).map((d) => ({ id: d.id, name: d.name, bound_at: d.bound_at, last_used_at: d.last_used_at, current: d.id === s.deviceId })),
      deviceLimit: config.deviceLimit, rebind: rebindUsage(db, s.codeId, config.rebind, clock()),
    });
  }

  async function activateRoute(req, res) {
    const j = await readJson(req);
    if (!j) return sendJson(res, 400, { error: 'bad_request' });
    const now = clock(), { vid, set } = vidOf(req), ip = ipKey(req), devKey = limiter.keyOf('vid:' + vid);
    const fd = lim.activateFailPerDevice, fi = lim.activateFailPerIp;
    // 超限期间的请求不再记事件、也不碰库：继续提交不会把冷却越拖越长
    const l = [limiter.check(db, 'act_fail_dev', devKey, { max: fd.max, windowMs: fd.windowMinutes * MIN }, now), limiter.check(db, 'act_fail_ip', ip, { max: fi.max, windowMs: fi.windowMinutes * MIN }, now)].find((x) => x.limited);
    if (l) return limited(res, l, undefined);
    const r = activate(db, { code: j.code, deviceToken: cookieOf(req), deviceName: deviceNameFromUa(req.headers['user-agent']), deviceLimit: config.deviceLimit, staleDays: config.staleDays, rebind: config.rebind, removeDeviceId: Number.isInteger(j.remove_device_id) ? j.remove_device_id : null, now });
    if (r.status === 'ok') {
      limiter.reset(db, 'act_fail_dev', devKey);
      return sendJson(res, 200, { status: 'ok', seasons: entitledSeasons(db, r.codeId) }, { 'set-cookie': [setCookie(r.deviceToken), ...set] });
    }
    if (r.status === 'full') return sendJson(res, 409, { status: 'full', devices: r.devices.map((d) => ({ id: d.id, name: d.name, bound_at: d.bound_at, last_used_at: d.last_used_at })), rebind: r.rebind }, set.length ? { 'set-cookie': set } : {});
    if (r.status === 'limited') { limiter.record(db, 'act_fail_dev', devKey, now); limiter.record(db, 'act_fail_ip', ip, now); audit(db, { action: 'activate', outcome: 'rebind_limited', codeId: null, ipHash: ip, now }); return limited(res, r, { reason: 'rebind' }); }   // 计入失败额度：超限后不再写审计（复检 P3-2）
    limiter.record(db, 'act_fail_dev', devKey, now); limiter.record(db, 'act_fail_ip', ip, now);
    audit(db, { action: 'activate', outcome: 'invalid', ipHash: ip, now });
    sendJson(res, 400, { status: 'invalid' }, set.length ? { 'set-cookie': set } : {});   // 码不存在、已失效、格式错误：同一个回答，不泄露码是否存在
  }

  async function unbindRoute(req, res) {
    const j = await readJson(req);
    if (!j) return sendJson(res, 400, { error: 'bad_request' });
    const now = clock(), ip = ipKey(req), fu = lim.unbindFailPerIp;
    const l = limiter.check(db, 'unbind_fail_ip', ip, { max: fu.max, windowMs: fu.windowMinutes * MIN }, now);
    if (l.limited) return limited(res, l);
    const r = unbindDevice(db, { deviceToken: cookieOf(req), code: j.code, rebind: config.rebind, now });
    if (r.status === 'invalid' || r.status === 'limited') limiter.record(db, 'unbind_fail_ip', ip, now);   // 失败与换绑额度用完都计入：既防猜码，也防把 audit_log 写爆（复检 P3-2）
    audit(db, { action: 'unbind', outcome: r.status, codeId: r.codeId ?? null, ipHash: ip, now });
    if (r.status === 'ok') return sendJson(res, 200, { status: 'ok' }, { 'set-cookie': clearCookie() });
    if (r.status === 'limited') return limited(res, r, { reason: 'rebind' });
    sendJson(res, 400, { status: 'invalid' });   // 没绑定、码不对：同一个回答
  }

  // 订单号找回（D19）：作废旧码、签发新码并绑定当前设备；每订单 24 小时 1 次，每 IP 每小时 10 次；全程记审计
  async function recoverRoute(req, res) {
    const j = await readJson(req);
    if (!j) return sendJson(res, 400, { error: 'bad_request' });
    const now = clock(), ip = ipKey(req), rp = lim.recoverPerIp;
    const l = limiter.check(db, 'recover_ip', ip, { max: rp.max, windowMs: rp.windowMinutes * MIN }, now);
    if (l.limited) { audit(db, { action: 'recover', outcome: 'ip_limited', ipHash: ip, now }); return limited(res, l); }
    limiter.record(db, 'recover_ip', ip, now);   // 找回是敏感操作：每次尝试（无论对错）都计入 IP 额度
    const { set } = vidOf(req);
    const r = recoverByOrder(db, { orderNo: j.order_no, deviceToken: cookieOf(req), deviceName: deviceNameFromUa(req.headers['user-agent']), cooldownMs: lim.recoverPerOrderCooldownHours * 3600_000, rebind: config.rebind, now });
    // 审计里的订单号用规范化后的（输入的 O/I/L 已按 Crockford 规则换成 0/1），不存输入原串
    audit(db, { action: 'recover', outcome: r.status, orderNo: r.orderNo ?? null, codeId: r.codeId ?? null, ipHash: ip, detail: r.status === 'ok' ? { removedDevices: r.removedDevices } : null, now });
    if (r.status === 'ok') return sendJson(res, 200, { status: 'ok', code: r.code, seasons: entitledSeasons(db, r.codeId) }, { 'set-cookie': [setCookie(r.deviceToken), ...set] });
    if (r.status === 'limited') return limited(res, r, { reason: 'order_cooldown' });
    sendJson(res, 404, { status: 'not_found' }, set.length ? { 'set-cookie': set } : {});   // 订单不存在、未付款、已退款：同一个回答
  }

  async function createOrderRoute(req, res) {
    const j = await readJson(req);
    if (!j) return sendJson(res, 400, { error: 'bad_request' });
    const reuse = j.reuse && typeof j.reuse === 'object' ? { orderNo: j.reuse.orderNo, token: j.reuse.token } : null;
    const now = clock(), ip = ipKey(req), lo = lim.orderPerIp;
    // 每个新建订单都会向支付通道下单：不限频会被拿来打爆通道、撑大 orders 表。先同步预占一笔额度（检查与写入之间没有 await），
    // 否则通道有延迟时并发请求全部通过检查（复检 N1）；最终没碰通道（复用已有订单 / 被拒 / 出异常）的再退回
    const g = limiter.reserve(db, 'order_ip', ip, { max: lo.max, windowMs: lo.windowMinutes * MIN }, now);
    if (g.limited) return limited(res, g);
    let r;
    try { r = await createCheckout(ctx, { plan: j.plan, season: j.season, pack: j.pack, method: typeof j.method === 'string' ? j.method : undefined, reuse, deviceToken: cookieOf(req) }); }
    catch (e) { limiter.release(db, g.id); throw e; }
    if (r.reused || r.status === 'rejected') limiter.release(db, g.id);
    if (r.status === 'unavailable') return sendJson(res, 503, { status: 'unavailable' });
    if (r.status === 'rejected') return sendJson(res, r.error === 'already_unlocked' || r.error === 'not_for_sale' ? 409 : 400, { status: 'rejected', error: r.error });
    sendJson(res, 200, r);
  }

  async function pollRoute(req, res, orderNo) {
    const r = await pollOrder(ctx, { orderNo, orderToken: req.headers['x-order-token'], deviceToken: cookieOf(req), deviceName: deviceNameFromUa(req.headers['user-agent']) });
    if (r.status === 'not_found') return sendJson(res, 404, { status: 'not_found' });
    const { deviceToken, ...pub } = r;
    if (r.status === 'claimed') pub.seasons = entitledSeasons(db, r.codeId);
    delete pub.codeId;
    sendJson(res, 200, pub, deviceToken ? { 'set-cookie': setCookie(deviceToken) } : {});
  }

  // 支付通道回调：路径决定通道（/pay/alipay/notify → alipay_f2f，/pay/stripe/webhook → stripe_checkout）。
  // 请求体按原始字节交给通道（Stripe 验签要原始字节），表单（支付宝）另外解析一份
  async function notifyRoute(req, res, channel) {
    let raw;
    try { raw = await readBody(req, 65536); } catch { res.writeHead(413); return res.end(); }
    const r = handleNotify(ctx, channel.name, { body: Buffer.from(raw), headers: req.headers, form: Object.fromEntries(new URLSearchParams(raw)) });
    res.writeHead(r.status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end(r.body);
  }

  // ---- 只在 MAOMAO_PAYMENT=mock 时存在：模拟付款成功（走和真实回调完全相同的验签、入账路径）与假的 Stripe 付款页 ----
  function mockDeliver(orderNo) {
    const o = db.prepare('SELECT provider FROM orders WHERE order_no = ?').get(orderNo), fake = o && pay.fakes?.[o.provider];
    if (!fake) return null;
    const msg = fake.pay(orderNo);
    return handleNotify(ctx, o.provider, msg.body !== undefined ? { body: Buffer.from(msg.body), headers: msg.headers } : { form: msg });
  }
  async function devMockPay(req, res) {
    const j = await readJson(req);
    const r = mockDeliver(typeof j?.order_no === 'string' ? j.order_no : '');
    if (!r) return sendJson(res, 404, { status: 'not_found' });
    sendJson(res, 200, { status: r.status === 200 ? 'ok' : 'failed' });
  }
  // 假的 Stripe Checkout 页：只有一个链接（没有脚本，CSP 不拦），点了等于「付款成功」，再跳回首页
  function devStripePage(res, orderNo, pay_) {
    const o = db.prepare('SELECT amount_cents, currency, provider, status FROM orders WHERE order_no = ?').get(orderNo);
    if (!o || o.provider !== 'stripe_checkout') { res.writeHead(404); return res.end(); }
    if (pay_) { mockDeliver(orderNo); res.writeHead(302, { location: '/?pay=return', 'cache-control': 'no-store' }); return res.end(); }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(`<!doctype html><meta charset="utf-8"><title>模拟 Stripe 付款页</title><body style="font:16px system-ui;max-width:420px;margin:60px auto;padding:0 16px"><h1>模拟 Stripe Checkout</h1><p>开发预览用的假付款页，不是真的 Stripe。订单 ${orderNo}，金额 ${(o.amount_cents / 100).toFixed(2)} ${o.currency.toUpperCase()}。</p><p><a id="stripe-pay" href="/api/dev/stripe/${orderNo}/pay">模拟支付成功</a> · <a id="stripe-cancel" href="/?pay=cancel">取消</a></p>`);
  }

  // 第 2 集起的字幕与知识卡（M1 批产数据放在 $MAOMAO_DATA_DIR/data/s<季>/e<集>/{subs,cards,zh-top}.json，不进仓库、不进静态白名单）：
  // 权益校验和视频完全一样，没有权益 403（先判权益，文件在不在不泄露）；有权益但文件还没做 404
  function serveData(req, res, p) {
    const [, s, e, name] = DATA_RE.exec(p);
    const verdict = decide(db, config, { deviceToken: cookieOf(req), season: +s, episode: +e });
    if (!verdict.allowed) {
      const code = verdict.reason === 'not_found' ? 404 : 403;
      res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store', vary: 'Cookie' });
      return res.end(JSON.stringify({ error: code === 404 ? 'not_found' : 'locked' }));
    }
    fs.readFile(path.join(dataDir, 'data', `s${+s}`, `e${e}`, `${name}.json`), (err, buf) => {
      if (err) { res.writeHead(404, { 'cache-control': 'private, no-store', vary: 'Cookie' }); return res.end(); }
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': verdict.reason === 'free' ? 'private, max-age=3600' : 'private, no-cache', vary: 'Cookie' });
      res.end(req.method === 'HEAD' ? undefined : buf);
    });
  }

  function serveVideo(req, res, p) {
    const [, s, e, codec] = VIDEO_RE.exec(p);
    const season = +s, episode = +e;
    const verdict = decide(db, config, { deviceToken: cookieOf(req), season, episode });
    if (!verdict.allowed) {
      const code = verdict.reason === 'not_found' ? 404 : 403;   // 没有权益一律 403（含无 cookie），不靠前端隐藏
      res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'private, no-store', vary: 'Cookie' });
      return res.end(code === 404 ? 'not found' : 'locked: activate this season to watch');
    }
    const file = videoPath(dataDir, season, episode, codec);
    fs.stat(file, (err, stat) => {
      if (err || !stat.isFile()) { log('video_missing', { route: p, code: err?.code ?? 'ENOTFILE' }); res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' }); return res.end('video file not available'); }   // 有权益但文件还没上传：明确的 404，不是 403/500
      let range;
      if (req.method === 'GET' && req.headers.range !== undefined) {   // RFC 9110：Range 只对 GET 有定义
        range = parseRange(req.headers.range, stat.size);
        res.rangeKind = rangeKind(range);
        if (range === UNSATISFIABLE) { res.writeHead(416, { 'content-range': `bytes */${stat.size}` }); return res.end(); }
      }
      // 免费集可被共享缓存之外的浏览器缓存一小时；付费集不让任何缓存复用给别的会话
      const cache = verdict.reason === 'free' ? 'private, max-age=3600' : 'private, no-cache';
      res.writeHead(range ? 206 : 200, {
        'content-type': 'video/mp4', 'accept-ranges': 'bytes', 'cache-control': cache, vary: 'Cookie',
        ...(range && { 'content-range': `bytes ${range.start}-${range.end}/${stat.size}` }),
        'content-length': range ? range.end - range.start + 1 : stat.size,
      });
      if (req.method === 'HEAD') return res.end();
      pipeline(fs.createReadStream(file, range ?? {}), res, (er) => { if (er && er.code !== 'ERR_STREAM_PREMATURE_CLOSE') log('stream_error', { ...reqFields(req, known, res.rangeKind), code: er.code }); });
    });
  }

  const fail = (e, res, p) => { log('api_error', { route: p, error: e.name }); if (!res.headersSent) sendJson(res, 500, { error: 'internal' }); else res.destroy(); };
  const run = (promise, res, p) => promise.catch((e) => fail(e, res, p));

  // 返回 true = 已处理。req.url 由外层服务保证可解析。
  function handle(req, res) {
    const p = new URL(req.url, 'http://x').pathname;
    const isApi = p.startsWith('/api/') || p.startsWith('/pay/'), isVideo = VIDEO_RE.test(p);
    if (!isApi && !isVideo) return false;
    const get = req.method === 'GET' || req.method === 'HEAD';
    try {
      if (req.method === 'POST' && p.startsWith('/api/')) {   // 写接口：只收同源的 JSON（/pay/* 是通道服务器发的回调，不在此列）
        if (!originOk(req)) return sendJson(res, 403, { error: 'bad_origin' }), true;
        if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) return sendJson(res, 415, { error: 'unsupported_media_type' }), true;
      }
      if (DATA_RE.test(p)) { if (!get) { res.writeHead(405, { allow: 'GET, HEAD' }); res.end(); } else serveData(req, res, p); return true; }
      if (isVideo) { if (!get) { res.writeHead(405, { allow: 'GET, HEAD' }); res.end(); } else serveVideo(req, res, p); return true; }
      if (aiRuntime.routes.matches(p)) aiRuntime.routes.handle(req, res, p);
      else if (p === '/api/health' && get) health(res);
      else if (p === '/api/catalog' && get) catalog(res);
      else if (p === '/api/me' && get) me(req, res);
      else if (p === '/api/activate' && req.method === 'POST') run(activateRoute(req, res), res, p);
      else if (p === '/api/unbind' && req.method === 'POST') run(unbindRoute(req, res), res, p);
      else if (p === '/api/recover' && req.method === 'POST') run(recoverRoute(req, res), res, p);
      else if (p === '/api/orders' && req.method === 'POST') run(createOrderRoute(req, res), res, p);
      else if (ORDER_RE.test(p)) {
        const [, orderNo, tail] = ORDER_RE.exec(p);
        if (!tail && req.method === 'GET') run(pollRoute(req, res, orderNo), res, p);   // 只有 GET：领取有写副作用，HEAD / 预取不能消耗一次性领取
        else if (!tail && req.method === 'HEAD') { res.writeHead(405, { allow: 'GET' }); res.end(); }
        else if (tail && req.method === 'POST') { abandon(ctx, { orderNo, orderToken: req.headers['x-order-token'] }); sendJson(res, 200, { status: 'ok' }); }
        else sendJson(res, 404, { error: 'not_found' });
      }
      else if (p.startsWith('/pay/') && req.method === 'POST' && [...pay.channels.values()].some((c) => c.notifyPath === p)) run(notifyRoute(req, res, [...pay.channels.values()].find((c) => c.notifyPath === p)), res, p);
      else if (p === '/api/dev/mock-pay' && req.method === 'POST' && pay.mode === 'mock') run(devMockPay(req, res), res, p);
      else if (pay.mode === 'mock' && get && /^\/api\/dev\/stripe\/[0-9A-HJKMNP-TV-Z]{12}(\/pay)?$/.test(p)) devStripePage(res, p.slice(16, 28), p.endsWith('/pay'));
      else sendJson(res, 404, { error: 'not_found' });
    } catch (e) { fail(e, res, p); }
    return true;
  }
  return { handle, known, ai: aiRuntime, ctx, sweep: () => sweepPending(ctx) };
}

