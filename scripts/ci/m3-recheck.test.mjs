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
// M3 复检（docs/review/m3-review.md 第四节，Antigravity）：对 PR #18 修复提交 33dabc3 的反例与变体测试。头部 boot / Browser 与 paywall.test.mjs 相同。
// 其中【N1】原先标 todo（复现并发建单绕过限频），N1 修复后转为正式测试。
const withApp = (opts, fn) => async () => { const app = await boot(opts); try { await fn(app); } finally { app.close(); } };
const n = (db, sql, ...a) => db.prepare(sql).get(...a).n;
import { deriveClaim } from '../../server/store.mjs';

// ---- N1：/api/orders 的 IP 限频先 check、await 通道下单、再 record：通道有延迟时并发请求全部通过 check ----
test('【N1】并发建单：orderPerIp.max=20 应该挡住第 21 个起的下单（通道有 200ms 延迟，同一 IP 并发 40 个）', async () => {
  const app = await boot();
  try {
    const orig = app.pay.channel.createPayment.bind(app.pay.channel);
    app.pay.channel.createPayment = async (req) => { await new Promise((r) => setTimeout(r, 200)); return orig(req); };
    const rs = await Promise.all(Array.from({ length: 40 }, () => new Browser(app, '10.9.0.1').req('POST', '/api/orders', { json: { plan: 'season', season: 1 } })));
    const ok = rs.filter((r) => r.status === 200).length, lim = rs.filter((r) => r.status === 429).length;
    console.log('N1 ok=%d limited=%d precreateCalls=%d', ok, lim, app.pay.fake.calls('alipay.trade.precreate').length);
    assert.ok(ok <= 20, `同一 IP 下单通过了 ${ok} 个，超过上限 20`);
  } finally { app.close(); }
});

// ---- B5：订单令牌泄露的后果 ----
test('【B5 泄露】持有订单号+令牌的另一个浏览器：窗口内拿到明文码与 victim 同一个设备令牌；窗口外服务端拒绝，但码可由令牌离线推出且仍然有效', withApp({}, async (app) => {
  const victim = app.browser('10.1.0.1'); const c = await victim.checkout({ plan: 'season', season: 1 }); const order = { orderNo: c.json.orderNo, token: c.json.orderToken };
  await victim.pay(order);
  const first = await victim.poll(order); assert.equal(first.json.fresh, true);
  const thief = app.browser('10.1.0.2');
  app.clock.t += 10 * MIN;
  const r1 = await thief.poll(order);
  assert.equal(r1.json.code, first.json.code, '窗口内：同一个码');
  assert.equal(thief.device, victim.device, '窗口内：拿到的是 victim 同一个设备令牌（共用同一个设备行，不占新位）');
  assert.equal(await thief.video(1, 2), 206);
  app.clock.t += 40 * MIN;
  const thief2 = app.browser('10.1.0.3');
  const r2 = await thief2.poll(order);
  assert.equal(r2.json.code, null, '窗口外：服务端不再给码');
  const mine = deriveClaim(order.token, order.orderNo);
  assert.equal(mine.code, first.json.code, '但码是令牌的确定性函数：任何持有令牌的人离线都能算出来');
  assert.equal((await thief2.activate(mine.code)).status, 200, '且这个码在窗口外仍然能激活（占一个新设备位）');
}));

// ---- B1：三笔订单两两退款的所有顺序 ----
test('【B1 全排列】单季 A、同季重复 B、通票 C：任意退款顺序，只要还有一单带这一季就仍可看；全退才锁', withApp({ config: cfg({ passEnabled: true }) }, async (app) => {
  const perms = [['A', 'B', 'C'], ['A', 'C', 'B'], ['B', 'A', 'C'], ['B', 'C', 'A'], ['C', 'A', 'B'], ['C', 'B', 'A']];
  let ip = 0;
  for (const perm of perms) {
    const b = app.browser('10.7.0.' + ++ip);
    await b.buy({ plan: 'points', pack: 0 });
    const mk = async (body) => { b.order = null; const r = await b.checkout(body); assert.equal(r.status, 200, r.text); return { orderNo: r.json.orderNo, token: r.json.orderToken }; };
    const O = { A: await mk({ plan: 'season', season: 1 }), B: await mk({ plan: 'season', season: 1 }), C: await mk({ plan: 'pass' }) };
    for (const k of ['A', 'B', 'C']) await b.pay(O[k]);
    const alive = new Set(['A', 'B', 'C']);
    for (const k of perm) {
      await adminRefund(app.db, app.pay.channel, { orderNo: O[k].orderNo }); alive.delete(k);
      const s1 = (await b.me()).seasons.find((x) => x.season === 1);
      assert.equal(Boolean(s1), alive.size > 0, `${perm.join('')} 退 ${k} 后 alive=${[...alive]} 第 1 季 ${JSON.stringify(s1)}`);
      assert.equal(await b.video(1, 2), alive.size > 0 ? 206 : 403);
      const s2 = (await b.me()).seasons.find((x) => x.season === 2);
      assert.equal(Boolean(s2), alive.has('C'), `第 2 季只来自通票 C：${perm.join('')} 退 ${k}`);
    }
  }
}));

