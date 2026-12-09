// 订单 / 激活码 / 设备 / 权益 / 点数的读写。所有「检查再写」都在 BEGIN IMMEDIATE 事务里（SQLite 单写者，天然串行），
// 状态机以 docs/state-charts/ 为准；价目、设备上限等数字来自 server/config.json，不写死在这里。
import crypto from 'node:crypto';
import { invariant } from '../deploy/runtime.mjs';
import { keyOf } from './ratelimit.mjs';

// Crockford Base32：去掉 I L O U，32 个字符，16 位约 80 位熵
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const randomChars = (n) => Array.from(crypto.randomBytes(n), (b) => ALPHABET[b & 31]).join('');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

export const generateCode = () => randomChars(16).replace(/(.{4})(?=.)/g, '$1-');
export const newOrderNo = () => randomChars(12);
export const newToken = () => crypto.randomBytes(16).toString('base64url');   // 128 位设备/订单令牌
export const hashToken = (t) => sha256('token:' + t);
export const hashCode = (norm) => sha256('code:' + norm);

// 输入容错：去空格与连字符、转大写、O→0、I/L→1（Crockford 的约定）；格式不对返回 null
export function normalizeCode(raw, length = 16) {
  if (typeof raw !== 'string') return null;
  const s = raw.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return s.length === length && /^[0-9A-HJKMNP-TV-Z]+$/.test(s) ? s : null;
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// ---------- 点数流水（只追加） ----------
export function appendLedger(db, { codeId, kind, deltaMilli, orderId = null, usageId = null, idemKey }) {
  invariant(Number.isInteger(deltaMilli), 'deltaMilli 必须是整数毫点');
  const r = db.prepare('INSERT INTO points_ledger (code_id, kind, delta_milli, order_id, usage_id, idem_key) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (idem_key) DO NOTHING')
    .run(codeId, kind, deltaMilli, orderId, usageId, idemKey);
  return r.changes === 1;   // false = 同一笔已经记过，重试无副作用
}
export const balanceMilli = (db, codeId) => db.prepare('SELECT COALESCE(SUM(delta_milli), 0) AS b FROM points_ledger WHERE code_id = ?').get(codeId).b;

export class InsufficientPoints extends Error { name = 'InsufficientPoints'; }

// 预扣：ai_usage 记一行 holding，流水记一笔 hold（负）。余额不够时触发器拒绝，整个事务回滚，不留在途记录。
export function holdPoints(db, { codeId, deviceId = null, model, holdMilli }) {
  return tx(db, () => {
    const usageId = Number(db.prepare('INSERT INTO ai_usage (code_id, device_id, model, hold_milli) VALUES (?, ?, ?, ?)').run(codeId, deviceId, model, holdMilli).lastInsertRowid);
    try { appendLedger(db, { codeId, kind: 'hold', deltaMilli: -holdMilli, usageId, idemKey: `usage:${usageId}:hold` }); }
    catch (e) { if (/insufficient points/.test(e.message)) throw new InsufficientPoints('insufficient points'); throw e; }
    return usageId;
  });
}

// 结算：failed = 首个 token 前失败，全额退回（release）；其余按已送达的 chargedMilli 扣费（不超过预扣额），多预扣的退回（settle）。
// 同一 usage 只能结算一次。
export function settleUsage(db, usageId, { status, chargedMilli = 0, inputMissTokens = null, inputHitTokens = null, outputTokens = null, estimated = false }) {
  invariant(['settled', 'stopped', 'failed', 'failed_partial'].includes(status), `未知结算状态 ${status}`);
  return tx(db, () => {
    const u = db.prepare('SELECT * FROM ai_usage WHERE id = ?').get(usageId);
    invariant(u, `ai_usage ${usageId} 不存在`);
    if (u.status !== 'holding') return { settled: false, chargedMilli: u.charged_milli };
    const charged = status === 'failed' ? 0 : Math.min(chargedMilli, u.hold_milli);
    appendLedger(db, { codeId: u.code_id, kind: status === 'failed' ? 'release' : 'settle', deltaMilli: u.hold_milli - charged, usageId, idemKey: `usage:${usageId}:settle` });
    db.prepare("UPDATE ai_usage SET status = ?, charged_milli = ?, input_miss_tokens = ?, input_hit_tokens = ?, output_tokens = ?, estimated = ?, finished_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?")
      .run(status, charged, inputMissTokens, inputHitTokens, outputTokens, estimated ? 1 : 0, usageId);
    return { settled: true, chargedMilli: charged };
  });
}

// ---------- 订单与发码 ----------
const iso = (ms) => new Date(ms).toISOString();
const pendingHash = () => sha256('pending:' + crypto.randomUUID());   // 还没领取的码：哈希谁也猜不到原文，领取时换成真码的哈希

// B5：领取要能安全重试（响应丢失、两个标签页同时轮询）。明文码不存库，所以让码和设备令牌都由「订单令牌」确定性地推出来：
// 只有持有订单令牌（128 位，库里只有哈希）的浏览器能重算出同一个码；服务端不保存令牌也不保存任何密钥。
// 重要前提：claimReplayMinutes（默认 30 分钟）只是**服务端的拒绝策略，不是密码学边界**——码 = HMAC(订单令牌, 订单号)，持有令牌的人随时能离线推出同一个码，
// 并用 /api/activate 激活。所以订单令牌在找回换码（rotated_at）之前就等价于激活码：前端领取成功后立即删 jpl.order，令牌只走 X-Order-Token 请求头、不进 URL 与日志。
// 想把窗口变成真边界，要在 HMAC 里掺服务端 pepper（代价：服务端要保管密钥，见 docs/decisions.md D21），留给 Shing 决定。
export function deriveClaim(orderToken, orderNo) {
  const mac = (tag) => crypto.createHmac('sha256', orderToken).update(`maomao:${tag}:${orderNo}`).digest();
  return { code: Array.from(mac('code').subarray(0, 16), (b) => ALPHABET[b & 31]).join('').replace(/(.{4})(?=.)/g, '$1-'), deviceToken: mac('device').subarray(0, 16).toString('base64url') };
}

// B2：浏览器带着别的码的绑定去激活 / 领取 / 找回另一个码时，原来的绑定只在原码还有换绑额度时才释放（并计一次换绑）；
// 额度用完就保留原绑定（和用户清了 cookie 一样占着位，走满额移除 / 60 天自动释放），不能靠「切到另一个码」白白腾出位置。
function retireOnSwitch(db, live, rebind, now) {
  if (live && rebindUsage(db, live.code_id, rebind, now).left > 0) db.prepare("UPDATE devices SET removed_at = ?, removed_reason = 'self' WHERE id = ?").run(iso(now), live.id);
}
const liveDevice = (db, deviceToken) => (deviceToken ? db.prepare('SELECT id, code_id FROM devices WHERE token_hash = ? AND removed_at IS NULL').get(hashToken(deviceToken)) ?? null : null);

export function createOrder(db, { plan, amountCents, currency = 'cny', provider = 'mock', planRef = null, grants = null, targetCodeId = null, expiresAt = null, now = Date.now() }) {
  const orderNo = newOrderNo(), token = newToken();
  const id = Number(db.prepare('INSERT INTO orders (order_no, plan, amount_cents, currency, provider, token_hash, plan_ref, grants_json, target_code_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(orderNo, plan, amountCents, currency, provider, hashToken(token), planRef, grants === null ? null : JSON.stringify(grants), targetCodeId, expiresAt, iso(now)).lastInsertRowid);
  return { id, orderNo, token };
}
export const orderByNo = (db, orderNo) => db.prepare('SELECT * FROM orders WHERE order_no = ?').get(orderNo) ?? null;
export const orderWithToken = (db, orderNo, token) => {
  const o = typeof orderNo === 'string' && typeof token === 'string' ? orderByNo(db, orderNo) : null;
  return o && o.token_hash && crypto.timingSafeEqual(Buffer.from(o.token_hash), Buffer.from(hashToken(token))) ? o : null;
};

// 付款确认的内核（调用方负责事务）：订单置 paid、发码（或挂到已有码）、写权益、记点数流水。
// deferCode：不生成明文，只放一个占位哈希，由领取（claimOrder）时生成真码——库里永远没有明文，D17。
function fulfillTx(db, o, { providerRef, paymentRef = null, grants, deferCode, now }) {
  let codeId = grants.targetCodeId ?? o.target_code_id ?? null, code = null;
  if (codeId !== null && !db.prepare("SELECT 1 FROM codes WHERE id = ? AND status = 'active'").get(codeId)) codeId = null;   // 目标码已失效：改发新码
  if (codeId === null) {
    code = deferCode ? null : generateCode();
    codeId = Number(db.prepare('INSERT INTO codes (code_hash, created_by_order_id, claimed_at) VALUES (?, ?, ?)')
      .run(deferCode ? pendingHash() : hashCode(normalizeCode(code)), o.id, deferCode ? null : iso(now)).lastInsertRowid);
  }
  db.prepare('UPDATE orders SET status = \'paid\', code_id = ?, provider_ref = COALESCE(?, provider_ref), payment_ref = COALESCE(?, payment_ref), paid_at = ? WHERE id = ?').run(codeId, providerRef, paymentRef, iso(now), o.id);
  const duplicateSeasons = [];
  for (const g of grants.seasons ?? []) {
    if (g.status === 'active' && db.prepare("SELECT 1 FROM entitlement_grants WHERE code_id = ? AND season = ? AND status = 'active'").get(codeId, g.season)) duplicateSeasons.push(g.season);   // 同一季重复付款：都记下，由人工退其中一笔
    db.prepare('INSERT INTO entitlement_grants (order_id, code_id, season, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)').run(o.id, codeId, g.season, g.status, iso(now), iso(now));
    recomputeEntitlement(db, codeId, g.season, now);
  }
  if (grants.pointsMilli > 0) appendLedger(db, { codeId, kind: 'purchase', deltaMilli: grants.pointsMilli, orderId: o.id, idemKey: `order:${o.id}:purchase` });
  return { duplicate: false, orderId: o.id, codeId, code, duplicateSeasons };
}

// B1：权益按订单记录（entitlement_grants），entitlements 是汇总：有未退款的 active grant 即 active，否则有 prepaid 即 prepaid，否则 refunded。
// 退一单只撤销这一单的 grant，别的订单带来的同一季不受影响。
export function recomputeEntitlement(db, codeId, season, now = Date.now()) {
  const g = db.prepare("SELECT status, MIN(order_id) AS order_id FROM entitlement_grants WHERE code_id = ? AND season = ? AND status IN ('active', 'prepaid') GROUP BY status").all(codeId, season);
  const best = g.find((x) => x.status === 'active') ?? g.find((x) => x.status === 'prepaid');
  const status = best?.status ?? 'refunded';
  db.prepare('INSERT INTO entitlements (code_id, season, status, order_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (code_id, season) DO UPDATE SET status = excluded.status, order_id = excluded.order_id, updated_at = excluded.updated_at')
    .run(codeId, season, status, best?.order_id ?? null, iso(now), iso(now));
}

// 付款确认（回调、补偿查单、迟到付款走同一个入口）：以订单号幂等。
// grants = { seasons: [{ season, status: 'active' | 'prepaid' }], pointsMilli, targetCodeId? }
// 整个发码在一个事务里。重复到达返回 duplicate: true，什么都不再写。金额不符直接抛错（运维命令用）。
export function fulfillOrder(db, { orderNo, amountCents, providerRef = null, grants, deferCode = false, now = Date.now() }) {
  return tx(db, () => {
    const o = orderByNo(db, orderNo);
    invariant(o, '订单不存在');
    invariant(o.amount_cents === amountCents, '金额与订单不一致');
    if (o.status !== 'created') return { duplicate: true, orderId: o.id, codeId: o.code_id, code: null };
    return fulfillTx(db, o, { providerRef, grants, deferCode, now });
  });
}

// 支付通道回调 / 补偿查单用：权益内容取自建单时的快照（grants_json），不信回调里的任何东西，只信金额与订单号。
// 返回 { status: 'paid' | 'duplicate' | 'unknown_order' | 'amount_mismatch' | 'late_expired' | 'refunded' }
export function settleOrder(db, { orderNo, amountCents, currency = null, providerRef = null, paymentRef = null, lateWindowDays = 7, now = Date.now() }) {
  return tx(db, () => {
    const o = orderByNo(db, orderNo);
    if (!o) return { status: 'unknown_order' };
    if (o.amount_cents !== amountCents) return { status: 'amount_mismatch', expected: o.amount_cents, got: amountCents };
    if (currency !== null && currency !== o.currency) return { status: 'currency_mismatch', expected: o.currency, got: currency };
    if (o.status !== 'created') return { status: 'duplicate', orderId: o.id, codeId: o.code_id };
    if (providerRef !== null) {   // 回调的平台单号与建单时记的不一致、或已被另一个订单占用：不发放，记异常，不覆盖（UNIQUE 冲突会变成 500，让通道无限重试）
      if (o.provider_ref !== null && o.provider_ref !== providerRef) return { status: 'provider_ref_mismatch', expected: o.provider_ref, got: providerRef };
      if (db.prepare('SELECT 1 FROM orders WHERE provider_ref = ? AND id != ?').get(providerRef, o.id)) return { status: 'provider_ref_conflict' };
    }
    if (o.abandoned_at !== null && now - Date.parse(o.created_at) > lateWindowDays * 86400_000) return { status: 'late_expired', orderId: o.id };   // 图二：放弃的订单只保留 7 天
    const grants = o.grants_json ? JSON.parse(o.grants_json) : { seasons: [], pointsMilli: 0 };
    const r = fulfillTx(db, o, { providerRef, paymentRef, grants, deferCode: true, now });
    return { status: 'paid', orderId: r.orderId, codeId: r.codeId, duplicateSeasons: r.duplicateSeasons };
  });
}

// 领取：只有持有订单令牌的浏览器能领。第一次领取生成真码（由订单令牌推出，见 deriveClaim）、绑定当前浏览器；
// 首次领取后 replayWindowMs 内用同一个订单令牌重试，得到同一个码和同一个设备令牌（响应丢了不会丢码）；
// 窗口过后、或订单挂在已有码上时没有明文：alreadyClaimed / attached 两种情况分开告诉前端。
export function claimOrder(db, { orderNo, orderToken, deviceToken = null, deviceName = '', rebind = DEFAULT_REBIND, replayWindowMs = 30 * 60_000, now = Date.now() }) {
  return tx(db, () => {
    const o = orderWithToken(db, orderNo, orderToken);
    if (!o) return { status: 'not_found' };
    if (o.status === 'created') return { status: 'pending', order: o };
    if (o.status === 'refunded') return { status: 'refunded', order: o };
    const c = db.prepare('SELECT * FROM codes WHERE id = ?').get(o.code_id);
    const mine = deriveClaim(orderToken, o.order_no);
    if (o.status === 'paid' && c.claimed_at === null) {
      db.prepare('UPDATE codes SET code_hash = ?, claimed_at = ? WHERE id = ?').run(hashCode(normalizeCode(mine.code)), iso(now), c.id);
      retireOnSwitch(db, liveDevice(db, deviceToken), rebind, now);
      const deviceId = Number(db.prepare('INSERT INTO devices (code_id, token_hash, name, bound_at, last_used_at) VALUES (?, ?, ?, ?, ?)').run(c.id, hashToken(mine.deviceToken), deviceName, iso(now), iso(now)).lastInsertRowid);
      db.prepare("UPDATE orders SET status = 'claimed', claimed_at = ? WHERE id = ?").run(iso(now), o.id);
      return { status: 'claimed', fresh: true, replay: false, code: mine.code, deviceToken: mine.deviceToken, deviceId, codeId: c.id, order: o };
    }
    if (o.status === 'paid') db.prepare("UPDATE orders SET status = 'claimed', claimed_at = ? WHERE id = ?").run(iso(now), o.id);
    if (c.created_by_order_id === o.id) {   // 这个订单签发的码
      if (c.rotated_at === null && o.claimed_at && now - Date.parse(o.claimed_at) <= replayWindowMs && c.code_hash === hashCode(normalizeCode(mine.code))) {
        const dev = db.prepare('SELECT removed_at FROM devices WHERE token_hash = ?').get(hashToken(mine.deviceToken));
        const cur = liveDevice(db, deviceToken);   // 请求已带着别的码的有效设备 cookie（用户刚换了码）：重取只给码，不把 cookie 悄悄切回首个设备（复检 P3-3）
        const switched = cur && cur.code_id !== c.id;
        return { status: 'claimed', fresh: true, replay: true, code: mine.code, deviceToken: dev && dev.removed_at === null && !switched ? mine.deviceToken : null, codeId: c.id, order: o };
      }
      return { status: 'claimed', fresh: false, alreadyClaimed: true, attached: false, code: null, codeId: c.id, order: o };
    }
    return { status: 'claimed', fresh: false, alreadyClaimed: false, attached: true, code: null, codeId: c.id, order: o };   // 权益加在已有的激活码上，没有新码
  });
}

export function abandonOrder(db, { orderNo, orderToken, now = Date.now() }) {
  const o = orderWithToken(db, orderNo, orderToken);
  if (!o) return false;
  if (o.status === 'created' && o.abandoned_at === null) db.prepare('UPDATE orders SET abandoned_at = ? WHERE id = ?').run(iso(now), o.id);   // 只是前端状态；迟到的付款照常入账
  return true;
}

// 退款：该订单带来的季权益回到已退款、点数按「买入额与当前余额取小」扣回（已消耗的不追回）；码上没有别的权益也没有余额时码本身失效。
export function refundOrder(db, { orderNo, now = Date.now() }) {
  return tx(db, () => {
    const o = orderByNo(db, orderNo);
    invariant(o, '订单不存在');
    if (o.status === 'refunded') return { duplicate: true };
    invariant(o.status === 'paid' || o.status === 'claimed', '只有已付款的订单能退款');
    db.prepare("UPDATE orders SET status = 'refunded', refunded_at = ? WHERE id = ?").run(iso(now), o.id);
    db.prepare("UPDATE entitlement_grants SET status = 'refunded', updated_at = ? WHERE order_id = ? AND status IN ('active', 'prepaid')").run(iso(now), o.id);
    for (const g of db.prepare('SELECT DISTINCT code_id, season FROM entitlement_grants WHERE order_id = ?').all(o.id)) recomputeEntitlement(db, g.code_id, g.season, now);   // 只撤销本单的 grant，别的订单带来的同一季仍然有效
    const bought = db.prepare("SELECT COALESCE(SUM(delta_milli), 0) AS n FROM points_ledger WHERE order_id = ? AND kind = 'purchase'").get(o.id).n;
    const take = Math.min(bought, balanceMilli(db, o.code_id));
    if (take > 0) appendLedger(db, { codeId: o.code_id, kind: 'refund', deltaMilli: -take, orderId: o.id, idemKey: `order:${o.id}:refund` });
    const left = db.prepare("SELECT COUNT(*) AS n FROM entitlements WHERE code_id = ? AND status IN ('active', 'prepaid')").get(o.code_id).n;
    const revoked = left === 0 && balanceMilli(db, o.code_id) === 0;
    if (revoked) db.prepare("UPDATE codes SET status = 'revoked' WHERE id = ?").run(o.code_id);
    return { duplicate: false, codeId: o.code_id, revoked, pointsTakenMilli: take };
  });
}

// ---------- 设备绑定 ----------
// 返回 { status: 'ok' | 'invalid' | 'full' | 'limited', deviceToken, devices }。
// invalid 不区分「码不存在」与「码已失效」（图二不变量 5）。「设备数 < 上限」检查与插入在同一事务，
// 两台设备同时抢最后一个空位恰好一个成功。超过 staleDays 未使用的绑定先自动释放（不计换绑）。
// 设备已满时：removeDeviceId 指定要移除的一台（算一次换绑，受 rebind.max / rebind.windowDays 限制）；不指定则返回 full 与设备列表。
export function rebindUsage(db, codeId, { max, windowDays }, now = Date.now()) {
  const rows = db.prepare("SELECT removed_at FROM devices WHERE code_id = ? AND removed_reason IN ('self', 'kicked') AND removed_at >= ? ORDER BY removed_at").all(codeId, iso(now - windowDays * 86400_000));
  const left = Math.max(0, max - rows.length);
  const retryAfterMs = left > 0 ? 0 : Date.parse(rows[rows.length - max].removed_at) + windowDays * 86400_000 - now;
  return { used: rows.length, max, left, windowDays, retryAfterMs };
}
const DEFAULT_REBIND = { max: 3, windowDays: 30 };
const deviceRows = (db, codeId) => db.prepare('SELECT id, name, bound_at, last_used_at FROM devices WHERE code_id = ? AND removed_at IS NULL ORDER BY last_used_at').all(codeId);

export function activate(db, { code, deviceToken = null, deviceName = '', deviceLimit, staleDays = 60, rebind = DEFAULT_REBIND, removeDeviceId = null, now = Date.now() }) {
  const norm = normalizeCode(code);
  if (!norm) return { status: 'invalid' };
  return tx(db, () => {
    const c = db.prepare("SELECT id FROM codes WHERE code_hash = ? AND status = 'active' AND claimed_at IS NOT NULL").get(hashCode(norm));
    if (!c) return { status: 'invalid' };
    const existing = deviceToken ? db.prepare('SELECT * FROM devices WHERE token_hash = ?').get(hashToken(deviceToken)) : null;
    const live = existing && existing.removed_at === null ? existing : null;
    if (live && live.code_id === c.id) {   // 同一设备重复提交同一码：幂等，不占新位
      db.prepare('UPDATE devices SET last_used_at = ? WHERE id = ?').run(iso(now), live.id);
      return { status: 'ok', deviceToken, codeId: c.id, deviceId: live.id };
    }
    db.prepare("UPDATE devices SET removed_at = ?, removed_reason = 'stale' WHERE code_id = ? AND removed_at IS NULL AND last_used_at < ?").run(iso(now), c.id, iso(now - staleDays * 86400_000));
    const active = deviceRows(db, c.id);
    if (active.length >= deviceLimit) {
      const victim = removeDeviceId === null ? null : active.find((d) => d.id === removeDeviceId);
      if (!victim) return { status: 'full', devices: active, rebind: rebindUsage(db, c.id, rebind, now) };
      const u = rebindUsage(db, c.id, rebind, now);
      if (u.left === 0) return { status: 'limited', reason: 'rebind', retryAfterMs: u.retryAfterMs, devices: active, rebind: u };
      db.prepare("UPDATE devices SET removed_at = ?, removed_reason = 'kicked' WHERE id = ?").run(iso(now), victim.id);
    }
    retireOnSwitch(db, live, rebind, now);
    const token = newToken();
    const deviceId = Number(db.prepare('INSERT INTO devices (code_id, token_hash, name, bound_at, last_used_at) VALUES (?, ?, ?, ?, ?)').run(c.id, hashToken(token), deviceName, iso(now), iso(now)).lastInsertRowid);
    return { status: 'ok', deviceToken: token, codeId: c.id, deviceId };
  });
}

// 解绑本设备：必须出示本设备所属的激活码（服务端只存哈希，所以「确认你已经保存了码」靠它校验）；计入换绑次数。码本身仍然有效。
export function unbindDevice(db, { deviceToken, code, rebind = DEFAULT_REBIND, now = Date.now() }) {
  return tx(db, () => {
    const s = deviceSession(db, deviceToken);
    const norm = normalizeCode(code);
    if (!s || !norm) return { status: 'invalid' };
    const c = db.prepare('SELECT code_hash FROM codes WHERE id = ?').get(s.codeId);
    if (c.code_hash !== hashCode(norm)) return { status: 'invalid' };
    const u = rebindUsage(db, s.codeId, rebind, now);
    if (u.left === 0) return { status: 'limited', reason: 'rebind', retryAfterMs: u.retryAfterMs, rebind: u };
    db.prepare("UPDATE devices SET removed_at = ?, removed_reason = 'self' WHERE id = ?").run(iso(now), s.deviceId);
    return { status: 'ok', codeId: s.codeId };
  });
}

// 订单号找回（D17/D19）：校验订单已付款且未退款 → 就地把这个码换成新码（旧码立刻作废），旧码绑定的所有设备移除（不计换绑），
// 新码绑定当前浏览器。每个订单 24 小时成功一次。订单不存在、未付款、已退款一律回答 not_found（同一个回答）。
export function recoverByOrder(db, { orderNo, deviceToken = null, deviceName = '', cooldownMs = 24 * 3600_000, rebind = DEFAULT_REBIND, now = Date.now() }) {
  const norm = normalizeCode(orderNo, 12);
  if (!norm) return { status: 'not_found' };
  return tx(db, () => {
    const o = orderByNo(db, norm);
    if (!o || !['paid', 'claimed'].includes(o.status) || o.code_id === null) return { status: 'not_found' };
    const c = db.prepare("SELECT id, claimed_at FROM codes WHERE id = ? AND status = 'active'").get(o.code_id);
    if (!c) return { status: 'not_found' };
    // B8：冷却按 code_id 计（同一个码下有多笔订单时不能交替绕过），key 是哈希
    const coolKey = keyOf('recover_code:' + c.id);
    const last = db.prepare("SELECT MAX(at) AS at FROM rate_events WHERE scope = 'recover_ok' AND key = ?").get(coolKey).at;
    if (last !== null && now - last < cooldownMs) return { status: 'limited', reason: 'order_cooldown', retryAfterMs: last + cooldownMs - now, codeId: c.id, orderNo: o.order_no };
    const code = generateCode(), token = newToken();
    db.prepare('UPDATE codes SET code_hash = ?, claimed_at = COALESCE(claimed_at, ?), rotated_at = ? WHERE id = ?').run(hashCode(normalizeCode(code)), iso(now), iso(now), c.id);
    const old = db.prepare("UPDATE devices SET removed_at = ?, removed_reason = 'recovery' WHERE code_id = ? AND removed_at IS NULL").run(iso(now), c.id).changes;
    db.prepare("UPDATE orders SET status = 'claimed', claimed_at = ? WHERE id = ? AND status = 'paid'").run(iso(now), o.id);
    retireOnSwitch(db, liveDevice(db, deviceToken), rebind, now);   // 这台浏览器原来绑在别的码上（旧码的设备刚被全部移除时这里是空操作）
    const deviceId = Number(db.prepare('INSERT INTO devices (code_id, token_hash, name, bound_at, last_used_at) VALUES (?, ?, ?, ?, ?)').run(c.id, hashToken(token), deviceName, iso(now), iso(now)).lastInsertRowid);
    db.prepare("INSERT INTO rate_events (scope, key, at) VALUES ('recover_ok', ?, ?)").run(coolKey, now);
    return { status: 'ok', code, deviceToken: token, deviceId, codeId: c.id, orderId: o.id, orderNo: o.order_no, removedDevices: old };
  });
}

export function deviceSession(db, deviceToken) {
  if (typeof deviceToken !== 'string' || deviceToken === '') return null;
  return db.prepare("SELECT d.id AS deviceId, d.code_id AS codeId FROM devices d JOIN codes c ON c.id = d.code_id WHERE d.token_hash = ? AND d.removed_at IS NULL AND c.status = 'active' AND c.claimed_at IS NOT NULL").get(hashToken(deviceToken)) ?? null;
}
export const listDevices = (db, codeId) => deviceRows(db, codeId);
// 最近使用时间：每小时最多写一次（页面加载时调用），供 60 天自动释放判断
export function touchDevice(db, deviceId, now = Date.now()) {
  db.prepare('UPDATE devices SET last_used_at = ? WHERE id = ? AND last_used_at < ?').run(iso(now), deviceId, iso(now - 3600_000));
}

export function entitledSeasons(db, codeId) {
  return db.prepare("SELECT season, status FROM entitlements WHERE code_id = ? AND status IN ('active', 'prepaid') ORDER BY season").all(codeId).map((r) => ({ season: r.season, status: r.status }));
}

// ---------- 审计日志（只追加） ----------
export function audit(db, { action, outcome, orderNo = null, codeId = null, ipHash = null, detail = null, now = Date.now() }) {
  db.prepare('INSERT INTO audit_log (at, action, outcome, order_no, code_id, ip_hash, detail) VALUES (?, ?, ?, ?, ?, ?, ?)').run(iso(now), action, outcome, orderNo, codeId, ipHash, detail === null ? null : JSON.stringify(detail));
}
