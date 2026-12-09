// XorPay 通道（https://xorpay.com/htdocs/xorpay.md，子页面 https://xorpay.com/doc/*.html）。零依赖，只用 Node 内置 fetch。
// 移植自 stopmo-stickers app/payments/channels/xorpay.py（接口与签名规则见 docs/payments.md 的对照表）。
//
// - XorPayAlipay：pay_type=alipay（支付宝当面付）。返回 info.qr：PC 显示二维码；手机浏览器直接跳转 qr 拉起支付宝（文档称 H5）；
//   「聚合A」通道要套 alipays://platformapi/startapp?appId=20000067&url=…（doc/alipay.html「说明」「最后」）。
// - 签名：参数值按固定顺序纯字符串拼接 + app secret → UTF-8 → MD5 → 小写 hex（doc/sign.html、xorpay.md「签名算法」）。
// - 回调：POST 表单 aoid / order_id / pay_price / pay_time / more / detail / sign，sign = md5(aoid+order_id+pay_price+pay_time+secret)；
//   应答 HTTP 200 + ok/success，否则按 1/2/4/16/64/300 分钟重试 6 次（doc/notify.html）。
// - 查单：GET /api/query2/{aid}?order_id=&sign=md5(order_id+secret)（doc/query.html「订单状态查询2」）。
// - 退款：POST /api/refund/{aoid}，price + sign=md5(price+secret)，每单部分退款 ≤50 次（doc/refund.html）。
// - 余额：平台手续费从预充值余额扣，余额不足下单返回 fee_error。文档没有余额查询接口。
import crypto from 'node:crypto';
import {
  ALREADY_PAID, BALANCE, NETWORK, ORDER_CONFLICT, PAID, REJECTED, UNAVAILABLE,
  ChannelError, InvalidNotification, PaymentChannel,
} from './channel.mjs';

export const DEFAULT_API_BASE = 'https://xorpay.com';
export const DEFAULT_EXPIRE = 7200;   // 文档默认 7200 秒

// 下单返回的 status → ChannelError.kind（doc/alipay.html「返回参数」、xorpay.md「错误码」）
export const CREATE_ERRORS = {
  fee_error: BALANCE, order_exist: ORDER_CONFLICT, order_expire: ORDER_CONFLICT, order_payed: ALREADY_PAID,
  no_contract: UNAVAILABLE, no_alipay_contract: UNAVAILABLE, alipay_api_error: UNAVAILABLE, wechat_api_error: UNAVAILABLE, app_off: UNAVAILABLE, aid_not_exist: UNAVAILABLE,
};
// 查单 status（doc/query.html）→ 统一状态
export const QUERY_STATUS = { payed: 'paid', success: 'paid', new: 'pending', expire: 'expired', not_exist: 'not_found', fee_error: 'fee_error' };
const NOTIFY_FIELDS = ['aoid', 'order_id', 'pay_price', 'pay_time', 'sign'];

// 退款失败码 → 给运维看的中文提示（移植自 stopmo-stickers REFUND_HINTS）
export const REFUND_HINTS = {
  order_error: '订单在 XorPay 侧不是已付（success）状态，API 退不了：补单入账或回调没成功通知的订单会这样，请在 XorPay 后台 / 支付宝 App 里人工退，再用 --manual 标记',
  price_error: '退款金额超过原金额或已退金额',
  sign_error: '退款签名错误：检查 XORPAY_APP_SECRET',
  alipay_api_error: '支付宝接口报错：可能被风控关闭了退款，请在支付宝 App 里人工退',
};
export const sign = (...parts) => crypto.createHash('md5').update(parts.join(''), 'utf8').digest('hex');

// 分 → "99.00"（文档：必须是两位小数的字符串，不能是 "99" 或数字）
export function priceStr(amountMinor) {
  if (!Number.isInteger(amountMinor) || amountMinor <= 0) throw new ChannelError(REJECTED, 'amount', '金额必须是正整数分');
  return `${Math.floor(amountMinor / 100)}.${String(amountMinor % 100).padStart(2, '0')}`;
}
// 回调 pay_price（如 "99.00"）→ 分；不是正数或多于两位小数时 null。不经过浮点，避免 0.29 → 28.999…
export function parsePrice(v) {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(v ?? '').trim());
  if (!m) return null;
  const cents = Number(m[1]) * 100 + Number((m[2] ?? '').padEnd(2, '0') || 0);
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null;
}
export const h5Links = (qr) => ({ direct: qr, scheme: 'alipays://platformapi/startapp?appId=20000067&url=' + encodeURIComponent(qr) });

