// 付费墙端到端（HTTP，Unix socket）：购买 → 回调 / 补单 → 领取 → 激活码与设备 → 换绑 → 找回 → 退款。
// 每条测试名里的【…】是 docs/state-charts/ 里对应的不变量编号：激活码与设备 = 激活N，内容访问 = 内容N，D19 = 找回。
// 支付全程用进程内假支付宝与假 Stripe（mock 通道），回调走真实的验签与入账路径；时间由 clock 控制，限频与冷却不用真的等。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, migrate } from '../../server/db.mjs';
import { createApi, videoPath } from '../../server/api.mjs';
import { loadConfig } from '../../server/index.mjs';
import { paymentFromEnv } from '../../server/payments/index.mjs';
import { balanceMilli, hashCode, normalizeCode } from '../../server/store.mjs';
import { activeAlerts } from '../../server/payments/alerts.mjs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fetch, listen, newSock } from './uds.mjs';
import { refund as adminRefund } from '../../server/admin.mjs';

const T0 = Date.parse('2026-12-09T08:00:00Z'), DAY = 86400_000, MIN = 60_000;
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const ep = (s, e) => `/video/s${s}/e${String(e).padStart(2, '0')}/hevc.mp4`;
const cfg = (patch = {}) => ({ ...loadConfig(), seasons: [{ id: 1, status: 'live', episodes: 3 }, { id: 2, status: 'soon', episodes: 0 }, { id: 3, status: 'soon', episodes: 0 }], ...patch });

// 一个「浏览器」：自己的 cookie 罐、自己的 IP、自己的订单令牌（对应页面 localStorage 里的 jpl.order）
class Browser {
  constructor(app, ip = '10.0.0.1') { this.app = app; this.ip = ip; this.jar = new Map(); this.order = null; }
  get device() { return this.jar.get('maomao_device'); }
  async req(method, p, { json, form, rawBody, headers = {} } = {}) {
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const body = rawBody !== undefined ? rawBody : json !== undefined ? JSON.stringify(json) : form ? new URLSearchParams(form).toString() : undefined;
    const r = await fetch(this.app.base + p, { method, body, headers: { 'user-agent': UA, 'cf-connecting-ip': this.ip, ...(cookie && { cookie }), ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : method === 'POST' && rawBody === undefined ? { 'content-type': 'application/json' } : {}), ...headers } });
    for (const c of r.headers.getSetCookie()) { const [kv, ...attrs] = c.split('; '); const [k, v] = [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)]; if (attrs.includes('Max-Age=0')) this.jar.delete(k); else this.jar.set(k, v); }
    const text = Buffer.from(await r.arrayBuffer()).toString();
    let j = null; try { j = JSON.parse(text); } catch { /* 不是 JSON */ }
    return { status: r.status, json: j, text, headers: r.headers };
  }
  me() { return this.req('GET', '/api/me').then((r) => r.json); }
  activate(code, extra = {}) { return this.req('POST', '/api/activate', { json: { code, ...extra } }); }
  unbind(code) { return this.req('POST', '/api/unbind', { json: { code } }); }
  recover(orderNo) { return this.req('POST', '/api/recover', { json: { order_no: orderNo } }); }
  async video(s, e) { return (await this.req('GET', ep(s, e), { headers: { range: 'bytes=0-9' } })).status; }
  async checkout(body) {
    const r = await this.req('POST', '/api/orders', { json: { ...body, ...(this.order && { reuse: this.order }) } });
    if (r.status === 200) this.order = { orderNo: r.json.orderNo, token: r.json.orderToken };
    return r;
  }
  poll(order = this.order) { return this.req('GET', `/api/orders/${order.orderNo}`, { headers: { 'x-order-token': order.token } }); }
  // 买家在支付宝付款，支付宝把异步通知打到我们这里（deliver=false 模拟回调丢失）
  async pay(order = this.order, { deliver = true } = {}) { const form = this.app.pay.fake.pay(order.orderNo); return deliver ? this.app.notify(form) : form; }
  // 下单 → 付款 → 回调 → 轮询领取，返回首次领取的响应
  async buy(body = { plan: 'season', season: 1 }) { const c = await this.checkout(body); assert.equal(c.status, 200, c.text); await this.pay(); const p = await this.poll(); assert.equal(p.json.status, 'claimed', p.text); this.order = null; return { ...p, orderNo: c.json.orderNo }; }
}

