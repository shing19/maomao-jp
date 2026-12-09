// 支付通道适配器：支付宝当面付（RSA2 签名与验签、precreate / query / refund / close、异步通知核对）、Stripe Checkout（表单编码、webhook 验签、退款幂等）、
// 通道注册表与密钥加载、告警。全部用进程内假通道（server/payments/fake-alipay.mjs、fake-stripe.mjs），不出网，没有任何真实密钥。
// 报文结构取自支付宝开放平台与 Stripe 官方文档的字段表；RSA2 的正反例见下，另有 openssl 独立生成的签名样例（fixtures/alipay-rsa2-vector.json）
// 证明本实现的待签串与签名格式和标准实现一致。
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import util from 'node:util';
import { fileURLToPath } from 'node:url';
import { openDb, migrate } from '../../server/db.mjs';
import { ALREADY_PAID, ChannelError, DISPUTED, EXPIRED, FAILED, IGNORED, InvalidNotification, NETWORK, ORDER_CONFLICT, PAID, PENDING, REFUNDED, REJECTED, UNAVAILABLE } from '../../server/payments/channel.mjs';
import { parseYuan, yuanStr } from '../../server/payments/money.mjs';
import { AlipayF2F, extractResponse, loadPrivateKey, loadPublicKey, rsa2Sign, rsa2Verify, signContent, toPem } from '../../server/payments/alipay_f2f.mjs';
import { StripeCheckout, formEncode } from '../../server/payments/stripe_checkout.mjs';
import { FakeAlipay, MOCK_APP_ID, MOCK_SELLER_ID, mockAlipay, testKeys } from '../../server/payments/fake-alipay.mjs';
import { FakeStripe, MOCK_SECRET_KEY, MOCK_WEBHOOK_SECRET, mockStripe, parseNested } from '../../server/payments/fake-stripe.mjs';
import { paymentFromEnv, readSecret } from '../../server/payments/index.mjs';
import { ANOMALY_KIND, activeAlerts, channelAlertKind, raiseAlert, resolveAlert } from '../../server/payments/alerts.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const vector = JSON.parse(fs.readFileSync(path.join(here, 'fixtures/alipay-rsa2-vector.json'), 'utf8'));
const NOTIFY = 'https://maomao.example/pay/alipay/notify';
const areq = (o = {}) => ({ orderNo: 'ABCDEFGHJKMN', amountMinor: 1800, currency: 'cny', description: '猫猫陪你学日语 第1季', notifyUrl: NOTIFY, expiresIn: 7200, now: 1_000_000, ...o });
const sreq = (o = {}) => ({ orderNo: 'ABCDEFGHJKMN', amountMinor: 1800, currency: 'cny', description: '猫猫陪你学日语 第1季', returnUrl: 'https://maomao.example/?pay=return', cancelUrl: 'https://maomao.example/?pay=cancel', expiresIn: 7200, now: 1_000_000, ...o });
const ali = () => { const { channel, fake } = mockAlipay(); return { ch: channel, fake }; };
const str = (now = () => 1_800_000_000_000) => { const fake = new FakeStripe({ now }); const { channel } = mockStripe(fake, { now }); return { ch: channel, fake }; };
const rejects = (p, kind, code) => assert.rejects(p, (e) => e instanceof ChannelError && e.kind === kind && (code === undefined || e.code === code), `${kind} ${code ?? ''}`);
const invalid = (fn, code, status = 400) => assert.throws(fn, (e) => e instanceof InvalidNotification && e.code === code && e.status === status, code);

// ============================== 金额 ==============================
test('金额：分 ↔ "99.00"，不经浮点；非法输入', () => {
  assert.equal(yuanStr(1800), '18.00'); assert.equal(yuanStr(1), '0.01'); assert.equal(yuanStr(12805), '128.05'); assert.equal(yuanStr(9900), '99.00');
  for (const bad of [0, -1, 1.5, '18', NaN, null]) assert.throws(() => yuanStr(bad), (e) => e instanceof ChannelError);
  assert.equal(parseYuan('99.00'), 9900); assert.equal(parseYuan('99'), 9900); assert.equal(parseYuan('0.29'), 29); assert.equal(parseYuan('18.5'), 1850); assert.equal(parseYuan(' 18.00 '), 1800);
  for (const bad of ['99.001', 'abc', '', '-1', 'NaN', null, undefined, '0', '0.00', '1e3', '99.']) assert.equal(parseYuan(bad), null, String(bad));
});

// ============================== RSA2 ==============================
test('RSA2：待签串规则——排除 sign（验通知时再排除 sign_type）、空值不参与、按参数名升序、值不做 URL 编码', () => {
  assert.equal(signContent({ b: '2', a: '1', sign: 'x', sign_type: 'RSA2', c: '', d: undefined, e: null }), 'a=1&b=2&sign_type=RSA2');
  assert.equal(signContent({ b: '2', a: '1', sign: 'x', sign_type: 'RSA2' }, { excludeSignType: true }), 'a=1&b=2');
  assert.equal(signContent({ subject: '猫猫 & 日语=学', z: 'a b+c' }), 'subject=猫猫 & 日语=学&z=a b+c');
});

test('RSA2：openssl 独立生成的签名样例（官方通知字段、含中文与 JSON 值、含空值字段）——待签串一致，用公钥验签通过；任何改动都不通过', () => {
  const canon = signContent(vector.params, { excludeSignType: true });
  assert.equal(canon, vector.canonical, '待签串与独立实现（Python 排序拼接）一致');
  const pub = loadPublicKey(vector.publicKeyPem);
  assert.equal(rsa2Verify(canon, vector.params.sign, pub), true, 'openssl dgst -sha256 -sign 的签名，本实现验签通过');
  assert.equal(rsa2Verify(canon.replace('18.00', '19.00'), vector.params.sign, pub), false, '金额被改');
  assert.equal(rsa2Verify(canon.replace('TRADE_SUCCESS', 'TRADE_CLOSED'), vector.params.sign, pub), false, '状态被改');
  assert.equal(rsa2Verify(canon + '&x=1', vector.params.sign, pub), false, '多了一个参数');
  assert.equal(rsa2Verify(canon, vector.params.sign.slice(0, -4) + 'AAAA', pub), false, '签名被改');
  assert.equal(rsa2Verify(canon, '', pub), false); assert.equal(rsa2Verify(canon, undefined, pub), false); assert.equal(rsa2Verify(canon, '!!!not-base64!!!', pub), false);
  assert.equal(rsa2Verify(canon, vector.params.sign, loadPublicKey(testKeys().alipayPublicPem)), false, '用别的公钥');
});

