// CI：data/season1/S01Exx.cards.json（第 2–24 集样本）的结构与隐私检查。
// 这些文件不含字幕原文（只有 src_hash），所以 CI 只能验结构；与本机字幕的对齐用
// `node scripts/season1/build-episode.mjs --ep N` 重跑时校验（短语在原句里、src_hash、起点）。
import fs from 'node:fs';
import { LEVELS, BASES } from '../lib/jlpt.mjs';
import { cardId } from '../lib/cards.mjs';

export function checkSeasonDeck(deck, rows) {
  const errors = [], fail = (m) => errors.length < 50 && errors.push(m);
  if (!/^S01E\d\d$/.test(deck.episode)) fail(`episode 格式无效：${deck.episode}`);
  const rowMap = new Map(rows.split('\n').filter(Boolean).map((r) => { const [cue, phrase, ...lines] = r.split('|'); return [Number(cue), { phrase, text: lines.join('\n') }]; }));
  const ids = new Set(), cues = new Set();
  for (const c of deck.cards ?? []) {
    const at = `${c.id}`;
    if (c.id !== cardId(deck.episode, c.cue)) fail(`${at} id 应为 ${cardId(deck.episode, c.cue)}`);
    if (ids.has(c.id) || cues.has(c.cue)) fail(`${at} 重复`); ids.add(c.id); cues.add(c.cue);
    if ('source_line' in c) fail(`${at} 含 source_line：第 2–24 集原始字幕不进公开仓库，用 src_hash`);
    if (!/^[0-9a-f]{8}$/.test(c.src_hash ?? '')) fail(`${at}.src_hash 必须是 8 位十六进制`);
    for (const k of ['phrase', 'explanation', 'origin']) if (typeof c[k] !== 'string' || !c[k]) fail(`${at}.${k} 必须是非空字符串`);
    for (const k of ['cue', 'start_ms', 'end_ms', 'cue_start_ms', 'cue_end_ms', 'lines']) if (!Number.isInteger(c[k])) fail(`${at}.${k} 必须是整数`);
    if (!(c.start_ms <= c.cue_start_ms && c.cue_start_ms < c.cue_end_ms && c.cue_end_ms <= c.end_ms)) fail(`${at} 时间区间无效`);
    if (typeof c.explanation === 'string' && (c.explanation.split('\n').length !== c.lines || c.lines < 2 || c.lines > 3)) fail(`${at}.lines 与解释行数不一致或不在 2–3`);
    if (!LEVELS.includes(c.level)) fail(`${at}.level 非法：${c.level}`);
    if (!BASES.includes(c.level_basis) || typeof c.level_ref !== 'string' || (c.level_basis === 'model' && !c.level_ref)) fail(`${at} level_basis/level_ref 无效`);
    const r = rowMap.get(c.cue);
    if (!r) fail(`${at} 在 rows 里没有对应行`); else if (r.phrase !== c.phrase || r.text !== c.explanation) fail(`${at} 与 rows 不一致（改了 rows 要重跑 build-episode）`);
  }
  if (rowMap.size !== (deck.cards ?? []).length) fail(`rows ${rowMap.size} 行，cards ${(deck.cards ?? []).length} 张`);
  return errors;
}

if (process.argv[1]?.endsWith('check-season.mjs')) {
  const dir = new URL('../../data/season1/', import.meta.url);
  let bad = 0, n = 0;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.cards.json'))) {
    const deck = JSON.parse(fs.readFileSync(new URL(f, dir), 'utf8')), rows = fs.readFileSync(new URL(f.replace('.cards.json', '.rows.txt'), dir), 'utf8');
    const errs = checkSeasonDeck(deck, rows); n += deck.cards.length;
    if (errs.length) { bad++; console.error(errs.map((e) => `✗ ${f}: ${e}`).join('\n')); }
  }
  console.log(`check-season: ${n} 张卡`);
  if (bad) process.exit(1);
  console.log('check-season: OK');
}