async function boot({ config = cfg(), mode = 'mock', start = T0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maomao-pw-'));
  for (let e = 1; e <= 3; e++) { const f = videoPath(dir, 1, e, 'hevc'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.alloc(2000, e)); }
  const db = openDb(':memory:'); migrate(db);
  const clock = { t: start, now() { return this.t; } };
  const pay = paymentFromEnv({ MAOMAO_PAYMENT: mode }, { now: () => clock.t });
  const alerts = [];
  const api = createApi({ db, config, dataDir: dir, pay, clock: () => clock.t, trustProxy: true, publicUrl: 'https://maomao.example', onAlert: (a) => alerts.push(a) });
  const { srv, base } = await listen((req, res) => { if (!api.handle(req, res)) { res.writeHead(404); res.end('static'); } });
  const app = { db, api, pay, clock, base, config, alerts, dir, close: () => { srv.close(); db.close(); } };
  app.notify = (form, headers = {}) => new Browser(app, '203.0.113.9').req('POST', '/pay/alipay/notify', { form, headers });
  app.notifyStripe = (msg, headers = {}) => new Browser(app, '203.0.113.10').req('POST', '/pay/stripe/webhook', { rawBody: msg.body, headers: { ...msg.headers, ...headers } });
  app.browser = (ip) => new Browser(app, ip);
  return app;
}
const withApp = (opts, fn) => async () => { const app = await boot(opts); try { await fn(app); } finally { app.close(); } };
const n = (db, sql, ...a) => db.prepare(sql).get(...a).n;
const plain = (code) => normalizeCode(code);

test('【内容1 / 激活1】买单季：建单 → 回调 → 轮询领取，拿到一次明文码并绑定本浏览器；第 2 集从 403 变 206；库里没有明文', withApp({}, async (app) => {
  const b = app.browser();
  assert.equal(await b.video(1, 2), 403, '付款前：第 2 集被拒（服务端校验）');
  const c = await b.checkout({ plan: 'season', season: 1 });
  assert.equal(c.status, 200);
  assert.match(c.json.orderNo, /^[0-9A-HJKMNP-TV-Z]{12}$/);
  assert.deepEqual([c.json.amountCents, c.json.currency, c.json.method], [1800, 'cny', 'alipay_f2f'], '默认支付宝'); assert.match(c.json.qr, /^https:\/\/qr\.alipay\.com\//); assert.match(c.json.h5.scheme, /^alipays:\/\//); assert.equal(c.json.redirectUrl, null);
  assert.equal((await b.poll()).json.status, 'pending');
  assert.equal(await b.video(1, 2), 403, '回调之前仍然 403');
  assert.equal((await b.pay()).status, 200);
  const p = await b.poll();
  assert.equal(p.json.status, 'claimed'); assert.equal(p.json.fresh, true);
  assert.match(p.json.code, /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/);
  assert.match(p.headers.get('set-cookie'), /maomao_device=[\w-]+; Path=\/; HttpOnly; SameSite=Lax/);
  assert.deepEqual(p.json.seasons, [{ season: 1, status: 'active' }]);
  assert.equal(await b.video(1, 2), 206, '领取后本浏览器可看第 2 集');
  assert.equal((await b.me()).points, 50, '单季赠 50 点');
  // 库里只有哈希
  const dump = JSON.stringify(['orders', 'codes', 'devices', 'entitlements', 'points_ledger', 'audit_log'].map((t) => app.db.prepare(`SELECT * FROM ${t}`).all()));
  assert.ok(!dump.includes(plain(p.json.code)) && !dump.includes(p.json.code) && !dump.includes(b.order?.token ?? '~'));
  assert.equal(app.db.prepare('SELECT code_hash FROM codes').get().code_hash, hashCode(plain(p.json.code)));
  // 再轮询（窗口内）：同一个码、同一个设备令牌（B5：响应丢了可以安全重取）；窗口过后：不再有明文
  const again = await b.poll({ orderNo: c.json.orderNo, token: c.json.orderToken });
  assert.deepEqual([again.json.status, again.json.replay, again.json.code], ['claimed', true, p.json.code]);
  app.clock.t += 31 * MIN;
  const late = await b.poll({ orderNo: c.json.orderNo, token: c.json.orderToken });
  assert.deepEqual([late.json.status, late.json.fresh, late.json.code, late.json.alreadyClaimed], ['claimed', false, null, true]);
}));

test('【激活1】同一订单被确认很多次（回调重发 ×5、回调后轮询、刷新、补偿查单）：只有一个码、一次权益、一笔点数', withApp({}, async (app) => {
  const b = app.browser();
  const c = await b.checkout({ plan: 'season', season: 1 });
  const form = await b.pay(c.json && { orderNo: c.json.orderNo }, { deliver: false });
  for (let i = 0; i < 5; i++) { const r = await app.notify(form); assert.deepEqual([r.status, r.text], [200, 'success'], '每次都回成功，XorPay 才会停止重试'); }
  const first = await b.poll(); assert.equal(first.json.fresh, true);
  for (let i = 0; i < 3; i++) await b.poll();
  app.clock.t += 6 * MIN;   // 补偿查单路径也会碰到同一个订单
  await app.api.sweep();
  const r = await app.notify(form); assert.equal(r.status, 200);
  assert.deepEqual([n(app.db, 'SELECT COUNT(*) n FROM codes'), n(app.db, 'SELECT COUNT(*) n FROM entitlements'), n(app.db, "SELECT COUNT(*) n FROM points_ledger WHERE kind = 'purchase'"), n(app.db, 'SELECT COUNT(*) n FROM devices')], [1, 1, 1, 1]);
  assert.equal(balanceMilli(app.db, 1), 50_000);
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE action = 'notify' AND outcome = 'paid'"), 1);
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE action = 'notify' AND outcome = 'duplicate'"), 5);
}));

test('【激活1】回调丢失：页面轮询触发 query_order 补单，结果与正常路径一致；迟到的回调是重复，不再发码', withApp({ config: cfg({ payment: { ...cfg().payment, queryMinIntervalSeconds: 5 } }) }, async (app) => {
  const b = app.browser();
  const c = await b.checkout({ plan: 'season', season: 1 });
  assert.equal((await b.poll()).json.status, 'pending');
  const queries = () => app.pay.fake.calls('alipay.trade.query').length;
  assert.equal(queries(), 1, '第一次轮询查了一次单');
  await b.poll(); assert.equal(queries(), 1, '5 秒内再轮询不重复打扰支付宝');
  const form = await b.pay(undefined, { deliver: false });   // 付了钱，但回调没送到
  app.clock.t += 6_000;
  const p = await b.poll();
  assert.deepEqual([p.json.status, p.json.fresh], ['claimed', true]);
  assert.equal(await b.video(1, 2), 206);
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE action = 'query' AND outcome = 'paid'"), 1);
  assert.equal((await app.notify(form)).status, 200);   // 回调终于到了
  assert.deepEqual([n(app.db, 'SELECT COUNT(*) n FROM codes'), n(app.db, "SELECT COUNT(*) n FROM points_ledger WHERE kind = 'purchase'")], [1, 1]);
  assert.equal(c.json.orderNo, app.db.prepare('SELECT order_no FROM orders').get().order_no);
}));

test('【激活1】没人轮询时服务端自己补单：创建后 30 分钟内每分钟查一次，之后 24 小时内每小时一次；超过 24 小时不再查', withApp({}, async (app) => {
  const b = app.browser();
  await b.checkout({ plan: 'season', season: 1 });
  const queries = () => app.pay.fake.calls('alipay.trade.query').length;
  assert.equal((await app.api.sweep()).checked, 1); assert.equal(queries(), 1);
  assert.equal((await app.api.sweep()).checked, 0, '同一分钟不重复查');
  app.clock.t += MIN; assert.equal((await app.api.sweep()).checked, 1);
  app.clock.t += 28 * MIN; assert.equal((await app.api.sweep()).checked, 1, '30 分钟内每分钟');
  const after30 = queries();
  app.clock.t += 30 * MIN; assert.equal((await app.api.sweep()).checked, 0, '30 分钟之后改成每小时：隔 30 分钟不查');
  app.clock.t += 31 * MIN; assert.equal((await app.api.sweep()).checked, 1); assert.equal(queries(), after30 + 1);
  await b.pay(undefined, { deliver: false });   // 回调丢了
  app.clock.t += 61 * MIN; await app.api.sweep();
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM orders WHERE status = 'paid'"), 1, '补单成功，用户下次打开页面即可领取');
  assert.equal((await b.poll()).json.fresh, true);
  // 24 小时之后的未决订单不再查
  await b.checkout({ plan: 'points', pack: 0 }); const q0 = queries();
  app.clock.t += 25 * 3600_000; assert.equal((await app.api.sweep()).checked, 0); assert.equal(queries(), q0);
}));

test('回调安全：验签失败 400 不入账；金额不符 200 但不发放并告警；未知订单 200 记审计；缺字段 400；没配支付通道 503', withApp({}, async (app) => {
  const b = app.browser();
  const c = await b.checkout({ plan: 'season', season: 1 });
  const good = app.pay.fake.pay(c.json.orderNo);
  assert.deepEqual([(await app.notify({ ...good, sign: 'A'.repeat(344) })).status, (await app.notify({ ...good, total_amount: '0.01' })).status, (await app.notify({ ...good, sign: '' })).status, (await app.notify({ ...good, sign_type: 'RSA' })).status], [400, 400, 400, 400]);
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM orders WHERE status != 'created'"), 0);
  // 验签通过但金额不一致（用支付宝的密钥给 0.01 元签名）
  const cheap = app.pay.fake.notifyForm(c.json.orderNo, { totalAmount: '0.01' });
  assert.equal((await app.notify(cheap)).status, 200, '应答 success：不能让通道无限重试');
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM orders WHERE status != 'created'"), 0, '金额不符：不发放');
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE action = 'notify' AND outcome = 'amount_mismatch'"), 1);
  assert.ok(activeAlerts(app.db).some((a) => a.kind === 'payment_anomaly')); assert.ok(app.alerts.length >= 1);
  // 别的商户的真实通知（签名正确、app_id / seller_id 不是我们的）：400，记审计，告警
  assert.equal((await app.notify(app.pay.fake.notifyForm(c.json.orderNo, { appId: '2021999999999999' }))).status, 400);
  assert.equal((await app.notify(app.pay.fake.notifyForm(c.json.orderNo, { sellerId: '2088999999999999' }))).status, 400);
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE outcome IN ('app_id_mismatch', 'seller_id_mismatch')"), 2);
  // 未知订单
  app.pay.fake.orders.set('ZZZZZZZZZZZZ', { total_amount: '18.00', subject: 'x', tradeNo: 'T-ZZ', paid: true, closed: false, refunded: 0, refundReqs: new Map() });
  assert.equal((await app.notify(app.pay.fake.notifyForm('ZZZZZZZZZZZZ'))).status, 200);
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE outcome = 'unknown_order'"), 1);
  // 之后正确的回调仍然生效
  assert.equal((await app.notify(good)).status, 200);
  assert.equal((await b.poll()).json.status, 'claimed');
  // 没配通道（默认）：回调路由不存在、建单 503、不存在模拟付款入口
  const off = await boot({ mode: 'off' });
  try {
    const ob = off.browser();
    assert.equal((await off.notify(good)).status, 404);
    assert.equal((await ob.checkout({ plan: 'season', season: 1 })).status, 503);
    assert.equal((await ob.req('POST', '/api/dev/mock-pay', { json: { order_no: 'X' } })).status, 404);
    assert.equal((await ob.req('GET', '/api/dev/stripe/ABCDEFGHJKMN')).status, 404);
    assert.deepEqual((await ob.req('GET', '/api/catalog')).json.payment, { enabled: false, mock: false, default: null, methods: [] });
  } finally { off.close(); }
}));

test('【内容4】刷新、关闭再打开页面：同一订单被复用，不会因此生成第二个订单；不同方案、过期、令牌不对则另建', withApp({}, async (app) => {
  const b = app.browser();
  const a = await b.checkout({ plan: 'season', season: 1 });
  const again = await b.checkout({ plan: 'season', season: 1 });
  assert.deepEqual([again.json.reused, again.json.orderNo, again.json.orderToken], [true, a.json.orderNo, a.json.orderToken]);
  assert.equal(n(app.db, 'SELECT COUNT(*) n FROM orders'), 1);
  const other = await b.checkout({ plan: 'points', pack: 1 });
  assert.notEqual(other.json.orderNo, a.json.orderNo);
  const stolen = await app.browser().req('POST', '/api/orders', { json: { plan: 'season', season: 1, reuse: { orderNo: a.json.orderNo, token: 'x'.repeat(22) } } });
  assert.equal(stolen.json.reused, false, '令牌不对不能复用别人的订单');
  // 订单过期后：重新建单
  const c = app.browser(); const first = await c.checkout({ plan: 'season', season: 1 });
  app.clock.t += 2 * 3600_000; const later = await c.checkout({ plan: 'season', season: 1 });
  assert.notEqual(later.json.orderNo, first.json.orderNo);
  // 查订单必须带令牌
  assert.equal((await app.browser().req('GET', `/api/orders/${a.json.orderNo}`)).status, 404);
  assert.equal((await app.browser().req('GET', `/api/orders/${a.json.orderNo}`, { headers: { 'x-order-token': 'nope' } })).status, 404);
}));

test('【内容1】取消付款只是前端状态：放弃订单后付款到账照常入账；但放弃超过 7 天的订单不自动入账、告警等人处理', withApp({}, async (app) => {
  const b = app.browser();
  const c = await b.checkout({ plan: 'season', season: 1 });
  assert.equal((await b.req('POST', `/api/orders/${c.json.orderNo}/abandon`, { headers: { 'x-order-token': c.json.orderToken } })).status, 200);
  assert.ok(app.db.prepare('SELECT abandoned_at FROM orders').get().abandoned_at);
  await b.pay();
  assert.equal((await b.poll()).json.fresh, true, '迟到付款：订单令牌还在，直接领取');
  // 7 天之后才到账的放弃订单
  const d = app.browser(); const late = await d.checkout({ plan: 'points', pack: 0 });
  await d.req('POST', `/api/orders/${late.json.orderNo}/abandon`, { headers: { 'x-order-token': late.json.orderToken } });
  app.clock.t += 8 * DAY;
  await d.pay();
  assert.equal(n(app.db, "SELECT status = 'created' AS n FROM orders WHERE order_no = ?", late.json.orderNo), 1);
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE outcome = 'late_expired'"), 1);
}));

test('加购：已激活的浏览器买点数 / 另一季，权益挂在原来的码上，不再发新码；已解锁的季不能重复买', withApp({ config: cfg({ seasons: [{ id: 1, status: 'live', episodes: 3 }, { id: 2, status: 'live', episodes: 3 }, { id: 3, status: 'soon', episodes: 0 }] }) }, async (app) => {
  const b = app.browser();
  await b.buy();
  const dup = await b.checkout({ plan: 'season', season: 1 });
  assert.deepEqual([dup.status, dup.json.error], [409, 'already_unlocked']);
  const s2 = await b.buy({ plan: 'season', season: 2 });
  assert.deepEqual([s2.json.fresh, s2.json.code], [false, null]);
  assert.deepEqual((await b.me()).seasons.map((x) => x.season), [1, 2]);
  assert.equal(n(app.db, 'SELECT COUNT(*) n FROM codes'), 1); assert.equal(n(app.db, 'SELECT COUNT(*) n FROM devices'), 1);
  const pts = await b.buy({ plan: 'points', pack: 0 });
  assert.equal(pts.json.fresh, false);
  assert.equal((await b.me()).points, 50 + 50 + 500);
}));

test('【内容3】未上线的季不能买；三季通票默认不上架，开关打开后：已上线季解锁、未上线季预付、上线后无需任何操作就能看', withApp({}, async (app) => {
  const b = app.browser();
  assert.deepEqual([(await b.checkout({ plan: 'season', season: 2 })).json.error, (await b.checkout({ plan: 'season', season: 3 })).json.error], ['not_for_sale', 'not_for_sale']);
  for (const plan of ['pass', 'pass_points']) assert.deepEqual([(await b.checkout({ plan })).status, (await b.checkout({ plan })).json.error], [409, 'not_for_sale']);
  assert.equal((await b.checkout({ plan: 'nonsense' })).status, 400);
  assert.equal(n(app.db, 'SELECT COUNT(*) n FROM orders'), 0, '被拒的请求不留订单');
  assert.equal((await b.req('GET', '/api/catalog')).json.catalog.pass, null, '页面拿不到通票价格 = 不显示入口');
  // 打开开关
  const on = await boot({ config: cfg({ passEnabled: true }) });
  try {
    const c = on.browser();
    assert.equal((await c.req('GET', '/api/catalog')).json.catalog.pass.cents, 12800);
    const r = await c.buy({ plan: 'pass_points' });
    assert.deepEqual((await c.me()).seasons, [{ season: 1, status: 'active' }, { season: 2, status: 'prepaid' }, { season: 3, status: 'prepaid' }]);
    assert.equal((await c.me()).points, 2500);
    assert.equal(r.json.amountCents, 16800);
    assert.equal(on.db.prepare("SELECT amount_cents FROM orders").get().amount_cents, 16800);
  } finally { on.close(); }
  // 补差价：已买第 1 季再买通票 = 通票价 − 单季价
  const diff = await boot({ config: cfg({ passEnabled: true }) });
  try { const c = diff.browser(); await c.buy(); const q = await c.checkout({ plan: 'pass' }); assert.equal(q.json.amountCents, 12800 - 1800); } finally { diff.close(); }
}));

test('【内容3】预付的季上线后无需任何操作就能看：配置里把第 2 季改成 live、传上视频，买了通票的浏览器直接可播，没买的仍然 403', async () => {
  const config = cfg({ passEnabled: true });
  const app = await boot({ config });
  try {
    const b = app.browser();
    await b.buy({ plan: 'pass' });
    assert.equal(await b.video(2, 2), 404, '第 2 季未上线：没有这个视频，不是 403 也不是 206');
    config.seasons[1] = { id: 2, status: 'live', episodes: 3 };
    const f = videoPath(app.dir, 2, 2, 'hevc'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.alloc(2000, 7));
    assert.equal(await b.video(2, 2), 206, '上线当天：已预付的用户不需要任何操作');
    assert.equal(await app.browser('10.20.0.1').video(2, 2), 403, '没买的人：403');
    assert.equal(await b.video(3, 2), 404, '第 3 季还没上线');
  } finally { app.close(); }
});

test('点数包：同一支付流程，入账写 points_ledger（只追加、幂等）；没激活过的浏览器买点数也会拿到码；金额取自配置', withApp({}, async (app) => {
  const b = app.browser();
  const r = await b.buy({ plan: 'points', pack: 2 });
  assert.equal(r.json.amountCents, 12800); assert.equal(r.json.fresh, true); assert.deepEqual(r.json.seasons, []);
  assert.equal((await b.me()).points, 2200);
  const row = app.db.prepare('SELECT * FROM points_ledger').get();
  assert.deepEqual([row.kind, row.delta_milli, row.idem_key.startsWith('order:')], ['purchase', 2_200_000, true]);
  assert.throws(() => app.db.prepare('UPDATE points_ledger SET delta_milli = 1').run(), /append-only/);
  assert.throws(() => app.db.prepare('DELETE FROM points_ledger').run(), /append-only/);
  for (let i = 0; i < 3; i++) await app.notify(app.pay.fake.notifyForm(r.orderNo));
  assert.equal(n(app.db, 'SELECT COUNT(*) n FROM points_ledger'), 1);
  assert.equal((await b.checkout({ plan: 'points', pack: 9 })).json.error, 'bad_pack');
  const c = await b.checkout({ plan: 'points', pack: 0 });
  assert.equal(c.json.amountCents, 3800);
  // 价格是配置：改配置，新订单金额跟着变；已建订单按快照发放
  app.config.prices.points_packs[0] = { cents: 4000, points: 600 };
  const d = await app.browser().checkout({ plan: 'points', pack: 0 }); assert.equal(d.json.amountCents, 4000);
  await b.pay(c.json && { orderNo: c.json.orderNo }); await b.poll();
  assert.equal((await b.me()).points, 2200 + 500, '旧订单按建单时的 500 点发放');
}));

test('退款：该订单的季权益回到已退款（视频 403）、点数按买入额与余额取小扣回、码上没有别的权益时码失效；其他订单的权益仍在', withApp({ config: cfg({ seasons: [{ id: 1, status: 'live', episodes: 3 }, { id: 2, status: 'live', episodes: 3 }, { id: 3, status: 'soon', episodes: 0 }] }) }, async (app) => {
  const b = app.browser();
  const s1 = await b.buy(), s2 = await b.buy({ plan: 'season', season: 2 });
  assert.equal(await b.video(1, 2), 206);
  const out = await adminRefund(app.db, app.pay.channel, { orderNo: s1.orderNo });
  assert.equal(out.status, 'refunded'); assert.equal(out.revoked, false);
  assert.equal(await b.video(1, 2), 403, '退款的季回到仅试看');
  assert.deepEqual((await b.me()).seasons.map((x) => x.season), [2], '另一单的权益仍在');
  assert.equal((await b.me()).points, 50, '本单赠的 50 点扣回，另一单的 50 点还在');
  assert.equal((await adminRefund(app.db, app.pay.channel, { orderNo: s1.orderNo })).status, 'already_refunded');
  const pack = await b.buy({ plan: 'points', pack: 0 });
  const last = await adminRefund(app.db, app.pay.channel, { orderNo: s2.orderNo });
  assert.equal(last.revoked, false, '还有点数余额：码不失效');
  assert.equal(await b.video(2, 2), 403, '第 2 季也退了');
  assert.deepEqual([(await b.me()).seasons.length, (await b.me()).points], [0, 500], '两季都退了，只剩买点数的 500');
  const final = await adminRefund(app.db, app.pay.channel, { orderNo: pack.orderNo });
  assert.deepEqual([final.revoked, final.pointsTakenMilli], [true, 500_000], '没有任何权益也没有余额：码失效');
  assert.deepEqual(await b.me(), { activated: false, seasons: [] });
  assert.equal(await b.video(1, 2), 403);
  assert.equal((await adminRefund(app.db, app.pay.channel, { orderNo: 'NOSUCHORDER1' })).status, 'not_found');
  // 退款订单不能再用订单号找回
  assert.equal((await app.browser('10.9.9.9').recover(s1.orderNo)).status, 404);
}));

// ---------- 激活码与设备 ----------

const issueCode = async (app, seasons = 1) => { const { issue } = await import('../../server/admin.mjs'); return issue(app.db, { seasons: [seasons], points: 0 }); };

test('【激活4】未付费、什么都没创建的浏览器可以直接输入激活码激活，不必先付款', withApp({}, async (app) => {
  const { code } = await issueCode(app);
  const b = app.browser();
  assert.deepEqual(await b.me(), { activated: false, seasons: [] });
  const r = await b.activate(code);
  assert.equal(r.status, 200);
  assert.equal(await b.video(1, 2), 206);
  const me = await b.me();
  assert.equal(me.devices.length, 1); assert.equal(me.devices[0].name, 'Chrome · macOS'); assert.equal(me.devices[0].current, true); assert.equal(me.deviceLimit, 3);
  assert.equal(n(app.db, 'SELECT COUNT(*) n FROM orders WHERE plan != \'dev\''), 0);
}));

test('【激活2】两台设备同时抢最后一个空位（并发请求）：恰好一台成功，另一台得到确定的「设备已满」', withApp({}, async (app) => {
  const { code } = await issueCode(app);
  await app.browser().activate(code); await app.browser().activate(code);
  for (let round = 0; round < 5; round++) {
    const fresh = Array.from({ length: 4 }, (_, i) => app.browser(`10.1.${round}.${i}`));
    const res = await Promise.all(fresh.map((x) => x.activate(code)));
    const ok = res.filter((r) => r.status === 200).length;
    assert.equal(ok, round === 0 ? 1 : 0, `第 ${round} 轮`);
    assert.ok(res.every((r) => [200, 409].includes(r.status)));
    assert.equal(n(app.db, 'SELECT COUNT(*) n FROM devices WHERE removed_at IS NULL'), 3);
    if (round === 0) assert.equal(res.filter((r) => r.status === 409).length, 3);
  }
}));

test('【激活2】真并发：8 个独立进程同一时刻抢同一个码的最后一个空位，恰好 1 个成功、7 个得到设备已满，库里恰好 2 个绑定', async () => {
  const { raceActivate } = await import('./race.mjs');
  const { issue } = await import('../../server/admin.mjs');
  const { activate } = await import('../../server/store.mjs');
  for (let round = 0; round < 3; round++) {   // 多跑几轮：竞态不是每次都触发
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'maomao-race-')), 'x.sqlite');
    const db = openDb(file); migrate(db);
    const { code } = issue(db, { seasons: [1] });
    assert.equal(activate(db, { code, deviceLimit: 2 }).status, 'ok');
    const res = await raceActivate({ file, code, limit: 2, n: 8 });
    assert.deepEqual(res.map((r) => r.status).sort(), ['full', 'full', 'full', 'full', 'full', 'full', 'full', 'ok'], `第 ${round} 轮`);
    assert.equal(n(db, 'SELECT COUNT(*) n FROM devices WHERE removed_at IS NULL'), 2);
    db.close();
  }
});

