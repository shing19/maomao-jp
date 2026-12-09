// 滑动窗口限频，事件存在 rate_events 表（key 一律是哈希，不存 IP 与令牌原文）。
// 约定：被拒绝的请求不写事件——超限后继续提交不会把冷却越拖越长（图二不变量 5）；只有「真的失败了一次」才记一笔。
import crypto from 'node:crypto';

export const keyOf = (raw) => crypto.createHash('sha256').update('rl:' + String(raw)).digest('hex').slice(0, 32);

export function record(db, scope, key, now = Date.now()) {
  db.prepare('INSERT INTO rate_events (scope, key, at) VALUES (?, ?, ?)').run(scope, key, now);
}

// 窗口内已有 >= max 个事件即受限；retryAfterMs = 最早那批事件里「刚好让数量掉到 max 以下」的那个过期还要多久
export function check(db, scope, key, { max, windowMs }, now = Date.now()) {
  const ats = db.prepare('SELECT at FROM rate_events WHERE scope = ? AND key = ? AND at > ? ORDER BY at').all(scope, key, now - windowMs).map((r) => r.at);
  if (ats.length < max) return { limited: false, retryAfterMs: 0, count: ats.length };
  return { limited: true, retryAfterMs: ats[ats.length - max] + windowMs - now, count: ats.length };
}

// 原子预占（N1）：check 和 record 之间不能有 await——通道下单要等几百毫秒，期间的并发请求都会通过「先查后记」的检查。
// reserve 同步地「检查 + 写一笔」，返回 { limited } 或 { id }；请求最终没碰通道（复用 / 被拒 / 出错）时 release 退回这一笔。
export function reserve(db, scope, key, rule, now = Date.now()) {
  const c = check(db, scope, key, rule, now);
  if (c.limited) return c;
  return { limited: false, id: Number(db.prepare('INSERT INTO rate_events (scope, key, at) VALUES (?, ?, ?)').run(scope, key, now).lastInsertRowid) };
}
export const release = (db, id) => db.prepare('DELETE FROM rate_events WHERE id = ?').run(id);

export const reset = (db, scope, key) => db.prepare('DELETE FROM rate_events WHERE scope = ? AND key = ?').run(scope, key);
// 清理两天前的事件；recover_ok（订单 24 小时冷却）保留 25 小时以上，所以统一留 48 小时
export const prune = (db, now = Date.now()) => db.prepare('DELETE FROM rate_events WHERE at < ?').run(now - 48 * 3600_000).changes;
