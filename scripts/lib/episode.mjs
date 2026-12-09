// 第 2–24 集的知识卡生成：rows（句号|短语|行1|行2|行3，与第 1 集 new-cards.txt 同格式）+ 本机字幕 → 卡片。
// 公开仓库不提交整集字幕：产物只含我们写的卡、cue 与时间，原句用 src_hash（sha1 前 8 位）对齐，
// 本机有字幕时再校验「短语确实出现在原句里」。
import { createHash } from 'node:crypto';
import { cardId } from './cards.mjs';
import { finiteTime, nonEmpty, invariant } from '../../deploy/runtime.mjs';

export const srcHash = (plain) => createHash('sha1').update(plain.replace(/\s/g, '')).digest('hex').slice(0, 8);
const ms = (sec) => Math.round(sec * 1000);

// subs: compileSubs 的输出（秒）。与第 1 集 mergeCards 同一显示时长公式：end = start + max(8500, 字数/4.8*1000)。
// offset: { video_offset_ms, offset_measured }（来自 data/season1/offsets.json）。卡片时间始终是字幕文件的原始时间轴，
// 偏移只写在顶层元数据里，由播放器加载时加上。
export function episodeCards(episode, rows, subs, offset = { video_offset_ms: null, offset_measured: false }) {
  const have = new Set(), cards = [], miss = [];
  for (const [n, row] of rows.split('\n').entries()) {
    if (!row) continue;
    const [rawCue, phrase, ...lines] = row.split('|');
    const cue = /^[1-9]\d*$/.test(rawCue) ? Number(rawCue) : NaN;
    invariant(Number.isInteger(cue) && cue <= subs.length, `rows 第 ${n + 1} 行：cue 不是 1..${subs.length} 的整数`);
    invariant(!have.has(cue), `rows 第 ${n + 1} 行：cue ${cue} 已有知识卡，一句字幕只放一张卡`); have.add(cue);
    invariant(lines.length >= 2 && lines.length <= 3, `rows 第 ${n + 1} 行：解释应为 2–3 行，实际 ${lines.length}`);
    nonEmpty(phrase ?? '', `cue ${cue} 标题`); nonEmpty(lines.join(''), `cue ${cue} 解释`);
    const src = subs[cue - 1].plain;
    const parts = phrase.split('…').flatMap((p) => p.split(/[ ／]/)).filter(Boolean);
    if (!parts.every((p) => src.replace(/\s/g, '').includes(p.replace(/\s/g, '')))) miss.push(cue);
    const cs = finiteTime(ms(subs[cue - 1].start), `cue ${cue} start`, { integer: true });
    const ce = finiteTime(ms(subs[cue - 1].end), `cue ${cue} end`, { integer: true });
    invariant(ce > cs, `cue ${cue} 时长为 0`);
    const text = lines.join('\n');
    const end = cs + Math.max(8500, Math.round(text.length / 4.8 * 100) * 10);
    invariant(ce <= end, `cue ${cue} 字幕比卡片显示时间长`);
    cards.push({ id: cardId(episode, cue), cue, src_hash: srcHash(src), phrase, explanation: text, start_ms: cs, end_ms: end, cue_start_ms: cs, cue_end_ms: ce, origin: 'v2', lines: lines.length });
  }
  cards.sort((a, b) => a.cue - b.cue);
  return { deck: { episode, timebase: 'milliseconds on the BluRay subtitle (ASS) timeline; the player adds video_offset_ms when offset_measured is true', video_offset_ms: offset.offset_measured ? offset.video_offset_ms : null, offset_measured: !!offset.offset_measured, version: 2, cards }, miss };
}

// 本机有字幕时的对齐校验：src_hash 与短语。返回错误列表（只含 cue 号，不带字幕原文）。
export function verifyAgainstSubs(deck, subs) {
  const errors = [];
  for (const c of deck.cards) {
    const s = subs[c.cue - 1];
    if (!s) { errors.push(`cue ${c.cue} 超出字幕范围`); continue; }
    if (srcHash(s.plain) !== c.src_hash) errors.push(`cue ${c.cue} src_hash 与本机字幕不符`);
    if (Math.abs(c.cue_start_ms - ms(s.start)) > 50) errors.push(`cue ${c.cue} 起点与本机字幕相差超过 50ms`);
  }
  return errors;
}
