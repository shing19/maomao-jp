// 支付通道适配器：XorPay 支付宝的下单签名、回调验签、查单、退款、错误映射、密钥不外泄；告警；按环境变量选通道。
// 移植自 stopmo-stickers tests/test_xorpay.py 的通道层用例，全部用进程内假 XorPay（server/payments/fake-xorpay.mjs），不出网。
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import util from 'node:util';
import { openDb, migrate } from '../../server/db.mjs';
import { ALREADY_PAID, BALANCE, ChannelError, InvalidNotification, NETWORK, ORDER_CONFLICT, PAID, REJECTED, UNAVAILABLE } from '../../server/payments/channel.mjs';
import { XorPayAlipay, sign, priceStr, parsePrice, h5Links } from '../../server/payments/xorpay.mjs';
import { FakeXorPay, MOCK_AID, MOCK_SECRET, mockChannel } from '../../server/payments/fake-xorpay.mjs';
import { paymentFromEnv } from '../../server/payments/index.mjs';
import { ANOMALY_KIND, BALANCE_KIND, DORMANT_KIND, activeAlerts, balanceLow, checkDormancy, raiseAlert, resolveAlert } from '../../server/payments/alerts.mjs';

const md5 = (...parts) => crypto.createHash('md5').update(parts.join(''), 'utf8').digest('hex');
const NOTIFY = 'https://maomao.example/pay/xorpay/notify';
const req = (o = {}) => ({ orderNo: 'ABCDEFGHJKMN', amountMinor: 1800, currency: 'cny', description: '猫猫陪你学日语 第1季', notifyUrl: NOTIFY, expiresIn: 7200, metadata: { orderId: 'ABCDEFGHJKMN' }, now: 1_000_000, ...o });
const setup = () => { const { channel, fake } = mockChannel(); return { ch: channel, fake }; };
const rejects = (p, kind, code) => assert.rejects(p, (e) => e instanceof ChannelError && e.kind === kind && (code === undefined || e.code === code));

test('签名与金额：纯 value 拼接 → UTF-8 → MD5 小写；分 ↔ "99.00"，回调金额不经浮点', () => {
  // 文档示例的拼接顺序
  assert.equal(sign('内容订阅一年期', 'native', '50.00', '102', 'http://example.com/xorpay_notify', 's'), md5('内容订阅一年期', 'native', '50.00', '102', 'http://example.com/xorpay_notify', 's'));
  assert.match(sign('a'), /^[0-9a-f]{32}$/);
  assert.equal(priceStr(9900), '99.00'); assert.equal(priceStr(1), '0.01'); assert.equal(priceStr(1800), '18.00'); assert.equal(priceStr(12805), '128.05');
  for (const bad of [0, -1, 1.5, '18', NaN, null]) assert.throws(() => priceStr(bad), (e) => e instanceof ChannelError);
  assert.equal(parsePrice('99.00'), 9900); assert.equal(parsePrice('99'), 9900); assert.equal(parsePrice('0.29'), 29); assert.equal(parsePrice('18.5'), 1850); assert.equal(parsePrice(' 18.00 '), 1800);
  for (const bad of ['99.001', 'abc', '', '-1', 'NaN', null, undefined, '0', '0.00', '1e3', '99.']) assert.equal(parsePrice(bad), null, String(bad));
  assert.deepEqual(h5Links('https://qr.alipay.com/x'), { direct: 'https://qr.alipay.com/x', scheme: 'alipays://platformapi/startapp?appId=20000067&url=' + encodeURIComponent('https://qr.alipay.com/x') });
});