test('RSA2：自己签自己验的往返；SHA1（RSA）签名不被接受；密钥格式——裸 base64 的 PKCS8 / PKCS1、PEM、环境变量里的字面 \\n、坏密钥', () => {
  const k = testKeys(), priv = loadPrivateKey(k.appPrivate), pub = loadPublicKey(k.appPublicPem);
  assert.equal(rsa2Verify('a=1', rsa2Sign('a=1', priv), pub), true);
  const sha1 = crypto.createSign('RSA-SHA1').update('a=1').sign(priv, 'base64');
  assert.equal(rsa2Verify('a=1', sha1, pub), false, 'SHA1 签名不是 RSA2');
  const bare = k.appPrivate.replace(/-----[A-Z ]+-----|\s+/g, '');   // 支付宝开放平台工具导出的是裸 base64
  assert.equal(rsa2Verify('a=1', rsa2Sign('a=1', loadPrivateKey(bare)), pub), true, '裸 PKCS8');
  const pkcs1 = crypto.createPrivateKey(k.appPrivate).export({ type: 'pkcs1', format: 'pem' }).replace(/-----[A-Z ]+-----|\s+/g, '');
  assert.equal(rsa2Verify('a=1', rsa2Sign('a=1', loadPrivateKey(pkcs1)), pub), true, '裸 PKCS1');
  assert.equal(rsa2Verify('a=1', rsa2Sign('a=1', loadPrivateKey(k.appPrivate.replace(/\n/g, '\\n'))), pub), true, '字面 \\n');
  assert.equal(toPem('QUJD', 'PUBLIC KEY'), '-----BEGIN PUBLIC KEY-----\nQUJD\n-----END PUBLIC KEY-----\n');
  assert.throws(() => loadPrivateKey('not a key'), /应用私钥无法解析/); assert.throws(() => loadPublicKey('AAAA'), /支付宝公钥无法解析/); assert.throws(() => loadPrivateKey(''), /无法解析/);
});

test('extractResponse：按原文取出响应子串（含嵌套对象、字符串里的花括号与转义引号）', () => {
  const raw = '{"alipay_trade_precreate_response":{"code":"10000","msg":"a}b{","sub_msg":"q\\"}","nested":{"x":1}},"sign":"S"}';
  assert.equal(extractResponse(raw, 'alipay_trade_precreate_response'), '{"code":"10000","msg":"a}b{","sub_msg":"q\\"}","nested":{"x":1}}');
  assert.equal(extractResponse(raw, 'other_response'), null); assert.equal(extractResponse('{"error_response":{"code":"40002"}}', 'alipay_trade_precreate_response'), null);
});

