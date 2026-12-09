// 支付宝当面付（alipay.trade.precreate 预下单出二维码）直连支付宝开放平台，零依赖，只用 Node 内置 crypto 与 fetch。
// 接口命名对齐 stopmo-stickers 的 app/payments/channels/base.py 的 PaymentChannel：createPayment / verifyNotify / queryOrder / refund /
// manualRefundSteps / cancel / notifyAck / capabilities（JS 驼峰）。依据支付宝开放平台官方文档：
//   · 请求公共参数与 RSA2 签名：https://opendocs.alipay.com/common/02kf5q （app_id、method、format、charset、sign_type、sign、timestamp、version、notify_url、biz_content）
//   · alipay.trade.precreate https://opendocs.alipay.com/open/8ad49e4a_alipay.trade.precreate （out_trade_no、total_amount、subject、timeout_express → 响应 qr_code）
//   · alipay.trade.query / alipay.trade.refund / alipay.trade.close（同一目录下的 alipay.trade.* 页面）
//   · 异步通知与验签 https://opendocs.alipay.com/open/203/105286 （去掉 sign、sign_type，按参数名升序拼 k=v&…，用支付宝公钥验 RSA2；成功后回纯文本 success）
// 签名：RSA2 = SHA256withRSA（PKCS#1 v1.5），应用私钥签请求，支付宝公钥验响应和通知；待签串是原始值（不做 URL 编码），空值参数不参与。
// 本通道用「公钥模式」（接口加签方式选「公钥」）；支付宝开放平台对部分新应用要求「公钥证书模式」——若 Shing 的应用只能选证书模式，需要另外加证书序列号与根证书校验，见 docs/payments.md。
import crypto from 'node:crypto';
import { ALREADY_PAID, NETWORK, ORDER_CONFLICT, PAID, PENDING, EXPIRED, REJECTED, UNAVAILABLE, ChannelError, InvalidNotification, PaymentChannel } from './channel.mjs';
import { parseYuan, yuanStr } from './money.mjs';

export const DEFAULT_GATEWAY = 'https://openapi.alipay.com/gateway.do';
export const SANDBOX_GATEWAY = 'https://openapi-sandbox.dl.alipaydev.com/gateway.do';
const MIN = 60;

// 去掉头尾空白；没有 PEM 头的（支付宝开放平台工具导出的是裸 base64）补上；环境变量里的字面 \n 还原成换行
export function toPem(raw, kind) {
  let s = String(raw ?? '').trim().replace(/\\n/g, '\n');
  if (!s) throw new Error(`${kind} 为空`);
  if (/-----BEGIN /.test(s)) return s;
  const body = s.replace(/\s+/g, '').match(/.{1,64}/g).join('\n');
  return `-----BEGIN ${kind}-----\n${body}\n-----END ${kind}-----\n`;
}
export function loadPrivateKey(raw) {
  const s = String(raw ?? '').trim().replace(/\\n/g, '\n');
  if (!s) throw new Error('应用私钥无法解析：为空');
  const attempts = /-----BEGIN /.test(s) ? [s] : [toPem(s, 'PRIVATE KEY'), toPem(s, 'RSA PRIVATE KEY')];   // 工具导出的可能是 PKCS8 或 PKCS1
  let err;
  for (const a of attempts) { try { return crypto.createPrivateKey(a); } catch (e) { err = e; } }
  throw new Error('应用私钥无法解析（需要 PKCS8 或 PKCS1 的 RSA 私钥）：' + (err?.code ?? err?.message));
}
export function loadPublicKey(raw) {
  try { return crypto.createPublicKey(toPem(raw, 'PUBLIC KEY')); } catch (e) { throw new Error('支付宝公钥无法解析（需要 X.509 SPKI 格式）：' + (e?.code ?? e?.message)); }
}

// 待签串：参数名升序，k=v 用 & 连接；值为空的不参与；excludeSignType 用于验通知（sign 与 sign_type 都不参与），请求签名只排除 sign
export function signContent(params, { excludeSignType = false } = {}) {
  return Object.keys(params).filter((k) => k !== 'sign' && !(excludeSignType && k === 'sign_type') && params[k] !== undefined && params[k] !== null && String(params[k]) !== '')
    .sort().map((k) => `${k}=${params[k]}`).join('&');
}
export const rsa2Sign = (content, privateKey) => crypto.createSign('RSA-SHA256').update(content, 'utf8').sign(privateKey, 'base64');
export function rsa2Verify(content, signature, publicKey) {
  // 签名必须是规范的 base64（长度是 4 的倍数、填充只在末尾）：Node 的解码器很宽松，会忽略末尾的垃圾，不先卡住就会放过「改过但仍能解出同一字节」的畸形签名
  if (typeof signature !== 'string' || !/^(?:[A-Za-z0-9+/]{4})+(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$|^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)$/.test(signature)) return false;
  try { return signature.length > 0 && crypto.createVerify('RSA-SHA256').update(content, 'utf8').verify(publicKey, signature, 'base64'); } catch { return false; }
}