test('createPayment：按文档签名建单（假 XorPay 校验签名），价格是两位小数字符串，回传 qr、平台单号与过期时间', async () => {
  const { ch, fake } = setup();
  const r = await ch.createPayment(req());
  assert.equal(r.orderNo, 'ABCDEFGHJKMN'); assert.match(r.providerRef, /^aoid\d+$/); assert.match(r.qr, /^https:\/\/qr\.alipay\.com\//);
  assert.equal(r.expiresAt, 1_000_000 + 7200 * 1000); assert.deepEqual(r.methodsOffered, ['alipay']);
  const [call] = fake.calls('/api/pay/');
  assert.equal(call.method, 'POST'); assert.equal(call.path, `/api/pay/${MOCK_AID}`);
  assert.deepEqual({ ...call.form, sign: undefined }, { name: '猫猫陪你学日语 第1季', pay_type: 'alipay', price: '18.00', order_id: 'ABCDEFGHJKMN', notify_url: NOTIFY, expire: '7200', more: 'ABCDEFGHJKMN', sign: undefined });
  assert.equal(call.form.sign, md5('猫猫陪你学日语 第1季', 'alipay', '18.00', 'ABCDEFGHJKMN', NOTIFY, MOCK_SECRET));
  assert.equal(ch.qrImageUrl('https://qr.alipay.com/x'), 'https://xorpay.com/qr?data=https%3A%2F%2Fqr.alipay.com%2Fx');
});

test('createPayment 错误映射：余额不足 / 单号冲突 / 已付 / 未签约 / 其他；网络错误；只收人民币；通道未启用', async () => {
  const { ch, fake } = setup();
  for (const [st, kind] of [['fee_error', BALANCE], ['order_exist', ORDER_CONFLICT], ['order_expire', ORDER_CONFLICT], ['order_payed', ALREADY_PAID], ['no_alipay_contract', UNAVAILABLE], ['alipay_api_error', UNAVAILABLE], ['app_off', UNAVAILABLE], ['sign_error', REJECTED], ['weird', REJECTED]]) {
    fake.payStatus.push(st);
    await rejects(ch.createPayment(req({ orderNo: 'N' + st })), kind, st);
  }
  fake.failNetwork.add('/api/pay');
  await rejects(ch.createPayment(req()), NETWORK);
  fake.failNetwork.clear();
  await rejects(ch.createPayment(req({ currency: 'usd' })), REJECTED, 'currency');
  await assert.rejects(ch.createPayment(req({ amountMinor: 0 })), ChannelError);
  const off = new XorPayAlipay({ aid: '', appSecret: '' });
  assert.equal(off.enabled, false);
  await rejects(off.createPayment(req()), UNAVAILABLE, 'disabled');
  assert.equal(new XorPayAlipay({ aid: 'a', appSecret: 's', enabled: false }).enabled, false);
});

test('createPayment：同一单号重复下单参数相同则复用，参数不同 → order_exist；返回里没有 qr → 报错', async () => {
  const { ch, fake } = setup();
  const a = await ch.createPayment(req()), b = await ch.createPayment(req());
  assert.equal(a.providerRef, b.providerRef);
  await rejects(ch.createPayment(req({ amountMinor: 3800 })), ORDER_CONFLICT, 'order_exist');
  const orig = fake.route.bind(fake);
  fake.route = (...a2) => { const r = orig(...a2); return r.info?.qr ? { ...r, info: {} } : r; };
  await rejects(ch.createPayment(req({ orderNo: 'NOQRNOQRNOQR' })), REJECTED, 'no_qr');
});

test('verifyNotify：正确签名 → 统一的 Notification；金额按分解析；买家信息不带出；大写签名也认', () => {
  const { ch, fake } = setup();
  const form = fake.orders.size ? null : (fake.orders.set('ABCDEFGHJKMN', { keyed: 'k', aoid: 'aoid1', price: '18.00', more: 'ABCDEFGHJKMN', paid: false, refunded: 0 }), fake.notifyForm('ABCDEFGHJKMN'));
  const n = ch.verifyNotify({ form: { ...form, sign: form.sign.toUpperCase() } });
  assert.deepEqual({ kind: n.kind, orderNo: n.orderNo, providerRef: n.providerRef, amountMinor: n.amountMinor, currency: n.currency, eventId: n.eventId, orderId: n.orderId }, { kind: PAID, orderNo: 'ABCDEFGHJKMN', providerRef: 'aoid1', amountMinor: 1800, currency: 'cny', eventId: 'notify:aoid1', orderId: 'ABCDEFGHJKMN' });
  assert.equal(n.detail.transactionId, '2026120922001400000000000001');
  assert.ok(!JSON.stringify(n).includes('138****0000'), '买家信息不带出去');
  assert.deepEqual(ch.notifyAck(), { status: 200, body: 'success' });
});

test('verifyNotify 拒绝：签名错、签名用了别的密钥、缺字段、字段被篡改、没配置密钥（503）；错误里不含密钥', () => {
  const { ch, fake } = setup();
  fake.orders.set('ABCDEFGHJKMN', { keyed: 'k', aoid: 'aoid1', price: '18.00', more: '', paid: false, refunded: 0 });
  const good = fake.notifyForm('ABCDEFGHJKMN');
  const code = (form) => { try { ch.verifyNotify({ form }); } catch (e) { assert.ok(e instanceof InvalidNotification); assert.ok(!e.message.includes(MOCK_SECRET)); return [e.code, e.status]; } return null; };
  assert.deepEqual(code({ ...good, sign: 'x'.repeat(32) }), ['sign_error', 400]);
  assert.deepEqual(code({ ...good, sign: 'x' }), ['sign_error', 400]);
  assert.deepEqual(code(fake.notifyForm('ABCDEFGHJKMN', { secret: 'wrong' })), ['sign_error', 400]);
  assert.deepEqual(code({ ...good, pay_price: '0.01' }), ['sign_error', 400]);   // 金额被改但签名没改
  for (const k of ['aoid', 'order_id', 'pay_price', 'pay_time', 'sign']) assert.deepEqual(code({ ...good, [k]: '' }), ['missing_argument', 400]);
  assert.deepEqual(code(undefined), ['missing_argument', 400]);
  assert.deepEqual((() => { try { new XorPayAlipay({ aid: 'a', appSecret: '' }).verifyNotify({ form: good }); } catch (e) { return [e.code, e.status]; } })(), ['not configured', 503]);
});

test('queryOrder：payed / success → paid，new → pending，expire，not_exist，fee_error，未知状态', async () => {
  const { ch, fake } = setup();
  await ch.createPayment(req());
  assert.equal((await ch.queryOrder('ABCDEFGHJKMN')).status, 'pending');
  assert.equal((await ch.queryOrder('NOSUCHORDER1')).status, 'not_found');
  fake.pay('ABCDEFGHJKMN');
  assert.deepEqual(await ch.queryOrder('ABCDEFGHJKMN'), { status: 'paid', rawStatus: 'payed' });
  for (const [raw, want] of [['success', 'paid'], ['expire', 'expired'], ['fee_error', 'fee_error'], ['???', 'unknown']]) { fake.queryOverride.set('ABCDEFGHJKMN', raw); assert.equal((await ch.queryOrder('ABCDEFGHJKMN')).status, want); }
  const q = fake.calls('/api/query2/').at(-1);
  assert.equal(q.query.sign, md5(q.query.order_id, MOCK_SECRET));
  fake.failNetwork.add('/api/query2');
  await rejects(ch.queryOrder('ABCDEFGHJKMN'), NETWORK);
});

test('refund：全额与部分退款；超额、未付款、签名等失败映射；网络错误抛 NETWORK（结果未知）；人工退款步骤', async () => {
  const { ch, fake } = setup();
  const c = await ch.createPayment(req());
  assert.equal((await ch.refund(c.providerRef, 1800)).ok, false, '未付款不能退');
  fake.pay('ABCDEFGHJKMN');
  assert.deepEqual(await ch.refund(c.providerRef, 500), { ok: true, status: 'succeeded', code: 'ok', message: '' });
  const call = fake.calls('/api/refund/').at(-1);
  assert.equal(call.form.price, '5.00'); assert.equal(call.form.sign, md5('5.00', MOCK_SECRET));
  assert.equal((await ch.refund(c.providerRef, 1300)).ok, true);
  const over = await ch.refund(c.providerRef, 100);
  assert.deepEqual([over.ok, over.code], [false, 'price_error']);
  fake.failNetwork.add('/api/refund');
  await rejects(ch.refund(c.providerRef, 100), NETWORK);
  const steps = ch.manualRefundSteps('ABCDEFGHJKMN', 'aoid1');
  assert.ok(steps.length >= 2 && steps[0].includes('aoid1') && steps[0].includes('ABCDEFGHJKMN'));
  assert.equal(ch.capabilities.apiRefund && ch.capabilities.query, true);
});

test('密钥不外泄：toString / inspect / JSON / 错误消息 / 日志都没有 app secret', async () => {
  const { ch, fake } = setup();
  const lines = []; const orig = process.stdout.write.bind(process.stdout);
  process.stdout.write = (c, ...a) => { lines.push(String(c)); return orig(c, ...a); };
  try {
    fake.payStatus.push('fee_error');
    const err = await ch.createPayment(req()).catch((e) => e);
    for (const s of [String(ch), util.inspect(ch, { depth: 5 }), JSON.stringify(ch), err.message, String(err.stack)]) assert.ok(!s.includes(MOCK_SECRET), s.slice(0, 60));
    const db = openDb(':memory:'); migrate(db);
    raiseAlert(db, BALANCE_KIND, 'x');
  } finally { process.stdout.write = orig; }
  assert.ok(!lines.join('').includes(MOCK_SECRET));
});

test('payments/ 的通道文件自包含：channel.mjs、xorpay.mjs 只 import 同目录（可整个拷走复用）', () => {
  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../server/payments');
  for (const f of ['channel.mjs', 'xorpay.mjs']) {
    const imports = [...fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]);
    assert.ok(imports.every((i) => i.startsWith('node:') || i.startsWith('./')), `${f}: ${imports}`);
  }
});

