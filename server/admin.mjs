// 运维命令（只在持有数据库的机器上用，没有网络入口）。
//   node --experimental-sqlite server/admin.mjs issue --seasons 1,2 [--points 100]
//   node --experimental-sqlite server/admin.mjs refund --order <订单号> [--manual]
//   node --experimental-sqlite server/admin.mjs alerts      未解除的运维告警（余额不足、休眠、支付异常；订单号只显示后 4 位）
//   node --experimental-sqlite server/admin.mjs audit --suffix XXXX   按订单号后 4 位查审计日志（拿到完整订单号）
// issue：发一个 mock 订单的激活码并打印明文（库里只有哈希，只此一次能看到）。
// refund：先走通道退款 API（MAOMAO_PAYMENT 配置的通道），成功后再把订单置为已退款（权益回到已退款、点数按规则扣回，见 store.refundOrder）；
//   --manual 表示已经在 XorPay 后台 / 支付宝 App 里人工退了，只更新本站状态。XorPay 没有幂等键，所以每单只发一次退款请求。
import { fileURLToPath } from 'node:url';
import { apiFromEnv } from './index.mjs';
import { audit, createOrder, fulfillOrder, orderByNo, refundOrder } from './store.mjs';
import { ChannelError } from './payments/channel.mjs';
import { REFUND_HINTS } from './payments/xorpay.mjs';

export function issue(db, { seasons = [], points = 0 }) {
  const o = createOrder(db, { plan: 'dev', amountCents: 0, provider: 'mock' });
  const r = fulfillOrder(db, { orderNo: o.orderNo, amountCents: 0, grants: { seasons: seasons.map((season) => ({ season, status: 'active' })), pointsMilli: Math.round(points * 1000) } });
  return { orderNo: o.orderNo, code: r.code, seasons, points };
}

