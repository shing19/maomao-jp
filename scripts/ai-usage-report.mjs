// 从 ai_usage 算缓存命中率和单次对话平均成本（docs/ai-chat-design.md §6）。只读数据库，不含问答正文。
//   node --experimental-sqlite scripts/ai-usage-report.mjs --db ~/dev/maomao/data/maomao.sqlite [--by model|layout|episode|block|day] [--json]
//   node --experimental-sqlite scripts/ai-usage-report.mjs --demo [--questions 3] [--points 14]       用 mock 演示「设计顺序 vs 朴素顺序」的对比方法
// 口径：
//   token 命中率   = Σ cached ÷ Σ input（只算上游给了 usage 的行；估算行 estimated=1 单独计数、不进比率）
//   前缀命中率     = Σ min(cached, prefix_tokens_est) ÷ Σ prefix_tokens_est（只看固定部分 [1][2]，排除历史部分的影响）
//   单次平均成本   = Σ cost_cny ÷ 请求数（一问一行；cost 由 usage 与配置价格算出，不是估计）；cost_nocache 是同一次请求假设全未命中，差额 = 缓存节省
//   首 token 延迟  = ttft_ms 的平均
// mock 演示的数字只说明方法能跑通，不代表真实模型的命中率（mock 的缓存是按最长公共前缀模拟的），真实数据上线后再用 --db 跑。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const GROUPS = { model: 'model', layout: 'layout', episode: 'episode', block: 'block', day: "substr(created_at, 1, 10)", all: "'all'" };

export function report(db, { by = 'all' } = {}) {
  const key = GROUPS[by]; if (!key) throw new Error(`--by 只支持 ${Object.keys(GROUPS).join('/')}`);
  const rows = db.prepare(`SELECT ${key} AS grp,
      COUNT(*) AS requests,
      SUM(status IN ('settled','stopped','failed_partial')) AS billed,
      SUM(status = 'failed') AS failed,
      SUM(estimated) AS estimated_rows,
      SUM(CASE WHEN estimated = 0 AND status IN ('settled','stopped','failed_partial') THEN input_hit_tokens + input_miss_tokens + cache_write_tokens ELSE 0 END) AS input_tokens,
      SUM(CASE WHEN estimated = 0 AND status IN ('settled','stopped','failed_partial') THEN input_hit_tokens ELSE 0 END) AS cached_tokens,
      SUM(CASE WHEN estimated = 0 AND status IN ('settled','stopped','failed_partial') THEN MIN(input_hit_tokens, COALESCE(prefix_tokens_est, 0)) ELSE 0 END) AS prefix_hit,
      SUM(CASE WHEN estimated = 0 AND status IN ('settled','stopped','failed_partial') THEN COALESCE(prefix_tokens_est, 0) ELSE 0 END) AS prefix_total,
      SUM(CASE WHEN status IN ('settled','stopped','failed_partial') THEN COALESCE(cost_cny_micro, 0) ELSE 0 END) AS cost_micro,
      SUM(CASE WHEN status IN ('settled','stopped','failed_partial') THEN COALESCE(cost_cny_nocache_micro, 0) ELSE 0 END) AS nocache_micro,
      SUM(CASE WHEN status IN ('settled','stopped','failed_partial') THEN COALESCE(charged_milli, 0) ELSE 0 END) AS charged_milli,
      AVG(ttft_ms) AS ttft_ms, SUM(over_hold) AS over_hold
    FROM ai_usage WHERE status != 'holding' GROUP BY grp ORDER BY grp`).all();
  return rows.map((r) => ({
    group: r.grp ?? '(无)', requests: r.requests, billed: r.billed, failed: r.failed, estimated_rows: r.estimated_rows,
    token_hit_rate: r.input_tokens ? r.cached_tokens / r.input_tokens : null,
    prefix_hit_rate: r.prefix_total ? r.prefix_hit / r.prefix_total : null,
    avg_cost_cny: r.billed ? r.cost_micro / r.billed / 1e6 : null,
    avg_cost_nocache_cny: r.billed ? r.nocache_micro / r.billed / 1e6 : null,
    saving_rate: r.nocache_micro ? 1 - r.cost_micro / r.nocache_micro : null,
    avg_points: r.billed ? r.charged_milli / r.billed / 1000 : null,
    avg_ttft_ms: r.ttft_ms === null ? null : Math.round(r.ttft_ms), over_hold: r.over_hold,
  }));
}

