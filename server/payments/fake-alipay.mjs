// 假的支付宝开放平台：在进程内按官方接口格式模拟 gateway.do（precreate / query / refund / close），不出网。
// 测试和开发预览（MAOMAO_PAYMENT=mock）共用，所以 mock 通道走的是和真实通道完全相同的签名、验签、解析代码：
//   · 校验请求的 RSA2 签名（用应用公钥）；响应用「支付宝私钥」签名，原文子串签名（和真实平台一样）
//   · pay(orderNo) 标记已付并返回一份签了名的异步通知表单（回调是否送达由调用方决定，用来模拟「回调丢失」）
// 密钥对是进程内现生成的测试密钥，不是任何真实密钥。
import crypto from 'node:crypto';
import { AlipayF2F, rsa2Sign, rsa2Verify, signContent } from './alipay_f2f.mjs';
import { parseYuan, yuanStr } from './money.mjs';

let keys;
export function testKeys() {   // 进程内只生成一次（RSA 2048 约几十毫秒）
  keys ??= (() => {
    const gen = () => crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
    const app = gen(), alipay = gen();
    const pem = (k, t) => k.export({ type: t, format: 'pem' });
    return { appPrivate: pem(app.privateKey, 'pkcs8'), appPublic: app.publicKey, alipayPrivate: alipay.privateKey, alipayPublicPem: pem(alipay.publicKey, 'spki'), appPublicPem: pem(app.publicKey, 'spki') };
  })();
  return keys;
}
export const MOCK_APP_ID = '2021000000000001', MOCK_SELLER_ID = '2088000000000002';

export class FakeAlipay {
  constructor({ appId = MOCK_APP_ID, sellerId = MOCK_SELLER_ID } = {}) {
    this.appId = appId; this.sellerId = sellerId; this.k = testKeys();
    this.requests = [];            // { method, biz, params }
    this.orders = new Map();       // out_trade_no → { total_amount, subject, notifyUrl, tradeNo, paid, closed, refunded, refundReqs: Map }
    this.createOverride = [];      // 依次返回的 precreate 业务失败 { code, sub_code, sub_msg }（空 = 成功）
    this.statusOverride = new Map();   // out_trade_no → 强制的 trade_status
    this.refundOverride = null;    // 强制退款的业务失败 { code, sub_code, sub_msg }
    this.failNetwork = new Set();  // 这些 method 抛网络错误（如 'alipay.trade.refund'）
    this.httpStatus = new Map();   // method → 非 2xx 状态码（模拟网关 5xx）
    this.tamperResponse = false;   // 篡改响应内容但不重新签名（测试响应验签）
    this.n = 0;
  }
  calls(method) { return this.requests.filter((r) => r.method === method); }

  fetch = async (url, init = {}) => {
    const params = Object.fromEntries(new URLSearchParams(init.body));
    const method = params.method, biz = params.biz_content ? JSON.parse(params.biz_content) : {};
    this.requests.push({ method, biz, params });
    if (this.failNetwork.has(method)) throw new TypeError('fetch failed');
    if (this.httpStatus.has(method)) return { ok: false, status: this.httpStatus.get(method), text: async () => '<html>bad gateway</html>' };
    return { ok: true, status: 200, text: async () => this.respond(params, biz) };
  };

  respond(params, biz) {
    const key = params.method.replace(/\./g, '_') + '_response';
    if (params.app_id !== this.appId) return JSON.stringify({ error_response: { code: '40002', msg: 'Invalid Arguments', sub_code: 'isv.invalid-app-id', sub_msg: '无效的 appId 参数' } });
    if (params.sign_type !== 'RSA2' || !rsa2Verify(signContent(params), params.sign, this.k.appPublic)) return JSON.stringify({ error_response: { code: '40002', msg: 'Invalid Arguments', sub_code: 'isv.invalid-signature', sub_msg: '验签出错，建议检查签名字符串或签名私钥与应用公钥是否匹配' } });
    this.n++;
    let resp = this.route(params.method, biz, params);
    let raw = JSON.stringify(resp);
    const sign = rsa2Sign(raw, this.k.alipayPrivate);   // 对响应原文子串签名
    if (this.tamperResponse) raw = raw.replace('"10000"', '"10000"').replace(/"qr_code":"[^"]*"/, '"qr_code":"https://evil.example/pay"').replace(/"trade_status":"[A-Z_]+"/, '"trade_status":"TRADE_SUCCESS"');
    return `{"${key}":${raw},"sign":"${sign}"}`;
  }

