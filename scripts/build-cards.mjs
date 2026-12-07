// 合并：原 26 张（已核对，保持不变）+ data/new-cards.txt（cue|标题|行1|行2|行3）。
// 时间基准与原文件一致：相对 MKV 播放起点的毫秒，取自字幕包 pts。
import fs from 'node:fs'; import { execFileSync } from 'node:child_process';
const dir = new URL('../', import.meta.url).pathname;
const orig = JSON.parse(fs.readFileSync(dir + 'data/backup/01.日语学习卡.v1.json', 'utf8'));
const subs = JSON.parse(fs.readFileSync(dir + 'data/subs.json', 'utf8'));
const mkv = process.env.MKV || dir + 'video/01.mkv';
const pk = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 's:0', '-show_packets', '-show_entries', 'packet=pts_time,duration_time', '-of', 'json', mkv], { maxBuffer: 1 << 26 })).packets;
if (pk.length !== subs.length) throw new Error('packet count');
const ms = (x) => Math.round(parseFloat(x) * 1000);
const cards = orig.cards.map((c) => ({ ...c, origin: 'v1', lines: 2 }));
const have = new Set(cards.map((c) => c.cue));
const miss = [];
for (const row of fs.readFileSync(dir + 'data/new-cards.txt', 'utf8').split('\n').filter(Boolean)) {
  const [cue, phrase, ...lines] = row.split('|'); const i = +cue - 1; const src = subs[i].plain;
  const parts = phrase.split('…').flatMap((p) => p.split(/[ ／]/)).filter(Boolean);
  if (!parts.every((p) => src.replace(/\s/g, '').includes(p.replace(/\s/g, '')) || src.includes(p))) miss.push([cue, phrase, src]);
  const id = `S01E01-${cue}` + (have.has(+cue) ? '-b' : ''); have.add(+cue);
  const start = ms(pk[i].pts_time), cs = start, ce = start + ms(pk[i].duration_time);
  const text = lines.join('\n'); const read = Math.round(text.length / 4.8 * 100) * 10;
  cards.push({ id, cue: +cue, source_line: src, phrase, explanation: text, start_ms: start, end_ms: start + Math.max(8500, read), cue_start_ms: cs, cue_end_ms: ce, origin: 'v2', lines: lines.length });
}
cards.sort((a, b) => a.cue - b.cue || (a.origin === 'v1' ? -1 : 1));
const out = { episode: 'S01E01', timebase: 'milliseconds from MKV playback start', media: orig.media, version: 2, cards };
fs.writeFileSync(dir + 'data/cards.json', JSON.stringify(out, null, 2));
console.log('cards', cards.length, 'v1', cards.filter((c) => c.origin === 'v1').length, 'v2', cards.filter((c) => c.origin === 'v2').length);
console.log('phrase-not-in-source:', JSON.stringify(miss));
