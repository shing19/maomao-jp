// 假的 Stripe API：在进程内按官方接口格式模拟 Checkout Session 与 Refund，不出网。
// 测试和开发预览（MAOMAO_PAYMENT=mock）共用：mock 通道走和真实通道相同的表单编码、webhook 验签、事件解析。
//   · POST /v1/checkout/sessions（校验必需字段与 Authorization，同一个 Idempotency-Key 返回同一个 session）
//   · GET /v1/checkout/sessions/{id}、POST …/expire、POST /v1/refunds（Idempotency-Key 去重，超额 400）
//   · pay(orderNo) 标记已付并返回一个签了名的 checkout.session.completed webhook（{ body, headers }）
import crypto from 'node:crypto';
import { StripeCheckout } from './stripe_checkout.mjs';

export const MOCK_SECRET_KEY = 'sk_test_mock_not_real_0123456789', MOCK_WEBHOOK_SECRET = 'whsec_mock_not_real_0123456789';

// a[b][0][c]=1 → { a: { b: [ { c: '1' } ] } }
export function parseNested(search) {
  const root = {};
  for (const [k, v] of new URLSearchParams(search)) {
    const path = [...k.matchAll(/[^[\]]+/g)].map((m) => m[0]);
    let cur = root;
    path.forEach((p, i) => { const last = i === path.length - 1, nextIsIdx = /^\d+$/.test(path[i + 1] ?? ''); if (last) cur[p] = v; else cur = cur[p] ??= nextIsIdx ? [] : {}; });
  }
  return root;
}

export class FakeStripe {
  constructor({ secretKey = MOCK_SECRET_KEY, webhookSecret = MOCK_WEBHOOK_SECRET, now = Date.now } = {}) {
    this.secretKey = secretKey; this.webhookSecret = webhookSecret; this.nowFn = now;
    this.requests = [];            // { method, path, form, headers }
    this.sessions = new Map();     // id → { orderNo, amount, currency, paid, params, pi, refunded }
    this.byOrder = new Map();      // orderNo → session
    this.idem = new Map();         // Idempotency-Key → 响应
    this.failNetwork = new Set();  // 路径前缀，如 '/v1/refunds'
    this.httpStatus = new Map();   // 路径前缀 → 非 2xx 状态码
    this.createError = [];         // 依次返回的 4xx 错误 { status, error }
    this.refundError = null;       // { status, error }
    this.n = 0;
  }
  calls(prefix) { return this.requests.filter((r) => r.path.startsWith(prefix)); }
  respond(status, body) { return { ok: status < 400, status, json: async () => body }; }

