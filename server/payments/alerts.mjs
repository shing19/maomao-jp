// 付款通道的运维告警（最初移植自 stopmo-stickers app/payments/alerts.py，XorPay 专属的余额不足、30 天休眠告警已随 XorPay 去掉）。
// 同一种告警只有一行（ops_alerts），未解除期间只累加次数；同一未解除告警 24 小时才对外通知一次（日志 + onAlert）。
// - channel_error:<通道名>：下单被通道拒绝或不可用（未签约、被冻结、密钥错、余额 / 额度问题等）。下一次下单成功时自动解除。
// - payment_anomaly：验签通过但金额不符、币种不符、平台单号冲突、同季重复付款、拒付等需要人看的异常。
import { log } from '../../deploy/runtime.mjs';

export const ANOMALY_KIND = 'payment_anomaly';
export const channelAlertKind = (name) => `channel_error:${name}`;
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