test('【激活2】超设备上限：第 4 台得到设备列表（无令牌）；选一台移除后激活成功，被移除的那台立刻失效', withApp({}, async (app) => {
  const { code } = await issueCode(app);
  const [a, b, c, d] = ['10.2.0.1', '10.2.0.2', '10.2.0.3', '10.2.0.4'].map((ip) => app.browser(ip));
  for (const x of [a, b, c]) assert.equal((await x.activate(code)).status, 200);
  const full = await d.activate(code);
  assert.equal(full.status, 409); assert.equal(full.json.status, 'full'); assert.equal(full.json.devices.length, 3);
  assert.ok(!full.text.includes(b.device), '设备列表里没有任何设备令牌');
  assert.equal(await d.video(1, 2), 403);
  const victim = full.json.devices[1].id;
  const ok = await d.activate(code, { remove_device_id: victim });
  assert.equal(ok.status, 200);
  const states = await Promise.all([a, b, c].map((x) => x.video(1, 2)));
  assert.deepEqual(states.sort(), [206, 206, 403], '恰好被移除的那台失效');
  assert.equal(n(app.db, 'SELECT COUNT(*) n FROM devices WHERE removed_at IS NULL'), 3);
  assert.equal(await d.video(1, 2), 206);
  // 不能移除一个不属于这个码的设备
  const other = await issueCode(app);
  const [e, f, g] = [1, 2, 3].map((i) => app.browser(`10.3.0.${i}`)); for (const x of [e, f, g]) await x.activate(other.code);
  const h = app.browser('10.3.0.9');
  const bad = await h.activate(other.code, { remove_device_id: full.json.devices[0].id });
  assert.equal(bad.status, 409, '传别的码的设备 id：当作没指定，仍然是设备已满');
  assert.equal(n(app.db, 'SELECT COUNT(*) n FROM devices WHERE removed_at IS NULL'), 6);
}));

test('换绑频率：每码滚动 30 天最多换绑 3 次，第 4 次被拒并告知多久后可再换；已绑设备不受影响；窗口滑过后恢复；本机解绑同样计次', withApp({}, async (app) => {
  const { code } = await issueCode(app);
  const [a, b, c] = [1, 2, 3].map((i) => app.browser(`10.4.0.${i}`)); for (const x of [a, b, c]) await x.activate(code);
  const swap = async (ip, i) => { const n2 = app.browser(ip); const full = await n2.activate(code); assert.equal(full.status, 409); const victim = full.json.devices[0].id; const r = await n2.activate(code, { remove_device_id: victim }); return { n2, r }; };
  let last;
  for (let i = 0; i < 3; i++) { last = await swap(`10.4.1.${i}`); assert.equal(last.r.status, 200, `第 ${i + 1} 次换绑`); app.clock.t += DAY; }
  const four = await swap('10.4.1.9');
  assert.equal(four.r.status, 429); assert.equal(four.r.json.reason, 'rebind');
  assert.ok(four.r.json.retry_after > 26 * 86400 && four.r.json.retry_after <= 27 * 86400, `retry_after=${four.r.json.retry_after}`);
  assert.equal(await last.n2.video(1, 2), 206, '被限制的只是「移除」，已绑设备继续用');
  assert.equal((await last.n2.me()).rebind.left, 0);
  // 本机解绑也计次：同样被拒，且设备仍然绑着
  const un = await last.n2.unbind(code);
  assert.equal(un.status, 429); assert.equal(await last.n2.video(1, 2), 206);
  // 窗口滑过第一次换绑之后恢复一次额度
  app.clock.t += 28 * DAY;
  const again = await swap('10.4.1.10'); assert.equal(again.r.status, 200);
}));

test('【激活3】解绑本设备：必须出示本设备的激活码（没复制保存过的人解不了）；解绑后码仍有效，任何设备可重新激活', withApp({}, async (app) => {
  const { code } = await issueCode(app);
  const b = app.browser(); await b.activate(code);
  assert.equal((await b.unbind('')).status, 400); assert.equal((await b.unbind('AAAA-AAAA-AAAA-AAAA')).status, 400);
  assert.equal((await b.req('POST', '/api/unbind', { json: {} })).status, 400);
  assert.equal(await b.video(1, 2), 206, '没出示正确的码：仍然绑定');
  assert.equal((await app.browser('10.5.0.2').unbind(code)).status, 400, '没绑定的浏览器不能解绑');
  const ok = await b.unbind(code.toLowerCase().replace(/-/g, ' '));
  assert.equal(ok.status, 200);
  assert.ok(!b.device, '本地令牌被清除');
  assert.equal(await b.video(1, 2), 403, '回到试看状态');
  assert.equal(n(app.db, 'SELECT COUNT(*) n FROM devices WHERE removed_at IS NULL'), 0, '设备从服务端列表消失');
  const other = app.browser('10.5.0.3');
  assert.equal((await other.activate(code)).status, 200); assert.equal(await other.video(1, 2), 206);
  assert.equal((await b.activate(code)).status, 200, '原设备也能重新激活');
}));

test('【激活5】输错码：提示文案完全相同（不存在 / 已失效 / 格式错），连续 5 次后冷却 15 分钟，冷却中继续提交不会延长冷却；成功会清零', withApp({}, async (app) => {
  const { code, orderNo } = await issueCode(app);
  const revoked = await issueCode(app); app.db.prepare("UPDATE codes SET status = 'revoked' WHERE id = 2").run();
  void orderNo;
  const b = app.browser('10.6.0.1');
  const wrong = [await b.activate('AAAA-AAAA-AAAA-AAAA'), await b.activate(revoked.code), await b.activate('hello'), await b.activate(12345)];
  assert.deepEqual(wrong.map((r) => [r.status, r.text]).filter((x, i, all) => i === 0 || x[1] !== all[0][1]).length, 1, '回答逐字相同');
  assert.ok(wrong.every((r) => r.status === 400 && r.json.status === 'invalid'));
  assert.equal((await b.activate('BBBB-BBBB-BBBB-BBBB')).status, 400);   // 第 5 次错
  const l1 = await b.activate(code);
  assert.equal(l1.status, 429, '冷却中：连正确的码也不处理'); assert.equal(l1.json.status, 'limited');
  assert.ok(l1.json.retry_after > 14 * 60 && l1.json.retry_after <= 15 * 60);
  app.clock.t += 5 * MIN;
  for (let i = 0; i < 4; i++) assert.equal((await b.activate('CCCC-CCCC-CCCC-CCCC')).status, 429);
  const l2 = await b.activate(code);
  assert.ok(l2.json.retry_after <= l1.json.retry_after - 5 * 60 + 1, '提交 4 次之后冷却没有被拖长');
  app.clock.t += 10 * MIN + 2000;
  assert.equal((await b.activate(code)).status, 200, '冷却结束');
  // 成功清零：之后又能错 4 次不被限制
  const c = app.browser('10.6.0.2'); for (let i = 0; i < 4; i++) assert.equal((await c.activate('DDDD-DDDD-DDDD-DDDD')).status, 400);
  assert.equal((await c.activate(code)).status, 200);
  for (let i = 0; i < 4; i++) assert.equal((await c.activate('DDDD-DDDD-DDDD-DDDD')).status, 400);
}));

test('【激活5】同一 IP 每小时最多 20 次错误（换浏览器、不带 cookie 也一样）；一小时后恢复', withApp({}, async (app) => {
  const { code } = await issueCode(app);
  for (let i = 0; i < 20; i++) assert.equal((await app.browser('10.7.0.1').activate(`ZZZZ-ZZZZ-ZZZZ-${String(1000 + i)}`)).status, 400);
  const r = await app.browser('10.7.0.1').activate(code);
  assert.equal(r.status, 429);
  assert.equal((await app.browser('10.7.0.2').activate(code)).status, 200, '别的 IP 不受影响');
  app.clock.t += 61 * MIN;
  assert.equal((await app.browser('10.7.0.1').activate(code)).status, 200);
}));

test('60 天没用过的绑定自动释放，不计换绑；/api/me 访问会刷新最近使用时间', withApp({}, async (app) => {
  const { code } = await issueCode(app);
  const [a, b, c] = [1, 2, 3].map((i) => app.browser(`10.8.0.${i}`)); for (const x of [a, b, c]) await x.activate(code);
  app.clock.t += 40 * DAY; await a.me();   // a 一直在用
  app.clock.t += 21 * DAY;                // b、c 已 61 天没用
  const d = app.browser('10.8.1.1');
  const r = await d.activate(code);
  assert.equal(r.status, 200, '幽灵设备被自动释放，新设备直接进');
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM devices WHERE removed_reason = 'stale'"), 2);
  assert.equal((await d.me()).rebind.used, 0);
  assert.equal(await a.video(1, 2), 206); assert.equal(await b.video(1, 2), 403);
}));

test('【B2】这台浏览器原来绑着别的码，再输入另一个码：原码还有换绑额度才释放（计一次），额度用完就保留原绑定——不能靠切码腾位', withApp({}, async (app) => {
  const x = await issueCode(app), y = await issueCode(app);
  const b = app.browser(); await b.activate(x.code); await b.activate(y.code);
  assert.deepEqual([n(app.db, 'SELECT COUNT(*) n FROM devices WHERE code_id = 1 AND removed_at IS NULL'), n(app.db, 'SELECT COUNT(*) n FROM devices WHERE code_id = 2 AND removed_at IS NULL')], [0, 1], '额度够：释放原绑定');
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM devices WHERE code_id = 1 AND removed_reason = 'self'"), 1, '并计入原码的换绑');
}));

// ---------- 订单号找回（D19） ----------

test('【找回 D19】订单号找回：作废旧码、签发新码并绑定当前设备；旧码和旧设备立刻失效；权益与点数保留；库里仍然没有明文；记审计', withApp({}, async (app) => {
  const owner = app.browser('10.9.0.1');
  const bought = await owner.buy();
  const oldCode = bought.json.code;
  const second = app.browser('10.9.0.2'); await second.activate(oldCode);
  const lost = app.browser('10.9.0.3');   // 换了新电脑，旧浏览器没了
  const r = await lost.recover(bought.orderNo.toLowerCase().replace(/(.{4})/g, '$1 '));
  assert.equal(r.status, 200);
  assert.match(r.json.code, /^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/); assert.notEqual(r.json.code, oldCode);
  assert.deepEqual(r.json.seasons, [{ season: 1, status: 'active' }]);
  assert.equal(await lost.video(1, 2), 206, '当前设备已绑定新码');
  assert.equal((await lost.me()).points, 50, '点数跟着码走，没丢');
  assert.equal((await app.browser('10.9.0.4').activate(oldCode)).status, 400, '旧码作废，且回答和「码不存在」一样');
  assert.equal(await owner.video(1, 2), 403); assert.equal(await second.video(1, 2), 403, '旧码绑定的设备需要用新码重新激活');
  assert.equal((await owner.activate(r.json.code)).status, 200);
  assert.equal(await owner.video(1, 2), 206);
  assert.equal((await lost.me()).devices.length, 2);
  // 没有明文，没有「显示旧码」的接口
  assert.ok(!JSON.stringify(app.db.prepare('SELECT * FROM codes').all()).includes(plain(r.json.code)));
  assert.equal(app.db.prepare('SELECT code_hash FROM codes').get().code_hash, hashCode(plain(r.json.code)));
  // 审计：记了结果与被移除的设备数，不含码与订单令牌
  const a = app.db.prepare("SELECT * FROM audit_log WHERE action = 'recover'").all();
  assert.equal(a.length, 1); assert.equal(a[0].outcome, 'ok'); assert.equal(JSON.parse(a[0].detail).removedDevices, 2); assert.ok(a[0].ip_hash && !a[0].ip_hash.includes('10.9'));
  assert.ok(!JSON.stringify(app.db.prepare('SELECT * FROM audit_log').all()).includes(plain(r.json.code)));
  // 找回不占换绑次数
  assert.equal((await lost.me()).rebind.used, 0);
}));

