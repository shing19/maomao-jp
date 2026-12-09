// 按环境变量装配 API：MAOMAO_DATA_DIR（视频与默认数据库所在，不进仓库）、MAOMAO_DB（可选，覆盖数据库路径）、
// MAOMAO_CONFIG（可选，覆盖 server/config.json）、MAOMAO_COOKIE_SECURE=1（HTTPS 后面时给 cookie 加 Secure）、
// MAOMAO_PAYMENT=off|mock|xorpay（默认 off；xorpay 需要 XORPAY_AID / XORPAY_APP_SECRET，只放远端 .env.*）、
// MAOMAO_PUBLIC_URL（拼支付回调地址，如 https://maomao.example）、MAOMAO_TRUST_PROXY=1（隧道后面信任 CF-Connecting-IP）、
// XORPAY_LAST_TXN_DATE（YYYY-MM-DD，休眠告警的起点）。
// 启动时自动迁移到最新结构。node:sqlite 在 Node 22.12 要 --experimental-sqlite，所以调用方用动态 import，没配数据目录时完全不加载。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { log, nonEmpty } from '../deploy/runtime.mjs';
import { dbPathFromEnv, openDb, migrate } from './db.mjs';
import { createApi } from './api.mjs';
import { paymentFromEnv } from './payments/index.mjs';
import { checkDormancy } from './payments/alerts.mjs';
import * as limiter from './ratelimit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const loadConfig = (file = path.join(here, 'config.json')) => JSON.parse(fs.readFileSync(file, 'utf8'));

export function apiFromEnv(env = process.env) {
  const dataDir = path.resolve(nonEmpty(env.MAOMAO_DATA_DIR, 'MAOMAO_DATA_DIR'));
  const db = openDb(dbPathFromEnv(env));
  migrate(db);
  const config = loadConfig(env.MAOMAO_CONFIG === undefined ? undefined : nonEmpty(env.MAOMAO_CONFIG, 'MAOMAO_CONFIG'));
  const pay = paymentFromEnv(env);
  const api = createApi({ db, config, dataDir, secureCookie: env.MAOMAO_COOKIE_SECURE === '1', pay, publicUrl: env.MAOMAO_PUBLIC_URL || undefined, trustProxy: env.MAOMAO_TRUST_PROXY === '1' });
  return { db, config, dataDir, pay, ...api, startSweeper: () => startSweeper(api, env) };
}

// 回调丢失的补单与休眠告警：每分钟扫一次未决订单（创建后 30 分钟内每分钟查，之后 24 小时内每小时查）。
// 定时器 unref：不挡进程退出。只有真实通道需要；mock 通道也跑，方便预览时验证补单。
export function startSweeper(api, env = process.env) {
  if (!api.ctx.pay.channel) return null;
  const every = Math.max(1, api.ctx.config.payment.sweepEveryMinutes) * 60_000;
  const t = setInterval(async () => {
    try {
      await api.sweep();
      limiter.prune(api.ctx.db, api.ctx.now());
      if (api.ctx.pay.mode === 'xorpay') checkDormancy(api.ctx.db, { now: api.ctx.now(), dormantDays: api.ctx.config.payment.dormantDays, lastTxnDate: env.XORPAY_LAST_TXN_DATE ?? '', onAlert: api.ctx.onAlert });
    } catch (e) { log('sweep_error', { error: e.name }); }
  }, every);
  t.unref();
  return t;
}