// B3：退款请求在数据库里占位（payment_events，kind='refund'，每单一行）。XorPay 退款没有幂等键，所以：
//   requested → 请求已发出、结果还没记下（进程中途退出也会停在这里）；unknown → 网络错误 / 网关非 2xx，结果未知；
//   这两种状态都锁住，再跑只会被拒，运维核对 XorPay 后台后用 --manual 收尾。只有通道明确说失败（HTTP 200 且 status 不是 ok）才删占位、允许重试。
//   succeeded → 通道已退，只差本站状态：再跑会直接补上 refundOrder，不会再发请求。
// 只有这三个码确定没有退成功，可以删占位重试
const CLEAR_FAILURES = new Set(['order_error', 'price_error', 'sign_error']);
export async function refund(db, channel, { orderNo, manual = false, now = Date.now() }) {
  const o = orderByNo(db, orderNo);
  if (!o) return { status: 'not_found' };
  if (o.status === 'refunded') return { status: 'already_refunded' };
  if (o.status !== 'paid' && o.status !== 'claimed') return { status: 'not_paid' };
  const iso = new Date(now).toISOString();
  const steps = () => channel?.manualRefundSteps(o.order_no, o.provider_ref) ?? [];
  const finish = (how, detail = null) => {
    const status = how === 'manual' ? 'manual' : 'succeeded';
    db.prepare("INSERT INTO payment_events (order_no, kind, status, detail, created_at, updated_at) VALUES (?, 'refund', ?, ?, ?, ?) ON CONFLICT (order_no, kind) DO UPDATE SET status = excluded.status, detail = excluded.detail, updated_at = excluded.updated_at").run(o.order_no, status, detail, iso, iso);
    const r = refundOrder(db, { orderNo, now });
    audit(db, { action: 'refund', outcome: how, orderNo, codeId: r.codeId, now });
    return { status: 'refunded', ...r };
  };
  if (manual) return finish('manual');
  const lock = db.prepare("SELECT status FROM payment_events WHERE order_no = ? AND kind = 'refund'").get(o.order_no);
  if (lock?.status === 'succeeded') return finish('api');   // 通道已退过，补上本站状态
  if (lock) return { status: 'locked', lock: lock.status, steps: steps(), hint: '上一次退款请求没有明确结果：先在 XorPay 后台 / 支付宝 App 核对这笔有没有退成功，再用 --manual 标记已退款' };
  if (!channel?.capabilities.apiRefund || !o.provider_ref) return { status: 'manual_required', steps: steps() };
  try {   // 占位与「是否已有占位」的检查在同一个事务里：两个人同时跑只有一个能发请求
    db.exec('BEGIN IMMEDIATE');
    db.prepare("INSERT INTO payment_events (order_no, kind, status, created_at, updated_at) VALUES (?, 'refund', 'requested', ?, ?)").run(o.order_no, iso, iso);
    db.exec('COMMIT');
  } catch (e) { try { db.exec('ROLLBACK'); } catch { /* 已回滚 */ } if (/UNIQUE/.test(e.message)) return { status: 'locked', lock: 'requested', steps: steps() }; throw e; }
  let r;
  try { r = await channel.refund(o.provider_ref, o.amount_cents, 'cny'); }
  catch (e) {
    if (!(e instanceof ChannelError)) throw e;
    db.prepare("UPDATE payment_events SET status = 'unknown', detail = ?, updated_at = ? WHERE order_no = ? AND kind = 'refund'").run(`${e.kind}:${e.code}`, iso, o.order_no);
    audit(db, { action: 'refund', outcome: 'unknown', orderNo, detail: { kind: e.kind, code: e.code }, now });
    return { status: 'unknown', kind: e.kind, code: e.code, steps: steps(), hint: '结果未知，已锁住，不会自动重发' };
  }
  if (!r.ok && !CLEAR_FAILURES.has(r.code)) {   // 其余失败码（如 alipay_api_error）文档没说是否可能已部分处理：和网络错误一样锁住，人工核对（复检 P3-5）
    db.prepare("UPDATE payment_events SET status = 'unknown', detail = ?, updated_at = ? WHERE order_no = ? AND kind = 'refund'").run(`status:${r.code}`, iso, o.order_no);
    audit(db, { action: 'refund', outcome: 'unknown', orderNo, detail: { code: r.code }, now });
    return { status: 'unknown', kind: 'ambiguous', code: r.code, hint: REFUND_HINTS[r.code] ?? r.message, steps: steps() };
  }
  if (!r.ok) {   // 通道明确拒绝：删占位，可以重试
    db.prepare("DELETE FROM payment_events WHERE order_no = ? AND kind = 'refund'").run(o.order_no);
    audit(db, { action: 'refund', outcome: 'failed', orderNo, detail: { code: r.code }, now });
    return { status: 'failed', code: r.code, hint: REFUND_HINTS[r.code] ?? r.message, steps: steps() };
  }
  db.prepare("UPDATE payment_events SET status = 'succeeded', updated_at = ? WHERE order_no = ? AND kind = 'refund'").run(iso, o.order_no);
  return finish('api');
}

export function auditByOrderSuffix(db, suffix) {
  return db.prepare('SELECT at, action, outcome, order_no, detail FROM audit_log WHERE order_no LIKE ? ORDER BY id DESC LIMIT 50').all(`%${String(suffix).replace(/[^0-9A-Z]/gi, '').toUpperCase()}`);
}

export function alerts(db) {
  return db.prepare('SELECT kind, message, first_at, last_at, count, notified_at FROM ops_alerts WHERE resolved_at IS NULL ORDER BY first_at').all();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = (name) => { const i = rest.indexOf('--' + name); return i < 0 ? undefined : rest[i + 1]; };
  const { db, pay } = apiFromEnv();
  if (cmd === 'issue') {
    const seasons = (opt('seasons') ?? '').split(',').filter(Boolean).map(Number);
    if (seasons.some((n) => !Number.isInteger(n) || n < 1)) { console.error('--seasons 必须是正整数列表'); process.exit(2); }
    console.log(JSON.stringify(issue(db, { seasons, points: Number(opt('points') ?? 0) }), null, 2));
  } else if (cmd === 'refund' && opt('order')) {
    console.log(JSON.stringify(await refund(db, pay.channel, { orderNo: opt('order'), manual: rest.includes('--manual') }), null, 2));
  } else if (cmd === 'audit' && opt('suffix')) {
    console.log(JSON.stringify(auditByOrderSuffix(db, opt('suffix')), null, 2));
  } else if (cmd === 'alerts') {
    console.log(JSON.stringify(alerts(db), null, 2));
  } else { console.error('usage: admin.mjs issue --seasons 1,2 [--points N] | refund --order NO [--manual] | alerts | audit --suffix XXXX'); process.exit(2); }
  db.close();
}
