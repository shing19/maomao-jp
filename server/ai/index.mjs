// 把 AI 对话装配成一个运行时：读 server/ai-models.json、选通道（真实 / mock）、加载字幕与知识卡、定期清扫过期预扣。
// 真实通道由环境变量开关，**默认全关**，所有模型走本地 mock：
//   MAOMAO_AI_REAL=all | qwen3.8-flash,deepseek-flash   列出的模型才走真实上游，且对应的 Key 环境变量（见 ai-models.json 的 keyEnv）必须存在，否则该模型报「暂时不可用」，不会悄悄退回 mock
//   MAOMAO_AI_MODEL=<key>      覆盖默认模型      MAOMAO_AI_MODELS=<file>   覆盖模型配置文件
// Key 只从环境变量读，不写日志、不进库、不进响应。
import fs from 'node:fs';
import path from 'node:path';
import { invariant, log } from '../../deploy/runtime.mjs';
import { ctx, loadModels, validateModels, root } from './pricing.mjs';
import { createMockUpstream } from './mock-upstream.mjs';
import { createChatService } from './service.mjs';
import { createAiRoutes } from './routes.mjs';
import { sweepStale } from './credits.mjs';

export function createAiRuntime({ db, env = {}, config = null, cookieOf, setCookie, rootDir = root, timers = false, mock = createMockUpstream(), pingMs, timeoutMs, limits = null, now = null } = {}) {
  let cfg = loadModels(env.MAOMAO_AI_MODELS);
  if (env.MAOMAO_AI_MODEL) cfg = validateModels({ ...cfg, defaultModel: env.MAOMAO_AI_MODEL });
  if (limits) cfg = { ...cfg, chat: { ...cfg.chat, ...limits } };   // 测试覆盖限流参数
  const real = new Set(String(env.MAOMAO_AI_REAL ?? '').split(',').map((s) => s.trim()).filter(Boolean));
  const isReal = (key) => real.has('all') || real.has(key);

  const upstreamFor = (key) => {
    const m = cfg.models[key];
    if (!isReal(key)) return { fetchImpl: mock.fetch, apiKey: 'mock', mock: true };
    const apiKey = env[m.keyEnv];
    return apiKey ? { fetchImpl: globalThis.fetch, apiKey, mock: false } : null;
  };

  const episodes = new Map();
  for (const [name, files] of Object.entries(cfg.episodes)) {
    const read = (f) => JSON.parse(fs.readFileSync(path.join(rootDir, f), 'utf8'));
    episodes.set(name, ctx.prepare(read(files.subs), read(files.cards).cards));
  }

  const trustProxy = env.MAOMAO_TRUST_PROXY ?? '';
  invariant(['', 'cloudflare', 'xff'].includes(trustProxy), 'MAOMAO_TRUST_PROXY 只能是空、cloudflare 或 xff（拼错会静默采信可伪造的代理头，所以启动即失败）');
  const service = createChatService({ db, cfg, episodes, upstreamFor, ...(timeoutMs && { timeoutMs }), ...(now && { now }) });
  const routes = createAiRoutes({ db, cfg, config, service, cookieOf, setCookie, trustProxy, ...(pingMs && { pingMs }) });
  const sweep = () => sweepStale(db, cfg.sweepAfterSeconds);
  let timer = null;
  if (timers) { sweep(); timer = setInterval(() => { try { sweep(); } catch (e) { log('ai_sweep_error', { error: e?.name }); } }, 60_000); timer.unref?.(); }
  if (timers) log('ai_ready', { default_model: cfg.defaultModel, real: [...real], models: Object.keys(cfg.models).filter((k) => cfg.models[k].enabled) });   // 只记模型名，不记 Key
  return { cfg, service, routes, mock, upstreamFor, episodes, sweep, close: () => timer && clearInterval(timer) };
}
