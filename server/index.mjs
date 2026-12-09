// 按环境变量装配 API：MAOMAO_DATA_DIR（视频与默认数据库所在，不进仓库）、MAOMAO_DB（可选，覆盖数据库路径）、
// MAOMAO_CONFIG（可选，覆盖 server/config.json）、MAOMAO_COOKIE_SECURE=1（HTTPS 后面时给 cookie 加 Secure）、
// MAOMAO_PAYMENT=off|mock|alipay_f2f,stripe_checkout（默认 off；真实通道的密钥变量见 server/payments/index.mjs 与 docs/payments.md，只放远端 .env.* 或密钥文件）、
// MAOMAO_PUBLIC_URL（拼支付回调地址，如 https://maomao.example）、MAOMAO_TRUST_PROXY=1（隧道后面信任 CF-Connecting-IP）、
// MAOMAO_ALERT_WEBHOOK（告警出口，见 alertOutlet）。
// MAOMAO_COOKIE_SECURE：MAOMAO_PUBLIC_URL 是 https 时默认开，显式设 0 才关。
// 启动时自动迁移到最新结构。node:sqlite 在 Node 22.12 要 --experimental-sqlite，所以调用方用动态 import，没配数据目录时完全不加载。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { log, nonEmpty } from '../deploy/runtime.mjs';
import { dbPathFromEnv, openDb, migrate } from './db.mjs';
import { createApi } from './api.mjs';
import { paymentFromEnv } from './payments/index.mjs';
import * as limiter from './ratelimit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
// productName：产品名在服务端的唯一出处（订单商品名）。前端的在 public/config.js，scripts/ci/frontend.test.mjs 校验两处一致
export const loadConfig = (file = path.join(here, 'config.json')) => {
  const c = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (typeof c.productName !== 'string' || !c.productName) throw new Error(`${file}: 缺少 productName`);
  return c;
};

export function apiFromEnv(env = process.env) {
  const dataDir = path.resolve(nonEmpty(env.MAOMAO_DATA_DIR, 'MAOMAO_DATA_DIR'));
  const db = openDb(dbPathFromEnv(env));
  migrate(db);
  const config = loadConfig(env.MAOMAO_CONFIG === undefined ? undefined : nonEmpty(env.MAOMAO_CONFIG, 'MAOMAO_CONFIG'));
  const pay = paymentFromEnv(env);   // 默认 off；mock 与 live 见 server/payments/index.mjs
  const secureCookie = env.MAOMAO_COOKIE_SECURE === undefined ? /^https:\/\//i.test(env.MAOMAO_PUBLIC_URL ?? '') : env.MAOMAO_COOKIE_SECURE === '1';
  // MAOMAO_TRUST_PROXY：'1' 与 'cloudflare' 等价（只采信 CF-Connecting-IP）；'xff' 是 AI 层另有的 X-Forwarded-For 模式（M3 的限频不用它）
  const trustProxy = env.MAOMAO_TRUST_PROXY === '1' || env.MAOMAO_TRUST_PROXY === 'cloudflare';
  const aiEnv = { ...env, MAOMAO_TRUST_PROXY: env.MAOMAO_TRUST_PROXY === '1' ? 'cloudflare' : env.MAOMAO_TRUST_PROXY };
  // 防呆：Unix socket 上没有对端地址，真实支付又在隧道后面——不设 MAOMAO_TRUST_PROXY=1 全站访客会共用一个 IP，一个人刷满限频全站被锁
  if (pay.mode === 'live' && env.MAOMAO_SOCKET !== undefined && !trustProxy) throw new Error('使用真实支付通道且监听 Unix socket 时必须设置 MAOMAO_TRUST_PROXY=1（否则所有访客共用一个 IP 限频额度）');
  const api = createApi({ db, config, dataDir, secureCookie, pay, publicUrl: env.MAOMAO_PUBLIC_URL || undefined, trustProxy, onAlert: alertOutlet(env), aiEnv, aiTimers: true });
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
// 一轮定时任务（可单独调用，测试用）：补单扫描、限频表清理。state.running 防重入。
export async function sweepTick(api, env = process.env, state = { running: false }) {
  if (state.running) return false;
  state.running = true;   // 上一轮还没跑完（网络超时时一轮可能超过一分钟）就跳过，不重入
  try {
    await api.sweep();
    limiter.prune(api.ctx.db, api.ctx.now());
  } catch (e) { log('sweep_error', { error: e.name }); }
  finally { state.running = false; }
  return true;
}

export function startSweeper(api, env = process.env) {
  if (api.ctx.pay.channels.size === 0) return null;
  const state = { running: false };
  const t = setInterval(() => sweepTick(api, env, state), Math.max(1, api.ctx.config.payment.sweepEveryMinutes) * 60_000);
  t.unref();
  return t;
}
