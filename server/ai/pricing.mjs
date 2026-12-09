// 模型与价格配置、token → 毫点换算。全部整数运算：价格先放大 1000 倍成整数，成本以「微元」（1e-6 元）计，毫点向上取整，
// 不出现浮点累积误差。公式见 docs/ai-chat-design.md §3.1：毫点 = ceil(成本_元 / 元每点 × 1000)。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { invariant } from '../../deploy/runtime.mjs';
import '../../public/ai-context.js';

export const ctx = globalThis.JplAiContext;
const here = path.dirname(fileURLToPath(import.meta.url));
export const root = path.resolve(here, '../..');
export const DEFAULT_MODELS_FILE = path.join(here, '..', 'ai-models.json');

const PRICE_KEYS = ['miss', 'hit', 'write', 'out'];

export function validateModels(cfg) {
  invariant(cfg && typeof cfg === 'object', 'ai-models 配置缺失');
  invariant(typeof cfg.version === 'string' && cfg.version, 'ai-models.version 缺失');
  invariant(Number.isFinite(cfg.yuanPerPoint) && cfg.yuanPerPoint > 0, 'yuanPerPoint 必须是正数');
  invariant(Number.isInteger(cfg.hold?.outputTokens) && cfg.hold.outputTokens > 0, 'hold.outputTokens 必须是正整数');
  invariant(cfg.hold.inputMargin >= 1, 'hold.inputMargin 必须 ≥ 1（预扣只能偏高）');
  invariant(cfg.estimate?.outputTokensPerChar > 0, 'estimate.outputTokensPerChar 必须是正数');
  invariant(cfg.models && Object.keys(cfg.models).length > 0, '至少要有一个模型');
  for (const [key, m] of Object.entries(cfg.models)) {
    if (!m.enabled) continue;
    for (const k of PRICE_KEYS) invariant(Number.isFinite(m.price?.[k]) && m.price[k] >= 0, `模型 ${key} 缺 price.${k}，拒绝启用（防止零价扣费）`);
    invariant(m.price.write > 0, `模型 ${key} 的 price.write 必须显式给出且大于 0（没有写入费的填未命中价作上界）`);
    invariant(m.price.miss > 0 && m.price.out > 0, `模型 ${key} 的输入/输出价必须大于 0`);
    for (const f of ['baseUrl', 'keyEnv', 'upstreamModel', 'usageStyle', 'provider', 'channel']) invariant(typeof m[f] === 'string' && m[f], `模型 ${key} 缺 ${f}`);
    invariant(['openai', 'deepseek'].includes(m.usageStyle), `模型 ${key} 的 usageStyle 未知`);
    invariant(/^https:\/\//.test(m.baseUrl), `模型 ${key} 的 baseUrl 必须是 https`);
  }
  invariant(cfg.models[cfg.defaultModel]?.enabled, `defaultModel ${cfg.defaultModel} 未启用或不存在`);
  return cfg;
}
export const loadModels = (file = DEFAULT_MODELS_FILE) => validateModels(JSON.parse(fs.readFileSync(file, 'utf8')));

const p1000 = (v) => Math.round(v * 1000);

// 成本（微元，向上取整）。tokens: { miss, hit, write, out }。
export function costMicro(model, { miss = 0, hit = 0, write = 0, out = 0 }) {
  const nano = miss * p1000(model.price.miss) + hit * p1000(model.price.hit) + write * p1000(model.price.write) + out * p1000(model.price.out);
  return Math.ceil(nano / 1000);   // 元/百万 token × token 数 = 微元；价格 ×1000 后再 ÷1000
}
export function milliFromMicro(cfg, micro) {
  const pointMicro = Math.round(cfg.yuanPerPoint * 1e6);
  return Math.ceil((micro * 1000) / pointMicro);
}
export const costMilli = (cfg, model, tokens) => milliFromMicro(cfg, costMicro(model, tokens));

// 预扣额：服务端自己估的输入（带安全边际）按未命中价 + 输出上限按输出价。偏高没关系，结算会退回。
// 输入按 max(未命中价, 缓存写入价) 计：Kimi 等要单独收缓存写入费的模型，写入价可能高于未命中价，不能少预扣。
export function holdFor(cfg, model, inputTokensEst) {
  const input = Math.ceil(inputTokensEst * cfg.hold.inputMargin);
  const out = Math.min(cfg.hold.outputTokens, model.maxOutput ?? cfg.hold.outputTokens);
  const worst = { ...model, price: { ...model.price, miss: Math.max(model.price.miss, model.price.write) } };
  return { input, out, milli: Math.max(1, costMilli(cfg, worst, { miss: input, out })) };
}

// 上游没给 usage（用户中断、连接异常）：输入按全额未命中，输出按已送达字符 × 系数；封顶在预扣额。
export function estimatedCharge(cfg, model, hold, deliveredChars) {
  const out = Math.ceil(deliveredChars * cfg.estimate.outputTokensPerChar);
  const tokens = { miss: hold.input, hit: 0, write: 0, out };
  return { tokens, milli: Math.min(hold.milli, costMilli(cfg, model, tokens)) };
}
