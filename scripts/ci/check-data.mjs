// CI 第 2 步：学习数据结构与交叉引用。
// 约定：subs[i].id = "s{i}"，对应 cue = i + 1；cards.cue 与 zh-top 的键都按 cue 计。
import fs from 'node:fs';
import { cardId } from '../lib/cards.mjs';
import { LEVELS, BASES, buildVocabIndex, parseGrammar, checkLevelConsistency } from '../lib/jlpt.mjs';

// checkData 是纯函数：三份数据进、错误列表出；CLI 读真实文件。单元/契约/变异测试直接调用它。
// opts.requireLevel=false 只给 build-cards 在打标签之前的中间产物用；入库的 cards.json 一律要求级别标签。
// opts.levelCtx = { vocabIdx, grammar }：给了就加跑词表/语法映射一致性闸门（CLI 总会给）。
export function checkData(subs, deck, zh, { requireLevel = true, levelCtx } = {}) {
  const errors = [];
  const fail = (msg) => { if (errors.length < 50) errors.push(msg); };
  const num = (x) => typeof x === 'number' && Number.isFinite(x);

  // subs.json
  if (!Array.isArray(subs) || subs.length === 0) fail('subs.json 必须是非空数组');
  const subsArr = Array.isArray(subs) ? subs : [];
  subsArr.forEach((s, i) => {
    const at = `subs[${i}]`;
    if (s.id !== `s${i}`) fail(`${at}.id 应为 s${i}，实际 ${s.id}`);
    if (s.kind !== 'sub') fail(`${at}.kind 应为 sub`);
    if (!num(s.start) || !num(s.end) || !(s.end > s.start) || s.start < 0) fail(`${at} 时间无效：${s.start} → ${s.end}`);
    if (i > 0 && s.start < subsArr[i - 1].start) fail(`${at} 起点早于上一句，未按时间排序`);
    if (!Array.isArray(s.lines) || s.lines.length === 0) { fail(`${at}.lines 必须是非空数组`); return; }
    for (const seg of s.lines.flat()) {
      const plain = typeof seg.t === 'string' && seg.b === undefined && seg.r === undefined;
      const ruby = typeof seg.b === 'string' && typeof seg.r === 'string' && seg.t === undefined && seg.b && seg.r;
      if (!plain && !ruby) fail(`${at} 片段格式无效：${JSON.stringify(seg)}`);
    }
    const joined = s.lines.map((l) => l.map((x) => x.t ?? x.b).join('')).join(' ');
    if (s.plain !== joined) fail(`${at}.plain 与 lines 拼接不一致：${JSON.stringify(s.plain)} ≠ ${JSON.stringify(joined)}`);
  });

  // cards.json
  for (const k of ['episode', 'version', 'cards']) if (!(k in deck)) fail(`cards.json 缺少字段 ${k}`);
  const cards = Array.isArray(deck.cards) ? deck.cards : (fail('cards.json.cards 必须是数组'), []);
  const ids = new Set();
  cards.forEach((c, n) => {
    const at = `cards[${n}](${c.id})`;
    for (const k of ['id', 'source_line', 'phrase', 'explanation', 'origin']) if (typeof c[k] !== 'string' || !c[k]) fail(`${at}.${k} 必须是非空字符串`);
    for (const k of ['cue', 'start_ms', 'end_ms', 'cue_start_ms', 'cue_end_ms', 'lines']) if (!Number.isInteger(c[k])) fail(`${at}.${k} 必须是整数`);
    if (requireLevel || c.level !== undefined) {
      if (!LEVELS.includes(c.level)) fail(`${at}.level 必须是 ${LEVELS.join('/')}，实际 ${JSON.stringify(c.level)}`);
      if (!BASES.includes(c.level_basis)) fail(`${at}.level_basis 必须是 ${BASES.join('/')}`);
      if (typeof c.level_ref !== 'string' || !c.level_ref) fail(`${at}.level_ref 必须是非空字符串（写核心教点）`);
      else if (levelCtx) for (const e of checkLevelConsistency(c, levelCtx)) fail(e);
    }
    if (ids.has(c.id)) fail(`${at} id 重复`); ids.add(c.id);
    if (c.id !== cardId(deck.episode, c.cue)) fail(`${at} id 应为 ${cardId(deck.episode, c.cue)}（一句字幕只放一张卡）`);
    if (!(c.start_ms <= c.cue_start_ms && c.cue_start_ms < c.cue_end_ms && c.cue_end_ms <= c.end_ms)) fail(`${at} 时间区间无效`);
    if (typeof c.explanation === 'string' && c.explanation.split('\n').length !== c.lines) fail(`${at}.lines 与 explanation 行数不一致`);
    const s = subsArr[c.cue - 1];
    if (!s) { fail(`${at}.cue=${c.cue} 超出字幕范围 1..${subsArr.length}`); return; }
    if (c.source_line !== s.plain) fail(`${at}.source_line 与字幕 cue ${c.cue} 不一致`);
    if (Math.abs(c.cue_start_ms - Math.round(s.start * 1000)) > 50) fail(`${at}.cue_start_ms 与字幕起点相差超过 50ms`);
  });

  // zh-top.json
  if (!zh || typeof zh !== 'object' || Array.isArray(zh)) fail('zh-top.json 必须是对象');
  else {
    for (const [k, v] of Object.entries(zh)) {
      const cue = Number(k);
      if (!Number.isInteger(cue) || cue < 1 || cue > subsArr.length || k !== String(cue)) fail(`zh-top 键 ${k} 不是有效 cue（1..${subsArr.length}，十进制无前导零）`);
      if (v === null) continue;
      if (!(num(v.top) && num(v.bottom) && v.top >= 0 && v.top < v.bottom && v.bottom <= 1)) fail(`zh-top[${k}] top/bottom 无效`);
      if (!Number.isInteger(v.lines) || v.lines < 1) fail(`zh-top[${k}].lines 必须是正整数`);
    }
  }

  return { errors, summary: `check-data: ${subsArr.length} 句字幕，${cards.length} 张知识卡，${Object.keys(zh || {}).length} 条中文字幕位置` };
}

if (process.argv[1]?.endsWith('check-data.mjs')) {
  const read = (p) => JSON.parse(fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8'));
  const levelCtx = { vocabIdx: buildVocabIndex(fs.readFileSync(new URL('../../data/jlpt/vocab.tsv', import.meta.url), 'utf8')), grammar: parseGrammar(read('data/jlpt/grammar-map.json')) };
  const { errors, summary } = checkData(read('data/subs.json'), read('data/cards.json'), read('data/zh-top.json'), { levelCtx });
  console.log(summary);
  if (errors.length) { console.error(errors.map((e) => '✗ ' + e).join('\n')); process.exit(1); }
  console.log('check-data: OK');
}