test('按环境变量选通道：默认关；mock 才有假通道；xorpay 缺密钥直接报错；乱写的值报错，不静默降级', () => {
  assert.deepEqual([paymentFromEnv({}).mode, paymentFromEnv({}).channel], ['off', null]);
  assert.equal(paymentFromEnv({ MAOMAO_PAYMENT: 'off' }).channel, null);
  const m = paymentFromEnv({ MAOMAO_PAYMENT: 'mock' });
  assert.ok(m.mode === 'mock' && m.channel.enabled && m.fake instanceof FakeXorPay);
  assert.throws(() => paymentFromEnv({ MAOMAO_PAYMENT: 'xorpay' }), /XORPAY_AID/);
  assert.throws(() => paymentFromEnv({ MAOMAO_PAYMENT: 'xorpay', XORPAY_AID: 'a' }), /XORPAY_APP_SECRET/);
  const x = paymentFromEnv({ MAOMAO_PAYMENT: 'xorpay', XORPAY_AID: 'a', XORPAY_APP_SECRET: 'secret-xyz' });
  assert.ok(x.mode === 'xorpay' && x.channel.enabled && x.fake === null && !String(x.channel).includes('secret-xyz'));
  assert.throws(() => paymentFromEnv({ MAOMAO_PAYMENT: 'alipay-direct' }), /off \/ mock \/ xorpay/);
});

