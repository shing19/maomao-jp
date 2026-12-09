// 支付通道接口（对齐 stopmo-stickers app/payments/channels/base.py）。通道由 registry（server/payments/index.mjs）按名字登记：alipay_f2f、stripe_checkout。与具体业务无关：这里和各通道实现都不 import
// server/ 里的业务模块，可以整个 payments/ 目录拷走复用。业务层只调这些方法，金额一律用整数「分」，币种小写 ISO 4217：
//   createPayment(req)            建单（二维码 / 跳转地址）          ↔ Python create_payment
//   verifyNotify({body, headers, form})  验签并把回调翻译成统一的 Notification   ↔ verify_notify（body 是原始字节，Stripe 要用；form 是已解析的表单，支付宝用）
//   queryOrder(orderNo, providerRef)     主动查单（回调丢失时补单）   ↔ query_order
//   refund(providerRef, amountMinor, currency)  API 退款               ↔ refund
//   manualRefundSteps(...)        不能 API 退时，给运营看的人工退款步骤
//   cancel(orderNo)               关单（capabilities.cancel）
//   notifyAck()                   回调处理完回给通道的 HTTP 状态码与正文

// Notification.kind
export const PAID = 'paid', PENDING = 'pending', FAILED = 'failed', EXPIRED = 'expired', REFUNDED = 'refunded', DISPUTED = 'disputed', IGNORED = 'ignored';

// ChannelError.kind
export const UNAVAILABLE = 'unavailable';       // 没配置 / 没签约 / 被冻结 / 渠道拒绝：换别的支付方式
export const BALANCE = 'balance';               // 商户账户余额 / 额度不足：告警运营，用户换方式
export const ORDER_CONFLICT = 'order_conflict'; // 商户订单号已被占用 / 过期：换一个新单号重试
export const ALREADY_PAID = 'already_paid';     // 通道说这个单已经付了：等回调 / 查单
export const NETWORK = 'network';               // 网络错误或返回无法解析：结果未知
export const REJECTED = 'rejected';             // 其他业务错误（参数、签名等）

export class ChannelError extends Error {
  constructor(kind, code = '', message = '') { super(`${kind}: ${code} ${message}`.trim()); this.name = 'ChannelError'; this.kind = kind; this.code = code; this.detail = message; }
}

// 验签失败、缺字段、没配置：业务层返回 4xx / 5xx，不处理。code 不含密钥。
export class InvalidNotification extends Error {
  constructor(code, status = 400) { super(code); this.name = 'InvalidNotification'; this.code = code; this.status = status; }
}

export class PaymentChannel {
  name = '';
  capabilities = { currencies: [], methods: [], flows: [], apiRefund: false, partialRefund: false, query: false, cancel: false, notifyRetries: '' };
  get enabled() { return true; }
  async createPayment() { throw new Error('not implemented'); }
  verifyNotify() { throw new Error('not implemented'); }
  notifyAck() { return { status: 200, body: 'ok' }; }
  async queryOrder() { throw new ChannelError(UNAVAILABLE, 'query_not_supported'); }
  async refund() { throw new ChannelError(UNAVAILABLE, 'refund_not_supported'); }
  manualRefundSteps() { return ['在通道后台找到这笔交易并退款', '确认钱已退回后，用运维命令标记「已人工退款」']; }
  async cancel() { throw new ChannelError(UNAVAILABLE, 'cancel_not_supported'); }
}