// ============================== 支付宝：下单 / 查单 / 退款 ==============================
test('alipay precreate：公共参数与 RSA2 签名（假支付宝用应用公钥验过）、biz_content、notify_url、北京时间戳；返回 https 二维码链接', async () => {
  const { ch, fake } = ali();
  const r = await ch.createPayment(areq());
  assert.equal(r.orderNo, 'ABCDEFGHJKMN'); assert.match(r.qr, /^https:\/\/qr\.alipay\.com\/mock/); assert.equal(r.expiresAt, 1_000_000 + 7200_000); assert.deepEqual(r.methodsOffered, ['alipay']);
  const [c] = fake.calls('alipay.trade.precreate');
  assert.deepEqual({ ...c.params, sign: '<sig>', timestamp: '<ts>' }, { app_id: MOCK_APP_ID, method: 'alipay.trade.precreate', format: 'JSON', charset: 'utf-8', sign_type: 'RSA2', timestamp: '<ts>', version: '1.0', notify_url: NOTIFY, biz_content: c.params.biz_content, sign: '<sig>' });
  assert.deepEqual(c.biz, { out_trade_no: 'ABCDEFGHJKMN', total_amount: '18.00', subject: '猫猫陪你学日语 第1季', timeout_express: '120m', seller_id: MOCK_SELLER_ID });
  assert.match(c.params.timestamp, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
  assert.equal(c.params.timestamp, '1970-01-01 08:16:40', 'now=1_000_000ms → 北京时间 +8h');
  assert.equal(rsa2Verify(signContent(c.params), c.params.sign, testKeys().appPublic), true);
});

test('alipay precreate 错误映射：已付 / 单号冲突 / 未签约 / 权限不足 / 服务不可用 / 其他；网络、网关非 2xx；币种、金额、通道未启用', async () => {
  const { ch, fake } = ali();
  const cases = [[{ code: '40004', sub_code: 'ACQ.TRADE_HAS_SUCCESS' }, ALREADY_PAID], [{ code: '40004', sub_code: 'ACQ.CONTEXT_INCONSISTENT' }, ORDER_CONFLICT], [{ code: '40004', sub_code: 'ACQ.ACCESS_FORBIDDEN' }, UNAVAILABLE],
    [{ code: '40006', sub_code: 'isv.insufficient-isv-permissions' }, UNAVAILABLE], [{ code: '20001' }, UNAVAILABLE], [{ code: '20000', sub_code: 'aop.ACQ.SYSTEM_ERROR' }, NETWORK], [{ code: '40004', sub_code: 'ACQ.WHATEVER' }, REJECTED]];
  for (const [o, kind] of cases) { fake.createOverride.push({ msg: 'x', ...o }); await rejects(ch.createPayment(areq({ orderNo: 'N' + (o.sub_code ?? o.code) })), kind); }
  fake.failNetwork.add('alipay.trade.precreate'); await rejects(ch.createPayment(areq()), NETWORK); fake.failNetwork.clear();
  fake.httpStatus.set('alipay.trade.precreate', 502); await rejects(ch.createPayment(areq()), NETWORK, 'http_502'); fake.httpStatus.clear();
  await rejects(ch.createPayment(areq({ currency: 'usd' })), REJECTED, 'currency');
  await assert.rejects(ch.createPayment(areq({ amountMinor: 0 })), ChannelError);
  const off = new AlipayF2F({ appId: '', privateKey: '', alipayPublicKey: '' });
  assert.equal(off.enabled, false); await rejects(off.createPayment(areq()), UNAVAILABLE, 'disabled');
  assert.equal(new AlipayF2F({ appId: 'a', privateKey: testKeys().appPrivate, alipayPublicKey: testKeys().alipayPublicPem, enabled: false }).enabled, false);
});

test('alipay precreate：同一订单号重复下单参数相同则复用，参数不同 → 单号冲突；qr 缺失 / 不是 https 报错', async () => {
  const { ch, fake } = ali();
  const a = await ch.createPayment(areq()), b = await ch.createPayment(areq());
  assert.equal(a.qr, b.qr);
  await rejects(ch.createPayment(areq({ amountMinor: 3800 })), ORDER_CONFLICT, 'ACQ.CONTEXT_INCONSISTENT');
  const orig = fake.route.bind(fake);
  fake.route = (...x) => { const r = orig(...x); return r.qr_code ? { ...r, qr_code: undefined } : r; };
  await rejects(ch.createPayment(areq({ orderNo: 'NOQRNOQRNOQR' })), REJECTED, 'no_qr');
  fake.route = (...x) => { const r = orig(...x); return r.qr_code ? { ...r, qr_code: 'javascript:alert(1)' } : r; };
  await rejects(ch.createPayment(areq({ orderNo: 'BADQRBADQRBA' })), REJECTED, 'bad_qr');
});

test('alipay 响应验签：篡改响应内容、用错的支付宝公钥、没有 sign、error_response——都不被信任', async () => {
  const { ch, fake } = ali();
  fake.tamperResponse = true;
  await rejects(ch.createPayment(areq()), REJECTED, 'bad_response_sign');   // 二维码被换成 evil 链接但签名没变
  fake.tamperResponse = false;
  const other = new AlipayF2F({ appId: MOCK_APP_ID, sellerId: MOCK_SELLER_ID, privateKey: testKeys().appPrivate, alipayPublicKey: crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ type: 'spki', format: 'pem' }), fetchImpl: fake.fetch });
  await rejects(other.createPayment(areq()), REJECTED, 'bad_response_sign');
  const noSign = new AlipayF2F({ appId: MOCK_APP_ID, privateKey: testKeys().appPrivate, alipayPublicKey: testKeys().alipayPublicPem, fetchImpl: async (u, i) => { const t = await fake.fetch(u, i).then((r) => r.text()); return { ok: true, text: async () => t.replace(/,"sign":"[^"]*"\}$/, '}') }; } });
  await rejects(noSign.createPayment(areq()), REJECTED, 'bad_response_sign');
  const wrongKey = new AlipayF2F({ appId: MOCK_APP_ID, privateKey: crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }), alipayPublicKey: testKeys().alipayPublicPem, fetchImpl: fake.fetch });
  await rejects(wrongKey.createPayment(areq()), REJECTED, 'isv.invalid-signature');   // 支付宝（假）验请求签名失败的 error_response
  const wrongApp = new AlipayF2F({ appId: '999', privateKey: testKeys().appPrivate, alipayPublicKey: testKeys().alipayPublicPem, fetchImpl: fake.fetch });
  await rejects(wrongApp.createPayment(areq()), UNAVAILABLE, 'isv.invalid-app-id');
});

test('alipay 异步通知验签（正例）：正确签名 → 统一的 Notification；金额按分解析；买家信息不带出；应答纯文本 success', async () => {
  const { ch, fake } = ali(); await ch.createPayment(areq());
  const form = fake.pay('ABCDEFGHJKMN');
  const n = ch.verifyNotify({ form });
  assert.deepEqual({ kind: n.kind, orderNo: n.orderNo, providerRef: n.providerRef, amountMinor: n.amountMinor, currency: n.currency }, { kind: PAID, orderNo: 'ABCDEFGHJKMN', providerRef: fake.orders.get('ABCDEFGHJKMN').tradeNo, amountMinor: 1800, currency: 'cny' });
  assert.match(n.eventId, /^notify:2026/); assert.equal(n.detail.tradeStatus, 'TRADE_SUCCESS');
  assert.ok(!JSON.stringify(n).includes('2088000000000001'), 'buyer_id 不带出去');
  assert.deepEqual(ch.notifyAck(), { status: 200, body: 'success' });
  // 空值参数不参与签名：多带一个空参数、调换字段顺序都不影响验签
  assert.equal(ch.verifyNotify({ form: { ...form, extra_empty: '' } }).kind, PAID);
  assert.equal(ch.verifyNotify({ form: Object.fromEntries(Object.entries(form).reverse()) }).kind, PAID);
  // 状态映射
  const f2 = (status) => fake.notifyForm('ABCDEFGHJKMN', { status });
  assert.equal(ch.verifyNotify({ form: f2('TRADE_FINISHED') }).kind, PAID); assert.equal(ch.verifyNotify({ form: f2('WAIT_BUYER_PAY') }).kind, PENDING);
  assert.equal(ch.verifyNotify({ form: f2('TRADE_CLOSED') }).kind, EXPIRED); assert.equal(ch.verifyNotify({ form: f2('SOMETHING_NEW') }).kind, IGNORED);
  assert.equal(ch.verifyNotify({ form: fake.notifyForm('ABCDEFGHJKMN', { totalAmount: '18.001' }) }).amountMinor, null, '金额多于两位小数：解析成 null，业务层会判金额不符');
});

test('alipay 异步通知验签（反例）：改金额 / 改订单号 / 改状态 / 多一个参数 / 别人的密钥签名 / sign_type 不是 RSA2 / 缺字段 / 签名乱码 / app_id、seller_id 对不上（签名本身正确）', async () => {
  const { ch, fake } = ali(); await ch.createPayment(areq());
  const good = fake.pay('ABCDEFGHJKMN');
  for (const [name, tamper] of [['金额', { total_amount: '0.01' }], ['订单号', { out_trade_no: 'ZZZZZZZZZZZZ' }], ['状态', { trade_status: 'TRADE_FINISHED' }], ['多一个参数', { injected: '1' }], ['subject', { subject: 'x' }], ['收款方', { seller_id: '2088999999999999' }], ['app_id', { app_id: '999' }]]) {
    assert.throws(() => ch.verifyNotify({ form: { ...good, ...tamper } }), (e) => e instanceof InvalidNotification && /sign_error|mismatch/.test(e.code) && e.status === 400, name);
  }
  invalid(() => ch.verifyNotify({ form: fake.notifyForm('ABCDEFGHJKMN', { signWith: crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey }) }), 'sign_error');
  invalid(() => ch.verifyNotify({ form: { ...good, sign: 'x'.repeat(344) } }), 'sign_error'); invalid(() => ch.verifyNotify({ form: { ...good, sign: '中'.repeat(40) } }), 'sign_error'); invalid(() => ch.verifyNotify({ form: { ...good, sign: '' } }), 'missing_argument');
  invalid(() => ch.verifyNotify({ form: { ...good, sign_type: 'RSA' } }), 'bad_sign_type');   // 不接受 SHA1
  for (const k of ['sign', 'sign_type', 'app_id', 'out_trade_no', 'trade_status', 'total_amount']) { const f = { ...good }; delete f[k]; invalid(() => ch.verifyNotify({ form: f }), 'missing_argument'); }
  invalid(() => ch.verifyNotify({ form: undefined }), 'missing_argument');
  // 签名正确但 app_id / seller_id 不是我们的（别的商户的真实通知被转发过来）
  invalid(() => ch.verifyNotify({ form: fake.notifyForm('ABCDEFGHJKMN', { appId: '2021999999999999' }) }), 'app_id_mismatch');
  invalid(() => ch.verifyNotify({ form: fake.notifyForm('ABCDEFGHJKMN', { sellerId: '2088999999999999' }) }), 'seller_id_mismatch');
  invalid(() => new AlipayF2F({ appId: 'a' }).verifyNotify({ form: good }), 'not configured', 503);
  for (const code of ['sign_error', 'app_id_mismatch']) assert.ok(!String(new InvalidNotification(code).message).includes('PRIVATE'));
});

test('alipay 查单：交易不存在（预下单后没人扫码）= not_found；WAIT_BUYER_PAY / TRADE_SUCCESS / TRADE_FINISHED / TRADE_CLOSED；带回金额与交易号；错误映射', async () => {
  const { ch, fake } = ali();
  assert.equal((await ch.queryOrder('NOSUCHORDER1')).status, 'not_found');
  await ch.createPayment(areq());
  assert.deepEqual(await ch.queryOrder('ABCDEFGHJKMN'), { status: 'pending', rawStatus: 'WAIT_BUYER_PAY', amountMinor: 1800, currency: 'cny', providerRef: fake.orders.get('ABCDEFGHJKMN').tradeNo });
  fake.pay('ABCDEFGHJKMN');
  const paid = await ch.queryOrder('ABCDEFGHJKMN'); assert.deepEqual([paid.status, paid.amountMinor, paid.rawStatus], ['paid', 1800, 'TRADE_SUCCESS']);
  for (const [raw, want] of [['TRADE_FINISHED', 'paid'], ['TRADE_CLOSED', 'expired'], ['WAIT_BUYER_PAY', 'pending'], ['???', 'unknown']]) { fake.statusOverride.set('ABCDEFGHJKMN', raw); assert.equal((await ch.queryOrder('ABCDEFGHJKMN')).status, want); }
  fake.failNetwork.add('alipay.trade.query'); await rejects(ch.queryOrder('ABCDEFGHJKMN'), NETWORK);
  fake.failNetwork.clear(); fake.httpStatus.set('alipay.trade.query', 503); await rejects(ch.queryOrder('ABCDEFGHJKMN'), NETWORK, 'http_503');
  await rejects(new AlipayF2F({}).queryOrder('X'), UNAVAILABLE);
});

test('alipay 退款：全额 / 部分；out_request_no 是幂等键（重复请求只退一次）；超额、未付款是明确失败；系统繁忙是「结果不确定」；网络错误抛 NETWORK；只收人民币', async () => {
  const { ch, fake } = ali();
  await ch.createPayment(areq()); fake.pay('ABCDEFGHJKMN');
  const trade = fake.orders.get('ABCDEFGHJKMN').tradeNo;
  const r1 = await ch.refund(trade, 500, 'cny', { idempotencyKey: 'refund-A', orderNo: 'ABCDEFGHJKMN' });
  assert.deepEqual([r1.ok, r1.status, r1.fundChange], [true, 'succeeded', 'Y']);
  const sent = fake.calls('alipay.trade.refund')[0].biz; assert.deepEqual(sent, { trade_no: trade, refund_amount: '5.00', out_request_no: 'refund-A', refund_reason: '用户申请退款' });
  assert.equal((await ch.refund(trade, 500, 'cny', { idempotencyKey: 'refund-A' })).fundChange, 'N', '同一个退款请求号：支付宝说资金没有再变动');
  assert.equal(fake.orders.get('ABCDEFGHJKMN').refunded, 500, '只退了一次');
  assert.equal((await ch.refund(trade, 1300, 'cny', { idempotencyKey: 'refund-B' })).ok, true);
  const over = await ch.refund(trade, 100, 'cny', { idempotencyKey: 'refund-C' });
  assert.deepEqual([over.ok, over.code, over.definite], [false, 'ACQ.REFUND_AMT_NOT_EQUAL_TOTAL', true]);
  const noTrade = await ch.refund('NOSUCH', 100, 'cny', { idempotencyKey: 'refund-D' }); assert.deepEqual([noTrade.ok, noTrade.code, noTrade.definite], [false, 'ACQ.TRADE_NOT_EXIST', true]);
  fake.refundOverride = { sub_code: 'ACQ.SYSTEM_ERROR', sub_msg: '系统繁忙' };
  const busy = await ch.refund(trade, 100, 'cny', { idempotencyKey: 'refund-E' }); assert.deepEqual([busy.ok, busy.definite], [false, false]);
  fake.refundOverride = null;
  fake.failNetwork.add('alipay.trade.refund'); await rejects(ch.refund(trade, 100, 'cny', { idempotencyKey: 'refund-F' }), NETWORK);
  fake.failNetwork.clear(); fake.httpStatus.set('alipay.trade.refund', 500); await rejects(ch.refund(trade, 100, 'cny', { idempotencyKey: 'refund-G' }), NETWORK, 'http_500'); fake.httpStatus.clear();
  await rejects(ch.refund(trade, 100, 'usd'), REJECTED, 'currency'); await rejects(ch.refund(null, 100, 'cny'), REJECTED, 'no_provider_ref');
  assert.ok(ch.manualRefundSteps('ABCDEFGHJKMN', trade)[0].includes(trade)); assert.ok(ch.refundHints['ACQ.SYSTEM_ERROR']);
});

test('alipay 关单（alipay.trade.close）与能力声明', async () => {
  const { ch, fake } = ali(); await ch.createPayment(areq());
  await ch.cancel('ABCDEFGHJKMN'); assert.equal(fake.orders.get('ABCDEFGHJKMN').closed, true);
  await rejects(ch.cancel('NOSUCHORDER1'), REJECTED, 'ACQ.TRADE_NOT_EXIST');
  assert.deepEqual([ch.capabilities.apiRefund, ch.capabilities.query, ch.capabilities.cancel, ch.capabilities.flows], [true, true, true, ['qr', 'h5']]);
  assert.deepEqual([ch.name, ch.notifyPath], ['alipay_f2f', '/pay/alipay/notify']);
});

test('密钥不外泄：支付宝与 Stripe 通道的 toString / inspect / JSON / 错误消息 / 日志 / 发给对端的报文里都没有私钥、secret', async () => {
  const { ch, fake } = ali(), s = str(), k = testKeys();
  const lines = []; const orig = process.stdout.write.bind(process.stdout);
  process.stdout.write = (c, ...a) => { lines.push(String(c)); return orig(c, ...a); };
  try {
    fake.createOverride.push({ code: '40004', sub_code: 'ACQ.ACCESS_FORBIDDEN', msg: 'x' });
    const err = await ch.createPayment(areq()).catch((e) => e);
    s.fake.createError.push({ status: 401, error: { type: 'invalid_request_error', message: 'bad key' } });
    const err2 = await s.ch.createPayment(sreq()).catch((e) => e);
    const db = openDb(':memory:'); migrate(db); raiseAlert(db, 'k', 'x');
    const body = k.appPrivate.replace(/-----[A-Z ]+-----|\s+/g, '').slice(20, 60);
    for (const x of [String(ch), util.inspect(ch, { depth: 6 }), JSON.stringify(ch), String(s.ch), util.inspect(s.ch, { depth: 6 }), JSON.stringify(s.ch), err.message, String(err.stack), err2.message]) {
      assert.ok(!x.includes(body) && !x.includes(MOCK_SECRET_KEY) && !x.includes(MOCK_WEBHOOK_SECRET) && !x.includes('PRIVATE KEY'), x.slice(0, 80));
    }
    for (const r of fake.requests) assert.ok(!JSON.stringify(r).includes(body), '请求里只有签名，没有私钥');
  } finally { process.stdout.write = orig; }
  assert.ok(!lines.join('').includes(MOCK_SECRET_KEY) && !lines.join('').includes('PRIVATE KEY'));
});

// ============================== Stripe ==============================
test('formEncode：嵌套对象与数组编码成 Stripe 的表单格式，undefined / null 跳过；fake 能解回去', () => {
  const o = { mode: 'payment', line_items: [{ quantity: 1, price_data: { currency: 'cny', unit_amount: 1800 } }], metadata: { order_id: 'X' }, skip: undefined, nul: null, types: ['card'] };
  const enc = formEncode(o).toString();
  assert.match(decodeURIComponent(enc), /line_items\[0\]\[price_data\]\[unit_amount\]=1800/); assert.ok(!enc.includes('skip') && !enc.includes('nul'));
  assert.deepEqual(parseNested(enc), { mode: 'payment', line_items: [{ quantity: '1', price_data: { currency: 'cny', unit_amount: '1800' } }], metadata: { order_id: 'X' }, types: ['card'] });
});

test('stripe 建单：Checkout Session 参数（人民币显式标价、只收卡、关 Adaptive Pricing、client_reference_id / metadata、成功与取消地址、过期时间不少于 30 分钟）、鉴权头与幂等键', async () => {
  const { ch, fake } = str();
  const r = await ch.createPayment(sreq());
  assert.equal(r.providerRef, 'cs_test_00000001'); assert.match(r.redirectUrl, /^\/api\/dev\/stripe\/ABCDEFGHJKMN$/); assert.deepEqual(r.methodsOffered, ['card']);
  const [c] = fake.calls('/v1/checkout/sessions');
  assert.equal(c.headers.authorization, `Bearer ${MOCK_SECRET_KEY}`); assert.equal(c.headers['idempotency-key'], 'checkout:ABCDEFGHJKMN'); assert.equal(c.headers['content-type'], 'application/x-www-form-urlencoded');
  assert.deepEqual(c.form.line_items, [{ quantity: '1', price_data: { currency: 'cny', unit_amount: '1800', product_data: { name: '猫猫陪你学日语 第1季' } } }]);
  assert.deepEqual([c.form.mode, c.form.payment_method_types, c.form.adaptive_pricing, c.form.client_reference_id, c.form.metadata.order_id, c.form.payment_intent_data.metadata.order_id], ['payment', ['card'], { enabled: 'false' }, 'ABCDEFGHJKMN', 'ABCDEFGHJKMN', 'ABCDEFGHJKMN']);
  assert.deepEqual([c.form.success_url, c.form.cancel_url], [sreq().returnUrl, sreq().cancelUrl]);
  assert.equal(Number(c.form.expires_at), Math.floor(1_000_000 / 1000) + 7200);
  await ch.createPayment(sreq({ orderNo: 'SHORTSHORTSH', expiresIn: 60 })); assert.equal(Number(fake.calls('/v1/checkout/sessions')[1].form.expires_at), 1000 + 1800, 'Stripe 要求 expires_at 至少 30 分钟');
  await ch.createPayment(sreq({ orderNo: 'USDUSDUSDUSD', currency: 'usd', amountMinor: 250 })); assert.equal(fake.calls('/v1/checkout/sessions')[2].form.line_items[0].price_data.currency, 'usd');
  const again = await ch.createPayment(sreq()); assert.equal(again.providerRef, r.providerRef, '同一个幂等键：同一个 session');
  const open = new StripeCheckout({ secretKey: MOCK_SECRET_KEY, fetchImpl: fake.fetch, restrictToCard: false, allowRelativeRedirect: true }); await open.createPayment(sreq({ orderNo: 'OPENOPENOPEN' }));
  assert.equal(fake.calls('/v1/checkout/sessions').at(-1).form.payment_method_types, undefined);
});

test('stripe 建单错误：401 / 403 = 通道不可用；其他 4xx = 拒绝；5xx、429、409、网络 = 结果未知；跳转地址只接受 stripe.com；金额、通道未启用', async () => {
  const { ch, fake } = str();
  fake.createError.push({ status: 401, error: { type: 'invalid_request_error', code: 'api_key_invalid', message: 'x' } }); await rejects(ch.createPayment(sreq()), UNAVAILABLE, 'api_key_invalid');
  fake.createError.push({ status: 400, error: { type: 'invalid_request_error', code: 'amount_too_small', message: 'x' } }); await rejects(ch.createPayment(sreq()), REJECTED, 'amount_too_small');
  for (const st of [500, 502, 429, 409]) { fake.createError.push({ status: st, error: { type: 'api_error' } }); await rejects(ch.createPayment(sreq()), NETWORK, `http_${st}`); }
  fake.failNetwork.add('/v1/checkout'); await rejects(ch.createPayment(sreq()), NETWORK); fake.failNetwork.clear();
  fake.httpStatus.set('/v1/checkout', 503); await rejects(ch.createPayment(sreq()), NETWORK, 'http_503'); fake.httpStatus.clear();
  const evil = new StripeCheckout({ secretKey: MOCK_SECRET_KEY, fetchImpl: async () => ({ status: 200, json: async () => ({ id: 'cs_x', url: 'https://evil.example/pay', expires_at: 1 }) }) });
  await rejects(evil.createPayment(sreq()), REJECTED, 'bad_redirect_url');
  const real = new StripeCheckout({ secretKey: 'sk_test_x', fetchImpl: async () => ({ status: 200, json: async () => ({ id: 'cs_x', url: 'https://checkout.stripe.com/c/pay/cs_x', expires_at: 2000 }) }) });
  assert.equal((await real.createPayment(sreq())).redirectUrl, 'https://checkout.stripe.com/c/pay/cs_x');
  await assert.rejects(ch.createPayment(sreq({ amountMinor: 0 })), ChannelError);
  await rejects(new StripeCheckout({}).createPayment(sreq()), UNAVAILABLE, 'disabled');
  assert.equal(String(new StripeCheckout({ secretKey: 'sk_live_abc' })), 'StripeCheckout(live=true)');
});

test('stripe webhook 验签：正例（含轮换密钥时的多个 v1）；反例——错密钥、改 body、重排 JSON 空白、时间戳过期 / 在未来、缺头、畸形头、畸形 v1、没配 webhook secret', async () => {
  const T = 1_800_000_000_000, { ch, fake } = str(() => T);
  await ch.createPayment(sreq({ now: T }));
  const msg = fake.pay('ABCDEFGHJKMN');
  const n = ch.verifyNotify({ body: Buffer.from(msg.body), headers: msg.headers });
  assert.deepEqual({ kind: n.kind, orderNo: n.orderNo, providerRef: n.providerRef, paymentRef: n.paymentRef, amountMinor: n.amountMinor, currency: n.currency }, { kind: PAID, orderNo: 'ABCDEFGHJKMN', providerRef: 'cs_test_00000001', paymentRef: 'pi_test_00000001', amountMinor: 1800, currency: 'cny' });
  assert.deepEqual(ch.notifyAck(), { status: 200, body: 'ok' });
  const rotated = fake.webhook('checkout.session.completed', fake.sessionObject(fake.byOrder.get('ABCDEFGHJKMN')), { extraSig: ['v1=' + '0'.repeat(64)] });
  assert.equal(ch.verifyNotify({ body: rotated.body, headers: rotated.headers }).kind, PAID, '多个 v1：任意一个对即可（密钥轮换期）');
  const bad = (m, code) => invalid(() => ch.verifyNotify({ body: Buffer.from(m.body), headers: m.headers }), code);
  const wrong = fake.webhook('checkout.session.completed', fake.sessionObject(fake.byOrder.get('ABCDEFGHJKMN')), { secret: 'whsec_other' }); bad(wrong, 'sign_error');
  const body2 = JSON.stringify(JSON.parse(msg.body), null, 2); bad({ body: body2, headers: msg.headers }, 'sign_error');   // 同样内容重排空白：签名对不上（要用原始字节）
  bad({ body: msg.body.replace('1800', '1'), headers: msg.headers }, 'sign_error');
  bad(fake.webhook('checkout.session.completed', {}, { t: Math.floor(T / 1000) - 301 }), 'timestamp_out_of_tolerance');
  bad(fake.webhook('checkout.session.completed', {}, { t: Math.floor(T / 1000) + 301 }), 'timestamp_out_of_tolerance');
  assert.equal(ch.verifyNotify({ ...(() => { const m = fake.webhook('checkout.session.completed', fake.sessionObject(fake.byOrder.get('ABCDEFGHJKMN')), { t: Math.floor(T / 1000) - 299 }); return { body: m.body, headers: m.headers }; })() }).kind, PAID, '299 秒前：在时间窗内');
  bad({ body: msg.body, headers: {} }, 'missing signature'); bad({ body: msg.body, headers: { 'stripe-signature': 'garbage' } }, 'bad signature header');
  bad({ body: msg.body, headers: { 'stripe-signature': `t=${Math.floor(T / 1000)},v1=zz` } }, 'sign_error'); bad({ body: msg.body, headers: { 'stripe-signature': `t=${Math.floor(T / 1000)}` } }, 'bad signature header');
  bad({ body: msg.body, headers: { 'Stripe-Signature': msg.headers['stripe-signature'].replace(/v1=./, 'v1=中') } }, 'sign_error');
  const notJson = fake.webhook('x', {}, { body: 'not json' }); bad(notJson, 'bad payload');
  invalid(() => new StripeCheckout({ secretKey: 'sk' }).verifyNotify({ body: msg.body, headers: msg.headers }), 'webhook secret not configured', 503);
  assert.equal(ch.verifyNotify({ body: msg.body, headers: { 'Stripe-Signature': msg.headers['stripe-signature'] } }).kind, PAID, '头名大小写不敏感');
});

test('stripe 事件翻译：completed(paid / unpaid)、async 成功 / 失败、expired、charge.refunded（全额 / 部分）、拒付、未知类型；订单号取 metadata.order_id，缺了用 client_reference_id', () => {
  const { ch } = str();
  const sess = (extra = {}) => ({ id: 'cs_1', client_reference_id: 'REFREFREFREF', metadata: { order_id: 'ORDORDORDORD' }, payment_status: 'paid', payment_intent: 'pi_1', amount_total: 1800, currency: 'CNY', ...extra });
  const ev = (type, object) => ch.parseEvent({ id: 'evt_1', type, data: { object } });
  const paid = ev('checkout.session.completed', sess()); assert.deepEqual([paid.kind, paid.orderNo, paid.currency, paid.paymentRef], [PAID, 'ORDORDORDORD', 'cny', 'pi_1']);
  assert.equal(ev('checkout.session.completed', sess({ metadata: {} })).orderNo, 'REFREFREFREF');
  assert.equal(ev('checkout.session.completed', sess({ payment_status: 'unpaid' })).kind, PENDING);
  assert.equal(ev('checkout.session.async_payment_succeeded', sess()).kind, PAID); assert.equal(ev('checkout.session.async_payment_failed', sess({ payment_status: 'unpaid' })).kind, FAILED);
  assert.equal(ev('checkout.session.expired', sess({ payment_status: 'unpaid' })).kind, EXPIRED);
  assert.equal(ev('checkout.session.async_payment_succeeded', sess({ payment_status: 'unpaid' })).kind, IGNORED, '异步成功但状态不是 paid：不入账');
  const charge = (o) => ({ id: 'ch_1', payment_intent: 'pi_1', amount: 1800, currency: 'cny', metadata: { order_id: 'ORDORDORDORD' }, ...o });
  assert.equal(ev('charge.refunded', charge({ refunded: true, amount_refunded: 1800 })).kind, REFUNDED); assert.equal(ev('charge.refunded', charge({ refunded: false, amount_refunded: 500 })).kind, IGNORED);
  assert.deepEqual([ev('charge.dispute.created', charge({ reason: 'fraudulent' })).kind, ev('charge.dispute.created', charge({ reason: 'fraudulent' })).reason], [DISPUTED, 'fraudulent']);
  assert.equal(ev('customer.created', {}).kind, IGNORED);
  assert.throws(() => ch.parseEvent({ type: 'x' }), (e) => e instanceof InvalidNotification);
});

test('stripe 查单、退款（Idempotency-Key 去重、超额 / 不存在 = 明确失败、5xx 与网络 = 结果未知）、关单', async () => {
  const { ch, fake } = str();
  assert.equal((await ch.queryOrder('X', null)).status, 'not_found');
  const c = await ch.createPayment(sreq());
  assert.deepEqual((await ch.queryOrder('ABCDEFGHJKMN', c.providerRef)), { status: 'pending', rawStatus: 'open', amountMinor: 1800, currency: 'cny', providerRef: c.providerRef, paymentRef: null });
  fake.pay('ABCDEFGHJKMN');
  const q = await ch.queryOrder('ABCDEFGHJKMN', c.providerRef); assert.deepEqual([q.status, q.amountMinor, q.paymentRef], ['paid', 1800, 'pi_test_00000001']);
  const r1 = await ch.refund('pi_test_00000001', 500, 'cny', { idempotencyKey: 'refund-A', orderNo: 'ABCDEFGHJKMN' });
  assert.deepEqual([r1.ok, r1.status], [true, 'succeeded']);
  const sent = fake.calls('/v1/refunds')[0]; assert.deepEqual([sent.form.payment_intent, sent.form.amount, sent.form.reason, sent.form.metadata.order_id, sent.headers['idempotency-key']], ['pi_test_00000001', '500', 'requested_by_customer', 'ABCDEFGHJKMN', 'refund-A']);
  await ch.refund('pi_test_00000001', 500, 'cny', { idempotencyKey: 'refund-A' }); assert.equal(fake.sessions.get(c.providerRef).refunded, 500, '同一个 Idempotency-Key：只退一次');
  const over = await ch.refund('pi_test_00000001', 5000, 'cny', { idempotencyKey: 'refund-B' }); assert.deepEqual([over.ok, over.code, over.definite], [false, 'amount_too_large', true]);
  const none = await ch.refund('pi_nope', 100, 'cny', { idempotencyKey: 'refund-C' }); assert.deepEqual([none.ok, none.definite], [false, true]);
  fake.failNetwork.add('/v1/refunds'); await rejects(ch.refund('pi_test_00000001', 100, 'cny', { idempotencyKey: 'refund-D' }), NETWORK); fake.failNetwork.clear();
  fake.refundError = { status: 500, error: { type: 'api_error' } }; await rejects(ch.refund('pi_test_00000001', 100, 'cny', { idempotencyKey: 'refund-E' }), NETWORK, 'http_500'); fake.refundError = null;
  await rejects(ch.refund('', 100, 'cny'), REJECTED, 'no_provider_ref'); await rejects(new StripeCheckout({}).refund('pi', 1, 'cny'), UNAVAILABLE);
  await ch.cancel('ABCDEFGHJKMN', c.providerRef); assert.equal(fake.sessions.get(c.providerRef).expired, true);
  assert.ok(ch.manualRefundSteps('ABCDEFGHJKMN', 'pi_x')[0].includes('pi_x')); assert.ok(ch.refundHints.amount_too_large);
  assert.deepEqual([ch.name, ch.notifyPath, ch.capabilities.flows], ['stripe_checkout', '/pay/stripe/webhook', ['redirect']]);
});

// ============================== 注册表与密钥 ==============================
test('payments/ 的通道文件自包含：只 import 同目录和 node:*（可整个拷走复用）', () => {
  const dir = path.join(here, '../../server/payments');
  for (const f of ['channel.mjs', 'money.mjs', 'alipay_f2f.mjs', 'stripe_checkout.mjs']) {
    const imports = [...fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1]);
    assert.ok(imports.every((i) => i.startsWith('node:') || i.startsWith('./')), `${f}: ${imports}`);
  }
  assert.ok(!fs.existsSync(path.join(dir, 'xorpay.mjs')) && !fs.existsSync(path.join(dir, 'fake-xorpay.mjs')), 'XorPay 已移除');
});