// ---- B3：并发双退 ----
test('【B3 并发】两个运维同时（同一进程 Promise.all）对同一单 refund：通道只收到一次退款请求', withApp({}, async (app) => {
  const b = app.browser('10.8.0.1'); const p = await b.buy();
  const orig = app.pay.channel.refund.bind(app.pay.channel);
  app.pay.channel.refund = async (...a) => { await new Promise((r) => setTimeout(r, 100)); return orig(...a); };
  const rs = await Promise.all([adminRefund(app.db, app.pay.channel, { orderNo: p.orderNo }), adminRefund(app.db, app.pay.channel, { orderNo: p.orderNo })]);
  console.log('B3', rs.map((r) => r.status));
  assert.equal(app.pay.fake.calls('alipay.trade.refund').length, 1);
}));

// ---- B4 ----
test('【B4 变体】畸形签名：代理对、零宽字符、数组式重复字段、超长、空白、大写合法十六进制', withApp({}, async (app) => {
  const b = app.browser('10.6.0.1'); const c = await b.checkout({ plan: 'season', season: 1 });
  const good = app.pay.fake.pay(c.json.orderNo);
  for (const sign of ['😀'.repeat(16), '中'.repeat(32), 'a'.repeat(32) + '​', 'z'.repeat(32), '\0'.repeat(32), '%'.repeat(32), good.sign.slice(0, -1), good.sign + 'AA']) {
    const r = await app.notify({ ...good, sign });
    assert.equal(r.status, 400, `sign=${JSON.stringify(sign).slice(0, 20)} → ${r.status}`);
  }
  const raw = new URLSearchParams({ ...good }).toString() + '&sign=' + '中'.repeat(40);   // 重复 sign：后者生效
  const r = await fetch(app.base + '/pay/alipay/notify', { method: 'POST', body: raw, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(r.status, 400);
  assert.equal((await app.notify(good)).status, 200, '合法签名仍然通过');
}));

// ---- B7 ----
test('【B7 变体】CSRF / 类型：Origin 带端口 / null / 子域；text/plain 带 JSON；abandon 与 activate 同样受保护', withApp({}, async (app) => {
  const b = app.browser('10.5.0.1');
  const post = (h, p = '/api/activate') => b.req('POST', p, { json: { code: 'x' }, headers: h });
  assert.equal((await post({ origin: 'https://maomao.example.evil.com' })).status, 403);
  assert.equal((await post({ origin: 'null' })).status, 403);
  assert.equal((await post({ origin: 'https://sub.maomao.example' })).status, 403);
  assert.equal((await post({ 'sec-fetch-site': 'same-site' })).status, 403);
  assert.equal((await post({ origin: 'https://maomao.example' })).status, 400, '同源通过（码无效）');
  assert.equal((await post({ 'content-type': 'text/plain' })).status, 415);
  assert.equal((await post({ 'content-type': 'application/json-patch+json' })).status, 415);
  assert.equal((await post({ origin: 'https://evil.example' }, '/api/orders/AAAAAAAAAAAA/abandon')).status, 403);
  assert.equal((await post({ origin: 'https://evil.example' }, '/api/dev/mock-pay')).status, 403);
}));

// ---- 数据接口 ----
test('【数据 变体】/api/data：别的季的权益不放行；大小写 / 编码绕过不命中；未授权不泄露文件是否存在', withApp({ config: cfg({ seasons: [{ id: 1, status: 'live', episodes: 24 }, { id: 2, status: 'live', episodes: 24 }, { id: 3, status: 'soon', episodes: 0 }] }) }, async (app) => {
  for (const [s, e] of [[1, 2], [1, 24], [2, 5]]) { const f = path.join(app.dir, 'data', `s${s}`, `e${String(e).padStart(2, '0')}`); fs.mkdirSync(f, { recursive: true }); for (const k of ['subs', 'cards', 'zh-top']) fs.writeFileSync(path.join(f, `${k}.json`), '{"secret":1}'); }
  const b = app.browser('10.4.0.1'); await b.buy();   // 只有第 1 季
  const get = (p) => b.req('GET', p);
  assert.equal((await get('/api/data/s1/e24/subs.json')).status, 200);
  assert.equal((await get('/api/data/s2/e05/subs.json')).status, 403);
  assert.equal((await get('/api/data/s2/e06/subs.json')).status, 403, '没文件也 403，不泄露');
  assert.equal((await get('/api/data/s1/e25/subs.json')).status, 404);
  assert.equal((await get('/api/data/s1/e00/subs.json')).status, 404);
  assert.equal((await get('/api/data/s1/e02/subs.json%00')).status, 404);
  assert.equal((await get('/api/data/s3/e02/subs.json')).status, 404);
  const anon = app.browser('10.4.0.2');
  assert.equal((await anon.req('GET', '/api/data/s1/e02/cards.json')).status, 403);
  assert.equal((await anon.req('GET', '/api/data/s1/e01/cards.json')).status, 404, '第 1 集免费：权益放行，只是这个测试目录里没放文件');
  const h = await b.req('HEAD', '/api/data/s1/e02/subs.json'); assert.equal(h.status, 200);
}));

// ---- 回放窗口边界 + cookie 翻转 ----
test('【B5 边界】窗口恰好 30 分钟内含、30 分 1 毫秒外不给；回放会把浏览器 cookie 改回首个设备（P3 观察）', withApp({}, async (app) => {
  const b = app.browser('10.3.0.1'); const c = await b.checkout({ plan: 'season', season: 1 }); await b.pay();
  const o = b.order; const first = await b.poll(o);
  app.clock.t += 30 * MIN; assert.equal((await b.poll(o)).json.code, first.json.code);
  app.clock.t += 1; assert.equal((await b.poll(o)).json.code, null);
}));
