// 假的 XorPay：按 https://xorpay.com/htdocs/xorpay.md 的接口与签名规则在进程内模拟，不出网。
// 测试用它顶替网络层；开发预览（MAOMAO_PAYMENT=mock）也用它，所以 mock 通道走的是和真实通道完全相同的签名、验签、解析代码。
// - POST /api/pay/{aid}：校验 aid、sign(name+pay_type+price+order_id+notify_url+secret)；同一 order_id 参数不同 → order_exist。
// - GET  /api/query2/{aid}?order_id&sign=md5(order_id+secret)：已付 → payed，否则 new / not_exist。
// - POST /api/refund/{aoid}：校验 sign(price+secret)，退款超原金额 → price_error。
import crypto from 'node:crypto';
import { sign } from './xorpay.mjs';
import { XorPayAlipay } from './xorpay.mjs';

export const MOCK_AID = 'aid_mock_0001';
export const MOCK_SECRET = 'xorpay_mock_secret_not_real_0123456789';

export class FakeXorPay {
  constructor({ aid = MOCK_AID, secret = MOCK_SECRET } = {}) {
    this.aid = aid; this.secret = secret;
    this.requests = [];           // { method, path, form, query }
    this.orders = new Map();      // order_id → { params, aoid, price, notifyUrl, paid, refunded }
    this.payStatus = [];          // 依次返回的下单状态（空 = ok）
    this.queryOverride = new Map();   // order_id → 强制的查单 status
    this.refundStatus = null;     // 强制退款结果
    this.failNetwork = new Set(); // 这些路径前缀抛网络错误
    this.httpStatus = new Map();  // 接口名（pay / query2 / refund）→ 非 2xx 状态码，模拟网关 5xx
    this.n = 0;
  }

  calls(prefix) { return this.requests.filter((r) => r.path.startsWith(prefix)); }

  fetch = async (url, init = {}) => {
    const u = new URL(url), method = init.method ?? 'GET';
    const form = init.body ? Object.fromEntries(new URLSearchParams(init.body)) : {};
    const query = Object.fromEntries(u.searchParams);
    this.requests.push({ method, path: u.pathname, form, query });
    for (const p of this.failNetwork) if (u.pathname.startsWith(p)) throw new TypeError('fetch failed');
    if (this.httpStatus.has(u.pathname.split('/')[2])) { const st = this.httpStatus.get(u.pathname.split('/')[2]); return { ok: false, status: st, json: async () => ({ status: 'gateway_error' }) }; }
    return { ok: true, status: 200, json: async () => this.route(method, u.pathname, form, query) };
  };

  route(method, path, form, query) {
    this.n++;
    const parts = path.split('/').filter(Boolean);
    if (method === 'POST' && parts[0] === 'api' && parts[1] === 'pay') {
      if (parts[2] !== this.aid) return { status: 'aid_not_exist' };
      const need = ['name', 'pay_type', 'price', 'order_id', 'notify_url', 'sign'];
      if (need.some((k) => !form[k])) return { status: 'missing_argument' };
      if (form.sign !== sign(form.name, form.pay_type, form.price, form.order_id, form.notify_url, this.secret)) return { status: 'sign_error' };
      if (this.payStatus.length) { const st = this.payStatus.shift(); if (st !== 'ok') return { status: st, info: 'fake' }; }
      const keyed = JSON.stringify(need.filter((k) => k !== 'sign').map((k) => form[k]));
      const prev = this.orders.get(form.order_id);
      if (prev && prev.keyed !== keyed) return { status: 'order_exist' };
      const rec = prev ?? { keyed, aoid: `aoid${String(this.n).padStart(6, '0')}`, price: form.price, notifyUrl: form.notify_url, more: form.more ?? '', paid: false, refunded: 0 };
      this.orders.set(form.order_id, rec);
      return { status: 'ok', aoid: rec.aoid, expires_in: Number(form.expire || 7200), info: { qr: `https://qr.alipay.com/mock${rec.aoid}` } };
    }
    if (method === 'GET' && parts[0] === 'api' && parts[1] === 'query2') {
      if (parts[2] !== this.aid) return { status: 'aid_not_exist' };
      if (query.sign !== sign(query.order_id ?? '', this.secret)) return { status: 'sign_error' };
      if (this.queryOverride.has(query.order_id)) return { status: this.queryOverride.get(query.order_id) };
      const o = this.orders.get(query.order_id);
      return { status: !o ? 'not_exist' : o.paid ? 'payed' : 'new' };
    }
    if (method === 'POST' && parts[0] === 'api' && parts[1] === 'refund') {
      if (form.sign !== sign(form.price ?? '', this.secret)) return { status: 'sign_error' };
      if (this.refundStatus) return { status: this.refundStatus, info: 'fake' };
      const rec = [...this.orders.values()].find((o) => o.aoid === parts[2]);
      if (!rec || !rec.paid) return { status: 'order_error' };
      const total = Number(rec.price), amount = Number(form.price);
      if (rec.refunded + amount > total) return { status: 'price_error' };
      rec.refunded += amount;
      return { status: 'ok' };
    }
    return { status: 'not_found' };
  }

  // 买家付款：标记已付，返回 XorPay 会 POST 到 notify_url 的那份签名表单（回调是否送达由调用方决定，用来模拟「回调丢失」）
  pay(orderId, { payPrice = null, payTime = '2026-12-09 10:00:00' } = {}) {
    const o = this.orders.get(orderId);
    if (!o) throw new Error(`fake xorpay: no such order ${orderId}`);
    o.paid = true;
    return this.notifyForm(orderId, { payPrice, payTime });
  }
  notifyForm(orderId, { payPrice = null, payTime = '2026-12-09 10:00:00', secret = this.secret } = {}) {
    const o = this.orders.get(orderId);
    const price = payPrice ?? o.price;
    return {
      aoid: o.aoid, order_id: orderId, pay_price: price, pay_time: payTime, more: o.more,
      detail: JSON.stringify({ transaction_id: '2026120922001400000000000001', bank_type: 'ALIPAYACCOUNT', buyer: '138****0000' }),
      sign: sign(o.aoid, orderId, price, payTime, secret),
    };
  }
}

export function mockChannel(fake = new FakeXorPay()) {
  const channel = new XorPayAlipay({ aid: fake.aid, appSecret: fake.secret, fetchImpl: fake.fetch });
  return { channel, fake };
}
