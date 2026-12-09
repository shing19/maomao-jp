// 付款通道的运维告警（移植自 stopmo-stickers app/payments/alerts.py）。同一种告警只有一行（ops_alerts），未解除期间只累加次数；
// 同时写一行 error 日志。原版还会发邮件给管理员，这里没有邮件通道：用 onAlert 回调接（M3 之后接 Orca / Telegram 再说），默认只记日志。
//
// - xorpay_balance：XorPay 下单返回 fee_error（平台手续费从预充值余额扣，余额不足直接下单失败）。下一次下单成功时自动解除。
//   XorPay 文档没有余额查询接口，没法做「余额低于阈值」的提前告警，只能在第一次失败时报。
// - xorpay_dormant：最近一次 XorPay 成功交易距今 ≥ dormantDays（默认 25）天。支付宝 / 微信官方 30 天没有交易会回收支付权限，重开要再交 ¥100。
// - payment_anomaly：验签通过但金额不符、迟到太久的付款等需要人看的异常。
import { log } from '../../deploy/runtime.mjs';

export const BALANCE_KIND = 'xorpay_balance', DORMANT_KIND = 'xorpay_dormant', ANOMALY_KIND = 'payment_anomaly';
const iso = (ms) => new Date(ms).toISOString();

// B6：同一未解除的告警默认 24 小时才对外通知一次（日志 + onAlert），期间只累加次数，不刷屏
const NOTIFY_EVERY_MS = 24 * 3600_000;
export function raiseAlert(db, kind, message, { now = Date.now(), onAlert, notifyEveryMs = NOTIFY_EVERY_MS } = {}) {
  const r = db.prepare('SELECT * FROM ops_alerts WHERE kind = ?').get(kind);
  let due;
  if (r && r.resolved_at === null) {
    due = !r.notified_at || now - Date.parse(r.notified_at) >= notifyEveryMs;
    db.prepare('UPDATE ops_alerts SET message = ?, last_at = ?, count = count + 1, notified_at = ? WHERE kind = ?').run(message, iso(now), due ? iso(now) : r.notified_at, kind);
  } else {
    due = true;
    db.prepare('INSERT OR REPLACE INTO ops_alerts (kind, message, first_at, last_at, count, notified_at, resolved_at) VALUES (?, ?, ?, ?, 1, ?, NULL)').run(kind, message, iso(now), iso(now), iso(now));
  }
  if (!due) return false;
  log('alert', { kind });   // 日志里只留类型；全文在 ops_alerts 表里（node server/admin.mjs alerts 查看）
  onAlert?.({ kind, message });
  return true;
}
export const resolveAlert = (db, kind, now = Date.now()) => db.prepare('UPDATE ops_alerts SET resolved_at = ? WHERE kind = ? AND resolved_at IS NULL').run(iso(now), kind).changes === 1;
export const activeAlerts = (db) => db.prepare('SELECT * FROM ops_alerts WHERE resolved_at IS NULL ORDER BY first_at').all();

export const balanceLow = (db, code, info = '', opts) => raiseAlert(db, BALANCE_KIND, `XorPay 下单失败：${code} ${info}`.trim() + '。平台手续费从 XorPay 预充值余额里扣，余额不足时无法下单：请登录 xorpay.com 充值。充值前用户会看到「支付暂时不可用」。', opts);

// 最近一次 XorPay 成功交易的时间：本站已付订单、XORPAY_LAST_TXN_DATE、第一次看到 XorPay 配置的时间，取最晚
export function lastTxnAt(db, { now = Date.now(), lastTxnDate = '' } = {}) {
  db.prepare("INSERT OR IGNORE INTO ops_state (key, value) VALUES ('xorpay_first_seen', ?)").run(String(now));
  const cands = [Number(db.prepare("SELECT value FROM ops_state WHERE key = 'xorpay_first_seen'").get().value)];
  const r = db.prepare("SELECT MAX(paid_at) AS t FROM orders WHERE provider = 'xorpay_alipay' AND paid_at IS NOT NULL").get();
  if (r?.t) cands.push(Date.parse(r.t));
  const ts = /^\d{4}-\d{2}-\d{2}$/.test(lastTxnDate) ? Date.parse(lastTxnDate + 'T00:00:00Z') : NaN;
  if (Number.isFinite(ts) && new Date(ts).toISOString().startsWith(lastTxnDate)) cands.push(ts);   // 2026-99-99 这类坏日期忽略，不让定时任务崩溃（原 Python 版用 strptime 校验）
  else if (lastTxnDate) log('bad_last_txn_date', {});
  return Math.max(...cands);
}

// 定时调用。返回 'ok' | 'alert' | null（没配置 / 关闭）
export function checkDormancy(db, { now = Date.now(), dormantDays = 25, lastTxnDate = '', onAlert } = {}) {
  if (dormantDays <= 0) return null;
  const last = lastTxnAt(db, { now, lastTxnDate });
  const idle = (now - last) / 86400_000;
  if (idle < dormantDays) { resolveAlert(db, DORMANT_KIND, now); return 'ok'; }
  const deadline = new Date(last + 30 * 86400_000).toISOString().slice(0, 10);
  raiseAlert(db, DORMANT_KIND, `XorPay 已经 ${Math.floor(idle)} 天没有成功交易（最近一次 ${iso(last).slice(0, 10)}，UTC）。支付宝 / 微信 30 天没有交易会回收支付权限，重开要再交 ¥100。请在 ${deadline} 前做一笔真实付款。`, { now, onAlert });
  return 'alert';
}