test('通道注册表：默认关；mock 同时有假支付宝和假 Stripe；真实通道缺密钥启动就报错并点名；XorPay 已移除；乱写的值报错', () => {
  assert.deepEqual([paymentFromEnv({}).mode, paymentFromEnv({}).channels.size], ['off', 0]); assert.equal(paymentFromEnv({ MAOMAO_PAYMENT: 'off' }).channel, null);
  const m = paymentFromEnv({ MAOMAO_PAYMENT: 'mock' });
  assert.deepEqual([m.mode, [...m.channels.keys()], Object.keys(m.fakes)], ['mock', ['alipay_f2f', 'stripe_checkout'], ['alipay_f2f', 'stripe_checkout']]);
  assert.ok(m.channels.get('alipay_f2f').enabled && m.channels.get('stripe_checkout').enabled && m.fake instanceof FakeAlipay);
  assert.throws(() => paymentFromEnv({ MAOMAO_PAYMENT: 'alipay_f2f' }), /ALIPAY_APP_ID/);
  assert.throws(() => paymentFromEnv({ MAOMAO_PAYMENT: 'alipay_f2f', ALIPAY_APP_ID: 'a' }), /ALIPAY_SELLER_ID/);
  assert.throws(() => paymentFromEnv({ MAOMAO_PAYMENT: 'alipay_f2f', ALIPAY_APP_ID: 'a', ALIPAY_SELLER_ID: 's' }), /ALIPAY_PRIVATE_KEY/);
  assert.throws(() => paymentFromEnv({ MAOMAO_PAYMENT: 'alipay_f2f', ALIPAY_APP_ID: 'a', ALIPAY_SELLER_ID: 's', ALIPAY_PRIVATE_KEY: testKeys().appPrivate }), /ALIPAY_PUBLIC_KEY/);
  assert.throws(() => paymentFromEnv({ MAOMAO_PAYMENT: 'stripe_checkout' }), /STRIPE_SECRET_KEY/);
  assert.throws(() => paymentFromEnv({ MAOMAO_PAYMENT: 'stripe', STRIPE_SECRET_KEY: 'sk_test_x' }), /STRIPE_WEBHOOK_SECRET/);
  assert.throws(() => paymentFromEnv({ MAOMAO_PAYMENT: 'xorpay', XORPAY_AID: 'a', XORPAY_APP_SECRET: 's' }), /XorPay 通道已移除/);
  assert.throws(() => paymentFromEnv({ MAOMAO_PAYMENT: 'wechat' }), /off \/ mock \/ alipay_f2f \/ stripe_checkout/);
  assert.throws(() => paymentFromEnv({ MAOMAO_PAYMENT: 'alipay_f2f', ALIPAY_APP_ID: 'a', ALIPAY_SELLER_ID: 's', ALIPAY_PRIVATE_KEY: 'garbage', ALIPAY_PUBLIC_KEY: testKeys().alipayPublicPem }), /应用私钥无法解析/);
  const k = testKeys();
  const live = paymentFromEnv({ MAOMAO_PAYMENT: 'alipay, stripe', ALIPAY_APP_ID: 'a', ALIPAY_SELLER_ID: 's', ALIPAY_PRIVATE_KEY: k.appPrivate, ALIPAY_PUBLIC_KEY: k.alipayPublicPem, STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_x', ALIPAY_GATEWAY: 'https://openapi-sandbox.dl.alipaydev.com/gateway.do' });
  assert.deepEqual([live.mode, [...live.channels.keys()], live.fakes, live.channels.get('alipay_f2f').gateway], ['live', ['alipay_f2f', 'stripe_checkout'], null, 'https://openapi-sandbox.dl.alipaydev.com/gateway.do']);
  assert.ok(!String(live.channels.get('stripe_checkout')).includes('sk_test_x'));
});

test('密钥文件：*_FILE 指向权限 600 的文件才读（组或其他人可读直接拒绝），文件优先于同名环境变量；整条链路能用文件里的私钥签名', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maomao-secrets-')), k = testKeys();
  const w = (name, body, mode) => { const f = path.join(dir, name); fs.writeFileSync(f, body, { mode }); fs.chmodSync(f, mode); return f; };
  const priv = w('app.pem', k.appPrivate, 0o600), pub = w('alipay-pub.pem', k.alipayPublicPem, 0o600), loose = w('loose.pem', k.appPrivate, 0o644), whsec = w('whsec', 'whsec_file\n', 0o600);
  assert.equal(readSecret({ X_FILE: whsec, X: 'env' }, 'X'), 'whsec_file', '文件优先，去掉末尾换行'); assert.equal(readSecret({ X: ' env ' }, 'X'), 'env'); assert.equal(readSecret({}, 'X'), '');
  assert.throws(() => readSecret({ X_FILE: loose }, 'X'), /chmod 600/);
  assert.throws(() => readSecret({ X_FILE: path.join(dir, 'nope') }, 'X'), /ENOENT/);
  const p = paymentFromEnv({ MAOMAO_PAYMENT: 'alipay_f2f', ALIPAY_APP_ID: 'a', ALIPAY_SELLER_ID: 's', ALIPAY_PRIVATE_KEY_FILE: priv, ALIPAY_PUBLIC_KEY_FILE: pub });
  assert.equal(p.channels.get('alipay_f2f').enabled, true);
  assert.throws(() => paymentFromEnv({ MAOMAO_PAYMENT: 'alipay_f2f', ALIPAY_APP_ID: 'a', ALIPAY_SELLER_ID: 's', ALIPAY_PRIVATE_KEY_FILE: loose, ALIPAY_PUBLIC_KEY_FILE: pub }), /chmod 600/);
});

// ============================== 告警 ==============================
test('告警：同一未解除告警 24 小时只通知一次（期间只累加次数）；解除后再来重新通知；节流时长可配；通道告警类型按通道名', () => {
  const db = openDb(':memory:'); migrate(db);
  const got = []; const onAlert = (a) => got.push(a.kind);
  const t0 = Date.parse('2026-12-09T00:00:00Z');
  assert.equal(raiseAlert(db, 'k', 'm', { now: t0, onAlert }), true);
  for (let i = 1; i <= 100; i++) assert.equal(raiseAlert(db, 'k', 'm', { now: t0 + i * 60_000, onAlert }), false, `第 ${i} 分钟`);
  assert.equal(got.length, 1); assert.equal(db.prepare("SELECT count FROM ops_alerts WHERE kind = 'k'").get().count, 101);
  assert.equal(raiseAlert(db, 'k', 'm', { now: t0 + 24 * 3600_000, onAlert }), true, '满 24 小时再通知'); assert.equal(got.length, 2);
  resolveAlert(db, 'k', t0 + 25 * 3600_000);
  assert.equal(raiseAlert(db, 'k', 'm', { now: t0 + 25 * 3600_000 + 1000, onAlert }), true, '解除后再来是新告警');
  assert.equal(raiseAlert(db, 'k', 'm', { now: t0 + 25 * 3600_000 + 2000, onAlert, notifyEveryMs: 1000 }), true, '节流时长可配');
  assert.equal(channelAlertKind('alipay_f2f'), 'channel_error:alipay_f2f'); assert.equal(ANOMALY_KIND, 'payment_anomaly');
  assert.equal(resolveAlert(db, 'k'), true); assert.equal(resolveAlert(db, 'k'), false); assert.ok(!activeAlerts(db).some((a) => a.kind === 'k'));
});
