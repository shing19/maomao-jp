// CI：data/season1/S01Exx.cards.json（第 2–24 集）的结构、隐私、写作静态检查与级别一致性闸门。
// 这些文件不含字幕原文（只有 src_hash），所以 CI 只能验结构；与本机字幕的对齐用
// `node scripts/season1/build-episode.mjs --ep N` 重跑时校验（短语在原句里、src_hash、起点）。
import fs from 'node:fs';
import { LEVELS, BASES, buildVocabIndex, parseGrammar, checkLevelConsistency } from '../lib/jlpt.mjs';
import { cardId } from '../lib/cards.mjs';

const META = /(名词|动词|疑问词|形容词|形容动词|副词|助词|接续|句末|惯用|固定|敬语|谦让|尊敬|口语|连用|终助词|语气词|拟态|书面|四字)/;
const bigrams = (s) => { const t = s.replace(/[\s…／?!？！.。、「」()（）～〜]/g, ''); return t.length < 2 ? (t ? [t] : []) : [...Array(t.length - 1).keys()].map((i) => t.slice(i, i + 2)); };
const phraseGrams = (phrase) => new Set(bigrams(phrase));
const kanjiOf = (s) => new Set(s.match(/[一-龥々]/g) ?? []); // 词典形和活用形（作る / 作られた）共享词干汉字，也算重叠

// 返回 { errors, warnings }。ctx = { vocabIdx, grammar }（缺省则跳过级别一致性闸门）。
export const L3_MIN_CHARS = 22, L3_AVG_MIN = 30, L3_SHARE_MAX = 0.1;
const L3_TEMPLATE = [/^「[^」]+」是(口语|书面|更书面|通用|口语的|书面的)[^「]{0,8}「[^」]+」是(口语|书面|更书面|通用|口语的|书面的)/, /^「[^」]+」是[^「，；]{1,10}，「[^」]+」是[^「，；]{1,14}。?$/];
export function checkSeasonDeck(deck, rows, ctx) {
  const errors = [], warnings = [], fail = (m) => errors.length < 80 && errors.push(m);
  if (!/^S01E\d\d$/.test(deck.episode)) fail(`episode 格式无效：${deck.episode}`);
  if (typeof deck.offset_measured !== 'boolean') fail('offset_measured 必须是布尔值');
  else if (deck.offset_measured ? !Number.isInteger(deck.video_offset_ms) : deck.video_offset_ms !== null) fail('video_offset_ms：已实测必须是整数，未实测必须是 null');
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
    if (!LEVELS.includes(c.level)) fail(`${at}.level 非法：${c.level}`);
    if (!BASES.includes(c.level_basis) || typeof c.level_ref !== 'string' || !c.level_ref) fail(`${at} level_basis/level_ref 无效`);
    if (ctx) for (const e of checkLevelConsistency(c, ctx)) fail(e);
    const r = rowMap.get(c.cue);
    if (!r) fail(`${at} 在 rows 里没有对应行`); else if (r.phrase !== c.phrase || r.text !== c.explanation) fail(`${at} 与 rows 不一致（改了 rows 要重跑 build-episode）`);
    if (typeof c.explanation !== 'string') continue;
    const lines = c.explanation.split('\n');
    if (lines.length !== c.lines || c.lines < 2 || c.lines > 3) fail(`${at}.lines 与解释行数不一致或不在 2–3`);
    // 静态检查 1：汉字后不得括注假名读音（字幕已有注音）
    if (/[一-龥々][（(][ぁ-んァ-ンー]+[）)]/.test(c.explanation)) fail(`${at} 解释里汉字后括注了读音（字幕已有注音，不要写）`);
    // 静态检查 2：标题与教点一致——第 1 行必须含标题的片段；第 1 行首个「」要么和标题有重叠，要么是语法元语言（名词＋…、疑问词＋…）
    const pg = phraseGrams(c.phrase), l1 = lines[0], l1g = new Set(bigrams(l1));
    if (![...pg].some((g) => l1g.has(g) || (g.length === 1 && l1.includes(g)))) fail(`${at} 第 1 行没有出现标题「${c.phrase}」的任何片段：标题与教点脱节`);
    const q = l1.match(/「([^」]+)」/)?.[1];
    if (q && !META.test(q) && ![...phraseGrams(q)].some((g) => pg.has(g)) && ![...pg].some((g) => q.includes(g)) && ![...kanjiOf(q)].some((k) => c.phrase.includes(k))) fail(`${at} 第 1 行首个「${q}」与标题「${c.phrase}」无重叠：主构式不在标题里`);
  }
  if (rowMap.size !== (deck.cards ?? []).length) fail(`rows ${rowMap.size} 行，cards ${(deck.cards ?? []).length} 张`);
  // 静态检查 3（只告警，供起草复核）：同 level_ref 重复 ≥3 次；连续逐句出卡 >3 句
  const refs = {}; for (const c of deck.cards ?? []) if (c.level_basis !== 'model' || !/^[〜～]/.test(c.level_ref)) refs[c.level_ref] = (refs[c.level_ref] ?? 0) + 1;
  for (const [k, n] of Object.entries(refs)) if (n >= 3) warnings.push(`level_ref「${k}」重复 ${n} 次：同一个点是否讲了太多遍`);
  const sorted = [...cues].sort((a, b) => a - b); let run = 1, start = sorted[0];
  for (let i = 1; i <= sorted.length; i++) {
    if (sorted[i] === sorted[i - 1] + 1) run++; else { if (run > 3) warnings.push(`cue ${start}–${sorted[i - 1]} 连续 ${run} 句都出卡：挑最有价值的 1–2 句`); run = 1; start = sorted[i]; }
  }
  // 静态检查 4（PR #15 抽检后加）：第 3 行不能退化成词典式套话。批产后期 L3 缩到 20 字上下、套用「A 是书面，B 是口语」，勉强率 45%–65%。
  const l3s = (deck.cards ?? []).map((c) => ({ id: c.id, t: typeof c.explanation === 'string' ? (c.explanation.split('\n')[2] ?? '') : '' }));
  if (l3s.length) {
    const shortN = l3s.filter((x) => [...x.t].length < L3_MIN_CHARS), tmplN = l3s.filter((x) => L3_TEMPLATE.some((re) => re.test(x.t)));
    const avg = l3s.reduce((a, x) => a + [...x.t].length, 0) / l3s.length;
    for (const x of shortN) warnings.push(`${x.id} 第 3 行只有 ${[...x.t].length} 字（<${L3_MIN_CHARS}）：写搭配限制、语体场合或前后句呼应`);
    for (const x of tmplN) warnings.push(`${x.id} 第 3 行是「A 是…，B 是…」词典式套话：换成具体搭配、用例或语体限制`);
    if (avg < L3_AVG_MIN) fail(`第 3 行平均 ${avg.toFixed(1)} 字（<${L3_AVG_MIN}）：全集 L3 过短，不过线`);
    if (shortN.length / l3s.length > L3_SHARE_MAX) fail(`第 3 行 <${L3_MIN_CHARS} 字的卡占 ${shortN.length}/${l3s.length}（>${L3_SHARE_MAX * 100}%）`);
    if (tmplN.length / l3s.length > L3_SHARE_MAX) fail(`第 3 行是词典式套话的卡占 ${tmplN.length}/${l3s.length}（>${L3_SHARE_MAX * 100}%）`);
  }
  return { errors, warnings };
}

