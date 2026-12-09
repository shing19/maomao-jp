// Stripe Checkout 通道（卡）。零依赖，直接调 Stripe REST API（api.stripe.com，表单编码）与自己验 webhook 签名。
// 接口命名对齐 stopmo-stickers 的 app/payments/channels/stripe_checkout.py（那份用 stripe-python），行为也照它：
//   · 建单：Checkout Session，line_items 用 price_data 显式写 currency + unit_amount（和页面是同一个金额）；adaptive_pricing 关掉，
//     结账币种与金额必须等于页面价（https://docs.stripe.com/payments/currencies/localize-prices/adaptive-pricing ）
//   · 回调：Stripe-Signature = `t=<时间戳>,v1=<HMAC-SHA256(secret, "<t>.<原始请求体>")>`，5 分钟时间窗（https://docs.stripe.com/webhooks#verify-manually ）
//   · 退款：POST /v1/refunds，payment_intent + Idempotency-Key；关单：sessions/{id}/expire
// 币种：猫猫教室价目是人民币。Stripe 的 presentment currency 含 CNY，美国账户可以收 CNY 并结算成 USD（换汇费约 1%，见 docs/decisions.md D23）；
// 如果 Shing 的账户不能以 CNY 对卡收款，把 config.payment.stripe.currency 改成 usd，按 cnyPerUsd 折算，订单里记的是实际扣款币种与金额。
import crypto from 'node:crypto';
import { EXPIRED, FAILED, IGNORED, NETWORK, PAID, PENDING, REFUNDED, DISPUTED, REJECTED, UNAVAILABLE, ChannelError, InvalidNotification, PaymentChannel } from './channel.mjs';

export const DEFAULT_API_BASE = 'https://api.stripe.com';
const SESSION_EVENTS = ['checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.async_payment_failed', 'checkout.session.expired'];

