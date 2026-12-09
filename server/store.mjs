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
export function normalizeCode(raw) {
  if (typeof raw !== 'string') return null;
  const s = raw.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return /^[0-9A-HJKMNP-TV-Z]{16}$/.test(s) ? s : null;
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
export function createOrder(db, { plan, amountCents, provider = 'mock' }) {
  const orderNo = newOrderNo(), token = newToken();
  const id = Number(db.prepare('INSERT INTO orders (order_no, plan, amount_cents, provider, token_hash) VALUES (?, ?, ?, ?, ?)').run(orderNo, plan, amountCents, provider, hashToken(token)).lastInsertRowid);
  return { id, orderNo, token };
}

// 付款确认（回调、补偿查单、迟到付款走同一个入口）：以订单号幂等。
// grants = { seasons: [{ season, status: 'active' | 'prepaid' }], pointsMilli, targetCodeId? }
// 整个发码在一个事务里：订单置 paid、发码（或挂到已有码）、写权益、记点数流水。重复到达返回 duplicate: true，什么都不再写。
export function fulfillOrder(db, { orderNo, amountCents, providerRef = null, grants }) {
  return tx(db, () => {
    const o = db.prepare('SELECT * FROM orders WHERE order_no = ?').get(orderNo);
    invariant(o, '订单不存在');
    invariant(o.amount_cents === amountCents, '金额与订单不一致');
    if (o.status !== 'created') return { duplicate: true, orderId: o.id, codeId: o.code_id, code: null };
    let codeId = grants.targetCodeId ?? null, code = null;
    if (codeId === null) {
      code = generateCode();
      codeId = Number(db.prepare('INSERT INTO codes (code_hash, created_by_order_id) VALUES (?, ?)').run(hashCode(normalizeCode(code)), o.id).lastInsertRowid);
    }
    db.prepare("UPDATE orders SET status = 'paid', code_id = ?, provider_ref = ?, paid_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(codeId, providerRef, o.id);
    for (const s of grants.seasons ?? []) {
      db.prepare("INSERT INTO entitlements (code_id, season, status, order_id) VALUES (?, ?, ?, ?) ON CONFLICT (code_id, season) DO UPDATE SET status = excluded.status, order_id = excluded.order_id, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')")
        .run(codeId, s.season, s.status, o.id);
    }
    if (grants.pointsMilli > 0) appendLedger(db, { codeId, kind: 'purchase', deltaMilli: grants.pointsMilli, orderId: o.id, idemKey: `order:${o.id}:purchase` });
    return { duplicate: false, orderId: o.id, codeId, code };
  });
}

// ---------- 设备绑定 ----------
// 返回 { status: 'ok' | 'invalid' | 'full', deviceToken, devices }。
// invalid 不区分「码不存在」与「码已失效」（图二不变量 5）。「设备数 < 上限」检查与插入在同一事务，
// 两台设备同时抢最后一个空位恰好一个成功。超过 staleDays 未使用的绑定先自动释放（不计换绑）。
export function activate(db, { code, deviceToken = null, deviceName = '', deviceLimit, staleDays = 60 }) {
  const norm = normalizeCode(code);
  if (!norm) return { status: 'invalid' };
  return tx(db, () => {
    const c = db.prepare("SELECT id FROM codes WHERE code_hash = ? AND status = 'active'").get(hashCode(norm));
    if (!c) return { status: 'invalid' };
    const existing = deviceToken ? db.prepare('SELECT * FROM devices WHERE token_hash = ?').get(hashToken(deviceToken)) : null;
    const touch = "last_used_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";
    if (existing && existing.code_id === c.id && existing.removed_at === null) {   // 同一设备重复提交同一码：幂等，不占新位
      db.prepare(`UPDATE devices SET ${touch} WHERE id = ?`).run(existing.id);
      return { status: 'ok', deviceToken, codeId: c.id, deviceId: existing.id };
    }
    db.prepare(`UPDATE devices SET removed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE code_id = ? AND removed_at IS NULL AND last_used_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)`).run(c.id, `-${staleDays} days`);
    const active = db.prepare('SELECT id, name, bound_at, last_used_at FROM devices WHERE code_id = ? AND removed_at IS NULL ORDER BY last_used_at').all(c.id);
    if (active.filter((d) => d.id !== existing?.id).length >= deviceLimit) return { status: 'full', devices: active };
    const token = existing ? deviceToken : newToken();
    let deviceId;
    if (existing) {
      db.prepare(`UPDATE devices SET code_id = ?, removed_at = NULL, name = ?, bound_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ${touch} WHERE id = ?`).run(c.id, deviceName, existing.id);
      deviceId = existing.id;
    } else {
      deviceId = Number(db.prepare('INSERT INTO devices (code_id, token_hash, name) VALUES (?, ?, ?)').run(c.id, hashToken(token), deviceName).lastInsertRowid);
    }
    return { status: 'ok', deviceToken: token, codeId: c.id, deviceId };
  });
}

export function deviceSession(db, deviceToken) {
  if (typeof deviceToken !== 'string' || deviceToken === '') return null;
  return db.prepare("SELECT d.id AS deviceId, d.code_id AS codeId FROM devices d JOIN codes c ON c.id = d.code_id WHERE d.token_hash = ? AND d.removed_at IS NULL AND c.status = 'active'").get(hashToken(deviceToken)) ?? null;
}

export function entitledSeasons(db, codeId) {
  return db.prepare("SELECT season, status FROM entitlements WHERE code_id = ? AND status IN ('active', 'prepaid') ORDER BY season").all(codeId).map((r) => ({ season: r.season, status: r.status }));
}
