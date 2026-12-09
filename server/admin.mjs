// 运维命令（只在持有数据库的机器上用，没有网络入口）。
//   node --experimental-sqlite server/admin.mjs issue --seasons 1,2 [--points 100]
// 发一个 mock 订单的激活码并打印明文（库里只有哈希，只此一次能看到）。真实支付接入前，用它给测试设备授权。
import { fileURLToPath } from 'node:url';
import { apiFromEnv } from './index.mjs';
import { createOrder, fulfillOrder } from './store.mjs';

export function issue(db, { seasons = [], points = 0 }) {
  const o = createOrder(db, { plan: 'dev', amountCents: 0, provider: 'mock' });
  const r = fulfillOrder(db, { orderNo: o.orderNo, amountCents: 0, grants: { seasons: seasons.map((season) => ({ season, status: 'active' })), pointsMilli: Math.round(points * 1000) } });
  return { orderNo: o.orderNo, code: r.code, seasons, points };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [cmd, ...rest] = process.argv.slice(2);
  const opt = (name) => { const i = rest.indexOf('--' + name); return i < 0 ? undefined : rest[i + 1]; };
  if (cmd !== 'issue') { console.error('usage: admin.mjs issue --seasons 1,2 [--points N]'); process.exit(2); }
  const { db } = apiFromEnv();
  const seasons = (opt('seasons') ?? '').split(',').filter(Boolean).map(Number);
  if (seasons.some((n) => !Number.isInteger(n) || n < 1)) { console.error('--seasons 必须是正整数列表'); process.exit(2); }
  console.log(JSON.stringify(issue(db, { seasons, points: Number(opt('points') ?? 0) }), null, 2));
  db.close();
}
