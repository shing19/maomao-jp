// 付费墙端到端（HTTP，Unix socket）：购买 → 回调 / 补单 → 领取 → 激活码与设备 → 换绑 → 找回 → 退款。
// 每条测试名里的【…】是 docs/state-charts/ 里对应的不变量编号：激活码与设备 = 激活N，内容访问 = 内容N，D12 = 找回。
// 支付全程用进程内假 XorPay（mock 通道），回调走真实的验签与入账路径；时间由 clock 控制，限频与冷却不用真的等。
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
const ep = (s, e) => `/video/s${s}/e${String(e).padStart(2, '0')}/h264.mp4`;
const cfg = (patch = {}) => ({ ...loadConfig(), seasons: [{ id: 1, status: 'live', episodes: 3 }, { id: 2, status: 'soon', episodes: 0 }, { id: 3, status: 'soon', episodes: 0 }], ...patch });

// 一个「浏览器」：自己的 cookie 罐、自己的 IP、自己的订单令牌（对应页面 localStorage 里的 jpl.order）
class Browser {
  constructor(app, ip = '10.0.0.1') { this.app = app; this.ip = ip; this.jar = new Map(); this.order = null; }
  get device() { return this.jar.get('maomao_device'); }
  async req(method, p, { json, form, headers = {} } = {}) {
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const body = json !== undefined ? JSON.stringify(json) : form ? new URLSearchParams(form).toString() : undefined;
    const r = await fetch(this.app.base + p, { method, body, headers: { 'user-agent': UA, 'cf-connecting-ip': this.ip, ...(cookie && { cookie }), ...(form && { 'content-type': 'application/x-www-form-urlencoded' }), ...headers } });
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
  // 买家在支付宝付款，XorPay 把回调打到我们这里（deliver=false 模拟回调丢失）
  async pay(order = this.order, { deliver = true } = {}) { const form = this.app.pay.fake.pay(order.orderNo); return deliver ? this.app.notify(form) : form; }
  // 下单 → 付款 → 回调 → 轮询领取，返回首次领取的响应
  async buy(body = { plan: 'season', season: 1 }) { const c = await this.checkout(body); assert.equal(c.status, 200, c.text); await this.pay(); const p = await this.poll(); assert.equal(p.json.status, 'claimed', p.text); this.order = null; return { ...p, orderNo: c.json.orderNo }; }
}

async function boot({ config = cfg(), mode = 'mock', start = T0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maomao-pw-'));
  for (let e = 1; e <= 3; e++) { const f = videoPath(dir, 1, e, 'h264'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.alloc(2000, e)); }
  const db = openDb(':memory:'); migrate(db);
  const clock = { t: start, now() { return this.t; } };
  const pay = paymentFromEnv({ MAOMAO_PAYMENT: mode });
  const alerts = [];
  const api = createApi({ db, config, dataDir: dir, pay, clock: () => clock.t, trustProxy: true, publicUrl: 'https://maomao.example', onAlert: (a) => alerts.push(a) });
  const { srv, base } = await listen((req, res) => { if (!api.handle(req, res)) { res.writeHead(404); res.end('static'); } });
  const app = { db, api, pay, clock, base, config, alerts, dir, close: () => { srv.close(); db.close(); } };
  app.notify = (form, headers = {}) => new Browser(app, '203.0.113.9').req('POST', '/pay/xorpay/notify', { form, headers });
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
  assert.equal(c.json.amountCents, 1800); assert.match(c.json.qr, /^https:\/\/qr\.alipay\.com\//); assert.match(c.json.h5.scheme, /^alipays:\/\//); assert.match(c.json.qrImage, /^\/api\/dev\/qr\//);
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
  // 再轮询：已领取，不再返回明文
  const again = await b.poll({ orderNo: c.json.orderNo, token: c.json.orderToken });
  assert.deepEqual([again.json.status, again.json.fresh, again.json.code], ['claimed', false, null]);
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
  const queries = () => app.pay.fake.calls('/api/query2/').length;
  assert.equal(queries(), 1, '第一次轮询查了一次单');
  await b.poll(); assert.equal(queries(), 1, '5 秒内再轮询不重复打扰 XorPay');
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
  const queries = () => app.pay.fake.calls('/api/query2/').length;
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
  assert.deepEqual([(await app.notify({ ...good, sign: '0'.repeat(32) })).status, (await app.notify({ ...good, pay_price: '0.01' })).status, (await app.notify({ ...good, aoid: '' })).status], [400, 400, 400]);
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM orders WHERE status != 'created'"), 0);
  // 验签通过但金额不一致（用对的密钥给 0.01 元签名）
  const cheap = app.pay.fake.notifyForm(c.json.orderNo, { payPrice: '0.01' });
  assert.equal((await app.notify(cheap)).status, 200, '应答成功：不能让通道无限重试');
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM orders WHERE status != 'created'"), 0, '金额不符：不发放');
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE action = 'notify' AND outcome = 'amount_mismatch'"), 1);
  assert.ok(activeAlerts(app.db).some((a) => a.kind === 'payment_anomaly')); assert.ok(app.alerts.length >= 1);
  // 未知订单
  app.pay.fake.orders.set('ZZZZZZZZZZZZ', { keyed: 'k', aoid: 'aoidX', price: '18.00', more: '', paid: true, refunded: 0 });
  assert.equal((await app.notify(app.pay.fake.notifyForm('ZZZZZZZZZZZZ'))).status, 200);
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM audit_log WHERE outcome = 'unknown_order'"), 1);
  // 之后正确的回调仍然生效
  assert.equal((await app.notify(good)).status, 200);
  assert.equal((await b.poll()).json.status, 'claimed');
  // 没配通道（默认）：回调 503、建单 503、不存在模拟付款入口
  const off = await boot({ mode: 'off' });
  try {
    const ob = off.browser();
    assert.equal((await off.notify(good)).status, 503);
    assert.equal((await ob.checkout({ plan: 'season', season: 1 })).status, 503);
    assert.equal((await ob.req('POST', '/api/dev/mock-pay', { json: { order_no: 'X' } })).status, 404);
    assert.equal((await ob.req('GET', '/api/dev/qr/ABCDEFGHJKMN.svg')).status, 404);
    assert.deepEqual((await ob.req('GET', '/api/catalog')).json.payment, { enabled: false, mock: false });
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
    const f = videoPath(app.dir, 2, 2, 'h264'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.alloc(2000, 7));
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

test('【激活2】两个数据库连接（两个进程）同时抢最后一个位：BEGIN IMMEDIATE 保证恰好一个成功', async () => {
  const { activate } = await import('../../server/store.mjs');
  const { issue } = await import('../../server/admin.mjs');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'maomao-two-')), 'x.sqlite');
  const d1 = openDb(file), d2 = openDb(file); migrate(d1);
  const { code } = issue(d1, { seasons: [1] });
  activate(d1, { code, deviceLimit: 2 });
  const r = [activate(d1, { code, deviceLimit: 2 }), activate(d2, { code, deviceLimit: 2 })].map((x) => x.status).sort();
  assert.deepEqual(r, ['full', 'ok']);
  d1.close(); d2.close();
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
  const gone = [a, b, c].filter(async () => true);
  const states = await Promise.all(gone.map((x) => x.video(1, 2)));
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

test('这台浏览器原来绑着别的码，再输入另一个码：原来的绑定被释放（计入原码的换绑），不会同时占两个位置', withApp({}, async (app) => {
  const x = await issueCode(app), y = await issueCode(app);
  const b = app.browser(); await b.activate(x.code); await b.activate(y.code);
  assert.deepEqual(await Promise.all([n(app.db, 'SELECT COUNT(*) n FROM devices WHERE code_id = 1 AND removed_at IS NULL'), n(app.db, 'SELECT COUNT(*) n FROM devices WHERE code_id = 2 AND removed_at IS NULL')]), [0, 1]);
  assert.equal(n(app.db, "SELECT COUNT(*) n FROM devices WHERE code_id = 1 AND removed_reason = 'self'"), 1);
}));

// ---------- 订单号找回（D12） ----------

test('【找回 D12】订单号找回：作废旧码、签发新码并绑定当前设备；旧码和旧设备立刻失效；权益与点数保留；库里仍然没有明文；记审计', withApp({}, async (app) => {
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

test('【找回 D12】付款后还没领取（关了页面、清了缓存）也能用订单号找回；订单随后是已领取', withApp({}, async (app) => {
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

test('【找回 D12】限频：每订单 24 小时成功 1 次（第 2 次被拒且不改码）；每 IP 每小时 10 次；未付款 / 不存在 / 已退款的订单回答完全相同', withApp({}, async (app) => {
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

test('【找回 D12】同一 IP 每小时最多 10 次找回尝试（无论对错）；超限期间继续提交不延长；一小时后恢复', withApp({}, async (app) => {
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
    assert.ok(!out.includes('xorpay_mock_secret'));
  } finally { process.stdout.write = orig; app.close(); }
});

test('/api/catalog 暴露价目（来自配置）与支付开关；模拟付款入口只在 mock 模式存在，且只接受已创建的订单', withApp({}, async (app) => {
  const cat = (await app.browser().req('GET', '/api/catalog')).json;
  assert.deepEqual(cat.payment, { enabled: true, mock: true });
  assert.equal(cat.catalog.seasonCents, 1800); assert.equal(cat.catalog.packs.length, 3); assert.equal(cat.status, 'proposed'); assert.equal(cat.freeEpisode, 1);
  assert.deepEqual(cat.seasons.map((s) => [s.id, s.status]), [[1, 'live'], [2, 'soon'], [3, 'soon']]);
  const b = app.browser();
  assert.equal((await b.req('POST', '/api/dev/mock-pay', { json: { order_no: 'ABCDEFGHJKMN' } })).status, 404);
  const c = await b.checkout({ plan: 'season', season: 1 });
  assert.equal((await b.req('POST', '/api/dev/mock-pay', { json: { order_no: c.json.orderNo } })).status, 200);
  assert.equal((await b.poll()).json.status, 'claimed');
  const svg = await b.req('GET', `/api/dev/qr/${c.json.orderNo}.svg`);
  assert.equal(svg.status, 200); assert.match(svg.text, /模拟二维码/);
}));

test('通道下单失败（余额不足 fee_error）：用户只看到「暂时不可用」，不泄露通道细节；订单作废；告警；下次下单成功后告警解除', withApp({}, async (app) => {
  const b = app.browser();
  app.pay.fake.payStatus.push('fee_error');
  const r = await b.checkout({ plan: 'season', season: 1 });
  assert.deepEqual([r.status, r.json], [503, { status: 'unavailable' }]);
  assert.ok(!r.text.includes('fee_error'));
  assert.ok(activeAlerts(app.db).some((a) => a.kind === 'xorpay_balance'));
  assert.ok(app.db.prepare('SELECT abandoned_at FROM orders').get().abandoned_at);
  assert.equal((await b.checkout({ plan: 'season', season: 1 })).status, 200);
  assert.ok(!activeAlerts(app.db).some((a) => a.kind === 'xorpay_balance'));
  app.pay.fake.failNetwork.add('/api/pay');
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
  const f = videoPath(dir, 1, 2, 'h264'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.alloc(3000, 2));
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
    assert.doesNotMatch(s.logs(), /maomao_device|xorpay_mock_secret/);
  } finally { s.stop(); }
  const off = await runServer({ MAOMAO_DATA_DIR: dir, MAOMAO_PAYMENT: undefined, VIDEO: path.join(dir, 'none.mp4') });
  try {
    assert.equal((await get(off.base, '/api/orders', { method: 'POST', body: JSON.stringify({ plan: 'season', season: 1 }) })).r.status, 503, '默认没有支付通道');
    assert.equal((await get(off.base, '/pay/xorpay/notify', { method: 'POST', body: 'a=b' })).r.status, 503);
  } finally { off.stop(); }
  const plain = await runServer({ MAOMAO_DATA_DIR: undefined, VIDEO: path.join(dir, 'none.mp4') });
  try {
    assert.match((await get(plain.base, '/')).text, /<meta name="jpl-paywall" content="off">/);
    assert.equal((await get(plain.base, '/api/catalog')).r.status, 404);
  } finally { plain.stop(); }
});
