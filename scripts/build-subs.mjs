// ASS（日文注音）→ data/subs.json。读音括号转为 ruby 片段，不改动原文。
// compileSubs 是纯函数（ASS 文本进、subs 数组出），CI 用它对拍 data/subs.json。
import fs from 'node:fs';
import { finiteTime, invariant } from '../deploy/runtime.mjs';
import { checkData } from './ci/check-data.mjs';
const kanji = /[㐀-鿿々〆ヶ]/;
const kana = /[ぁ-ゟ゠-ヿ]/;
const t2s = (t) => { const [h, m, s] = t.split(':'); return +h * 3600 + +m * 60 + parseFloat(s); };
export function segs(line) {
  const out = []; const re = /\{\\fs38\\c&H[0-9A-Fa-f]+&\}（([^）]*)）\{\\r\}/g;
  let last = 0, m; let buf = '';
  const flush = () => { if (buf) { out.push({ t: buf }); buf = ''; } };
  while ((m = re.exec(line))) {
    buf += line.slice(last, m.index); last = re.lastIndex;
    const rt = m[1]; let i = buf.length;
    while (i > 0 && kana.test(buf[i - 1])) i--;         // 尾部假名
    let j = i; while (j > 0 && kanji.test(buf[j - 1])) j--; // 汉字串
    const k = buf.slice(i);
    const okuri = j < i && k && rt.endsWith(k);            // 读音含送假名：注音盖住汉字+假名
    const base = okuri ? buf.slice(j) : buf.slice(j, i);
    if (!base) { buf += `（${rt}）`; continue; }
    // 读音不含尾部假名时，假名留在注音之后（旧写法在行首会把它丢掉）
    const tail = okuri ? '' : k;
    buf = buf.slice(0, j); flush(); out.push({ b: base, r: rt }); buf = tail;
  }
  buf += line.slice(last); flush(); return out;
}
export function compileSubs(src) {
const subs = [];
for (const l of src.split(/\r?\n/)) {
  if (!l.startsWith('Dialogue:')) continue;
  const p = l.split(','); const start = t2s(p[1]), end = t2s(p[2]); const text = p.slice(9).join(',');
  // 时间格式坏了 t2s 会得到 NaN，JSON 里静默变成 null，播放器整条字幕错位
  finiteTime(start, `第 ${subs.length + 1} 条字幕 start`); finiteTime(end, `第 ${subs.length + 1} 条字幕 end`);
  invariant(+end.toFixed(2) > +start.toFixed(2), `第 ${subs.length + 1} 条字幕保留两位小数后 end 不大于 start：${p[1]} → ${p[2]}`);
  const lines = text.split('\\N').map(segs);
  const plain = lines.map((ls) => ls.map((s) => s.b ?? s.t).join('')).join(' ');
  subs.push({ id: 's' + subs.length, kind: 'sub', start: +start.toFixed(2), end: +end.toFixed(2), lines, plain });
}
return subs;
}
// 写盘闸门：字幕自身不合格、或会让现有卡片/中文字幕的 cue 失效（截短、越界）→ 拒绝写入；
// 只是改了某句文字或时间、卡片还引用旧文本 → 放行写入，提示接着重建卡片（否则字幕和卡片互相卡死）。
// 越界单独全量检查，不依赖 checkData 的 50 条明细上限。
const STALE = /source_line 与字幕 cue|cue_start_ms 与字幕起点/;
export function gateSubs(subs, deck, zh) {
  const own = checkData(subs, { episode: '', version: 0, cards: [] }, {}).errors;
  const outCards = deck.cards.filter((c) => !(Number.isInteger(c.cue) && c.cue >= 1 && c.cue <= subs.length)).length;
  const outZh = Object.keys(zh).filter((k) => !(k === String(Number(k)) && Number.isInteger(Number(k)) && Number(k) >= 1 && Number(k) <= subs.length)).length;
  const blocking = [...own, ...(outCards ? [`cards.json ${outCards} 张卡片的 cue 不是有效整数或超出新字幕范围 1..${subs.length}`] : []), ...(outZh ? [`zh-top.json ${outZh} 个键不是规范十进制或超出新字幕范围 1..${subs.length}`] : [])];
  return { blocking, stale: blocking.length ? [] : checkData(subs, deck, zh).errors.filter((e) => STALE.test(e)) };
}
const brief = (e) => e.split('：')[0].replace(/\(.*?\)/g, ''); // 只留位置与规则，不带字幕/卡片原文
if (process.argv[1]?.endsWith('build-subs.mjs')) {
  const subs = compileSubs(fs.readFileSync(new URL('../data/ep01.ja.ass', import.meta.url), 'utf8'));
  const read = (f) => JSON.parse(fs.readFileSync(new URL(`../data/${f}`, import.meta.url), 'utf8'));
  const { blocking, stale } = gateSubs(subs, read('cards.json'), read('zh-top.json'));
  if (blocking.length) { console.error(blocking.map((e) => '✗ ' + brief(e)).join('\n') + `\n未写入 subs.json（${blocking.length} 处）`); process.exit(1); }
  fs.writeFileSync(new URL('../data/subs.json', import.meta.url), JSON.stringify(subs));
  console.log(subs.length, 'subs');
  if (stale.length) console.log(`! 有卡片引用的是旧字幕文本/时间，接着运行 node scripts/build-cards.mjs 重建卡片（v1 卡片的原文在 data/backup/cards.v1-26.json，需手工同步；改时间需与 MKV 字幕包一致）`);
}