  route(method, biz, params) {
    const ok = (extra) => ({ code: '10000', msg: 'Success', ...extra });
    const fail = (sub_code, sub_msg = sub_code) => ({ code: '40004', msg: 'Business Failed', sub_code, sub_msg });
    const o = this.orders.get(biz.out_trade_no);
    if (method === 'alipay.trade.precreate') {
      if (this.createOverride.length) return this.createOverride.shift();
      if (!biz.out_trade_no || !biz.total_amount || !biz.subject) return { code: '40002', msg: 'Invalid Arguments', sub_code: 'isv.invalid-parameter', sub_msg: '缺少必选参数' };
      if (!params.notify_url) return { code: '40002', msg: 'Invalid Arguments', sub_code: 'isv.invalid-parameter', sub_msg: 'notify_url' };
      if (o && (o.total_amount !== biz.total_amount || o.subject !== biz.subject)) return fail('ACQ.CONTEXT_INCONSISTENT', '交易信息被篡改');
      if (o?.paid) return fail('ACQ.TRADE_HAS_SUCCESS', '交易已被支付');
      this.orders.set(biz.out_trade_no, o ?? { total_amount: biz.total_amount, subject: biz.subject, notifyUrl: params.notify_url, sellerId: biz.seller_id, tradeNo: `2026120922001400${String(this.n).padStart(12, '0')}`, paid: false, closed: false, refunded: 0, refundReqs: new Map() });
      return ok({ out_trade_no: biz.out_trade_no, qr_code: `https://qr.alipay.com/mock${biz.out_trade_no.toLowerCase()}` });
    }
    if (method === 'alipay.trade.query') {
      if (!o) return fail('ACQ.TRADE_NOT_EXIST', '交易不存在');
      const st = this.statusOverride.get(biz.out_trade_no) ?? (o.paid ? 'TRADE_SUCCESS' : o.closed ? 'TRADE_CLOSED' : 'WAIT_BUYER_PAY');
      return ok({ trade_no: o.tradeNo, out_trade_no: biz.out_trade_no, trade_status: st, total_amount: o.total_amount, buyer_logon_id: 'mo***@example.com' });
    }
    if (method === 'alipay.trade.refund') {
      if (this.refundOverride) return { code: '40004', msg: 'Business Failed', sub_msg: this.refundOverride.sub_code, ...this.refundOverride };
      const t = o ?? [...this.orders.values()].find((x) => x.tradeNo === biz.trade_no);
      if (!t || !t.paid) return fail('ACQ.TRADE_NOT_EXIST', '交易不存在或未付款');
      const prev = t.refundReqs.get(biz.out_request_no);
      if (prev !== undefined) return ok({ trade_no: t.tradeNo, refund_fee: prev, fund_change: 'N' });   // 同一个退款请求号：幂等，只退一次
      const amt = biz.refund_amount, cents = parseYuan(amt);
      if (!cents || t.refunded + cents > parseYuan(t.total_amount)) return fail('ACQ.REFUND_AMT_NOT_EQUAL_TOTAL', '退款金额超限');
      t.refunded += cents; t.refundReqs.set(biz.out_request_no, yuanStr(cents));
      return ok({ trade_no: t.tradeNo, refund_fee: yuanStr(cents), fund_change: 'Y' });
    }
    if (method === 'alipay.trade.close') {
      if (!o) return fail('ACQ.TRADE_NOT_EXIST', '交易不存在');
      o.closed = true; return ok({ out_trade_no: biz.out_trade_no, trade_no: o.tradeNo });
    }
    return { code: '40004', msg: 'Business Failed', sub_code: 'isv.invalid-method', sub_msg: method };
  }

  // 买家付款：标记已付，返回支付宝会 POST 到 notify_url 的那份签名表单
  pay(orderNo, opts = {}) {
    const o = this.orders.get(orderNo);
    if (!o) throw new Error(`fake alipay: no such order ${orderNo}`);
    o.paid = true;
    return this.notifyForm(orderNo, opts);
  }
  notifyForm(orderNo, { totalAmount, status = 'TRADE_SUCCESS', appId = this.appId, sellerId = this.sellerId, tradeNo, notifyId, signWith = this.k.alipayPrivate, signType = 'RSA2', tamper = null } = {}) {
    const o = this.orders.get(orderNo);
    const f = {
      notify_time: '2026-12-09 12:00:00', notify_type: 'trade_status_sync', notify_id: notifyId ?? `20261209002221200000000${String(++this.n).padStart(3, '0')}`, app_id: appId, charset: 'utf-8', version: '1.0', sign_type: signType,
      trade_no: tradeNo ?? o.tradeNo, out_trade_no: orderNo, buyer_id: '2088000000000001', seller_id: sellerId, trade_status: status, total_amount: totalAmount ?? o.total_amount, receipt_amount: totalAmount ?? o.total_amount,
      subject: o.subject, gmt_payment: '2026-12-09 12:00:00', fund_bill_list: '[{"amount":"' + (totalAmount ?? o.total_amount) + '","fundChannel":"ALIPAYACCOUNT"}]',
    };
    f.sign = rsa2Sign(signContent(f, { excludeSignType: true }), signWith);
    return tamper ? { ...f, ...tamper } : f;   // tamper：签完名之后再改字段（验签应当失败）
  }
}

export function mockAlipay(fake = new FakeAlipay()) {
  const channel = new AlipayF2F({ appId: fake.appId, sellerId: fake.sellerId, privateKey: fake.k.appPrivate, alipayPublicKey: fake.k.alipayPublicPem, fetchImpl: fake.fetch });
  return { channel, fake };
}