test('【找回 D19】付款后还没领取（关了页面、清了缓存）也能用订单号找回；订单随后是已领取', withApp({}, async (app) => {
  const b = app.browser('10.10.0.1');
  const c = await b.checkout({ plan: 'season', season: 1 }); await b.pay();
  const fresh = app.browser('10.10.0.2');
  const r = await fresh.recover(c.json.orderNo);
  assert.equal(r.status, 200); assert.equal(await fresh.video(1, 2), 206);
  assert.equal(app.db.prepare('SELECT status FROM orders').get().status, 'claimed');
  // 原浏览器稍后回来轮询：已领取，不再有第二个码
  const p = await b.poll(); assert.deepEqual([p.json.status, p.json.fresh], ['claimed', false]);
  assert.equal(n(app.db, 'SELECT COUNT(*) n FROM codes'), 1);
}));

test('【找回 D19】限频：每订单 24 小时成功 1 次（第 2 次被拒且不改码）；每 IP 每小时 10 次；未付款 / 不存在 / 已退款的订单回答完全相同', withApp({}, async (app) => {
  const owner = app.browser('10.11.0.1');
  const bought = await owner.buy();
  const first = app.browser('10.11.0.2');
  const r1 = await first.recover(bought.orderNo); assert.equal(r1.status, 200);
  const second = app.browser('10.11.0.3');
  const r2 = await second.recover(bought.orderNo);
  assert.equal(r2.status, 429); assert.equal(r2.json.reason, 'order_cooldown'); assert.ok(r2.json.retry_after > 23 * 3600 && r2.json.retry_after <= 24 * 3600);
  assert.equal(await second.video(1, 2), 403);
  assert.equal(await first.video(1, 2), 206, '被拒的找回不会作废刚签发的新码');
  assert.equal((await app.browser('10.11.0.4').activate(r1.json.code)).status, 200);
  app.clock.t += 3600_000; assert.equal((await app.browser('10.11.0.5').recover(bought.orderNo)).status, 429, '冷却是 24 小时');
  app.clock.t += 23 * 3600_000 + 1000;
  const r3 = await app.browser('10.11.0.6').recover(bought.orderNo); assert.equal(r3.status, 200, '24 小时后可再次找回');
  assert.notEqual(r3.json.code, r1.json.code);
  // 统一的「没找到」
  const unpaid = await app.browser('10.11.1.1').checkout({ plan: 'points', pack: 0 });
  const refunded = await app.browser('10.11.1.2').buy(); await adminRefund(app.db, app.pay.channel, { orderNo: refunded.orderNo });
  const probe = app.browser('10.11.2.1');
  const bodies = await Promise.all(['ABCDEFGHJKMN', unpaid.json.orderNo, refunded.orderNo, 'short', ''].map(async (o) => { const r = await probe.recover(o); return [r.status, r.text]; }));
  assert.ok(bodies.every((b) => b[0] === 404 && b[1] === bodies[0][1]), JSON.stringify(bodies));
}));

