// 点数的读写辅助：试看赠送、余额、扣费流水、过期预扣清扫、用量表的扩展字段。
// 账本本身（hold/settle/release 与「余额 = 流水之和、不为负」）在 server/store.mjs 与 001_init.sql 的触发器里，这里不绕过它们。
import { tx, appendLedger, balanceMilli, settleUsage, generateCode, normalizeCode, hashCode, newToken, hashToken } from '../store.mjs';

const USAGE_EXTRA = new Set(['request_id', 'episode', 'cue', 'block', 'turn_index', 'provider', 'channel', 'thinking', 'layout', 'prefix_hash', 'prefix_tokens_est',
  'cache_write_tokens', 'reasoning_tokens', 'over_hold', 'cost_cny_micro', 'cost_cny_nocache_micro', 'price_version', 'ttft_ms', 'total_ms', 'upstream_status']);

// 白名单列名：字段名永远来自代码，值走绑定参数。
export function annotateUsage(db, usageId, fields) {
  const keys = Object.keys(fields).filter((k) => USAGE_EXTRA.has(k) && fields[k] !== undefined);
  if (!keys.length) return;
  db.prepare(`UPDATE ai_usage SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => fields[k]), usageId);
}

export { balanceMilli };

// 试看赠送：给一个全新的浏览器建一个「只带点数」的内部激活码并绑定当前设备（用户看不到这个码）。
// 全站每天赠送总量封顶（UTC 日），封顶后返回 cap。之后用户买季或买点数，M3 的流程在新码上入账；旧试看点数不迁移。
export function grantTrial(db, { points, dailyCapMilli, deviceName = '' }) {
  const grantMilli = Math.round(points * 1000);
  return tx(db, () => {
    const used = db.prepare("SELECT COALESCE(SUM(delta_milli), 0) AS s FROM points_ledger WHERE kind = 'grant' AND idem_key LIKE 'trial:%' AND created_at >= strftime('%Y-%m-%dT00:00:00.000Z', 'now')").get().s;
    if (used + grantMilli > dailyCapMilli) return { status: 'cap' };
    // 试看码是内部码、没有领取环节：建立时即视为已领取（M3 的 deviceSession 只认已领取的码）
    const codeId = Number(db.prepare("INSERT INTO codes (code_hash, claimed_at) VALUES (?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))").run(hashCode(normalizeCode(generateCode()))).lastInsertRowid);
    const token = newToken();
    const deviceId = Number(db.prepare('INSERT INTO devices (code_id, token_hash, name) VALUES (?, ?, ?)').run(codeId, hashToken(token), deviceName).lastInsertRowid);
    appendLedger(db, { codeId, kind: 'grant', deltaMilli: grantMilli, idemKey: `trial:${codeId}` });
    return { status: 'ok', deviceToken: token, codeId, deviceId };
  });
}

// 在途预扣超过 olderThanSeconds 仍未结算（服务端崩溃、进程被杀）→ 整笔退回。图三：崩溃清扫。
export function sweepStale(db, olderThanSeconds) {
  const rows = db.prepare("SELECT id FROM ai_usage WHERE status = 'holding' AND created_at < strftime('%Y-%m-%dT%H:%M:%fZ', 'now', ?)").all(`-${Math.floor(olderThanSeconds)} seconds`);
  let n = 0;
  for (const r of rows) if (settleUsage(db, r.id, { status: 'failed' }).settled) n++;
  return n;
}

export function usageByRequest(db, codeId, requestId) {
  const u = db.prepare('SELECT status, hold_milli, charged_milli, estimated, input_hit_tokens, input_miss_tokens, output_tokens FROM ai_usage WHERE code_id = ? AND request_id = ?').get(codeId, String(requestId));
  if (!u) return null;
  return { status: u.status, hold_milli: u.hold_milli, charged_milli: u.charged_milli, refunded_milli: u.charged_milli === null ? null : u.hold_milli - u.charged_milli, estimated: !!u.estimated,
    input_tokens: u.status === 'holding' ? null : (u.input_hit_tokens ?? 0) + (u.input_miss_tokens ?? 0), output_tokens: u.output_tokens, balance_milli: balanceMilli(db, codeId) };
}

// 扣费流水：把一次 AI 对话的 hold + settle/release 并成一行；买入、赠送、退款各自一行。最新的在前。
// 每行带「此笔之后的余额」，最后一行的余额等于当前余额（页面据此可以自己核对「余额 = 流水之和」）。
export function ledgerItems(db, codeId, { limit = 50, before = null } = {}) {
  const rows = db.prepare(`SELECT l.id, l.kind, l.delta_milli, l.usage_id, l.created_at, SUM(l.delta_milli) OVER (ORDER BY l.id) AS bal
    FROM points_ledger l WHERE l.code_id = ? ORDER BY l.id`).all(codeId);
  const usage = new Map(db.prepare('SELECT id, model, status, hold_milli, charged_milli, estimated, input_hit_tokens, input_miss_tokens, output_tokens FROM ai_usage WHERE code_id = ?').all(codeId).map((u) => [u.id, u]));
  const items = []; const byUsage = new Map();
  for (const r of rows) {
    if (r.usage_id !== null) {
      let it = byUsage.get(r.usage_id);
      if (!it) { const u = usage.get(r.usage_id); it = { type: 'ai', usage_id: r.usage_id, at: r.created_at, model: u.model, status: u.status, hold_milli: u.hold_milli, charged_milli: u.charged_milli, estimated: !!u.estimated,
        input_tokens: u.status === 'holding' ? null : (u.input_hit_tokens ?? 0) + (u.input_miss_tokens ?? 0), cached_tokens: u.input_hit_tokens, output_tokens: u.output_tokens, net_milli: 0 }; byUsage.set(r.usage_id, it); items.push(it); }
      it.net_milli += r.delta_milli; it.balance_after_milli = r.bal; it.last_id = r.id;
    } else items.push({ type: r.kind, at: r.created_at, delta_milli: r.delta_milli, balance_after_milli: r.bal, last_id: r.id });
  }
  // 多设备交错（hold A → hold B → settle B → settle A）时，按「最后一笔流水」排序，才能保证首行的「此笔之后余额」就是当前余额，游标分页也不乱
  const newestFirst = items.sort((a, b) => b.last_id - a.last_id).filter((it) => before === null || it.last_id < before);
  return { balance_milli: rows.length ? rows[rows.length - 1].bal : 0, items: newestFirst.slice(0, limit), more: newestFirst.length > limit };
}
