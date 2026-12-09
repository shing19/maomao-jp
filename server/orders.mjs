// 订单服务：建单、支付回调、轮询补单、领取、找回。把「支付通道」「存储」「限频」「告警」接在一起，不碰 HTTP。
// 状态机见 docs/state-charts/activation-and-devices.md 图 2b；通道接口见 server/payments/channel.mjs。
import { log } from '../deploy/runtime.mjs';
import { quote } from './plans.mjs';
import { ChannelError, InvalidNotification, BALANCE, PAID } from './payments/channel.mjs';
import { ANOMALY_KIND, BALANCE_KIND, raiseAlert, resolveAlert } from './payments/alerts.mjs';
import { abandonOrder, audit, claimOrder, createOrder, deviceSession, orderByNo, orderWithToken, settleOrder } from './store.mjs';

const iso = (ms) => new Date(ms).toISOString();
const SECOND = 1000, MINUTE = 60_000;

// ctx = { db, config, pay: { mode, channel, fake }, notifyUrl, now(), onAlert? }
export const providerName = (ctx) => (ctx.pay.mode === 'mock' ? 'mock' : ctx.pay.channel.name);

// ---------- 建单 ----------
// 同一浏览器已有未完成订单（reuse 带着订单号与令牌）时复用，连点只生成一个订单。
export async function createCheckout(ctx, { plan, season, pack, reuse = null, deviceToken = null }) {
  const { db, config, pay } = ctx, now = ctx.now();
  if (!pay.channel?.enabled) return { status: 'unavailable', reason: 'payment_off' };
  const session = deviceSession(db, deviceToken);
  const q = quote(db, config, { plan, season, pack, targetCodeId: session?.codeId ?? null });
  if (!q.ok) return { status: 'rejected', error: q.error };
  if (reuse?.orderNo) {
    const o = orderWithToken(db, reuse.orderNo, reuse.token);
    if (o && o.status === 'created' && o.plan === q.plan && (o.plan_ref ?? '') === q.planRef && o.amount_cents === q.amountCents && o.pay_qr && Date.parse(o.expires_at) > now + MINUTE) {
      return { status: 'ok', reused: true, ...view(ctx, o), orderToken: reuse.token };
    }
  }
  const expiresIn = config.payment.orderExpireSeconds;
  const order = createOrder(db, { plan: q.plan, amountCents: q.amountCents, provider: providerName(ctx), planRef: q.planRef, grants: q.grants, targetCodeId: session?.codeId ?? null, expiresAt: iso(now + expiresIn * SECOND), now });
  try {
    const r = await pay.channel.createPayment({ orderNo: order.orderNo, amountMinor: q.amountCents, currency: 'cny', description: q.name, notifyUrl: ctx.notifyUrl, expiresIn, metadata: { orderId: order.orderNo }, now });
    db.prepare('UPDATE orders SET pay_qr = ?, provider_ref = ?, expires_at = ? WHERE order_no = ?').run(r.qr, r.providerRef, iso(r.expiresAt), order.orderNo);
    resolveAlert(db, BALANCE_KIND, now);   // 下单成功：之前的「余额不足」告警自动解除
  } catch (e) {
    if (!(e instanceof ChannelError)) throw e;
    db.prepare('UPDATE orders SET abandoned_at = ? WHERE order_no = ?').run(iso(now), order.orderNo);
    if (e.kind === BALANCE) raiseAlert(db, BALANCE_KIND, `XorPay 下单失败：${e.code} ${e.detail}`.trim() + '。平台手续费从预充值余额扣，请登录 xorpay.com 充值。', { now, onAlert: ctx.onAlert });
    log('checkout_failed', { kind: e.kind, code: e.code });
    return { status: 'unavailable', reason: e.kind };   // 用户只看到「支付暂时不可用」，不泄露通道细节
  }
  return { status: 'ok', reused: false, ...view(ctx, orderByNo(db, order.orderNo)), orderToken: order.token };
}

function view(ctx, o) {
  const ch = ctx.pay.channel;
  const links = o.pay_qr ? { direct: o.pay_qr, scheme: 'alipays://platformapi/startapp?appId=20000067&url=' + encodeURIComponent(o.pay_qr) } : null;
  return {
    orderNo: o.order_no, plan: o.plan, amountCents: o.amount_cents, expiresAt: o.expires_at, qr: o.pay_qr, h5: links,
    qrImage: ctx.pay.mode === 'mock' ? `/api/dev/qr/${o.order_no}.svg` : (o.pay_qr && ch.qrImageUrl ? ch.qrImageUrl(o.pay_qr) : null),
  };
}

