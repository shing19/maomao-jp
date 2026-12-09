// 运维命令（只在持有数据库的机器上用，没有网络入口）。
//   node --experimental-sqlite server/admin.mjs issue --seasons 1,2 [--points 100]
//   node --experimental-sqlite server/admin.mjs refund --order <订单号> [--manual]
// issue：发一个 mock 订单的激活码并打印明文（库里只有哈希，只此一次能看到）。
// refund：先走通道退款 API（MAOMAO_PAYMENT 配置的通道），成功后再把订单置为已退款（权益回到已退款、点数按规则扣回，见 store.refundOrder）；
//   --manual 表示已经在 XorPay 后台 / 支付宝 App 里人工退了，只更新本站状态。XorPay 没有幂等键，所以每单只发一次退款请求。
import { fileURLToPath } from 'node:url';
import { apiFromEnv } from './index.mjs';
import { audit, createOrder, fulfillOrder, orderByNo, refundOrder } from './store.mjs';
import { ChannelError } from './payments/channel.mjs';

export function issue(db, { seasons = [], points = 0 }) {
  const o = createOrder(db, { plan: 'dev', amountCents: 0, provider: 'mock' });
  const r = fulfillOrder(db, { orderNo: o.orderNo, amountCents: 0, grants: { seasons: seasons.map((season) => ({ season, status: 'active' })), pointsMilli: Math.round(points * 1000) } });
  return { orderNo: o.orderNo, code: r.code, seasons, points };
}

export async function refund(db, channel, { orderNo, manual = false }) {
  const o = orderByNo(db, orderNo);
  if (!o) return { status: 'not_found' };
  if (o.status === 'refunded') return { status: 'already_refunded' };
  if (o.status !== 'paid' && o.status !== 'claimed') return { status: 'not_paid' };
  if (!manual) {
    if (!channel?.capabilities.apiRefund || !o.provider_ref) return { status: 'manual_required', steps: channel?.manualRefundSteps(o.order_no, o.provider_ref) ?? [] };
    let r;
    try { r = await channel.refund(o.provider_ref, o.amount_cents, 'cny'); }
    catch (e) { if (e instanceof ChannelError) return { status: 'unknown', kind: e.kind, steps: channel.manualRefundSteps(o.order_no, o.provider_ref) }; throw e; }   // 网络错误 = 结果未知，不自动重发
    if (!r.ok) return { status: 'failed', code: r.code, steps: channel.manualRefundSteps(o.order_no, o.provider_ref) };
  }
  const r = refundOrder(db, { orderNo });
  audit(db, { action: 'refund', outcome: manual ? 'manual' : 'api', orderNo, codeId: r.codeId });
  return { status: 'refunded', ...r };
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
  } else { console.error('usage: admin.mjs issue --seasons 1,2 [--points N] | refund --order NO [--manual]'); process.exit(2); }
  db.close();
}