// 嵌套对象 → Stripe 的表单编码：{a:{b:[{c:1}]}} → a[b][0][c]=1
export function formEncode(obj, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((x, i) => (x !== null && typeof x === 'object' ? formEncode(x, `${key}[${i}]`, out) : out.append(`${key}[${i}]`, String(x))));
    else if (typeof v === 'object') formEncode(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

export const REFUND_HINTS = {
  charge_already_refunded: '这笔已经全额退过款了',
  amount_too_large: '退款金额超过可退余额',
  charge_disputed: '这笔已被持卡人拒付（争议中），不能退款，按 Stripe Dashboard 的争议流程处理',
  resource_missing: 'Stripe 侧找不到这笔 PaymentIntent：核对订单里的 payment_ref，或用 Dashboard 人工退款',
};

export class StripeCheckout extends PaymentChannel {
  name = 'stripe_checkout'; label = '银行卡（Stripe）'; notifyPath = '/pay/stripe/webhook'; method = 'card';
  capabilities = { currencies: ['cny', 'usd'], methods: ['card'], flows: ['redirect'], apiRefund: true, partialRefund: true, query: true, cancel: true, notifyRetries: '最多 3 天，指数退避（Stripe 官方）' };
  refundHints = REFUND_HINTS;

  // allowRelativeRedirect：只给 mock 通道用（假的 Checkout 页在本站 /api/dev/stripe/<订单号>）
  constructor({ secretKey = '', webhookSecret = '', apiBase = DEFAULT_API_BASE, fetchImpl = globalThis.fetch, timeoutMs = 15_000, now = Date.now, allowRelativeRedirect = false, restrictToCard = true, toleranceSec = 300, enabled = true } = {}) {
    super();
    this.apiBase = apiBase.replace(/\/+$/, ''); this.fetchImpl = fetchImpl; this.timeoutMs = timeoutMs; this.nowFn = now;
    this.allowRelativeRedirect = allowRelativeRedirect; this.restrictToCard = restrictToCard; this.toleranceSec = toleranceSec; this._enabled = enabled;
    Object.defineProperty(this, '_key', { value: secretKey, enumerable: false });
    Object.defineProperty(this, '_whsec', { value: webhookSecret, enumerable: false });
  }
  toString() { return `StripeCheckout(live=${/^(sk|rk)_live_/.test(this._key)})`; }
  [Symbol.for('nodejs.util.inspect.custom')]() { return this.toString(); }
  get enabled() { return this._enabled && Boolean(this._key); }

  async _call(method, path, { form, idempotencyKey } = {}) {
    const headers = { authorization: `Bearer ${this._key}`, ...(form && { 'content-type': 'application/x-www-form-urlencoded' }), ...(idempotencyKey && { 'idempotency-key': idempotencyKey }) };
    let res, body;
    try { res = await this.fetchImpl(this.apiBase + path, { method, headers, body: form ? formEncode(form) : undefined, signal: AbortSignal.timeout(this.timeoutMs) }); body = await res.json(); }
    catch (e) { throw new ChannelError(NETWORK, e?.name ?? 'Error', `${method} ${path.split('/')[2] ?? ''}`); }
    if (res.status >= 500 || res.status === 429 || (res.status === 409)) throw new ChannelError(NETWORK, `http_${res.status}`, `${method} ${path.split('/')[2] ?? ''}`);   // 5xx / 限流 / 幂等冲突：结果未知，可稍后重试
    if (res.status >= 400) { const e = body?.error ?? {}; throw new ChannelError(res.status === 401 || res.status === 403 ? UNAVAILABLE : REJECTED, String(e.code ?? e.type ?? `http_${res.status}`), String(e.message ?? '').slice(0, 200)); }
    if (body === null || typeof body !== 'object') throw new ChannelError(NETWORK, 'bad_body');
    return body;
  }

  // req = { orderNo, amountMinor, currency, description, returnUrl, cancelUrl, expiresIn, metadata, locale, now }
  async createPayment(req) {
    if (!this.enabled) throw new ChannelError(UNAVAILABLE, 'disabled');
    const now = req.now ?? this.nowFn();
    const form = {
      mode: 'payment',
      line_items: [{ quantity: 1, price_data: { currency: String(req.currency).toLowerCase(), unit_amount: req.amountMinor, product_data: { name: String(req.description).slice(0, 250) } } }],
      ...(this.restrictToCard && { payment_method_types: ['card'] }),   // Dashboard 里开了别的方式也不显示：避免同一单出现第二个人民币入口
      adaptive_pricing: { enabled: false },
      client_reference_id: req.orderNo, metadata: { order_id: req.orderNo, ...req.metadata },
      payment_intent_data: { metadata: { order_id: req.orderNo } },   // PaymentIntent 的 metadata 会快照到 Charge，charge.refunded 靠它找订单
      success_url: req.returnUrl, cancel_url: req.cancelUrl,
      expires_at: Math.floor(now / 1000) + Math.max(1800, Math.min(req.expiresIn || 7200, 86400)),   // Stripe 要求 30 分钟 – 24 小时
      locale: req.locale ?? 'zh',
    };
    if (!Number.isInteger(req.amountMinor) || req.amountMinor <= 0) throw new ChannelError(REJECTED, 'amount', '金额必须是正整数');
    const s = await this._call('POST', '/v1/checkout/sessions', { form, idempotencyKey: `checkout:${req.orderNo}` });
    const url = String(s.url ?? '');
    if (!(/^https:\/\/([a-z0-9-]+\.)*stripe\.com\//i.test(url) || (this.allowRelativeRedirect && url.startsWith('/')))) throw new ChannelError(REJECTED, 'bad_redirect_url');   // 会变成页面跳转目标：只接受 stripe.com
    return { orderNo: req.orderNo, providerRef: s.id, expiresAt: (s.expires_at ?? form.expires_at) * 1000, redirectUrl: url, methodsOffered: ['card'], raw: {} };
  }

  // 验 Stripe-Signature（原始请求体字节！不能先 JSON.parse 再 stringify）
  verifyNotify({ body, headers = {} } = {}) {
    if (!this._whsec) throw new InvalidNotification('webhook secret not configured', 503);
    const sig = Object.entries(headers).find(([k]) => k.toLowerCase() === 'stripe-signature')?.[1];
    if (!sig) throw new InvalidNotification('missing signature');
    const parts = String(sig).split(',').map((p) => p.trim().split('=')), t = parts.find(([k]) => k === 't')?.[1], v1s = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
    if (!/^\d{1,12}$/.test(t ?? '') || v1s.length === 0) throw new InvalidNotification('bad signature header');
    if (Math.abs(this.nowFn() / 1000 - Number(t)) > this.toleranceSec) throw new InvalidNotification('timestamp_out_of_tolerance');   // 防重放旧事件
    const raw = Buffer.isBuffer(body) ? body : Buffer.from(String(body ?? ''));
    const want = Buffer.from(crypto.createHmac('sha256', this._whsec).update(`${t}.`).update(raw).digest('hex'), 'utf8');
    const ok = v1s.some((v) => { const b = Buffer.from(String(v), 'utf8'); return /^[0-9a-f]{64}$/.test(v) && b.length === want.length && crypto.timingSafeEqual(want, b); });
    if (!ok) throw new InvalidNotification('sign_error');
    let event; try { event = JSON.parse(raw.toString('utf8')); } catch { throw new InvalidNotification('bad payload'); }
    return this.parseEvent(event);
  }
  notifyAck() { return { status: 200, body: 'ok' }; }

  parseEvent(event) {
    const { id, type = '' } = event ?? {};
    if (!id) throw new InvalidNotification('no event id');
    const obj = event.data?.object ?? {}, md = obj.metadata ?? {};
    const n = { eventId: id, kind: IGNORED, type, orderId: null, orderNo: null, providerRef: null, paymentRef: null, amountMinor: null, currency: null, reason: '', detail: {} };
    if (SESSION_EVENTS.includes(type)) {
      n.orderNo = n.orderId = md.order_id || obj.client_reference_id || null; n.providerRef = obj.id ?? null;
      n.paymentRef = typeof obj.payment_intent === 'string' ? obj.payment_intent : null;
      n.amountMinor = Number.isInteger(obj.amount_total) ? obj.amount_total : null; n.currency = String(obj.currency ?? '').toLowerCase() || null;
      if (type === 'checkout.session.expired') n.kind = EXPIRED;
      else if (type === 'checkout.session.async_payment_failed') n.kind = FAILED;
      else if (obj.payment_status === 'paid') n.kind = PAID;
      else if (obj.payment_status === 'unpaid' && type === 'checkout.session.completed') n.kind = PENDING;   // 异步方式：等 async_payment_succeeded / failed
      else n.reason = `unexpected_payment_status ${obj.payment_status}`;
    } else if (type === 'charge.refunded') {
      n.orderNo = n.orderId = md.order_id ?? null; n.providerRef = obj.id ?? null; n.paymentRef = obj.payment_intent ?? null; n.amountMinor = obj.amount ?? null; n.currency = obj.currency ?? null;
      n.kind = obj.refunded || (obj.amount_refunded ?? 0) >= (obj.amount ?? 1) ? REFUNDED : IGNORED; n.detail = { refundedMinor: obj.amount_refunded ?? null };
    } else if (type === 'charge.dispute.created') {
      n.orderNo = n.orderId = md.order_id ?? null; n.providerRef = obj.id ?? null; n.paymentRef = obj.payment_intent ?? null; n.kind = DISPUTED; n.reason = obj.reason ?? '';
    }
    return n;
  }

  async queryOrder(orderNo, providerRef) {
    if (!this.enabled) throw new ChannelError(UNAVAILABLE, 'disabled');
    if (!providerRef) return { status: 'not_found', rawStatus: 'no_session' };
    const s = await this._call('GET', `/v1/checkout/sessions/${encodeURIComponent(providerRef)}`);
    const status = s.payment_status === 'paid' ? 'paid' : s.status === 'expired' ? 'expired' : 'pending';
    return { status, rawStatus: String(s.status ?? ''), amountMinor: Number.isInteger(s.amount_total) ? s.amount_total : null, currency: String(s.currency ?? '').toLowerCase() || null, providerRef: s.id, paymentRef: typeof s.payment_intent === 'string' ? s.payment_intent : null };
  }

  // providerRef = PaymentIntent。Idempotency-Key 让重复请求只退一次。4xx = Stripe 明确拒绝（可重试 / 人工）；5xx、网络 = 结果未知，抛 NETWORK
  async refund(providerRef, amountMinor, currency, { idempotencyKey, orderNo } = {}) {
    if (!this.enabled) throw new ChannelError(UNAVAILABLE, 'disabled');
    if (!providerRef) throw new ChannelError(REJECTED, 'no_provider_ref');
    try {
      const r = await this._call('POST', '/v1/refunds', { form: { payment_intent: providerRef, amount: amountMinor, reason: 'requested_by_customer', metadata: { order_id: orderNo } }, idempotencyKey });
      const status = String(r.status ?? '');
      return { ok: status !== 'failed' && status !== 'canceled', status, code: status, message: '', refundRef: r.id, definite: status === 'failed' || status === 'canceled' };
    } catch (e) {
      if (e instanceof ChannelError && (e.kind === REJECTED || e.kind === UNAVAILABLE)) return { ok: false, status: 'failed', code: e.code, message: e.detail, definite: true };
      throw e;
    }
  }

  async cancel(orderNo, providerRef) { await this._call('POST', `/v1/checkout/sessions/${encodeURIComponent(providerRef ?? orderNo)}/expire`, { form: {} }); }

  manualRefundSteps(orderNo, providerRef) {
    return [`Stripe Dashboard → Payments，搜 PaymentIntent ${providerRef || '（未知）'}（或订单号 ${orderNo || '（未知）'}），点 Refund`, '确认后运行 server/admin.mjs refund --order <订单号> --manual：订单置为已退款并记审计'];
  }
}