  fetch = async (url, init = {}) => {
    const u = new URL(url), method = init.method ?? 'GET', headers = Object.fromEntries(Object.entries(init.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
    const form = init.body ? parseNested(init.body) : {};
    this.requests.push({ method, path: u.pathname, form, headers });
    for (const p of this.failNetwork) if (u.pathname.startsWith(p)) throw new TypeError('fetch failed');
    for (const [p, st] of this.httpStatus) if (u.pathname.startsWith(p)) return this.respond(st, { error: { type: 'api_error', message: 'gateway' } });
    if (headers.authorization !== `Bearer ${this.secretKey}`) return this.respond(401, { error: { type: 'invalid_request_error', code: 'api_key_invalid', message: 'Invalid API Key provided' } });
    const key = headers['idempotency-key'];
    if (method === 'POST' && key && this.idem.has(key)) return this.idem.get(key);
    const r = this.route(method, u.pathname, form);
    if (method === 'POST' && key && r.status < 400) this.idem.set(key, r);
    return r;
  };

  route(method, path, form) {
    this.n++;
    const err = (status, code, message = code) => this.respond(status, { error: { type: 'invalid_request_error', code, message } });
    if (method === 'POST' && path === '/v1/checkout/sessions') {
      if (this.createError.length) { const e = this.createError.shift(); return this.respond(e.status, { error: e.error }); }
      const li = form.line_items?.[0]?.price_data;
      if (!li?.currency || !li?.unit_amount || !form.success_url || form.mode !== 'payment') return err(400, 'parameter_missing', 'Missing required param');
      const id = `cs_test_${String(this.n).padStart(8, '0')}`, orderNo = form.client_reference_id;
      const s = { id, orderNo, amount: Number(li.unit_amount), currency: li.currency, paid: false, expired: false, params: form, pi: `pi_test_${String(this.n).padStart(8, '0')}`, refunded: 0 };
      this.sessions.set(id, s); this.byOrder.set(orderNo, s);
      return this.respond(200, { id, object: 'checkout.session', url: `/api/dev/stripe/${orderNo}`, expires_at: Number(form.expires_at), payment_status: 'unpaid', status: 'open', amount_total: s.amount, currency: s.currency });
    }
    const m = /^\/v1\/checkout\/sessions\/([^/]+)(\/expire)?$/.exec(path);
    if (m) {
      const s = this.sessions.get(decodeURIComponent(m[1]));
      if (!s) return err(404, 'resource_missing', 'No such checkout.session');
      if (m[2] && method === 'POST') { s.expired = true; return this.respond(200, { id: s.id, status: 'expired' }); }
      return this.respond(200, { id: s.id, status: s.expired ? 'expired' : s.paid ? 'complete' : 'open', payment_status: s.paid ? 'paid' : 'unpaid', amount_total: s.amount, currency: s.currency, payment_intent: s.paid ? s.pi : null });
    }
    if (method === 'POST' && path === '/v1/refunds') {
      if (this.refundError) return this.respond(this.refundError.status, { error: this.refundError.error });
      const s = [...this.sessions.values()].find((x) => x.pi === form.payment_intent);
      if (!s || !s.paid) return err(400, 'resource_missing', 'No such payment_intent');
      const amount = Number(form.amount ?? s.amount - s.refunded);
      if (s.refunded + amount > s.amount) return err(400, 'amount_too_large', 'Refund amount is greater than unrefunded amount on charge');
      s.refunded += amount;
      return this.respond(200, { id: `re_test_${String(this.n).padStart(8, '0')}`, object: 'refund', status: 'succeeded', amount, payment_intent: s.pi });
    }
    return err(404, 'resource_missing', `Unrecognized request URL ${path}`);
  }

  // 买家付款成功：标记已付，返回 Stripe 会 POST 到 webhook 的 { body, headers }
  pay(orderNo, opts = {}) {
    const s = this.byOrder.get(orderNo);
    if (!s) throw new Error(`fake stripe: no such order ${orderNo}`);
    s.paid = true;
    return this.webhook('checkout.session.completed', this.sessionObject(s), opts);
  }
  sessionObject(s) {
    return { id: s.id, object: 'checkout.session', client_reference_id: s.orderNo, metadata: { order_id: s.orderNo }, payment_status: s.paid ? 'paid' : 'unpaid', payment_intent: s.pi, amount_total: s.amount, currency: s.currency, status: 'complete' };
  }
  // 签名：t=<时间戳>,v1=HMAC-SHA256(secret, `${t}.${body}`)
  webhook(type, object, { secret = this.webhookSecret, t = Math.floor(this.nowFn() / 1000), eventId, body: bodyOverride, extraSig = [] } = {}) {
    const body = bodyOverride ?? JSON.stringify({ id: eventId ?? `evt_test_${String(++this.n).padStart(8, '0')}`, object: 'event', type, created: t, data: { object } });
    const v1 = crypto.createHmac('sha256', secret).update(`${t}.${body}`).digest('hex');
    return { body, headers: { 'stripe-signature': [`t=${t}`, `v1=${v1}`, ...extraSig].join(','), 'content-type': 'application/json' } };
  }
}

export function mockStripe(fake = new FakeStripe(), { now = Date.now } = {}) {
  const channel = new StripeCheckout({ secretKey: fake.secretKey, webhookSecret: fake.webhookSecret, fetchImpl: fake.fetch, allowRelativeRedirect: true, now });
  return { channel, fake };
}