test('告警：余额不足累加次数、解除后再来是新一行；休眠 25 天告警、有新交易自动解除', () => {
  const db = openDb(':memory:'); migrate(db);
  const got = []; const onAlert = (a) => got.push(a.kind);
  const t0 = Date.parse('2026-12-09T00:00:00Z');
  balanceLow(db, 'fee_error', 'x', { now: t0, onAlert }); balanceLow(db, 'fee_error', 'x', { now: t0 + 1000, onAlert });
  assert.deepEqual(activeAlerts(db).map((a) => [a.kind, a.count]), [[BALANCE_KIND, 2]]);
  assert.equal(resolveAlert(db, BALANCE_KIND, t0 + 2000), true); assert.equal(resolveAlert(db, BALANCE_KIND), false);
  assert.equal(activeAlerts(db).length, 0);
  balanceLow(db, 'fee_error', '', { now: t0 + 3000, onAlert });
  assert.equal(activeAlerts(db)[0].count, 1);
  // 休眠：起点是第一次看到配置的时间
  assert.equal(checkDormancy(db, { now: t0, dormantDays: 25 }), 'ok');
  assert.equal(checkDormancy(db, { now: t0 + 24 * 86400_000, dormantDays: 25 }), 'ok');
  assert.equal(checkDormancy(db, { now: t0 + 26 * 86400_000, dormantDays: 25, onAlert }), 'alert');
  assert.ok(activeAlerts(db).some((a) => a.kind === DORMANT_KIND && a.message.includes('¥100')));
  assert.equal(checkDormancy(db, { now: t0 + 26 * 86400_000, dormantDays: 25, lastTxnDate: '2026-12-30' }), 'ok', 'XORPAY_LAST_TXN_DATE 之后算有交易');
  assert.ok(!activeAlerts(db).some((a) => a.kind === DORMANT_KIND));
  assert.equal(checkDormancy(db, { now: t0, dormantDays: 0 }), null);
  assert.ok(got.includes(BALANCE_KIND) && ANOMALY_KIND === 'payment_anomaly');
});

