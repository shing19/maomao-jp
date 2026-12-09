// 运行时护栏 + 结构化日志：本机 server.mjs、公网 deploy/server.mjs、数据构建脚本共用（build.py 随包发布）。
// 护栏只守「写入」和「对外边界」：违反即抛错快速失败，不带着空 id / "undefined" 路径 / NaN 时间继续跑。
// 日志一行一个 JSON，只记事件名与必要字段：请求只记方法、已知路由名、Range 类别与长度，不记未知路径/Range 原文、UA、IP、正文。
import { UNSATISFIABLE } from './range.mjs';

export class InvariantError extends Error { name = 'InvariantError'; }
export function invariant(cond, msg) { if (!cond) throw new InvariantError(msg); }

// "undefined"/"null"/"NaN" 是模板字符串或 String() 拼进来的空值，比真正的空串更难发现
const HOLLOW = /(^|[/=.\\_-])(undefined|null|NaN)($|[/.\\_-])/;
export function nonEmpty(v, name) {
  invariant(typeof v === 'string' && v.trim() !== '' && !HOLLOW.test(v), `${name} 为空或含 "undefined"/"null"/"NaN"（${typeof v}，长度 ${String(v).length}；不回显原值）`);
  return v;
}
// 端口：未设置用默认；设置了就必须是 1..65535 的十进制整数（"0" 会被系统随机分配端口，等于没配）
export function portFrom(raw, fallback) {
  if (raw === undefined || raw === '') return fallback;
  invariant(/^[1-9]\d{0,4}$/.test(raw) && +raw <= 65535, `PORT 必须是 1..65535 的整数（长度 ${raw.length}；不回显原值）`);
  return +raw;
}
// 时间戳（秒或毫秒）：必须是有限非负数；JSON.stringify(NaN) 会静默写成 null
export function finiteTime(v, name, { integer = false } = {}) {
  invariant(typeof v === 'number' && Number.isFinite(v) && v >= 0 && (!integer || Number.isInteger(v)), `${name} 必须是有限非负${integer ? '整' : ''}数：${v}`);
  return v;
}

// 请求只记「已知路由名」与处理时实际得到的 Range 类别（ignored/unsatisfiable/single；没走 Range 逻辑记 not_applied）：
// 未知路径和 Range 原文都是外部输入，不进日志
export const reqFields = (req, knownPath, rangeKind) => {
  const p = String(req.url).split('?')[0];
  return {
    method: /^[A-Z]{1,16}$/.test(req.method) ? req.method : 'OTHER',
    route: knownPath(p) ? p : 'unknown', ...(!knownPath(p) && { path_len: p.length }),
    ...(req.headers.range !== undefined && { range: rangeKind ?? 'not_applied', range_len: String(req.headers.range).length }),
  };
};
export const rangeKind = (r) => (r === null || r === undefined ? 'ignored' : r === UNSATISFIABLE ? 'unsatisfiable' : 'single');
export function log(event, fields = {}) { process.stdout.write(JSON.stringify({ t: new Date().toISOString(), event, ...fields }) + '\n'); }

// 公网与本机共用的内容安全策略（M4，L2）。相对 M0 之前只加了 connect-src：
// 自定义 Router 由浏览器直接请求用户填的地址（docs/ai-chat-design.md §4），所以除 'self' 外放行任意 https，以及本机回环的 http（Ollama、LM Studio 等）；
// 不放行 http: 通配、不放行 *、不放行 ws:。script-src 仍是 'self'（无内联脚本、不加载第三方脚本），这是 Key 留在浏览器里的前提。
export const CSP_PLAYER = "default-src 'self'; script-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

// 只有播放页（自带 Router 的所在）放宽 connect-src；其余页面（如 /credits.html）与 /api/* 保持 'self'，不给它们多开一条外发通道。
export const CSP_STRICT = CSP_PLAYER.replace(" connect-src 'self' https: http://localhost:* http://127.0.0.1:*;", " connect-src 'self';");
export const CSP = CSP_PLAYER;   // 兼容旧名
export const PLAYER_PATHS = new Set(['/', '/ep01', '/index.html']);
export const cspFor = (pathname) => (PLAYER_PATHS.has(pathname) ? CSP_PLAYER : CSP_STRICT);
