// 订单服务：建单、支付回调、轮询补单、领取、找回。把「支付通道」「存储」「限频」「告警」接在一起，不碰 HTTP。
// 状态机见 docs/state-charts/activation-and-devices.md 图 2b；通道接口见 server/payments/channel.mjs。
import { log } from '../deploy/runtime.mjs';
import { quote } from './plans.mjs';
import { ChannelError, InvalidNotification, BALANCE, PAID } from './payments/channel.mjs';
import { ANOMALY_KIND, BALANCE_KIND, DORMANT_KIND, raiseAlert, resolveAlert } from './payments/alerts.mjs';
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
    // 复用条件：未放弃、未过期、方案一致，且目标码与现在这个浏览器的激活状态一致（先建单、后激活旧码再点付款，不能复用没有目标码的旧单——会多发一个新码）
    if (o && o.status === 'created' && o.abandoned_at === null && o.expired_at === null && o.target_code_id === (session?.codeId ?? null) && o.plan === q.plan && (o.plan_ref ?? '') === q.planRef && o.amount_cents === q.amountCents && o.pay_qr && Date.parse(o.expires_at) > now + MINUTE) {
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

// 入账结果的统一后处理（回调与补单共用）：审计、异常告警、入账成功时解除休眠告警
// 告警正文只放订单号后 4 位：订单号是找回的凭据，告警会进日志和 webhook（复检 P3-4）；完整订单号在 audit_log 里（admin.mjs audit --suffix XXXX）
const tail4 = (no) => `…${String(no).slice(-4)}`;
function afterSettle(ctx, orderNo, r, action, extra = {}) {
  const { db } = ctx, now = ctx.now();
  if (r.status === 'paid') {
    audit(db, { action, outcome: 'paid', orderNo, now });
    resolveAlert(db, DORMANT_KIND, now);   // 有新交易：休眠告警自动解除
    if (r.duplicateSeasons?.length) {   // 同一季重复付款：两笔都留着，不覆盖首笔；人工退其中一笔（退哪一笔都不会误撤另一笔的权益，B1）
      audit(db, { action, outcome: 'duplicate_season_payment', orderNo, detail: { seasons: r.duplicateSeasons }, now });
      raiseAlert(db, ANOMALY_KIND, `同一季重复付款：订单 ${tail4(orderNo)} 重复购买了第 ${r.duplicateSeasons.join('、')} 季，需要人工退这一笔。`, { now, onAlert: ctx.onAlert });
    }
  } else if (r.status === 'duplicate') audit(db, { action, outcome: 'duplicate', orderNo, now });
  else {
    audit(db, { action, outcome: r.status, orderNo, detail: { ...extra, got: r.got ?? null, expected: r.expected ?? null }, now });
    raiseAlert(db, ANOMALY_KIND, `支付异常：${r.status}（订单 ${tail4(orderNo)}）。验签通过但没有入账，需要人工核对。`, { now, onAlert: ctx.onAlert });
  }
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
  const r = settleOrder(db, { orderNo: n.orderNo, amountCents: n.amountMinor, currency: n.currency, providerRef: n.providerRef, lateWindowDays: ctx.config.payment.lateWindowDays, now });
  afterSettle(ctx, n.orderNo, r, 'notify', { providerRef: n.providerRef });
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
  if (r.status === 'expired') { db.prepare('UPDATE orders SET expired_at = ? WHERE id = ? AND expired_at IS NULL').run(iso(now), o.id); return { status: 'expired' }; }   // 落库：之后不再反复查这笔
  if (r.status !== 'paid') return { status: r.status };
  // 查单不带金额：XorPay 的下单参数不可改（改了会 order_exist），所以以我们自己记录的金额入账
  const s = settleOrder(db, { orderNo: o.order_no, amountCents: o.amount_cents, providerRef: null, lateWindowDays: ctx.config.payment.lateWindowDays, now });
  afterSettle(ctx, o.order_no, s, 'query');
  return { status: s.status === 'paid' || s.status === 'duplicate' ? 'paid' : s.status };
}

export async function sweepPending(ctx) {
  const { db } = ctx, now = ctx.now();
  const rows = db.prepare("SELECT order_no FROM orders WHERE status = 'created' AND pay_qr IS NOT NULL AND expired_at IS NULL AND created_at > ? ORDER BY created_at LIMIT 50").all(iso(now - 24 * 3600_000));
  let checked = 0;
  for (const { order_no } of rows) {
    const o = orderByNo(db, order_no);   // 逐笔重读：前面的网络请求期间这笔可能已被回调入账
    if (!o || o.status !== 'created') continue;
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
  const c = claimOrder(db, { orderNo, orderToken, deviceToken, deviceName, rebind: ctx.config.rebind, replayWindowMs: ctx.config.claimReplayMinutes * MINUTE, now });
  if (c.status === 'refunded') return { status: 'refunded' };
  if (c.status !== 'claimed') return { status: c.status };
  return { status: 'claimed', fresh: c.fresh, replay: c.replay ?? false, attached: c.attached ?? false, alreadyClaimed: c.alreadyClaimed ?? false, code: c.code, deviceToken: c.deviceToken ?? null, codeId: c.codeId, plan: o.plan, amountCents: o.amount_cents };
}

export const abandon = (ctx, { orderNo, orderToken }) => abandonOrder(ctx.db, { orderNo, orderToken, now: ctx.now() });