// ---------- M3 评审修复（B3 / B4 / B6 / R5） ----------
test('【B4】verifyNotify：多字节 UTF-8、超长、非十六进制的签名一律抛 InvalidNotification（不是 RangeError）', () => {
  const { ch, fake } = setup();
  fake.orders.set('ABCDEFGHJKMN', { keyed: 'k', aoid: 'aoid1', price: '18.00', more: '', paid: false, refunded: 0 });
  const good = fake.notifyForm('ABCDEFGHJKMN');
  for (const sign of ['中'.repeat(32), '中'.repeat(11), 'é'.repeat(32), 'g'.repeat(32), '0'.repeat(64), '\u0000'.repeat(32), '　'.repeat(32)]) {
    assert.throws(() => ch.verifyNotify({ form: { ...good, sign } }), (e) => e instanceof InvalidNotification && e.code === 'sign_error' && e.status === 400, JSON.stringify(sign).slice(0, 14));
  }
  assert.equal(ch.verifyNotify({ form: good }).kind, PAID);
});

test('【B3】非 2xx 的网关应答（5xx / 4xx，哪怕正文是 JSON）一律按 NETWORK（结果未知）处理——退款因此会被锁住，不会被当成明确失败重试；下单与查单同理', async () => {
  const { ch, fake } = setup();
  const c = await ch.createPayment(req()); fake.pay('ABCDEFGHJKMN');
  for (const st of [500, 502, 503, 404, 429]) {
    fake.httpStatus.set('refund', st); fake.httpStatus.set('query2', st); fake.httpStatus.set('pay', st);
    await rejects(ch.refund(c.providerRef, 100), NETWORK, `http_${st}`);
    await rejects(ch.queryOrder('ABCDEFGHJKMN'), NETWORK, `http_${st}`);
    await rejects(ch.createPayment(req({ orderNo: 'N' + st })), NETWORK, `http_${st}`);
  }
  fake.httpStatus.clear();
  assert.equal((await ch.refund(c.providerRef, 100)).ok, true);
  const { REFUND_HINTS } = await import('../../server/payments/xorpay.mjs');
  assert.match(REFUND_HINTS.order_error, /人工退/);
});

