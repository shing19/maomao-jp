// 订单 / 激活码 / 设备 / 权益 / 点数的读写。所有「检查再写」都在 BEGIN IMMEDIATE 事务里（SQLite 单写者，天然串行），
// 状态机以 docs/state-charts/ 为准；价目、设备上限等数字来自 server/config.json，不写死在这里。
import crypto from 'node:crypto';
import { invariant } from '../deploy/runtime.mjs';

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

export function createOrder(db, { plan, amountCents, provider = 'mock', planRef = null, grants = null, targetCodeId = null, expiresAt = null, now = Date.now() }) {
  const orderNo = newOrderNo(), token = newToken();
  const id = Number(db.prepare('INSERT INTO orders (order_no, plan, amount_cents, provider, token_hash, plan_ref, grants_json, target_code_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(orderNo, plan, amountCents, provider, hashToken(token), planRef, grants === null ? null : JSON.stringify(grants), targetCodeId, expiresAt, iso(now)).lastInsertRowid);
  return { id, orderNo, token };
}
export const orderByNo = (db, orderNo) => db.prepare('SELECT * FROM orders WHERE order_no = ?').get(orderNo) ?? null;
export const orderWithToken = (db, orderNo, token) => {
  const o = typeof orderNo === 'string' && typeof token === 'string' ? orderByNo(db, orderNo) : null;
  return o && o.token_hash && crypto.timingSafeEqual(Buffer.from(o.token_hash), Buffer.from(hashToken(token))) ? o : null;
};

// 付款确认的内核（调用方负责事务）：订单置 paid、发码（或挂到已有码）、写权益、记点数流水。
// deferCode：不生成明文，只放一个占位哈希，由领取（claimOrder）时生成真码——库里永远没有明文，D11。
function fulfillTx(db, o, { providerRef, grants, deferCode, now }) {
  let codeId = grants.targetCodeId ?? o.target_code_id ?? null, code = null;
  if (codeId !== null && !db.prepare("SELECT 1 FROM codes WHERE id = ? AND status = 'active'").get(codeId)) codeId = null;   // 目标码已失效：改发新码
  if (codeId === null) {
    code = deferCode ? null : generateCode();
    codeId = Number(db.prepare('INSERT INTO codes (code_hash, created_by_order_id, claimed_at) VALUES (?, ?, ?)')
      .run(deferCode ? pendingHash() : hashCode(normalizeCode(code)), o.id, deferCode ? null : iso(now)).lastInsertRowid);
  }
  db.prepare('UPDATE orders SET status = \'paid\', code_id = ?, provider_ref = COALESCE(?, provider_ref), paid_at = ? WHERE id = ?').run(codeId, providerRef, iso(now), o.id);
  for (const s of grants.seasons ?? []) {
    db.prepare("INSERT INTO entitlements (code_id, season, status, order_id) VALUES (?, ?, ?, ?) ON CONFLICT (code_id, season) DO UPDATE SET status = CASE WHEN entitlements.status = 'active' THEN 'active' ELSE excluded.status END, order_id = excluded.order_id, updated_at = ?")
      .run(codeId, s.season, s.status, o.id, iso(now));
  }
  if (grants.pointsMilli > 0) appendLedger(db, { codeId, kind: 'purchase', deltaMilli: grants.pointsMilli, orderId: o.id, idemKey: `order:${o.id}:purchase` });
  return { duplicate: false, orderId: o.id, codeId, code };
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
export function settleOrder(db, { orderNo, amountCents, providerRef = null, lateWindowDays = 7, now = Date.now() }) {
  return tx(db, () => {
    const o = orderByNo(db, orderNo);
    if (!o) return { status: 'unknown_order' };
    if (o.amount_cents !== amountCents) return { status: 'amount_mismatch', expected: o.amount_cents, got: amountCents };
    if (o.status !== 'created') return { status: 'duplicate', orderId: o.id, codeId: o.code_id };
    if (o.abandoned_at !== null && now - Date.parse(o.created_at) > lateWindowDays * 86400_000) return { status: 'late_expired', orderId: o.id };   // 图二：放弃的订单只保留 7 天
    const grants = o.grants_json ? JSON.parse(o.grants_json) : { seasons: [], pointsMilli: 0 };
    const r = fulfillTx(db, o, { providerRef, grants, deferCode: true, now });
    return { status: 'paid', orderId: r.orderId, codeId: r.codeId };
  });
}

// 领取：只有持有订单令牌的浏览器能领。第一次领取生成真码（明文只在这个响应里出现一次）、绑定当前浏览器；
// 订单挂在已有码上时没有新码，只是标记已领取。重复领取幂等，不再返回明文（要找回走订单号）。
export function claimOrder(db, { orderNo, orderToken, deviceToken = null, deviceName = '', now = Date.now() }) {
  return tx(db, () => {
    const o = orderWithToken(db, orderNo, orderToken);
    if (!o) return { status: 'not_found' };
    if (o.status === 'created') return { status: 'pending', order: o };
    if (o.status === 'refunded') return { status: 'refunded', order: o };
    const c = db.prepare('SELECT * FROM codes WHERE id = ?').get(o.code_id);
    if (o.status === 'paid' && c.claimed_at === null) {
      const code = generateCode(), fresh = newToken();
      db.prepare('UPDATE codes SET code_hash = ?, claimed_at = ? WHERE id = ?').run(hashCode(normalizeCode(code)), iso(now), c.id);
      const deviceId = Number(db.prepare('INSERT INTO devices (code_id, token_hash, name, bound_at, last_used_at) VALUES (?, ?, ?, ?, ?)').run(c.id, hashToken(fresh), deviceName, iso(now), iso(now)).lastInsertRowid);
      db.prepare("UPDATE orders SET status = 'claimed', claimed_at = ? WHERE id = ?").run(iso(now), o.id);
      if (deviceToken) db.prepare("UPDATE devices SET removed_at = ?, removed_reason = 'self' WHERE token_hash = ? AND removed_at IS NULL").run(iso(now), hashToken(deviceToken));   // 这台浏览器原来绑在别的码上
      return { status: 'claimed', fresh: true, code, deviceToken: fresh, deviceId, codeId: c.id, order: o };
    }
    if (o.status === 'paid') db.prepare("UPDATE orders SET status = 'claimed', claimed_at = ? WHERE id = ?").run(iso(now), o.id);
    return { status: 'claimed', fresh: false, code: null, codeId: c.id, order: o };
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
    db.prepare("UPDATE entitlements SET status = 'refunded', updated_at = ? WHERE order_id = ? AND status IN ('active', 'prepaid')").run(iso(now), o.id);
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
    // 这台浏览器原来绑在别的码上：先把那条绑定移除（计入原来那个码的换绑），再用新令牌绑到这个码
    if (live) db.prepare("UPDATE devices SET removed_at = ?, removed_reason = 'self' WHERE id = ?").run(iso(now), live.id);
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

// 订单号找回（D11/D12）：校验订单已付款且未退款 → 就地把这个码换成新码（旧码立刻作废），旧码绑定的所有设备移除（不计换绑），
// 新码绑定当前浏览器。每个订单 24 小时成功一次。订单不存在、未付款、已退款一律回答 not_found（同一个回答）。
export function recoverByOrder(db, { orderNo, deviceToken = null, deviceName = '', cooldownMs = 24 * 3600_000, now = Date.now() }) {
  const norm = normalizeCode(orderNo, 12);
  if (!norm) return { status: 'not_found' };
  return tx(db, () => {
    const o = orderByNo(db, norm);
    if (!o || !['paid', 'claimed'].includes(o.status) || o.code_id === null) return { status: 'not_found' };
    const c = db.prepare("SELECT id, claimed_at FROM codes WHERE id = ? AND status = 'active'").get(o.code_id);
    if (!c) return { status: 'not_found' };
    const last = db.prepare("SELECT MAX(at) AS at FROM rate_events WHERE scope = 'recover_ok' AND key = ?").get(norm).at;
    if (last !== null && now - last < cooldownMs) return { status: 'limited', reason: 'order_cooldown', retryAfterMs: last + cooldownMs - now, codeId: c.id };
    const code = generateCode(), token = newToken();
    db.prepare('UPDATE codes SET code_hash = ?, claimed_at = COALESCE(claimed_at, ?), rotated_at = ? WHERE id = ?').run(hashCode(normalizeCode(code)), iso(now), iso(now), c.id);
    const old = db.prepare("UPDATE devices SET removed_at = ?, removed_reason = 'recovery' WHERE code_id = ? AND removed_at IS NULL").run(iso(now), c.id).changes;
    db.prepare("UPDATE orders SET status = 'claimed', claimed_at = ? WHERE id = ? AND status = 'paid'").run(iso(now), o.id);
    // 这台浏览器原来绑在别的码上：移除那条绑定（计入原码的换绑）
    const mine = deviceToken ? db.prepare('SELECT id FROM devices WHERE token_hash = ? AND removed_at IS NULL').get(hashToken(deviceToken)) : null;
    if (mine) db.prepare("UPDATE devices SET removed_at = ?, removed_reason = 'self' WHERE id = ?").run(iso(now), mine.id);
    const deviceId = Number(db.prepare('INSERT INTO devices (code_id, token_hash, name, bound_at, last_used_at) VALUES (?, ?, ?, ?, ?)').run(c.id, hashToken(token), deviceName, iso(now), iso(now)).lastInsertRowid);
    db.prepare("INSERT INTO rate_events (scope, key, at) VALUES ('recover_ok', ?, ?)").run(norm, now);
    return { status: 'ok', code, deviceToken: token, deviceId, codeId: c.id, orderId: o.id, removedDevices: old };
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