// 从响应原文里取出 `"<method>_response":{...}` 的原始子串（支付宝对这一段原文签名，不能 JSON.parse 再 stringify）
export function extractResponse(text, key) {
  const at = text.indexOf(`"${key}"`);
  if (at < 0) return null;
  const start = text.indexOf('{', text.indexOf(':', at));
  if (start < 0) return null;
  let depth = 0, inStr = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inStr) { if (ch === '\\') i++; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true; else if (ch === '{') depth++; else if (ch === '}' && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

// 业务失败子码 → 统一错误类别（只列文档里明确的；其余按 REJECTED）
const SUB_KIND = {
  'ACQ.TRADE_HAS_SUCCESS': ALREADY_PAID, 'ACQ.CONTEXT_INCONSISTENT': ORDER_CONFLICT, 'ACQ.TRADE_HAS_CLOSE': ORDER_CONFLICT,
  'ACQ.ACCESS_FORBIDDEN': UNAVAILABLE, 'ACQ.SELLER_NOT_EXIST': UNAVAILABLE, 'ACQ.SELLER_STATUS_NOT_NORMAL': UNAVAILABLE, 'ACQ.PRODUCT_NOT_SIGN': UNAVAILABLE,
  'isv.invalid-app-id': UNAVAILABLE, 'isv.app-not-online': UNAVAILABLE, 'isv.missing-signature-config': UNAVAILABLE,
  'aop.invalid-app-auth-token': UNAVAILABLE, 'aop.auth-token-time-out': UNAVAILABLE,
};
// 退款里确定没有退成功的子码（可以重试）；其余失败（含系统繁忙）按「结果不确定」锁住，人工核对
const REFUND_DEFINITE = new Set(['ACQ.TRADE_NOT_EXIST', 'ACQ.TRADE_STATUS_ERROR', 'ACQ.REFUND_AMT_NOT_EQUAL_TOTAL', 'ACQ.REASON_TRADE_REFUND_FEE_ERR', 'ACQ.TRADE_NOT_ALLOW_REFUND', 'ACQ.INVALID_PARAMETER', 'ACQ.REFUND_FEE_ERROR', 'ACQ.SELLER_BALANCE_NOT_ENOUGH']);
export const REFUND_HINTS = {
  'ACQ.TRADE_NOT_EXIST': '支付宝侧找不到这笔交易：核对 trade_no / 商户订单号，或这笔根本没有付款成功',
  'ACQ.SELLER_BALANCE_NOT_ENOUGH': '卖家支付宝余额不足以退款：给收款账户充值后再退，或在支付宝 App 里人工退',
  'ACQ.REFUND_AMT_NOT_EQUAL_TOTAL': '退款金额与支付宝记录不一致',
  'ACQ.TRADE_NOT_ALLOW_REFUND': '这笔交易当前不允许退款（超过可退期限或已全额退款）',
  'ACQ.SYSTEM_ERROR': '支付宝系统繁忙：结果不确定，先到商家平台核对有没有退成功',
};

export class AlipayF2F extends PaymentChannel {
  name = 'alipay_f2f'; label = '支付宝'; notifyPath = '/pay/alipay/notify'; method = 'alipay';
  capabilities = { currencies: ['cny'], methods: ['alipay'], flows: ['qr', 'h5'], apiRefund: true, partialRefund: true, query: true, cancel: true, notifyRetries: '约 24 小时：4 分、10 分、10 分、1 小时、2 小时、6 小时、15 小时（支付宝官方）' };
  refundHints = REFUND_HINTS;

  // privateKey / alipayPublicKey：PEM 或裸 base64 文本；fetchImpl 与 now 可注入（测试与 mock 用）
  constructor({ appId = '', sellerId = '', privateKey = '', alipayPublicKey = '', gateway = DEFAULT_GATEWAY, fetchImpl = globalThis.fetch, timeoutMs = 10_000, now = Date.now, enabled = true } = {}) {
    super();
    this.appId = appId; this.sellerId = sellerId; this.gateway = gateway; this.fetchImpl = fetchImpl; this.timeoutMs = timeoutMs; this.nowFn = now; this._enabled = enabled;
    const hide = (k, v) => Object.defineProperty(this, k, { value: v, enumerable: false });   // 密钥不进 JSON / console.log
    hide('_priv', privateKey ? loadPrivateKey(privateKey) : null); hide('_pub', alipayPublicKey ? loadPublicKey(alipayPublicKey) : null);
  }
  toString() { return `AlipayF2F(app_id=${this.appId}, gateway=${this.gateway})`; }
  [Symbol.for('nodejs.util.inspect.custom')]() { return this.toString(); }
  get configured() { return Boolean(this.appId && this._priv && this._pub); }
  get enabled() { return this._enabled && this.configured; }

  // ---------- HTTP：签名请求、验响应 ----------
  async _call(method, biz, extra = {}, now = this.nowFn()) {
    const ts = new Date(now + 8 * 3600_000).toISOString().replace('T', ' ').slice(0, 19);   // 北京时间 yyyy-MM-dd HH:mm:ss
    const params = { app_id: this.appId, method, format: 'JSON', charset: 'utf-8', sign_type: 'RSA2', timestamp: ts, version: '1.0', ...extra, biz_content: JSON.stringify(biz) };
    params.sign = rsa2Sign(signContent(params), this._priv);
    let text;
    try {
      const res = await this.fetchImpl(`${this.gateway}?charset=utf-8`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' }, body: new URLSearchParams(params), signal: AbortSignal.timeout(this.timeoutMs) });
      if (res.ok === false) throw Object.assign(new Error('http'), { name: 'HttpError', status: res.status });   // 网关非 2xx：结果未知，按 NETWORK
      text = await res.text();
    } catch (e) { throw new ChannelError(NETWORK, e?.status ? `http_${e.status}` : (e?.name ?? 'Error'), method); }
    const key = method.replace(/\./g, '_') + '_response';
    const raw = extractResponse(text, key);
    let body; try { body = JSON.parse(text); } catch { throw new ChannelError(NETWORK, 'bad_body', method); }
    if (raw === null) {   // 没有业务响应：多半是 error_response（公共参数错误，如验签失败、app_id 无效），没有签名，不可信但能读出原因
      const e = body?.error_response;
      if (e) throw new ChannelError(SUB_KIND[e.sub_code] ?? REJECTED, e.sub_code ?? e.code ?? 'error_response', String(e.sub_msg ?? e.msg ?? '').slice(0, 120));
      throw new ChannelError(NETWORK, 'bad_body', method);
    }
    if (!rsa2Verify(raw, body.sign, this._pub)) throw new ChannelError(REJECTED, 'bad_response_sign', method);   // 响应验签：防中间人伪造二维码 / 支付成功
    return JSON.parse(raw);
  }
  _check(r, extraDefinite) {   // 10000 成功；其余按 code / sub_code 抛
    if (r.code === '10000') return r;
    if (r.code === '20000') throw new ChannelError(NETWORK, 'service_unavailable', String(r.sub_msg ?? r.msg ?? '').slice(0, 120));   // 支付宝服务不可用：结果未知
    const sub = r.sub_code ?? r.code;
    throw Object.assign(new ChannelError(r.code === '20001' || r.code === '40006' ? UNAVAILABLE : (SUB_KIND[sub] ?? REJECTED), sub, String(r.sub_msg ?? r.msg ?? '').slice(0, 120)), { alipayCode: r.code, subCode: r.sub_code });
  }

  // ---------- 预下单 ----------
  // req = { orderNo, amountMinor, currency, description, notifyUrl, expiresIn, now }
  async createPayment(req) {
    if (!this.enabled) throw new ChannelError(UNAVAILABLE, 'disabled');
    if (String(req.currency).toLowerCase() !== 'cny') throw new ChannelError(REJECTED, 'currency', '支付宝当面付只收人民币');
    const biz = { out_trade_no: req.orderNo, total_amount: yuanStr(req.amountMinor), subject: String(req.description).slice(0, 128), timeout_express: `${Math.max(1, Math.round((req.expiresIn || 7200) / MIN))}m` };
    if (this.sellerId) biz.seller_id = this.sellerId;   // 钱必须进我们自己的收款账号
    const r = this._check(await this._call('alipay.trade.precreate', biz, req.notifyUrl ? { notify_url: req.notifyUrl } : {}, req.now ?? this.nowFn()));
    const qr = String(r.qr_code ?? '');
    if (!qr) throw new ChannelError(REJECTED, 'no_qr');
    if (!/^https:\/\//i.test(qr)) throw new ChannelError(REJECTED, 'bad_qr');   // 会变成页面上可点的链接和二维码内容：只接受 https
    return { orderNo: req.orderNo, providerRef: null, expiresAt: (req.now ?? Date.now()) + (req.expiresIn || 7200) * 1000, qr, methodsOffered: ['alipay'], raw: {} };
  }

  // ---------- 异步通知 ----------
  // form：已解析的表单字段。验签失败、缺字段、app_id / seller_id 对不上都抛 InvalidNotification（400，不回 success，支付宝会继续重试）；
  // 金额与订单的核对由业务层按订单记录做。
  verifyNotify({ form } = {}) {
    if (!this.configured) throw new InvalidNotification('not configured', 503);
    const f = Object.fromEntries(Object.entries(form ?? {}).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => [k, String(v)]));
    for (const k of ['sign', 'sign_type', 'app_id', 'out_trade_no', 'trade_status', 'total_amount']) if (!f[k]) throw new InvalidNotification('missing_argument');
    if (f.sign_type !== 'RSA2') throw new InvalidNotification('bad_sign_type');   // 不接受 RSA（SHA1）
    if (!rsa2Verify(signContent(f, { excludeSignType: true }), f.sign, this._pub)) throw new InvalidNotification('sign_error');
    // 签名对了也要核对：别的商户的真实通知（同样由支付宝签名）被转发过来时 app_id / seller_id 不是我们的
    if (f.app_id !== this.appId) throw new InvalidNotification('app_id_mismatch');
    if (this.sellerId && f.seller_id !== this.sellerId) throw new InvalidNotification('seller_id_mismatch');
    const status = f.trade_status;
    const kind = status === 'TRADE_SUCCESS' || status === 'TRADE_FINISHED' ? PAID : status === 'WAIT_BUYER_PAY' ? PENDING : status === 'TRADE_CLOSED' ? EXPIRED : 'ignored';
    return {
      eventId: `notify:${f.notify_id || `${f.trade_no}:${status}`}`, kind, type: f.notify_type ?? 'trade_status_sync', orderId: f.out_trade_no, orderNo: f.out_trade_no, providerRef: f.trade_no || null,
      amountMinor: parseYuan(f.total_amount), currency: 'cny', detail: { tradeNo: f.trade_no ?? null, tradeStatus: status, notifyId: f.notify_id ?? null, gmtPayment: f.gmt_payment ?? null },   // buyer_* 是消费者信息，不带出去
    };
  }
  notifyAck() { return { status: 200, body: 'success' }; }   // 必须是纯文本 success，其他内容支付宝会按退避重试

  // ---------- 查单 / 退款 / 关单 ----------
  async queryOrder(orderNo) {
    if (!this.enabled) throw new ChannelError(UNAVAILABLE, 'disabled');
    let r;
    try { r = this._check(await this._call('alipay.trade.query', { out_trade_no: orderNo })); }
    catch (e) { if (e instanceof ChannelError && e.subCode === 'ACQ.TRADE_NOT_EXIST') return { status: 'not_found', rawStatus: 'ACQ.TRADE_NOT_EXIST' }; throw e; }   // 预下单后没人扫码时查不到交易，是正常的
    const raw = String(r.trade_status ?? '');
    const status = raw === 'TRADE_SUCCESS' || raw === 'TRADE_FINISHED' ? 'paid' : raw === 'TRADE_CLOSED' ? 'expired' : raw === 'WAIT_BUYER_PAY' ? 'pending' : 'unknown';
    return { status, rawStatus: raw, amountMinor: parseYuan(r.total_amount), currency: 'cny', providerRef: r.trade_no ?? null };
  }

  // 全额或部分退款。out_request_no 是支付宝的幂等键：同一个退款请求号重复提交只退一次。网络错误抛 NETWORK（结果未知）。
  async refund(providerRef, amountMinor, currency = 'cny', { idempotencyKey, orderNo } = {}) {
    if (!this.enabled) throw new ChannelError(UNAVAILABLE, 'disabled');
    if (String(currency).toLowerCase() !== 'cny') throw new ChannelError(REJECTED, 'currency', '支付宝当面付只收人民币');
    if (!providerRef && !orderNo) throw new ChannelError(REJECTED, 'no_provider_ref');
    const biz = { ...(providerRef ? { trade_no: providerRef } : { out_trade_no: orderNo }), refund_amount: yuanStr(amountMinor), out_request_no: idempotencyKey ?? `refund-${providerRef ?? orderNo}`, refund_reason: '用户申请退款' };
    try { const r = this._check(await this._call('alipay.trade.refund', biz)); return { ok: true, status: 'succeeded', code: r.code, message: '', fundChange: r.fund_change ?? null }; }
    catch (e) {
      if (!(e instanceof ChannelError) || e.kind === NETWORK) throw e;
      return { ok: false, status: 'failed', code: e.code, message: e.detail, definite: REFUND_DEFINITE.has(e.code) };
    }
  }

  async cancel(orderNo) { this._check(await this._call('alipay.trade.close', { out_trade_no: orderNo })); }

  manualRefundSteps(orderNo, providerRef) {
    return [
      `登录支付宝商家平台（b.alipay.com）→ 交易管理，按支付宝交易号 ${providerRef || '（未知）'} 或商户订单号 ${orderNo || '（未知）'} 找到这笔，发起退款`,
      '确认钱已退回后，运行 server/admin.mjs refund --order <订单号> --manual：订单置为已退款并记审计',
    ];
  }
}