// 跨集一致性（PR #15 复检后加）：同一个 model 点（同形的 level_ref）在全季（第 1 集起）各集里必须同级；「おる」这类一词两用的列入白名单。
export const CROSS_EPISODE_ALLOW = new Set(['おる']);
export function checkCrossEpisode(decks) {
  const seen = new Map(), errors = [];
  for (const deck of decks) {
    for (const c of deck.cards) {
      if (c.level_basis !== 'model') continue;
      const k = c.level_ref.replace(/[\s〜～VN（）()]/g, '');
      if (CROSS_EPISODE_ALLOW.has(k)) continue;
      const prev = seen.get(k);
      if (!prev) seen.set(k, { level: c.level, id: c.id });
      else if (prev.level !== c.level) errors.push(`「${c.level_ref}」${prev.id} 是 ${prev.level}，${c.id} 是 ${c.level}：同一个点跨集必须同级`);
    }
  }
  return errors;
}

export function seasonCtx(dir = new URL('../../', import.meta.url)) {
  const rd = (p) => fs.readFileSync(new URL(p, dir), 'utf8');
  return { vocabIdx: buildVocabIndex(rd('data/jlpt/vocab.tsv')), grammar: parseGrammar(JSON.parse(rd('data/jlpt/grammar-map.json'))) };
}

if (process.argv[1]?.endsWith('check-season.mjs')) {
  const dir = new URL('../../data/season1/', import.meta.url), ctx = seasonCtx();
  let bad = 0, n = 0; const decks = [JSON.parse(fs.readFileSync(new URL('../../data/cards.json', import.meta.url), 'utf8'))];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.cards.json'))) {
    const deck = JSON.parse(fs.readFileSync(new URL(f, dir), 'utf8')), rows = fs.readFileSync(new URL(f.replace('.cards.json', '.rows.txt'), dir), 'utf8');
    const { errors, warnings } = checkSeasonDeck(deck, rows, ctx); n += deck.cards.length; decks.push(deck);
    for (const w of warnings) console.warn(`⚠ ${f}: ${w}`);
    if (errors.length) { bad++; console.error(errors.map((e) => `✗ ${f}: ${e}`).join('\n')); }
  }
  const cross = checkCrossEpisode(decks); if (cross.length) { bad++; console.error(cross.map((e) => `✗ 跨集: ${e}`).join('\n')); }
  console.log(`check-season: ${n} 张卡`);
  if (bad) process.exit(1);
  console.log('check-season: OK');
}