test('【找回 D19】同一 IP 每小时最多 10 次找回尝试（无论对错）；超限期间继续提交不延长；一小时后恢复', withApp({}, async (app) => {
  const bought = await app.browser('10.12.0.1').buy();
  const att = app.browser('10.12.9.9');
  for (let i = 0; i < 10; i++) assert.equal((await att.recover('ABCDEFGHJKM' + 'ABCDEFGHJKMNPQRSTVWXYZ'[i])).status, 404);
  const l = await att.recover(bought.orderNo);
  assert.equal(l.status, 429); assert.equal(l.json.status, 'limited');
  app.clock.t += 30 * MIN;
  for (let i = 0; i < 3; i++) assert.equal((await att.recover(bought.orderNo)).status, 429);
  const l2 = await att.recover(bought.orderNo);
  assert.ok(l2.json.retry_after <= l.json.retry_after - 30 * 60 + 1);
  app.clock.t += 31 * MIN;
  assert.equal((await att.recover(bought.orderNo)).status, 200);
  assert.equal((await app.browser('10.12.8.8').recover(bought.orderNo)).status, 429, '这时是订单冷却，不是 IP');
  assert.ok(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE action = 'recover'") >= 12, '每次尝试都有审计');
}));

test('审计日志只追加（触发器拒绝 UPDATE / DELETE）；日志与响应里没有激活码、订单令牌、设备令牌', async () => {
  const app = await boot();
  const lines = []; const orig = process.stdout.write.bind(process.stdout);
  process.stdout.write = (c, ...a) => { lines.push(String(c)); return orig(c, ...a); };
  try {
    const b = app.browser();
    const bought = await b.buy();
    await app.browser('10.13.0.1').activate('AAAA-AAAA-AAAA-AAAA');
    await app.browser('10.13.0.2').recover(bought.orderNo);
    assert.throws(() => app.db.prepare("UPDATE audit_log SET outcome = 'x'").run(), /append-only/);
    assert.throws(() => app.db.prepare('DELETE FROM audit_log').run(), /append-only/);
    const out = lines.join('');
    for (const secret of [plain(bought.json.code), bought.json.code, b.device ?? '~']) assert.ok(!out.includes(secret));
    assert.ok(!out.includes('PRIVATE KEY') && !out.includes('whsec_'));
  } finally { process.stdout.write = orig; app.close(); }
});

test('/api/catalog 暴露价目（来自配置）与支付开关；模拟付款入口只在 mock 模式存在，且只接受已创建的订单', withApp({}, async (app) => {
  const cat = (await app.browser().req('GET', '/api/catalog')).json;
  assert.deepEqual([cat.payment.enabled, cat.payment.mock, cat.payment.default, cat.payment.methods.map((m) => [m.id, m.label, m.flow, m.currency])], [true, true, 'alipay_f2f', [['alipay_f2f', '支付宝', 'qr', 'cny'], ['stripe_checkout', '银行卡（Stripe）', 'redirect', 'cny']]]);
  assert.equal(cat.catalog.seasonCents, 1800); assert.equal(cat.catalog.packs.length, 3); assert.equal(cat.status, 'proposed'); assert.equal(cat.freeEpisode, 1);
  assert.deepEqual(cat.seasons.map((s) => [s.id, s.status]), [[1, 'live'], [2, 'soon'], [3, 'soon']]);
  const b = app.browser();
  assert.equal((await b.req('POST', '/api/dev/mock-pay', { json: { order_no: 'ABCDEFGHJKMN' } })).status, 404);
  const c = await b.checkout({ plan: 'season', season: 1 });
  assert.equal((await b.req('POST', '/api/dev/mock-pay', { json: { order_no: c.json.orderNo } })).status, 200);
  assert.equal((await b.poll()).json.status, 'claimed');
}));

test('通道下单失败（支付宝未签约 ACQ.ACCESS_FORBIDDEN）：用户只看到「暂时不可用」，不泄露通道细节；订单作废；通道告警；下次下单成功后告警解除', withApp({}, async (app) => {
  const b = app.browser();
  app.pay.fake.createOverride.push({ code: '40004', msg: 'Business Failed', sub_code: 'ACQ.ACCESS_FORBIDDEN', sub_msg: '无权限使用该产品' });
  const r = await b.checkout({ plan: 'season', season: 1 });
  assert.deepEqual([r.status, r.json], [503, { status: 'unavailable' }]);
  assert.ok(!r.text.includes('ACCESS_FORBIDDEN') && !r.text.includes('alipay'));
  assert.ok(activeAlerts(app.db).some((a) => a.kind === 'channel_error:alipay_f2f'));
  assert.ok(app.db.prepare('SELECT abandoned_at FROM orders').get().abandoned_at);
  assert.equal((await b.checkout({ plan: 'season', season: 1 })).status, 200);
  assert.ok(!activeAlerts(app.db).some((a) => a.kind === 'channel_error:alipay_f2f'));
  app.pay.fake.failNetwork.add('alipay.trade.precreate');
  assert.equal((await b.checkout({ plan: 'points', pack: 0 })).status, 503);
}));

test('设备名从 User-Agent 推出，只用于设备列表', async () => {
  const { deviceNameFromUa } = await import('../../server/api.mjs');
  assert.equal(deviceNameFromUa(UA), 'Chrome · macOS');
  assert.equal(deviceNameFromUa('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'), 'Safari · iOS');
  assert.equal(deviceNameFromUa('Mozilla/5.0 (Windows NT 10.0) Chrome/130 Edg/130'), 'Edge · Windows');
  assert.equal(deviceNameFromUa(''), '浏览器');
});

// ---------- 真实入口 server.mjs ----------
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
async function runServer(env) {
  const sock = newSock();
  const full = { ...process.env, MAOMAO_SOCKET: sock, ...env }; for (const k of Object.keys(full)) if (full[k] === undefined) delete full[k];
  const child = spawn(process.execPath, ['--experimental-sqlite', '--disable-warning=ExperimentalWarning', path.join(root, 'server.mjs')], { env: full, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { out += d; });
  for (let i = 0; i < 100 && !/"event":"start"/.test(out); i++) { if (child.exitCode !== null) throw new Error('server exited: ' + out); await new Promise((r) => setTimeout(r, 50)); }
  return { base: sock + '#', logs: () => out, stop: () => child.kill() };
}

test('server.mjs 真实入口：配了数据目录页面才启用付费墙（meta=on）；买 → 模拟付款 → 领取 → 第 2 集；没配则页面与以前一样（meta=off，没有 API）；默认没有支付通道', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maomao-srv-'));
  const f = videoPath(dir, 1, 2, 'hevc'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.alloc(3000, 2));
  const get = async (base, p, init) => { const r = await fetch(base + p, init); return { r, text: Buffer.from(await r.arrayBuffer()).toString() }; };
  const s = await runServer({ MAOMAO_DATA_DIR: dir, MAOMAO_PAYMENT: 'mock', VIDEO: path.join(dir, 'none.mp4') });
  try {
    assert.match((await get(s.base, '/')).text, /<meta name="jpl-paywall" content="on">/);
    assert.match((await get(s.base, '/paywall.js')).text, /jpl-paywall/);
    const create = JSON.parse((await get(s.base, '/api/orders', { method: 'POST', body: JSON.stringify({ plan: 'season', season: 1 }) })).text);
    assert.equal((await get(s.base, '/api/dev/mock-pay', { method: 'POST', body: JSON.stringify({ order_no: create.orderNo }) })).r.status, 200);
    const poll = await get(s.base, `/api/orders/${create.orderNo}`, { headers: { 'x-order-token': create.orderToken } });
    assert.equal(JSON.parse(poll.text).fresh, true);
    const cookie = poll.r.headers.getSetCookie()[0].split(';')[0];
    assert.equal((await get(s.base, ep(1, 2), { headers: { cookie, range: 'bytes=0-3' } })).r.status, 206);
    assert.doesNotMatch(s.logs(), /maomao_device|PRIVATE KEY|whsec_/);
  } finally { s.stop(); }
  const off = await runServer({ MAOMAO_DATA_DIR: dir, MAOMAO_PAYMENT: undefined, VIDEO: path.join(dir, 'none.mp4') });
  try {
    assert.equal((await get(off.base, '/api/orders', { method: 'POST', body: JSON.stringify({ plan: 'season', season: 1 }) })).r.status, 503, '默认没有支付通道');
    assert.equal((await get(off.base, '/pay/alipay/notify', { method: 'POST', body: 'a=b' })).r.status, 404, '没有通道：回调路由不存在');
  } finally { off.stop(); }
  const plain = await runServer({ MAOMAO_DATA_DIR: undefined, VIDEO: path.join(dir, 'none.mp4') });
  try {
    assert.match((await get(plain.base, '/')).text, /<meta name="jpl-paywall" content="off">/);
    assert.equal((await get(plain.base, '/api/catalog')).r.status, 404);
  } finally { plain.stop(); }
});

// =====================================================================================================
// M3 评审修复（docs/review/m3-review.md B1–B8、R1–R5）的回归测试。每条在修复前都会红。
// =====================================================================================================
import { sweepTick, apiFromEnv } from '../../server/index.mjs';
import { raiseAlert } from '../../server/payments/alerts.mjs';
import { testKeys } from '../../server/payments/fake-alipay.mjs';

const idOf = async (x) => (await x.me()).devices.find((d) => d.current).id;
// 把一个码绑满 3 台，再用「设备已满时移除别的设备」把换绑额度（30 天 3 次）用完；keep 是不能被移除的那台浏览器。返回仍绑定的浏览器
async function bindAndExhaust(app, code, ipBase, keep = null) {
  const bound = [], ids = [];
  const add = async (x) => { bound.push(x); ids.push(await idOf(x)); };
  if (keep) await add(keep);
  for (let i = 0; bound.length < 3; i++) { const x = app.browser(`${ipBase}.${i + 1}`); assert.equal((await x.activate(code)).status, 200); await add(x); }
  const keepId = keep ? ids[0] : null;
  for (let i = 0; i < 3; i++) {
    const nb = app.browser(`${ipBase}.${20 + i}`);
    const full = await nb.activate(code); assert.equal(full.status, 409);
    const victim = full.json.devices.find((d) => d.id !== keepId);
    assert.equal((await nb.activate(code, { remove_device_id: victim.id })).status, 200);
    const at = ids.indexOf(victim.id); bound.splice(at, 1); ids.splice(at, 1); await add(nb);
  }
  return bound;
}
const activeDevices = (app, codeId) => n(app.db, 'SELECT COUNT(*) n FROM devices WHERE code_id = ? AND removed_at IS NULL', codeId);
const codeIdOf = (app, code) => app.db.prepare('SELECT id FROM codes WHERE code_hash = ?').get(hashCode(plain(code))).id;

test('【B1】权益按订单记录：单季 + 通票，退通票不撤销单季；先退单季，通票里的同一季仍然有效；全退后才回到仅试看', withApp({ config: cfg({ passEnabled: true }) }, async (app) => {
  const b = app.browser();
  await b.buy(); const pass = await b.buy({ plan: 'pass' });
  assert.equal(n(app.db, 'SELECT COUNT(*) n FROM entitlement_grants'), 4, '单季 1 行 + 通票 3 行');
  assert.equal((await adminRefund(app.db, app.pay.channel, { orderNo: pass.orderNo })).status, 'refunded');
  assert.deepEqual((await b.me()).seasons, [{ season: 1, status: 'active' }], '退通票：第 1 季是另一单买的，仍然有效；预付的第 2、3 季随通票撤销');
  assert.equal(await b.video(1, 2), 206);
  const b2 = app.browser('10.40.0.2'), s1b = await b2.buy(), pass2 = await b2.buy({ plan: 'pass' });
  await adminRefund(app.db, app.pay.channel, { orderNo: s1b.orderNo });
  assert.deepEqual((await b2.me()).seasons.map((x) => [x.season, x.status]), [[1, 'active'], [2, 'prepaid'], [3, 'prepaid']], '先退单季：通票里的第 1 季还在');
  assert.equal(await b2.video(1, 2), 206);
  await adminRefund(app.db, app.pay.channel, { orderNo: pass2.orderNo });
  assert.equal(await b2.video(1, 2), 403, '两单都退了才回到仅试看');
}));

test('【B1】同一季重复付款（两个标签页各建一单都付了）：两笔都入账不覆盖，记审计并告警；退哪一笔都不会误撤另一笔的权益', withApp({}, async (app) => {
  const two = async (b) => {
    await b.buy({ plan: 'points', pack: 0 });   // 先激活，之后两张单都挂在这个码上
    const o1 = await b.checkout({ plan: 'season', season: 1 }), t1 = { orderNo: o1.json.orderNo, token: o1.json.orderToken };
    b.order = null; const o2 = await b.checkout({ plan: 'season', season: 1 }), t2 = { orderNo: o2.json.orderNo, token: o2.json.orderToken };
    assert.notEqual(t1.orderNo, t2.orderNo);
    await b.pay(t1); await b.pay(t2);
    return [t1, t2];
  };
  const b = app.browser(); const [, second] = await two(b);
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE outcome = 'duplicate_season_payment'"), 1);
  assert.ok(activeAlerts(app.db).some((a) => a.kind === 'payment_anomaly' && a.message.includes('重复付款')));
  await adminRefund(app.db, app.pay.channel, { orderNo: second.orderNo });
  assert.equal(await b.video(1, 2), 206, '退第二笔：第一笔的权益还在');
  const c = app.browser('10.41.0.1'); const [first] = await two(c);
  await adminRefund(app.db, app.pay.channel, { orderNo: first.orderNo });
  assert.equal(await c.video(1, 2), 206, '退第一笔：第二笔的权益还在');
}));

test('【B2】切换激活码的三条路径（输入码 / 领取订单 / 订单号找回）都走原码的换绑额度：额度用完，原绑定保留，腾不出位', withApp({}, async (app) => {
  // 路径 1：activate。原码额度用完后，原设备去激活另一个码，原码仍然占满 3 个位
  const A = await issueCode(app), B = await issueCode(app);
  const boundA = await bindAndExhaust(app, A.code, '10.50.0');
  assert.equal((await boundA[0].activate(B.code)).status, 200);
  assert.equal(activeDevices(app, codeIdOf(app, A.code)), 3, 'activate：原绑定保留');
  assert.equal((await app.browser('10.50.9.9').activate(A.code)).status, 409, '第 4 台仍然进不去');
  // 路径 2：领取。浏览器 f 先建单（当时没激活）、付款，再激活到码 C 的最后一个位，C 的额度用完后 f 才去领取新码
  const C = await issueCode(app);
  const f = app.browser('10.51.0.1'); await f.checkout({ plan: 'season', season: 1 }); await f.pay();
  await f.activate(C.code);
  await bindAndExhaust(app, C.code, '10.51.1', f);
  const cId = codeIdOf(app, C.code), before = activeDevices(app, cId);
  const claimed = await f.poll(); assert.equal(claimed.json.fresh, true);
  assert.equal(activeDevices(app, cId), before, 'claim：额度用完，f 在 C 上的绑定不被释放');
  assert.equal((await app.browser('10.51.9.9').activate(C.code)).status, 409);
  // 路径 3：找回。浏览器 g 绑在码 D 上、D 的额度用完，g 用另一个码 E 的订单号找回
  const D = await issueCode(app);
  const g = app.browser('10.52.0.1'); await g.activate(D.code);
  await bindAndExhaust(app, D.code, '10.52.1', g);
  const E = await app.browser('10.52.2.1').buy();
  const dId = codeIdOf(app, D.code), beforeD = activeDevices(app, dId);
  assert.equal((await g.recover(E.orderNo)).status, 200);
  assert.equal(activeDevices(app, dId), beforeD, 'recover：额度用完，g 在 D 上的绑定不被释放');
  assert.equal((await app.browser('10.52.9.9').activate(D.code)).status, 409);
}));

test('【B3】退款防重：网络错误 / 网关 5xx → 结果未知并锁住，再跑只会被拒、不会再发请求；通道明确拒绝才删占位可重试；--manual 收尾；两个人同时跑只发一次', withApp({}, async (app) => {
  const calls = () => app.pay.fake.calls('alipay.trade.refund').length;
  const state = (no) => app.db.prepare("SELECT status FROM payment_events WHERE order_no = ? AND kind = 'refund'").get(no)?.status ?? null;
  const a = await app.browser('10.60.0.1').buy();
  app.pay.fake.failNetwork.add('alipay.trade.refund');
  const r1 = await adminRefund(app.db, app.pay.channel, { orderNo: a.orderNo });
  assert.equal(r1.status, 'unknown'); assert.equal(state(a.orderNo), 'unknown'); assert.equal(calls(), 1);
  app.pay.fake.failNetwork.clear();
  const r2 = await adminRefund(app.db, app.pay.channel, { orderNo: a.orderNo });
  assert.deepEqual([r2.status, r2.lock], ['locked', 'unknown']); assert.equal(calls(), 1, '锁住：没有第二次请求');
  assert.equal(app.db.prepare('SELECT status FROM orders WHERE order_no = ?').get(a.orderNo).status, 'claimed');
  const r3 = await adminRefund(app.db, app.pay.channel, { orderNo: a.orderNo, manual: true });
  assert.equal(r3.status, 'refunded'); assert.equal(state(a.orderNo), 'manual'); assert.equal(calls(), 1);
  const b = await app.browser('10.60.0.2').buy();   // 网关 502（HTTP 非 2xx）同样是未知，不是「明确失败」
  app.pay.fake.httpStatus.set('alipay.trade.refund', 502);
  assert.equal((await adminRefund(app.db, app.pay.channel, { orderNo: b.orderNo })).status, 'unknown');
  app.pay.fake.httpStatus.clear();
  assert.equal((await adminRefund(app.db, app.pay.channel, { orderNo: b.orderNo })).status, 'locked');
  const c = await app.browser('10.60.0.3').buy();   // 通道明确拒绝（业务失败子码 ACQ.TRADE_NOT_EXIST）：删占位，带中文提示，可以重试
  app.pay.fake.refundOverride = { code: '40004', sub_code: 'ACQ.TRADE_NOT_EXIST' };
  const f = await adminRefund(app.db, app.pay.channel, { orderNo: c.orderNo });
  assert.deepEqual([f.status, f.code], ['failed', 'ACQ.TRADE_NOT_EXIST']); assert.match(f.hint, /支付宝/); assert.equal(state(c.orderNo), null);
  app.pay.fake.refundOverride = null;
  assert.equal((await adminRefund(app.db, app.pay.channel, { orderNo: c.orderNo })).status, 'refunded'); assert.equal(state(c.orderNo), 'succeeded');
  const d = await app.browser('10.60.0.4').buy();   // 通道已退、本站状态没写成（进程在中间退出）：再跑只补本站状态，不再发请求
  app.db.prepare("INSERT INTO payment_events (order_no, kind, status, created_at, updated_at) VALUES (?, 'refund', 'succeeded', 'x', 'x')").run(d.orderNo);
  const before = calls();
  assert.equal((await adminRefund(app.db, app.pay.channel, { orderNo: d.orderNo })).status, 'refunded'); assert.equal(calls(), before);
  const e = await app.browser('10.60.0.5').buy(); const before2 = calls();   // 两个人同时跑
  const both = await Promise.all([adminRefund(app.db, app.pay.channel, { orderNo: e.orderNo }), adminRefund(app.db, app.pay.channel, { orderNo: e.orderNo })]);
  assert.deepEqual(both.map((x) => x.status).sort(), ['locked', 'refunded']); assert.equal(calls(), before2 + 1, '只向支付宝发了一次');
  assert.ok(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE action = 'refund'") >= 5);
}));

test('【B4】回调里多字节 UTF-8 / 超长 / 非十六进制的签名：400 而不是 500', withApp({}, async (app) => {
  const b = app.browser(); const c = await b.checkout({ plan: 'season', season: 1 });
  const good = app.pay.fake.pay(c.json.orderNo);
  for (const sign of ['中'.repeat(32), '中'.repeat(11), 'é'.repeat(32), 'g'.repeat(32), '0'.repeat(64), '\u0000'.repeat(32)]) assert.equal((await app.notify({ ...good, sign })).status, 400, JSON.stringify(sign).slice(0, 12));
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM orders WHERE status != 'created'"), 0);
  assert.equal((await app.notify(good)).status, 200);
}));

test('【B5】HEAD / 预取不会消耗一次性领取：HEAD 回 405，订单仍是已付款待领取，之后 GET 照常领到码', withApp({}, async (app) => {
  const b = app.browser(); const c = await b.checkout({ plan: 'season', season: 1 }); await b.pay();
  const head = await b.req('HEAD', `/api/orders/${c.json.orderNo}`, { headers: { 'x-order-token': c.json.orderToken } });
  assert.equal(head.status, 405);
  assert.equal(app.db.prepare('SELECT status FROM orders').get().status, 'paid', 'HEAD 没有触发领取');
  const got = await b.poll(); assert.equal(got.json.fresh, true); assert.ok(got.json.code);
}));

test('【B5】领取响应丢了可以安全重取：窗口内同一订单令牌得到同一个码和同一个设备令牌（两个标签页并发也一样）；窗口过后只能找回；设备被解绑后重取不再绑定；找回后不能再推出旧码', withApp({}, async (app) => {
  const b = app.browser(); const c = await b.checkout({ plan: 'season', season: 1 }); await b.pay();
  const [p1, p2] = await Promise.all([b.poll(), b.poll()]);   // 两个标签页并发：同一个码，只有一个设备绑定
  assert.equal(p1.json.code, p2.json.code); assert.ok(p1.json.code);
  assert.equal(activeDevices(app, 1), 1);
  const lost = app.browser('10.70.0.2'); const again = await lost.poll({ orderNo: c.json.orderNo, token: c.json.orderToken });   // 「响应丢了」：没有 cookie 的上下文用同一个订单令牌再取
  assert.deepEqual([again.json.code, again.json.replay], [p1.json.code, true]);
  assert.equal(await lost.video(1, 2), 206, '重取时拿到同一个设备令牌 cookie，立即可看');
  assert.equal(activeDevices(app, 1), 1, '没有多占一个设备位'); assert.equal(n(app.db, 'SELECT COUNT(*) n FROM codes'), 1);
  assert.equal((await lost.unbind(p1.json.code)).status, 200);   // 设备被解绑后重取：给码，但不再偷偷绑定
  const after = await app.browser('10.70.0.3').poll({ orderNo: c.json.orderNo, token: c.json.orderToken });
  assert.equal(after.json.code, p1.json.code); assert.equal(after.headers.get('set-cookie'), null); assert.equal(activeDevices(app, 1), 0);
  assert.equal((await app.browser('10.70.0.4').poll({ orderNo: c.json.orderNo, token: 'x'.repeat(22) })).status, 404, '订单令牌不对：拿不到');
  app.clock.t += 31 * MIN;   // 窗口过后：不再有明文
  const late = await app.browser('10.70.0.5').poll({ orderNo: c.json.orderNo, token: c.json.orderToken });
  assert.deepEqual([late.json.code, late.json.alreadyClaimed, late.json.attached], [null, true, false]);
  const x = app.browser('10.70.1.0'); const o = await x.checkout({ plan: 'season', season: 1 }); await x.pay(); const first = await x.poll();   // 找回之后（码已轮换）：窗口内也推不出旧码
  assert.ok(first.json.code);
  assert.equal((await app.browser('10.70.1.1').recover(o.json.orderNo)).status, 200);
  const afterRecover = await app.browser('10.70.1.2').poll({ orderNo: o.json.orderNo, token: o.json.orderToken });
  assert.deepEqual([afterRecover.json.code, afterRecover.json.alreadyClaimed], [null, true]);
}));

test('【B5】订单挂在已有的码上：领取结果是 attached（前端据此说「权益已加到现有码」），不是 alreadyClaimed', withApp({}, async (app) => {
  const b = app.browser(); await b.buy();
  const r = await b.buy({ plan: 'points', pack: 0 });
  assert.deepEqual([r.json.attached, r.json.alreadyClaimed, r.json.code], [true, false, null]);
}));

test('【B6】定时扫描：重入保护、不再有休眠检查（XorPay 专属，已移除）；通道告警 24 小时只通知一次；告警有出口（日志 + admin alerts + webhook 占位）', async () => {
  const app = await boot();
  try {
    const state = { running: false };
    assert.equal(await sweepTick(app.api, {}, state), true);
    assert.equal(await sweepTick(app.api, {}, { running: true }), false, '重入保护');
    app.clock.t += 40 * DAY; await sweepTick(app.api, {}, state);
    assert.equal(app.db.prepare("SELECT COUNT(*) n FROM ops_alerts WHERE kind LIKE '%dormant%'").get().n, 0, '没有休眠告警：它是 XorPay 专属逻辑，已移除');
    app.pay.fake.createOverride.push(...Array.from({ length: 3 }, () => ({ code: '40004', msg: 'x', sub_code: 'ACQ.ACCESS_FORBIDDEN' })));
    for (let i = 0; i < 3; i++) await app.browser(`10.30.0.${i}`).checkout({ plan: 'season', season: 1 });
    assert.equal(app.alerts.filter((a) => a.kind === 'channel_error:alipay_f2f').length, 1, '三次失败只通知一次');
    assert.equal(app.db.prepare("SELECT count FROM ops_alerts WHERE kind = 'channel_error:alipay_f2f'").get().count, 3);
    const { alertOutlet } = await import('../../server/index.mjs');
    const seen = []; const orig2 = process.stdout.write.bind(process.stdout); process.stdout.write = (c, ...a) => { seen.push(String(c)); return orig2(c, ...a); };
    try { alertOutlet({})({ kind: 'k', message: 'm' }); } finally { process.stdout.write = orig2; }
    assert.match(seen.join(''), /"event":"ops_alert".*"kind":"k"/);
    raiseAlert(app.db, 'k2', 'm2', { now: app.clock.t });
    assert.ok((await import('../../server/admin.mjs')).alerts(app.db).some((a) => a.kind === 'k2'));
  } finally { app.close(); }
});

test('【B7】CSRF：所有写接口只收同源的 application/json——text/plain、表单、跨站 Origin、Sec-Fetch-Site: cross-site 一律拒绝；回调不受影响', withApp({}, async (app) => {
  const { code } = await issueCode(app);
  const post = (p, headers, body = JSON.stringify({ code })) => fetch(app.base + p, { method: 'POST', headers: { 'cf-connecting-ip': '10.80.0.1', ...headers }, body });
  for (const p of ['/api/activate', '/api/unbind', '/api/recover', '/api/orders']) {
    assert.equal((await post(p, { 'content-type': 'text/plain' })).status, 415, p + ' text/plain');
    assert.equal((await post(p, { 'content-type': 'application/x-www-form-urlencoded' }, 'a=b')).status, 415, p + ' form');
    assert.equal((await post(p, { 'content-type': 'application/json', origin: 'https://evil.example' })).status, 403, p + ' cross origin');
    assert.equal((await post(p, { 'content-type': 'application/json', origin: 'null' })).status, 403, p + ' null origin');
    assert.equal((await post(p, { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' })).status, 403, p + ' cross-site');
    assert.equal((await post(p, { 'content-type': 'application/json', 'sec-fetch-site': 'same-site' })).status, 403, p + ' same-site（同根域名的其他子站）也不行');
  }
  assert.equal(n(app.db, 'SELECT COUNT(*) n FROM devices'), 0, '被拒的请求没有任何副作用');
  assert.equal(n(app.db, 'SELECT COUNT(*) n FROM orders WHERE plan != \'dev\''), 0);
  const host = 'maomao.example';   // 同源放行：Origin 与 Host 一致，或等于 MAOMAO_PUBLIC_URL 的源；带参数的 content-type 也认
  assert.equal((await post('/api/activate', { 'content-type': 'application/json; charset=utf-8', origin: `https://${host}`, host, 'sec-fetch-site': 'same-origin' })).status, 200);
  assert.equal((await post('/api/activate', { 'content-type': 'application/json', origin: 'https://maomao.example', host: 'internal.local', 'cf-connecting-ip': '10.80.0.2' })).status, 200, 'Origin 等于公网地址：放行（隧道改写了 Host 的情形）');
  assert.equal((await app.notify({ foo: 'x' })).status, 400, '回调走到验签（缺字段 400），而不是被 CSRF 规则拒成 415 / 403');
}));

test('【B7】/api/orders 每 IP 每小时 20 个新订单（复用与被拒的不计）；/api/unbind 每 IP 每小时 20 次失败；超限回 429', withApp({}, async (app) => {
  const x = app.browser('10.81.0.1');
  for (let i = 0; i < 20; i++) assert.equal((await x.req('POST', '/api/orders', { json: { plan: 'points', pack: 0 } })).status, 200);
  const l = await x.req('POST', '/api/orders', { json: { plan: 'points', pack: 0 } });
  assert.deepEqual([l.status, l.json.status], [429, 'limited']);
  assert.equal(n(app.db, 'SELECT COUNT(*) n FROM orders'), 20, '超限的请求没有下单、没碰支付宝');
  assert.equal((await app.browser('10.81.0.2').req('POST', '/api/orders', { json: { plan: 'points', pack: 0 } })).status, 200, '别的 IP 不受影响');
  app.clock.t += 61 * MIN; assert.equal((await x.req('POST', '/api/orders', { json: { plan: 'points', pack: 0 } })).status, 200, '一小时后恢复');
  const y = app.browser('10.81.0.3'); await y.checkout({ plan: 'season', season: 1 });
  for (let i = 0; i < 25; i++) assert.equal((await y.checkout({ plan: 'season', season: 1 })).json.reused, true);
  const z = app.browser('10.81.0.4'); for (let i = 0; i < 25; i++) assert.equal((await z.req('POST', '/api/orders', { json: { plan: 'season', season: 2 } })).status, 409);
  const u = app.browser('10.81.1.1');
  for (let i = 0; i < 20; i++) assert.equal((await u.unbind('AAAA-AAAA-AAAA-AAAA')).status, 400);
  assert.equal((await u.unbind('AAAA-AAAA-AAAA-AAAA')).status, 429);
  assert.ok(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE action = 'unbind'") <= 20, 'audit_log 不会被无限写');
}));

test('【B8】找回冷却按 code_id 计：同一个码下两笔订单不能交替绕过 24 小时冷却；rate_events 里没有明文订单号；审计里是规范化订单号；IP 超限也记审计', withApp({}, async (app) => {
  const owner = app.browser('10.82.0.1'); const o1 = await owner.buy(); const o2 = await owner.buy({ plan: 'points', pack: 0 });
  const r1 = await app.browser('10.82.1.1').recover(` ${o1.orderNo.toLowerCase()} `);
  assert.equal(r1.status, 200);
  const r2 = await app.browser('10.82.1.2').recover(o2.orderNo);
  assert.deepEqual([r2.status, r2.json.reason], [429, 'order_cooldown'], '同码另一笔订单也在冷却里');
  const keys = JSON.stringify(app.db.prepare('SELECT * FROM rate_events').all());
  assert.ok(!keys.includes(o1.orderNo) && !keys.includes(o2.orderNo), 'key 是哈希');
  assert.deepEqual(app.db.prepare("SELECT order_no, outcome FROM audit_log WHERE action = 'recover' ORDER BY id").all().map((r) => ({ ...r })), [{ order_no: o1.orderNo, outcome: 'ok' }, { order_no: o2.orderNo, outcome: 'limited' }]);
  app.clock.t += 24 * 3600_000 + 1000;
  assert.equal((await app.browser('10.82.1.3').recover(o2.orderNo)).status, 200, '24 小时后可以再找回');
  const spam = app.browser('10.82.9.9'); for (let i = 0; i < 10; i++) await spam.recover('ZZZZZZZZZZZZ');
  assert.equal((await spam.recover('ZZZZZZZZZZZZ')).status, 429);
  assert.ok(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE outcome = 'ip_limited'") >= 1);
}));

test('【R2】回调异常：平台交易号不一致 / 已被别的订单占用 / 币种不符 → 不发放、不覆盖、不 500，记审计并告警；查单 TRADE_CLOSED 落库后不再重复查', withApp({}, async (app) => {
  const x = app.browser('10.83.0.1'), c1 = await x.checkout({ plan: 'season', season: 1 });
  const y = app.browser('10.83.0.2'), c2 = await y.checkout({ plan: 'points', pack: 0 });
  app.db.prepare("UPDATE orders SET provider_ref = 'T-KNOWN' WHERE order_no = ?").run(c1.json.orderNo);   // 建单时已记下的平台交易号（支付宝的 trade_no 通常在付款后才有，这里模拟已有）
  assert.equal((await app.notify(app.pay.fake.notifyForm(c1.json.orderNo, { tradeNo: 'T-OTHER' }))).status, 200);
  assert.equal(app.db.prepare('SELECT status FROM orders WHERE order_no = ?').get(c1.json.orderNo).status, 'created');
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE outcome = 'provider_ref_mismatch'"), 1);
  assert.equal((await app.notify(app.pay.fake.notifyForm(c2.json.orderNo, { tradeNo: 'T-KNOWN' }))).status, 200, '不能因为 UNIQUE 冲突变成 500 让通道无限重试');
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE outcome = 'provider_ref_conflict'"), 1);
  app.db.prepare("UPDATE orders SET currency = 'usd' WHERE order_no = ?").run(c1.json.orderNo);
  assert.equal((await app.notify(app.pay.fake.notifyForm(c1.json.orderNo, { tradeNo: 'T-KNOWN' }))).status, 200);
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE outcome = 'currency_mismatch'"), 1);
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM orders WHERE status != 'created'"), 0);
  assert.ok(activeAlerts(app.db).some((a) => a.kind === 'payment_anomaly'));
  const z = app.browser('10.83.0.3'), c3 = await z.checkout({ plan: 'points', pack: 1 });   // 查单 TRADE_CLOSED：落库，之后不再查
  app.pay.fake.statusOverride.set(c3.json.orderNo, 'TRADE_CLOSED');
  assert.equal((await z.poll()).json.status, 'pending');
  assert.ok(app.db.prepare('SELECT expired_at FROM orders WHERE order_no = ?').get(c3.json.orderNo).expired_at);
  const queries = () => app.pay.fake.calls('alipay.trade.query').filter((r) => r.biz.out_trade_no === c3.json.orderNo).length, q = queries();
  for (let i = 0; i < 3; i++) { app.clock.t += 61 * MIN; await app.api.sweep(); }
  assert.equal(queries(), q, '过期的单不再被反复查');
  assert.equal((await z.checkout({ plan: 'points', pack: 1 })).json.reused, false, '过期的单不再复用');
}));

test('【R3】部署防呆：https 公网地址时 cookie 默认带 Secure（显式 =0 才关）；真实通道 + Unix socket 没设 MAOMAO_TRUST_PROXY 启动即报错；只认 CF-Connecting-IP，不认可伪造的 X-Forwarded-For', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maomao-r3-'));
  const cookieOfNew = async (env) => {
    const a = apiFromEnv({ MAOMAO_DATA_DIR: dir, MAOMAO_PAYMENT: 'mock', ...env });
    const { srv, base } = await listen((q, s) => { if (!a.handle(q, s)) { s.writeHead(404); s.end(); } });
    try { const { issue } = await import('../../server/admin.mjs'); const { code } = issue(a.db, { seasons: [1] }); return (await fetch(base + '/api/activate', { method: 'POST', body: JSON.stringify({ code }) })).headers.get('set-cookie') ?? ''; }
    finally { srv.close(); a.db.close(); }
  };
  assert.match(await cookieOfNew({ MAOMAO_PUBLIC_URL: 'https://maomao.example' }), /Secure/);
  assert.doesNotMatch(await cookieOfNew({ MAOMAO_PUBLIC_URL: 'https://maomao.example', MAOMAO_COOKIE_SECURE: '0' }), /Secure/);
  assert.doesNotMatch(await cookieOfNew({ MAOMAO_PUBLIC_URL: 'http://127.0.0.1:1' }), /Secure/);
  const k = testKeys();
  const xp = { MAOMAO_DATA_DIR: dir, MAOMAO_PAYMENT: 'alipay_f2f', ALIPAY_APP_ID: 'a', ALIPAY_SELLER_ID: 's', ALIPAY_PRIVATE_KEY: k.appPrivate, ALIPAY_PUBLIC_KEY: k.alipayPublicPem, MAOMAO_SOCKET: '/tmp/x.sock' };
  assert.throws(() => apiFromEnv(xp), /MAOMAO_TRUST_PROXY/);
  apiFromEnv({ ...xp, MAOMAO_TRUST_PROXY: '1' }).db.close();
  const app = await boot();
  try {
    let last;
    for (let i = 0; i < 21; i++) last = await app.browser('x').req('POST', '/api/activate', { json: { code: 'AAAA-AAAA-AAAA-AAAA' }, headers: { 'cf-connecting-ip': '', 'x-forwarded-for': `9.9.9.${i}`, cookie: `maomao_vid=v${i}` } });
    assert.equal(last.status, 429, '没有 CF-Connecting-IP 时不会拿 X-Forwarded-For 当 IP');
  } finally { app.close(); }
});

test('【R4】订单复用条件：放弃的单、目标码与当前激活状态不一致的单都不复用', withApp({}, async (app) => {
  const b = app.browser('10.84.0.1'); const first = await b.checkout({ plan: 'points', pack: 0 });
  await b.req('POST', `/api/orders/${first.json.orderNo}/abandon`, { headers: { 'x-order-token': first.json.orderToken } });
  const second = await b.checkout({ plan: 'points', pack: 0 });
  assert.deepEqual([second.json.reused, second.json.orderNo === first.json.orderNo], [false, false], '放弃的单不复用');
  const { code } = await issueCode(app);   // 先建单（没激活），之后激活了码，再点付款：不能复用没有目标码的旧单（会多发一个新码而不是累加）
  const c = app.browser('10.84.0.2'); const pre = await c.checkout({ plan: 'points', pack: 1 });
  await c.activate(code);
  const post = await c.checkout({ plan: 'points', pack: 1 });
  assert.deepEqual([post.json.reused, post.json.orderNo === pre.json.orderNo], [false, false]);
  await c.pay(); const p = await c.poll(); assert.deepEqual([p.json.attached, p.json.code], [true, null], '新单累加到已有的码上');
}));

test('【R5】输入解析：超限请求体回 413 而不是断连；cookie 名称按结尾锚定（令牌后面带垃圾字符不认）', withApp({}, async (app) => {
  assert.equal((await app.browser().req('POST', '/pay/alipay/notify', { form: { a: 'x'.repeat(70000) } })).status, 413);
  const b = app.browser('10.85.0.1'); const { code } = await issueCode(app); await b.activate(code);
  assert.equal(await b.video(1, 2), 206);
  const tok = b.device;
  for (const bad of [`${tok}!`, `${tok}.x`, `${tok}%00`]) assert.equal((await app.browser('10.85.0.2').req('GET', ep(1, 2), { headers: { cookie: `maomao_device=${bad}`, range: 'bytes=0-9' } })).status, 403, bad);
  assert.equal((await app.browser('10.85.0.3').req('GET', ep(1, 2), { headers: { cookie: `x=1; maomao_device=${tok}; y=2`, range: 'bytes=0-9' } })).status, 206);
  assert.equal((await app.browser('10.85.0.4').req('POST', '/api/activate', { json: { code: '中'.repeat(2000) } })).status, 400, '6000 字节：超限');
}));

test('【R5 / 内容1】第 2 集起的字幕与知识卡和视频同一套权益校验：没权益 403（文件在不在都一样），有权益 200，文件还没做 404，第 1 集免费，未上线的季 404；未授权的 hevc 同样 403', withApp({}, async (app) => {
  const put = (s, e, name, body) => { const f = path.join(app.dir, 'data', `s${s}`, `e${String(e).padStart(2, '0')}`, `${name}.json`); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(body)); };
  put(1, 2, 'subs', [{ id: 's0' }]); put(1, 2, 'cards', { cards: [{ id: 'c0' }] }); put(1, 1, 'subs', [{ id: 'free' }]);
  const url = (s, e, name) => `/api/data/s${s}/e${String(e).padStart(2, '0')}/${name}.json`;
  const nobody = app.browser('10.86.0.1');
  for (const name of ['subs', 'cards', 'zh-top']) assert.equal((await nobody.req('GET', url(1, 2, name))).status, 403, `没权益 ${name}`);
  assert.equal((await nobody.req('GET', url(1, 3, 'subs'))).status, 403, '文件不存在也是 403：不泄露哪集有数据');
  assert.equal((await nobody.req('GET', url(1, 1, 'subs'))).status, 200, '第 1 集免费');
  assert.equal((await nobody.req('GET', url(2, 2, 'subs'))).status, 404, '未上线的季');
  assert.equal((await nobody.req('GET', '/api/data/s1/e02/..%2Fe01%2Fsubs.json')).status, 404, '路径穿越不匹配路由');
  assert.equal((await nobody.req('GET', ep(1, 2).replace('hevc', 'h264'), { headers: { range: 'bytes=0-9' } })).status, 404, 'h264 路径不再提供（只有 HEVC）');
  const owner = app.browser('10.86.0.2'); const bought = await owner.buy();
  const ok = await owner.req('GET', url(1, 2, 'subs')); assert.deepEqual([ok.status, ok.json], [200, [{ id: 's0' }]]);
  assert.match(ok.headers.get('cache-control'), /private/);
  assert.equal((await owner.req('GET', url(1, 2, 'cards'))).json.cards[0].id, 'c0');
  assert.equal((await owner.req('GET', url(1, 2, 'zh-top'))).status, 404, '有权益但文件还没做');
  assert.equal((await owner.req('POST', url(1, 2, 'subs'), { json: {} })).status, 405);
  await adminRefund(app.db, app.pay.channel, { orderNo: bought.orderNo });
  assert.equal((await owner.req('GET', url(1, 2, 'subs'))).status, 403, '退款后立刻 403');
}));

// =====================================================================================================
// 复检（N1 与 P3-2…P3-5）的回归测试
// =====================================================================================================
import { auditByOrderSuffix } from '../../server/admin.mjs';

test('【N1】/api/orders 限频是原子预占：通道有延迟时并发 40 个只有 20 个能下单，通道只收到 20 次；复用 / 被拒 / 通道出错的请求退回额度', withApp({}, async (app) => {
  const orig = app.pay.channel.createPayment.bind(app.pay.channel);
  app.pay.channel.createPayment = async (r) => { await new Promise((ok) => setTimeout(ok, 100)); return orig(r); };
  const rs = await Promise.all(Array.from({ length: 40 }, () => app.browser('10.90.0.1').req('POST', '/api/orders', { json: { plan: 'points', pack: 0 } })));
  assert.deepEqual([rs.filter((r) => r.status === 200).length, rs.filter((r) => r.status === 429).length], [20, 20]);
  assert.equal(app.pay.fake.calls('alipay.trade.precreate').length, 20, '向支付宝只下了 20 单');
  assert.equal(n(app.db, 'SELECT COUNT(*) n FROM orders'), 20);
  // 并发的「被拒」请求不占额度：另一个 IP 并发 30 个已上线之外的季，之后仍能下 20 单
  const rj = await Promise.all(Array.from({ length: 30 }, () => app.browser('10.90.0.2').req('POST', '/api/orders', { json: { plan: 'season', season: 2 } })));
  assert.ok(rj.every((r) => r.status === 409));
  const ok2 = await Promise.all(Array.from({ length: 20 }, () => app.browser('10.90.0.2').req('POST', '/api/orders', { json: { plan: 'points', pack: 0 } })));
  assert.ok(ok2.every((r) => r.status === 200), '被拒的请求退回了额度');
  // 通道抛未预期异常（500）也退回
  const bad = app.browser('10.90.0.3');
  app.pay.channel.createPayment = async () => { throw new Error('boom'); };
  for (let i = 0; i < 5; i++) assert.equal((await bad.req('POST', '/api/orders', { json: { plan: 'points', pack: 0 } })).status, 500);
  app.pay.channel.createPayment = orig;
  const after = await Promise.all(Array.from({ length: 20 }, () => bad.req('POST', '/api/orders', { json: { plan: 'points', pack: 0 } })));
  assert.ok(after.every((r) => r.status === 200), '出错的请求退回了额度');
}));

test('【P3-2】换绑额度用完后反复刷 unbind / 激活：计入失败额度，超限后不再写审计（审计表不会被写大）', withApp({}, async (app) => {
  const A = await issueCode(app);
  const bound = await bindAndExhaust(app, A.code, '10.91.0');
  const before = n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE action IN ('unbind', 'activate')");
  let last;
  for (let i = 0; i < 40; i++) last = await bound[0].unbind(A.code);
  assert.equal(last.status, 429);
  const unbinds = n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE action = 'unbind'");
  assert.ok(unbinds <= 21, `unbind 审计 ${unbinds} 行`);
  const nb = app.browser('10.91.5.5'); const full = await nb.activate(A.code); assert.equal(full.status, 409);
  for (let i = 0; i < 40; i++) await nb.activate(A.code, { remove_device_id: full.json.devices[0].id });
  assert.ok(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE outcome = 'rebind_limited'") <= 21);
  assert.ok(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE action IN ('unbind', 'activate')") - before < 60);
}));

test('【P3-3】窗口内旧标签页重取订单：只给码，不把已经换成别的码的浏览器 cookie 悄悄切回首个设备', withApp({}, async (app) => {
  const b = app.browser('10.92.0.1'); const c = await b.checkout({ plan: 'season', season: 1 }); await b.pay();
  assert.equal((await b.poll()).json.fresh, true);
  const Y = await issueCode(app);
  assert.equal((await b.activate(Y.code)).status, 200);
  const cookieY = b.device;
  const stale = await b.poll({ orderNo: c.json.orderNo, token: c.json.orderToken });
  assert.equal(stale.json.replay, true); assert.ok(stale.json.code);
  assert.equal(stale.headers.get('set-cookie'), null, '没有下发设备 cookie');
  assert.equal(b.device, cookieY); assert.equal(await b.video(1, 2), 206);
}));

test('【P3-4】告警正文只含订单号后 4 位；完整订单号在审计日志里，可按后 4 位查', withApp({}, async (app) => {
  const b = app.browser('10.93.0.1'); await b.buy({ plan: 'points', pack: 0 });
  const o1 = await b.checkout({ plan: 'season', season: 1 }); const t1 = { orderNo: o1.json.orderNo, token: o1.json.orderToken };
  b.order = null; const o2 = await b.checkout({ plan: 'season', season: 1 });
  await b.pay(t1); await b.pay({ orderNo: o2.json.orderNo, token: o2.json.orderToken });
  const a = activeAlerts(app.db).find((x) => x.kind === 'payment_anomaly');
  assert.ok(a.message.includes(o2.json.orderNo.slice(-4)) && !a.message.includes(o2.json.orderNo));
  assert.ok(!app.alerts.some((x) => x.message.includes(o2.json.orderNo)), 'onAlert（日志 / webhook）里也没有完整订单号');
  assert.ok(auditByOrderSuffix(app.db, o2.json.orderNo.slice(-4).toLowerCase()).some((r) => r.order_no === o2.json.orderNo));
}));

test('【P3-5】退款：只有通道明确说「确定没退成功」的失败码才可重试（支付宝：交易不存在、金额不符等业务拒绝）；其他失败码（系统繁忙等）与网络错误一样锁住', withApp({}, async (app) => {
  const calls = () => app.pay.fake.calls('alipay.trade.refund').length;
  for (const [code, locked] of [['ACQ.SYSTEM_ERROR', true], ['weird_status', true], ['ACQ.TRADE_NOT_EXIST', false], ['ACQ.REFUND_AMT_NOT_EQUAL_TOTAL', false]]) {
    const o = await app.browser(`10.94.0.${code.length}`).buy();
    app.pay.fake.refundOverride = { code: '40004', sub_code: code };
    const before = calls(), r = await adminRefund(app.db, app.pay.channel, { orderNo: o.orderNo });
    assert.equal(r.status, locked ? 'unknown' : 'failed', code);
    app.pay.fake.refundOverride = null;
    const again = await adminRefund(app.db, app.pay.channel, { orderNo: o.orderNo });
    if (locked) { assert.equal(again.status, 'locked', code); assert.equal(calls(), before + 1, '锁住后不再发请求'); }
    else assert.equal(again.status, 'refunded', code);
  }
}));

// =====================================================================================================
// 支付通道改造（D23）：用户在结账页选支付宝（默认）或 Stripe（卡）；两条路径的端到端、对账与退款
// =====================================================================================================
const stripeFake = (app) => app.pay.fakes.stripe_checkout;
async function buyStripe(b, body = { plan: 'season', season: 1 }) {
  const c = await b.checkout({ ...body, method: 'stripe_checkout' }); assert.equal(c.status, 200, c.text);
  const o = { orderNo: c.json.orderNo, token: c.json.orderToken };
  const r = await b.app.notifyStripe(stripeFake(b.app).pay(o.orderNo)); assert.equal(r.status, 200, r.text);
  b.order = o; const p = await b.poll(o); b.order = null;
  return { checkout: c, poll: p, orderNo: o.orderNo };
}

test('【支付方式】默认支付宝；/api/catalog 列出可选方式；未知 / 未启用的方式 400；只启用一个通道时另一个不能选', withApp({}, async (app) => {
  const cat = (await app.browser().req('GET', '/api/catalog')).json.payment;
  assert.equal(cat.default, 'alipay_f2f'); assert.deepEqual(cat.methods.map((m) => m.id), ['alipay_f2f', 'stripe_checkout']);
  const b = app.browser('10.95.0.1');
  assert.equal((await b.req('POST', '/api/orders', { json: { plan: 'season', season: 1 } })).json.method, 'alipay_f2f', '不传 method：默认支付宝');
  for (const method of ['xorpay', 'wechat', '', 5, null, 'ALIPAY_F2F']) { const r = await b.req('POST', '/api/orders', { json: { plan: 'season', season: 1, method } }); assert.ok(r.status === 400 || r.json.method === 'alipay_f2f', JSON.stringify(method)); }
  assert.deepEqual([(await b.req('POST', '/api/orders', { json: { plan: 'season', season: 1, method: 'xorpay' } })).status, (await b.req('POST', '/api/orders', { json: { plan: 'season', season: 1, method: 'xorpay' } })).json.error], [400, 'bad_method']);
  const s = await b.req('POST', '/api/orders', { json: { plan: 'season', season: 1, method: 'stripe_checkout' } });
  assert.deepEqual([s.status, s.json.method, s.json.qr, s.json.h5, s.json.amountCents, s.json.currency], [200, 'stripe_checkout', null, null, 1800, 'cny']); assert.match(s.json.redirectUrl, /^\/api\/dev\/stripe\/[0-9A-Z]{12}$/);
  app.pay.channels.delete('stripe_checkout');   // 只启用支付宝
  assert.equal((await b.req('POST', '/api/orders', { json: { plan: 'season', season: 1, method: 'stripe_checkout' } })).json.error, 'bad_method');
  assert.deepEqual((await app.browser().req('GET', '/api/catalog')).json.payment.methods.map((m) => m.id), ['alipay_f2f']);
}));

test('【Stripe 路径】建单（人民币标价）→ webhook → 领取 → 第 2 集可看；回调重发只入账一次；订单记下 PaymentIntent；退款走 Stripe（按订单通道、PaymentIntent、幂等键）', withApp({}, async (app) => {
  const b = app.browser('10.96.0.1');
  const { checkout, poll, orderNo } = await buyStripe(b);
  assert.deepEqual([checkout.json.currency, checkout.json.amountCents, checkout.json.method], ['cny', 1800, 'stripe_checkout']);
  assert.equal(poll.json.fresh, true); assert.equal(await b.video(1, 2), 206);
  const o = app.db.prepare('SELECT provider, currency, amount_cents, provider_ref, payment_ref, status FROM orders WHERE order_no = ?').get(orderNo);
  assert.deepEqual({ ...o }, { provider: 'stripe_checkout', currency: 'cny', amount_cents: 1800, provider_ref: 'cs_test_00000001', payment_ref: 'pi_test_00000001', status: 'claimed' });
  const fk = stripeFake(app), msg = fk.webhook('checkout.session.completed', fk.sessionObject(fk.byOrder.get(orderNo)), { eventId: 'evt_replay' });
  for (let i = 0; i < 3; i++) assert.equal((await app.notifyStripe(msg)).status, 200, 'Stripe 要 2xx 才停止重试');
  assert.deepEqual([n(app.db, 'SELECT COUNT(*) n FROM codes'), n(app.db, "SELECT COUNT(*) n FROM points_ledger WHERE kind = 'purchase'")], [1, 1]);
  // 退款：走订单所属的通道（Stripe），用 PaymentIntent，带 Idempotency-Key
  const r = await adminRefund(app.db, app.pay, { orderNo });
  assert.equal(r.status, 'refunded');
  const sent = fk.calls('/v1/refunds'); assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].form.payment_intent, sent[0].form.amount, sent[0].headers['idempotency-key']], ['pi_test_00000001', '1800', `refund-${orderNo}`]);
  assert.equal(await b.video(1, 2), 403);
  assert.equal(app.pay.fake.calls('alipay.trade.refund').length, 0, '没有碰支付宝');
}));

test('【Stripe 路径】webhook 安全：错签名 / 篡改 body / 过期时间戳 400；金额或币种不符不发放并告警；别的通道的订单不入账；拒付与退款通知只记审计与告警', withApp({}, async (app) => {
  const b = app.browser('10.96.1.1'); const c = await b.checkout({ plan: 'season', season: 1, method: 'stripe_checkout' }); const fk = stripeFake(app);
  const sess = fk.sessionObject(fk.byOrder.get(c.json.orderNo));
  const paid = fk.webhook('checkout.session.completed', { ...sess, payment_status: 'paid' });
  assert.equal((await app.notifyStripe({ ...paid, body: paid.body.replace('1800', '1') })).status, 400, '篡改 body');
  assert.equal((await app.notifyStripe(fk.webhook('checkout.session.completed', sess, { secret: 'whsec_wrong' }))).status, 400);
  assert.equal((await app.notifyStripe(fk.webhook('checkout.session.completed', sess, { t: Math.floor(app.clock.t / 1000) - 3600 }))).status, 400, '一小时前的事件（重放）');
  assert.equal((await app.notifyStripe({ body: paid.body, headers: {} })).status, 400);
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM orders WHERE status != 'created'"), 0);
  // 金额 / 币种不符
  assert.equal((await app.notifyStripe(fk.webhook('checkout.session.completed', { ...sess, payment_status: 'paid', amount_total: 100 }))).status, 200);
  assert.equal((await app.notifyStripe(fk.webhook('checkout.session.completed', { ...sess, payment_status: 'paid', currency: 'usd' }))).status, 200);
  assert.deepEqual([n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE outcome = 'amount_mismatch'"), n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE outcome = 'currency_mismatch'"), n(app.db, "SELECT COUNT(*) n FROM orders WHERE status != 'created'")], [1, 1, 0]);
  assert.ok(activeAlerts(app.db).some((a) => a.kind === 'payment_anomaly'));
  // 支付宝订单的号被塞进 Stripe webhook：通道对不上，不入账
  const ali = await app.browser('10.96.1.2').checkout({ plan: 'points', pack: 0 });
  const fake = fk.webhook('checkout.session.completed', { ...sess, metadata: { order_id: ali.json.orderNo }, client_reference_id: ali.json.orderNo, payment_status: 'paid', amount_total: 3800 });
  assert.equal((await app.notifyStripe(fake)).status, 200);
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE outcome = 'channel_mismatch'"), 1); assert.equal(app.db.prepare('SELECT status FROM orders WHERE order_no = ?').get(ali.json.orderNo).status, 'created');
  // 正确的付款仍然生效；之后的拒付 / 退款通知只记审计与告警，不改订单
  assert.equal((await app.notifyStripe(paid)).status, 200); assert.equal((await b.poll({ orderNo: c.json.orderNo, token: c.json.orderToken })).json.status, 'claimed');
  const alertsBefore = app.alerts.length;
  assert.equal((await app.notifyStripe(fk.webhook('charge.dispute.created', { id: 'dp_1', payment_intent: 'pi_x', reason: 'fraudulent', metadata: { order_id: c.json.orderNo } }))).status, 200);
  assert.equal((await app.notifyStripe(fk.webhook('charge.refunded', { id: 'ch_1', amount: 1800, amount_refunded: 1800, refunded: true, metadata: { order_id: c.json.orderNo } }))).status, 200);
  assert.deepEqual([n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE outcome IN ('disputed', 'refunded')"), app.db.prepare('SELECT status FROM orders WHERE order_no = ?').get(c.json.orderNo).status], [2, 'claimed']);
  assert.ok(app.alerts.length >= alertsBefore);
}));

test('【Stripe 路径】webhook 丢了：轮询 / 定时扫描用 sessions.retrieve 补单，带金额核对，并记下 PaymentIntent', withApp({}, async (app) => {
  const b = app.browser('10.96.2.1'); const c = await b.checkout({ plan: 'season', season: 1, method: 'stripe_checkout' }); const fk = stripeFake(app);
  assert.equal((await b.poll()).json.status, 'pending');
  fk.pay(c.json.orderNo);   // 付了钱，webhook 没送到
  app.clock.t += 6_000;
  const p = await b.poll(); assert.deepEqual([p.json.status, p.json.fresh], ['claimed', true]);
  assert.equal(app.db.prepare('SELECT payment_ref FROM orders WHERE order_no = ?').get(c.json.orderNo).payment_ref, 'pi_test_00000001');
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE action = 'query' AND outcome = 'paid'"), 1);
  assert.equal((await app.notifyStripe(fk.pay(c.json.orderNo))).status, 200, '迟到的 webhook：重复，不再发码'); assert.equal(n(app.db, 'SELECT COUNT(*) n FROM codes'), 1);
  // 查单带回的金额与订单不符：不入账
  const x = app.browser('10.96.2.2'); const c2 = await x.checkout({ plan: 'season', season: 1, method: 'stripe_checkout' });
  fk.pay(c2.json.orderNo); fk.byOrder.get(c2.json.orderNo).amount = 100;
  app.clock.t += 6_000; await x.poll();
  assert.equal(app.db.prepare('SELECT status FROM orders WHERE order_no = ?').get(c2.json.orderNo).status, 'created'); assert.equal(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE action = 'query' AND outcome = 'amount_mismatch'"), 1);
  // 定时扫描也补单
  const y = app.browser('10.96.2.3'); const c3 = await y.checkout({ plan: 'points', pack: 0, method: 'stripe_checkout' }); fk.pay(c3.json.orderNo);
  app.clock.t += 2 * MIN; await app.api.sweep();
  assert.equal(app.db.prepare('SELECT status FROM orders WHERE order_no = ?').get(c3.json.orderNo).status, 'paid');
}));

test('【Stripe 路径】Stripe 建单失败（密钥无效 401）：用户只看到「暂时不可用」；通道告警按通道名；其他通道不受影响', withApp({}, async (app) => {
  const b = app.browser('10.96.3.1'); const fk = stripeFake(app);
  fk.createError.push({ status: 401, error: { type: 'invalid_request_error', code: 'api_key_invalid', message: 'Invalid API Key provided: sk_test_***' } });
  const r = await b.checkout({ plan: 'season', season: 1, method: 'stripe_checkout' });
  assert.deepEqual([r.status, r.json], [503, { status: 'unavailable' }]); assert.ok(!r.text.includes('sk_test'));
  assert.ok(activeAlerts(app.db).some((a) => a.kind === 'channel_error:stripe_checkout') && !activeAlerts(app.db).some((a) => a.kind === 'channel_error:alipay_f2f'));
  assert.equal((await b.checkout({ plan: 'season', season: 1, method: 'alipay_f2f' })).status, 200);
  assert.equal((await b.checkout({ plan: 'season', season: 1, method: 'stripe_checkout' })).status, 200);
  assert.ok(!activeAlerts(app.db).some((a) => a.kind === 'channel_error:stripe_checkout'), '下次成功后解除');
}));

test('【换方式】同一方案换支付方式：新建订单（不复用另一个通道的单）；同一方式刷新复用；各自金额与币种记在订单里', withApp({}, async (app) => {
  const b = app.browser('10.97.0.1');
  const a1 = await b.checkout({ plan: 'season', season: 1, method: 'alipay_f2f' });
  const s1 = await b.checkout({ plan: 'season', season: 1, method: 'stripe_checkout' });
  assert.notEqual(s1.json.orderNo, a1.json.orderNo); assert.equal(s1.json.reused, false);
  b.order = { orderNo: s1.json.orderNo, token: s1.json.orderToken };
  assert.equal((await b.checkout({ plan: 'season', season: 1, method: 'stripe_checkout' })).json.reused, true);
  assert.equal((await b.checkout({ plan: 'season', season: 1, method: 'alipay_f2f' })).json.reused, false, '换回支付宝：不复用 Stripe 的单');
  assert.deepEqual(app.db.prepare('SELECT provider, currency, amount_cents FROM orders ORDER BY id').all().map((r) => ({ ...r })), [{ provider: 'alipay_f2f', currency: 'cny', amount_cents: 1800 }, { provider: 'stripe_checkout', currency: 'cny', amount_cents: 1800 }, { provider: 'alipay_f2f', currency: 'cny', amount_cents: 1800 }]);
}));

test('【Stripe 美元回退】config.payment.stripe.currency = usd：按 cnyPerUsd 折算（美分，至少 50）；订单记美元金额；webhook 按美元核对；支付宝仍是人民币', async () => {
  const config = cfg(); config.payment = { ...config.payment, stripe: { currency: 'usd', cnyPerUsd: 7.2 } };
  const app = await boot({ config });
  try {
    const cat = (await app.browser().req('GET', '/api/catalog')).json.payment.methods;
    assert.deepEqual(cat.map((m) => [m.id, m.currency, m.cnyPerUsd]), [['alipay_f2f', 'cny', 7.2], ['stripe_checkout', 'usd', 7.2]]);
    const b = app.browser('10.98.0.1');
    const c = await b.checkout({ plan: 'season', season: 1, method: 'stripe_checkout' });
    assert.deepEqual([c.json.amountCents, c.json.currency], [250, 'usd'], '1800 分 ÷ 7.2 = 250 美分');
    assert.equal(stripeFake(app).calls('/v1/checkout/sessions')[0].form.line_items[0].price_data.currency, 'usd');
    const x = app.browser('10.98.0.2'); const cn = await x.checkout({ plan: 'points', pack: 0, method: 'stripe_checkout' }); assert.deepEqual([cn.json.amountCents, cn.json.currency], [528, 'usd']);
    const msg = stripeFake(app).pay(c.json.orderNo); assert.equal((await app.notifyStripe(msg)).status, 200);
    assert.equal((await b.poll({ orderNo: c.json.orderNo, token: c.json.orderToken })).json.status, 'claimed');
    const cny = await app.browser('10.98.0.3').checkout({ plan: 'season', season: 1, method: 'alipay_f2f' }); assert.deepEqual([cny.json.amountCents, cny.json.currency], [1800, 'cny']);
    // 美元订单收到人民币金额的 webhook：币种不符，不入账
    const y = app.browser('10.98.0.4'); const cy = await y.checkout({ plan: 'season', season: 1, method: 'stripe_checkout' }); const fk = stripeFake(app);
    assert.equal((await app.notifyStripe(fk.webhook('checkout.session.completed', { ...fk.sessionObject(fk.byOrder.get(cy.json.orderNo)), payment_status: 'paid', amount_total: 1800, currency: 'cny' }))).status, 200);
    assert.equal(app.db.prepare('SELECT status FROM orders WHERE order_no = ?').get(cy.json.orderNo).status, 'created');
  } finally { app.close(); }
});

test('【支付宝退款】走订单所属通道：用 trade_no（回调记下的 provider_ref）、out_request_no 幂等键、订单币种；本站占位锁照旧', withApp({}, async (app) => {
  const b = app.browser('10.99.0.1'); const bought = await b.buy();
  const trade = app.db.prepare('SELECT provider_ref FROM orders WHERE order_no = ?').get(bought.orderNo).provider_ref; assert.match(trade, /^2026120922001400/);
  assert.equal((await adminRefund(app.db, app.pay, { orderNo: bought.orderNo })).status, 'refunded');
  const sent = app.pay.fake.calls('alipay.trade.refund'); assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].biz, { trade_no: trade, refund_amount: '18.00', out_request_no: `refund-${bought.orderNo}`, refund_reason: '用户申请退款' });
  assert.equal(stripeFake(app).calls('/v1/refunds').length, 0);
  // 回调丢失、靠查单补单的支付宝订单：provider_ref 由查单结果补上，退款同样用 trade_no
  const x = app.browser('10.99.0.2'); const c = await x.checkout({ plan: 'season', season: 1 }); app.pay.fake.pay(c.json.orderNo);
  app.clock.t += 6_000; assert.equal((await x.poll()).json.status, 'claimed');
  assert.equal(app.db.prepare('SELECT provider_ref FROM orders WHERE order_no = ?').get(c.json.orderNo).provider_ref, app.pay.fake.orders.get(c.json.orderNo).tradeNo);
  // 查单带回的金额与订单不符：不入账
  const y = app.browser('10.99.0.3'); const c2 = await y.checkout({ plan: 'season', season: 1 }); app.pay.fake.pay(c2.json.orderNo); app.pay.fake.orders.get(c2.json.orderNo).total_amount = '0.01';
  app.clock.t += 6_000; await y.poll();
  assert.equal(app.db.prepare('SELECT status FROM orders WHERE order_no = ?').get(c2.json.orderNo).status, 'created'); assert.equal(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE action = 'query' AND outcome = 'amount_mismatch'"), 1);
}));

test('【目录与路由】XorPay 已移除：旧回调路径 404、MAOMAO_PAYMENT=xorpay 启动报错；两个回调路径各自只收自己的通道；stripe 回调体按原始字节验签', withApp({}, async (app) => {
  assert.equal((await app.browser().req('POST', '/pay/xorpay/notify', { form: { a: '1' } })).status, 404);
  assert.throws(() => paymentFromEnv({ MAOMAO_PAYMENT: 'xorpay' }), /XorPay 通道已移除/);
  const fk = stripeFake(app), b = app.browser('10.99.1.1'); const c = await b.checkout({ plan: 'season', season: 1, method: 'stripe_checkout' });
  const msg = fk.pay(c.json.orderNo);
  assert.equal((await app.notify(msg.body ? { body: msg.body } : {})).status, 400, 'Stripe 的报文发到支付宝回调路径：验签不过');
  const reformatted = { body: JSON.stringify(JSON.parse(msg.body), null, 1), headers: msg.headers };
  assert.equal((await app.notifyStripe(reformatted)).status, 400, '同样内容、不同空白：签名对不上');
  assert.equal((await app.notifyStripe(msg)).status, 200);
}));