test('【R5】通道参数加固：qr 必须是 https 链接；expires_in 非法时用请求值；aid / 平台单号进 URL 路径要编码；未启用的通道不发 query / refund；退款只收人民币', async () => {
  const { ch, fake } = setup();
  const orig = fake.route.bind(fake);
  fake.route = (...a) => { const r = orig(...a); return r.info?.qr ? { ...r, info: { qr: 'javascript:alert(1)' } } : r; };
  await rejects(ch.createPayment(req({ orderNo: 'BADQRBADQRBA' })), REJECTED, 'bad_qr');
  fake.route = (...a) => { const r = orig(...a); return r.info?.qr ? { ...r, expires_in: 'abc' } : r; };
  const ok = await ch.createPayment(req({ orderNo: 'EXPEXPEXPEXP' }));
  assert.equal(ok.expiresAt, 1_000_000 + 7200 * 1000);
  const weird = new XorPayAlipay({ aid: 'a/b c', appSecret: 's', fetchImpl: async (u) => { weird.url = u; return { ok: true, json: async () => ({ status: 'not_exist' }) }; } });
  await weird.queryOrder('X'); assert.match(weird.url, /\/api\/query2\/a%2Fb%20c\?/);
  const off = new XorPayAlipay({ aid: '', appSecret: '' });
  await rejects(off.queryOrder('X'), UNAVAILABLE); await rejects(off.refund('ref', 100), UNAVAILABLE);
  await rejects(ch.refund('ref', 100, 'usd'), REJECTED, 'currency');
  await rejects(ch.refund('', 100), REJECTED, 'no_provider_ref');
});

test('【B6】同一未解除告警 24 小时只通知一次（期间只累加次数）；解除后再来重新通知；通知时间可配', () => {
  const db = openDb(':memory:'); migrate(db);
  const got = []; const onAlert = (a) => got.push(a.kind);
  const t0 = Date.parse('2026-12-09T00:00:00Z');
  assert.equal(raiseAlert(db, 'k', 'm', { now: t0, onAlert }), true);
  for (let i = 1; i <= 100; i++) assert.equal(raiseAlert(db, 'k', 'm', { now: t0 + i * 60_000, onAlert }), false, `第 ${i} 分钟`);
  assert.equal(got.length, 1);
  assert.equal(db.prepare("SELECT count FROM ops_alerts WHERE kind = 'k'").get().count, 101);
  assert.equal(raiseAlert(db, 'k', 'm', { now: t0 + 24 * 3600_000, onAlert }), true, '满 24 小时再通知');
  assert.equal(got.length, 2);
  resolveAlert(db, 'k', t0 + 25 * 3600_000);
  assert.equal(raiseAlert(db, 'k', 'm', { now: t0 + 25 * 3600_000 + 1000, onAlert }), true, '解除后再来是新告警');
  assert.equal(raiseAlert(db, 'k', 'm', { now: t0 + 25 * 3600_000 + 2000, onAlert, notifyEveryMs: 1000 }), true, '节流时长可配');
});

test('【B6】坏的 XORPAY_LAST_TXN_DATE（2026-99-99、2026-02-30、乱码）被忽略，不抛 RangeError；合法日期照常生效', () => {
  const db = openDb(':memory:'); migrate(db);
  const t0 = Date.parse('2026-12-09T00:00:00Z');
  for (const bad of ['2026-99-99', '2026-02-30', 'abc', '2026-13-01', '0000-00-00']) assert.doesNotThrow(() => checkDormancy(db, { now: t0, dormantDays: 25, lastTxnDate: bad }), bad);
  assert.equal(checkDormancy(db, { now: t0 + 30 * 86400_000, dormantDays: 25, lastTxnDate: '2026-12-30' }), 'ok', '合法日期：之后 25 天内算有交易');
});