const pct = (x) => (x === null ? '—' : (x * 100).toFixed(1) + '%');
const yuan = (x) => (x === null ? '—' : '¥' + x.toFixed(5));
export function table(rows, by) {
  const head = `| ${by} | 请求 | 计费 | 失败 | 估算行 | token 命中率 | 前缀命中率 | 单次平均成本 | 无缓存平均成本 | 缓存节省 | 平均点数 | 平均首 token(ms) | 超预扣 |`;
  const sep = '|' + head.split('|').slice(1, -1).map(() => ' --- |').join('');
  return [head, sep, ...rows.map((r) => `| ${r.group} | ${r.requests} | ${r.billed} | ${r.failed} | ${r.estimated_rows} | ${pct(r.token_hit_rate)} | ${pct(r.prefix_hit_rate)} | ${yuan(r.avg_cost_cny)} | ${yuan(r.avg_cost_nocache_cny)} | ${pct(r.saving_rate)} | ${r.avg_points === null ? '—' : r.avg_points.toFixed(3)} | ${r.avg_ttft_ms ?? '—'} | ${r.over_hold} |`)].join('\n');
}

// mock 演示：同一个观看序列（5 个进度点 × 每点 N 问，会话历史逐问累积）分别用两种拼法各发一遍，两边各用独立的 mock 缓存（互不污染），
// 交替执行（ABAB），最后按 layout 分组出表。方法和 §6.3 一致，只是上游换成 mock。
export async function demo({ questions = 3, points = 14, model } = {}) {
  const { openDb, migrate } = await import('../server/db.mjs');
  const { createApi } = await import('../server/api.mjs');
  const { createAiRuntime } = await import('../server/ai/index.mjs');
  const { createMockUpstream } = await import('../server/ai/mock-upstream.mjs');
  const { issue } = await import('../server/admin.mjs');
  const { activate } = await import('../server/store.mjs');
  const db = openDb(':memory:'); migrate(db);
  const write = process.stdout.write.bind(process.stdout);   // 演示里每个请求都会打一行结构化日志，吞掉，只留报表
  process.stdout.write = (c, ...a) => (/"event":"ai_/.test(String(c)) ? true : write(c, ...a));
  const mk = () => createAiRuntime({ db, env: {}, cookieOf: () => null, setCookie: () => '', mock: createMockUpstream({ delayMs: 0, cache: true }), limits: { perMinute: 1e9, zeroDeliveryAborts: { max: 1e9, windowSeconds: 60, cooldownSeconds: 1 } } });
  const arms = { designed: mk(), naive: mk() };
  const m = model ?? arms.designed.cfg.defaultModel;
  const { code } = issue(db, { seasons: [1], points: 100000 });
  const s = activate(db, { code, deviceName: 'demo', deviceLimit: 3 });
  const session = { codeId: s.codeId, deviceId: s.deviceId };
  const prep = arms.designed.episodes.get('S01E01');
  const cues = [];   // 均匀取 points 个有字幕句的位置，覆盖各个分块
  for (let i = 0; i < points; i++) { let c = Math.floor((i + 0.5) / points * prep.subs.length) + 1; while (c < prep.subs.length && !globalThis.JplAiContext.validCue(prep, c)) c++; cues.push(c); }
  const QS = ['这句的语法点？', '为什么用这个形态？', '换成更礼貌的说法？', '这个词怎么读、什么意思？'];
  const hist = { designed: [], naive: [] };
  for (const cue of cues) for (let k = 0; k < questions; k++) for (const layout of ['designed', 'naive']) {   // ABAB
    const rt = arms[layout];
    let answer = '';
    const input = { episode: 'S01E01', cue, t: prep.subs[cue - 1].start, question: QS[k % QS.length], history: hist[layout].slice(-6), model: m };
    const r = await rt.service.run({ session, input: rt.service.validate(input), emit: (ev, d) => { if (ev === 'delta') answer += d.text; return true; }, layout });
    if (r.outcome !== 'settled') throw new Error(`demo 请求没有成功：${r.outcome}`);
    hist[layout].push({ cue, q: input.question, a: answer });
  }
  process.stdout.write = write;
  return db;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), opt = (n, d) => { const i = args.indexOf('--' + n); return i < 0 ? d : args[i + 1]; };
  const by = opt('by', args.includes('--demo') ? 'layout' : 'all');
  const asJson = args.includes('--json');
  let db;
  if (args.includes('--demo')) { db = await demo({ questions: +opt('questions', 3), points: +opt('points', 14) }); }
  else { const file = opt('db'); if (!file) { console.error('用法：--db <sqlite 文件> [--by model|layout|episode|block|day] [--json]，或 --demo'); process.exit(2); } db = new DatabaseSync(path.resolve(file), { readOnly: true }); }
  const rows = report(db, { by });
  console.log(asJson ? JSON.stringify(rows, null, 2) : (args.includes('--demo') ? '（mock 演示：设计顺序 designed vs 朴素顺序 naive；mock 缓存按最长公共前缀模拟，数字只演示方法）\n\n' : '') + table(rows, by));
}
