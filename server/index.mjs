// 按环境变量装配 API：MAOMAO_DATA_DIR（视频与默认数据库所在，不进仓库）、MAOMAO_DB（可选，覆盖数据库路径）、
// MAOMAO_CONFIG（可选，覆盖 server/config.json）、MAOMAO_COOKIE_SECURE=1（HTTPS 后面时给 cookie 加 Secure）、
// MAOMAO_PAYMENT=off|mock|xorpay（默认 off；xorpay 需要 XORPAY_AID / XORPAY_APP_SECRET，只放远端 .env.*）、
// MAOMAO_PUBLIC_URL（拼支付回调地址，如 https://maomao.example）、MAOMAO_TRUST_PROXY=1（隧道后面信任 CF-Connecting-IP）、
// XORPAY_LAST_TXN_DATE（YYYY-MM-DD，休眠告警的起点）、MAOMAO_ALERT_WEBHOOK（告警出口，见 alertOutlet）。
// MAOMAO_COOKIE_SECURE：MAOMAO_PUBLIC_URL 是 https 时默认开，显式设 0 才关。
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
  const secureCookie = env.MAOMAO_COOKIE_SECURE === undefined ? /^https:\/\//i.test(env.MAOMAO_PUBLIC_URL ?? '') : env.MAOMAO_COOKIE_SECURE === '1';
  const trustProxy = env.MAOMAO_TRUST_PROXY === '1';
  // 防呆：Unix socket 上没有对端地址，真实支付又在隧道后面——不设 MAOMAO_TRUST_PROXY=1 全站访客会共用一个 IP，一个人刷满限频全站被锁
  if (pay.mode === 'xorpay' && env.MAOMAO_SOCKET !== undefined && !trustProxy) throw new Error('MAOMAO_PAYMENT=xorpay 且监听 Unix socket 时必须设置 MAOMAO_TRUST_PROXY=1（否则所有访客共用一个 IP 限频额度）');
  const api = createApi({ db, config, dataDir, secureCookie, pay, publicUrl: env.MAOMAO_PUBLIC_URL || undefined, trustProxy, onAlert: alertOutlet(env) });
  return { db, config, dataDir, pay, ...api, startSweeper: () => startSweeper(api, env) };
}

// 告警出口（B6）。现在只有两样：每条告警（24 小时节流后）写一行 stdout 日志 `ops_alert`（含正文），以及 `server/admin.mjs alerts` 随时查看未解除的告警。
// 占位：设了 MAOMAO_ALERT_WEBHOOK（一个 https URL，收 JSON {kind, message}）就再 POST 过去。上线前要决定接到哪里（Orca / Telegram 机器人 / 邮件网关），
// 并让宿主维护人放行这个域名的 tcp 443 出站（服务账户默认不能出站，见 docs/remote-dev.md 末节）；没放行时 POST 失败只记一行日志，不影响业务。
export function alertOutlet(env = process.env) {
  const hook = env.MAOMAO_ALERT_WEBHOOK;
  return ({ kind, message }) => {
    log('ops_alert', { kind, message });
    if (hook) fetch(hook, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind, message }), signal: AbortSignal.timeout(5000) }).catch((e) => log('alert_webhook_failed', { error: e?.name }));
  };
}

// 回调丢失的补单与休眠告警：每分钟扫一次未决订单（创建后 30 分钟内每分钟查，之后 24 小时内每小时查）。
// 定时器 unref：不挡进程退出。只有真实通道需要；mock 通道也跑，方便预览时验证补单。
// 一轮定时任务（可单独调用，测试用）：补单扫描、限频表清理、每小时一次的休眠检查。state.running 防重入。
export async function sweepTick(api, env = process.env, state = { running: false, lastDormancy: 0 }) {
  if (state.running) return false;
  state.running = true;   // 上一轮还没跑完（网络超时时一轮可能超过一分钟）就跳过，不重入
  try {
    await api.sweep();
    limiter.prune(api.ctx.db, api.ctx.now());
    const dormantEvery = Math.max(1, api.ctx.config.payment.dormancyCheckEveryMinutes) * 60_000;
    if (api.ctx.pay.mode === 'xorpay' && api.ctx.now() - state.lastDormancy >= dormantEvery) {   // 休眠检查每小时一次，不是每次扫描
      state.lastDormancy = api.ctx.now();
      checkDormancy(api.ctx.db, { now: api.ctx.now(), dormantDays: api.ctx.config.payment.dormantDays, lastTxnDate: env.XORPAY_LAST_TXN_DATE ?? '', onAlert: api.ctx.onAlert });
    }
  } catch (e) { log('sweep_error', { error: e.name }); }
  finally { state.running = false; }
  return true;
}

export function startSweeper(api, env = process.env) {
  if (!api.ctx.pay.channel) return null;
  const state = { running: false, lastDormancy: 0 };
  const t = setInterval(() => sweepTick(api, env, state), Math.max(1, api.ctx.config.payment.sweepEveryMinutes) * 60_000);
  t.unref();
  return t;
}
