// 合并：原 26 张（已核对，保持不变）+ data/new-cards.txt（cue|标题|行1|行2|行3）。
// 时间基准与原文件一致：相对 MKV 播放起点的毫秒，取自字幕包 pts。
// 需要本机 video/01.mkv 与 ffprobe 才能重跑；mergeCards 是纯函数，CI 用它对拍 data/cards.json。
import fs from 'node:fs'; import { execFileSync } from 'node:child_process';
import { cardId } from './lib/cards.mjs';
import { finiteTime, nonEmpty, invariant } from '../deploy/runtime.mjs';
import { checkData } from './ci/check-data.mjs';
const EPISODE = 'S01E01';
const ms = (x) => Math.round(parseFloat(x) * 1000);

// orig: v1 卡片文件；rows: new-cards.txt 文本；subs: subs.json；pk: 每句字幕的 {pts_time, duration_time}
export function mergeCards(orig, rows, subs, pk) {
  if (pk.length !== subs.length) throw new Error('packet count');
  const cards = orig.cards.map((c) => ({ ...c, origin: 'v1', lines: 2 }));
  const have = new Set();
  const claim = (cue, from) => {
    if (!Number.isInteger(cue) || cue < 1 || cue > subs.length) throw new Error(`${from}：cue ${cue} 不是 1..${subs.length} 的整数`);
    if (have.has(cue)) throw new Error(`${from}：cue ${cue} 已有知识卡，一句字幕只放一张卡（id 规则 ${cardId(EPISODE, cue)}）`);
    have.add(cue);
  };
  for (const c of cards) {
    claim(c.cue, `v1 ${c.id}`);
    if (c.id !== cardId(EPISODE, c.cue)) throw new Error(`v1 ${c.id}：id 应为 ${cardId(EPISODE, c.cue)}`);
  }
  const miss = [];
  for (const [n, row] of rows.split('\n').entries()) {
    if (!row) continue;
    const [rawCue, phrase, ...lines] = row.split('|');
    const cue = /^[1-9]\d*$/.test(rawCue) ? Number(rawCue) : NaN; // 前导零、空格、小数一律拒绝，避免 id 与 check-data 不一致
    claim(cue, `new-cards.txt 第 ${n + 1} 行`); // 报行号，不带卡片原文
    const i = cue - 1; const src = subs[i].plain;
    const parts = phrase.split('…').flatMap((p) => p.split(/[ ／]/)).filter(Boolean);
    if (!parts.every((p) => src.replace(/\s/g, '').includes(p.replace(/\s/g, '')) || src.includes(p))) miss.push([cue, phrase, src]);
    // ffprobe 对缺失字段输出 "N/A"，parseFloat 得 NaN，JSON 静默写成 null
    const start = finiteTime(ms(pk[i].pts_time), `cue ${cue} pts_time`, { integer: true }), cs = start, ce = start + finiteTime(ms(pk[i].duration_time), `cue ${cue} duration_time`, { integer: true });
    invariant(ce > cs, `cue ${cue} 字幕包时长为 0`);
    nonEmpty(phrase ?? '', `cue ${cue} 标题`); nonEmpty(lines.join(''), `cue ${cue} 解释`);
    const text = lines.join('\n'); const read = Math.round(text.length / 4.8 * 100) * 10;
    const end = start + Math.max(8500, read);
    invariant(ce <= end, `cue ${cue} 字幕比卡片显示时间长：${ce} > ${end}`);
    cards.push({ id: cardId(EPISODE, cue), cue, source_line: src, phrase, explanation: text, start_ms: start, end_ms: end, cue_start_ms: cs, cue_end_ms: ce, origin: 'v2', lines: lines.length });
  }
  cards.sort((a, b) => a.cue - b.cue);
  return { deck: { episode: EPISODE, timebase: 'milliseconds from MKV playback start', media: orig.media, version: 2, cards }, miss };
}

if (process.argv[1]?.endsWith('build-cards.mjs')) {
  const dir = new URL('../', import.meta.url).pathname;
  const orig = JSON.parse(fs.readFileSync(dir + 'data/backup/cards.v1-26.json', 'utf8'));
  const subs = JSON.parse(fs.readFileSync(dir + 'data/subs.json', 'utf8'));
  const mkv = process.env.MKV || dir + 'video/01.mkv';
  const pk = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 's:0', '-show_packets', '-show_entries', 'packet=pts_time,duration_time', '-of', 'json', mkv], { maxBuffer: 1 << 26 })).packets;
  const { deck, miss } = mergeCards(orig, fs.readFileSync(dir + 'data/new-cards.txt', 'utf8'), subs, pk);
  const { cards } = deck;
  const { errors } = checkData(subs, deck, JSON.parse(fs.readFileSync(dir + 'data/zh-top.json', 'utf8')), { requireLevel: false }); // 级别标签由 label-cards.mjs 随后添加； 写入前过同一份数据契约，不合格不覆盖
  if (errors.length) { console.error(errors.map((e) => '✗ ' + e.split('：')[0].replace(/\(.*?\)/g, '')).join('\n') + `\n未写入 cards.json（${errors.length} 处）`); process.exit(1); } // 只打印位置与规则，不打印字幕/卡片原文
  fs.writeFileSync(dir + 'data/cards.json', JSON.stringify(deck, null, 2)); // 注意：重建会丢掉 level 字段，随后必须跑 node scripts/label-cards.mjs
  console.log('cards', cards.length, 'v1', cards.filter((c) => c.origin === 'v1').length, 'v2', cards.filter((c) => c.origin === 'v2').length);
  console.log('phrase-not-in-source cues:', JSON.stringify(miss.map(([cue]) => cue))); // 只报 cue，不转储原文
}