export class XorPayChannel extends PaymentChannel {
  payType = ''; method = '';
  // fetchImpl：测试与 mock 通道注入假的 fetch，真实通道用全局 fetch（直连，不读代理环境变量）
  constructor({ aid = '', appSecret = '', apiBase = DEFAULT_API_BASE, fetchImpl = globalThis.fetch, timeoutMs = 10_000, enabled = true } = {}) {
    super();
    this.aid = aid; this.apiBase = (apiBase || DEFAULT_API_BASE).replace(/\/+$/, '');
    Object.defineProperty(this, '_secret', { value: appSecret, enumerable: false });   // 不进 JSON / console.log
    this.fetchImpl = fetchImpl; this.timeoutMs = timeoutMs; this._enabled = enabled;
  }
  toString() { return `${this.constructor.name}(aid=${this.aid}, apiBase=${this.apiBase})`; }   // 不把 secret 打进日志
  [Symbol.for('nodejs.util.inspect.custom')]() { return this.toString(); }
  get configured() { return Boolean(this.aid && this._secret); }
  get enabled() { return this._enabled && this.configured; }

  async _call(method, path, { data, params } = {}) {
    let url = this.apiBase + path;
    if (params) url += '?' + new URLSearchParams(params);
    const init = { method, signal: AbortSignal.timeout(this.timeoutMs) };
    if (data) { init.body = new URLSearchParams(data); init.headers = { 'content-type': 'application/x-www-form-urlencoded' }; }
    let body;
    try {
      const res = await this.fetchImpl(url, init);
      if (res.ok === false) throw Object.assign(new Error('http'), { name: 'HttpError', status: res.status });   // B3：网关的 5xx / 4xx 不是 XorPay 的业务应答，结果未知，按 NETWORK 处理（退款因此会锁住而不是被当成「明确失败」重试）
      body = await res.json();
    } catch (e) { throw new ChannelError(NETWORK, e?.status ? `http_${e.status}` : (e?.name ?? 'Error'), `${method} ${path.split('/')[2]}`); }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) throw new ChannelError(NETWORK, 'bad_body');
    return body;
  }

  // req = { orderNo, amountMinor, currency, description, notifyUrl, expiresIn, metadata:{orderId}, now }
  async createPayment(req) {
    if (!this.enabled) throw new ChannelError(UNAVAILABLE, 'disabled');
    if (String(req.currency).toLowerCase() !== 'cny') throw new ChannelError(REJECTED, 'currency', 'XorPay 只收人民币');
    const price = priceStr(req.amountMinor);
    const data = { name: req.description, pay_type: this.payType, price, order_id: req.orderNo, notify_url: req.notifyUrl, expire: String(req.expiresIn || DEFAULT_EXPIRE) };
    if (req.metadata?.orderId) data.more = String(req.metadata.orderId);   // 回调原样带回
    data.sign = sign(req.description, this.payType, price, req.orderNo, req.notifyUrl, this._secret);
    const body = await this._call('POST', `/api/pay/${encodeURIComponent(this.aid)}`, { data });
    const st = String(body.status ?? '');
    if (st !== 'ok') throw new ChannelError(CREATE_ERRORS[st] ?? REJECTED, st, typeof body.info === 'string' ? body.info : '');
    const info = body.info && typeof body.info === 'object' ? body.info : {};
    const qr = String(info.qr ?? '');
    if (!qr) throw new ChannelError(REJECTED, 'no_qr');
    if (!/^https:\/\//i.test(qr)) throw new ChannelError(REJECTED, 'bad_qr');   // 只接受 https 链接：它会变成页面上可点的 href
    // 文档表格写 expire_in，示例里是 expires_in：两个都认
    let expiresIn = Number(body.expires_in || body.expire_in || req.expiresIn || DEFAULT_EXPIRE);
    if (!Number.isFinite(expiresIn) || expiresIn <= 0) expiresIn = req.expiresIn || DEFAULT_EXPIRE;
    return { orderNo: req.orderNo, providerRef: body.aoid ?? null, expiresAt: (req.now ?? Date.now()) + expiresIn * 1000, qr, methodsOffered: [this.method], raw: { expiresIn } };
  }

  // 文档「生成二维码」：GET /qr?data=…，返回图片（由访客浏览器加载）
  qrImageUrl(qr) { return `${this.apiBase}/qr?${new URLSearchParams({ data: qr })}`; }

  // form：已解析的表单字段对象。验签失败、缺字段抛 InvalidNotification；金额、幂等由业务层处理。
  verifyNotify({ form } = {}) {
    if (!this.configured) throw new InvalidNotification('not configured', 503);
    const f = Object.fromEntries(Object.entries(form ?? {}).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => [k, String(v)]));
    if (NOTIFY_FIELDS.some((k) => !f[k])) throw new InvalidNotification('missing_argument');
    const want = sign(f.aoid, f.order_id, f.pay_price, f.pay_time, this._secret);
    const got = f.sign.trim().toLowerCase();
    // B4：先按字节长度比较（多字节 UTF-8 的字符数与字节数不同，直接喂 timingSafeEqual 会抛 RangeError → 500），再常量时间比较
    const a = Buffer.from(want, 'utf8'), b = Buffer.from(got, 'utf8');
    if (!/^[0-9a-f]{32}$/.test(got) || a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new InvalidNotification('sign_error');
    const detail = { aoid: f.aoid, orderNo: f.order_id, payPrice: f.pay_price, payTime: f.pay_time };
    try {   // detail：transaction_id / bank_type / buyer；buyer 是消费者信息，不带出去
      const d = JSON.parse(f.detail || '{}');
      if (d && typeof d === 'object') { detail.transactionId = d.transaction_id ?? null; detail.bankType = d.bank_type ?? null; }
    } catch { /* detail 不是 JSON：忽略 */ }
    return { eventId: `notify:${f.aoid}`, kind: PAID, type: 'notify', orderId: f.more || null, orderNo: f.order_id, providerRef: f.aoid, amountMinor: parsePrice(f.pay_price), currency: 'cny', detail };
  }
  notifyAck() { return { status: 200, body: 'success' }; }

  async queryOrder(orderNo) {
    if (!this.enabled) throw new ChannelError(UNAVAILABLE, 'disabled');
    const body = await this._call('GET', `/api/query2/${encodeURIComponent(this.aid)}`, { params: { order_id: orderNo, sign: sign(orderNo, this._secret) } });
    const raw = String(body.status ?? '');
    return { status: QUERY_STATUS[raw] ?? 'unknown', rawStatus: raw };
  }

  // 全额或部分退款。XorPay 没有幂等键：业务层要自己防重复。网络错误抛 ChannelError(NETWORK)：结果未知，不要自动重发。
  async refund(providerRef, amountMinor, currency = 'cny') {
    if (!this.enabled) throw new ChannelError(UNAVAILABLE, 'disabled');
    if (String(currency).toLowerCase() !== 'cny') throw new ChannelError(REJECTED, 'currency', 'XorPay 只收人民币');
    if (!providerRef) throw new ChannelError(REJECTED, 'no_provider_ref');
    const price = priceStr(amountMinor);
    const body = await this._call('POST', `/api/refund/${encodeURIComponent(providerRef)}`, { data: { price, sign: sign(price, this._secret) } });
    const st = String(body.status ?? '');
    return { ok: st === 'ok', status: st === 'ok' ? 'succeeded' : 'failed', code: st, message: typeof body.info === 'string' ? body.info : '' };
  }

  manualRefundSteps(orderNo, providerRef) {
    return [
      `登录 xorpay.com 后台 → 订单管理，按平台订单号 ${providerRef || '（未知）'} 或商户订单号 ${orderNo || '（未知）'} 找到这笔并退款`,
      '后台退不了（例如被风控关闭了退款）时，在签约的支付宝 App 里找到这笔收款退款',
      '确认钱已退回后，运行 server/admin.mjs refund --order <订单号> --manual：订单置为已退款并记审计',
    ];
  }
}

export class XorPayAlipay extends XorPayChannel {
  name = 'xorpay_alipay'; payType = 'alipay'; method = 'alipay';
  capabilities = { currencies: ['cny'], methods: ['alipay'], flows: ['qr', 'h5'], apiRefund: true, partialRefund: true, query: true, cancel: false, notifyRetries: '6 次：1/2/4/16/64/300 分钟' };
}