// ---------- 支付回调 ----------
// 返回 { status, body }：给通道的 HTTP 应答。验签失败 400、未配置 503、处理出错（事务已回滚）500 让通道稍后重试；
// 其余一律 200 success——重复回调、未知订单、金额不符都不能让通道无限重试（异常记审计并告警，由人处理）。
export function handleNotify(ctx, { body = Buffer.alloc(0), headers = {}, form }) {
  const { db, pay } = ctx, now = ctx.now();
  if (!pay.channel) return { status: 503, body: 'payment off' };
  let n;
  try { n = pay.channel.verifyNotify({ body, headers, form }); }
  catch (e) {
    if (e instanceof InvalidNotification) { audit(db, { action: 'notify', outcome: e.code, now }); return { status: e.status, body: e.code }; }
    throw e;
  }
  const ack = pay.channel.notifyAck();
  if (n.kind !== PAID) return ack;
  const r = settleOrder(db, { orderNo: n.orderNo, amountCents: n.amountMinor, providerRef: n.providerRef, lateWindowDays: ctx.config.payment.lateWindowDays, now });
  if (r.status === 'paid') audit(db, { action: 'notify', outcome: 'paid', orderNo: n.orderNo, now });
  else if (r.status === 'duplicate') audit(db, { action: 'notify', outcome: 'duplicate', orderNo: n.orderNo, now });
  else {
    audit(db, { action: 'notify', outcome: r.status, orderNo: n.orderNo, detail: { providerRef: n.providerRef, got: r.got ?? null, expected: r.expected ?? null }, now });
    raiseAlert(db, ANOMALY_KIND, `支付回调异常：${r.status}（订单 ${n.orderNo}，平台单号 ${n.providerRef}）。验签通过但没有入账，需要人工核对。`, { now, onAlert: ctx.onAlert });
  }
  return ack;
}

// ---------- 补偿查单 ----------
// 回调丢失时主动问通道：创建后 30 分钟内每分钟一次，之后 24 小时内每小时一次（sweep），用户页面轮询时也会触发（受 minInterval 限制）。
export async function queryNow(ctx, o) {
  const { db, pay } = ctx, now = ctx.now();
  if (!pay.channel?.capabilities.query || o.status !== 'created') return { status: o.status };
  db.prepare('UPDATE orders SET last_query_at = ? WHERE id = ?').run(iso(now), o.id);
  let r;
  try { r = await pay.channel.queryOrder(o.order_no, o.provider_ref); }
  catch (e) { if (e instanceof ChannelError) { log('query_failed', { kind: e.kind }); return { status: 'unknown' }; } throw e; }
  if (r.status === 'fee_error') raiseAlert(db, BALANCE_KIND, '查单返回 fee_error：XorPay 余额不足，请充值。', { now, onAlert: ctx.onAlert });
  if (r.status !== 'paid') return { status: r.status };
  // 查单不带金额：XorPay 的下单参数不可改（改了会 order_exist），所以以我们自己记录的金额入账
  const s = settleOrder(db, { orderNo: o.order_no, amountCents: o.amount_cents, providerRef: o.provider_ref, lateWindowDays: ctx.config.payment.lateWindowDays, now });
  audit(db, { action: 'query', outcome: s.status, orderNo: o.order_no, now });
  return { status: s.status === 'paid' || s.status === 'duplicate' ? 'paid' : s.status };
}

export async function sweepPending(ctx) {
  const { db } = ctx, now = ctx.now();
  const rows = db.prepare("SELECT * FROM orders WHERE status = 'created' AND pay_qr IS NOT NULL AND created_at > ? ORDER BY created_at LIMIT 50").all(iso(now - 24 * 3600_000));
  let checked = 0;
  for (const o of rows) {
    const age = now - Date.parse(o.created_at), every = age < 30 * MINUTE ? MINUTE : 60 * MINUTE;
    if (o.last_query_at && now - Date.parse(o.last_query_at) < every) continue;
    await queryNow(ctx, o); checked++;
  }
  return { checked };
}

// ---------- 轮询与领取 ----------
// 页面每几秒调一次。顺带：到点就查一次单；已付款则就地领取（生成码、绑定本浏览器），首次领取的响应里带明文码（只此一次）。
export async function pollOrder(ctx, { orderNo, orderToken, deviceToken = null, deviceName = '' }) {
  const { db } = ctx, now = ctx.now();
  let o = orderWithToken(db, orderNo, orderToken);
  if (!o) return { status: 'not_found' };
  if (o.status === 'created') {
    const min = ctx.config.payment.queryMinIntervalSeconds * SECOND;
    if (!o.last_query_at || now - Date.parse(o.last_query_at) >= min) await queryNow(ctx, o);
    o = orderByNo(db, o.order_no);
  }
  if (o.status === 'created') return { status: 'pending', expired: Date.parse(o.expires_at) < now, abandoned: o.abandoned_at !== null };
  const c = claimOrder(db, { orderNo, orderToken, deviceToken, deviceName, now });
  if (c.status === 'refunded') return { status: 'refunded' };
  if (c.status !== 'claimed') return { status: c.status };
  return { status: 'claimed', fresh: c.fresh, code: c.code, deviceToken: c.deviceToken ?? null, codeId: c.codeId, plan: o.plan, amountCents: o.amount_cents };
}

export const abandon = (ctx, { orderNo, orderToken }) => abandonOrder(ctx.db, { orderNo, orderToken, now: ctx.now() });
