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
if (process.argv[1]?.endsWith('build-subs.mjs')) {
  const subs = compileSubs(fs.readFileSync(new URL('../data/ep01.ja.ass', import.meta.url), 'utf8'));
  // 写入前用现有卡片与中文字幕位置一起过数据契约：字幕被截短或错位会让它们的 cue 失效，不合格不覆盖
  const read = (f) => JSON.parse(fs.readFileSync(new URL(`../data/${f}`, import.meta.url), 'utf8'));
  const { errors } = checkData(subs, read('cards.json'), read('zh-top.json'));
  if (errors.length) { console.error(errors.map((e) => '✗ ' + e.split('：')[0]).join('\n') + '\n未写入；明细（含字幕原文）：node scripts/ci/check-data.mjs'); process.exit(1); } // 只打印位置与规则，不打印字幕原文
  fs.writeFileSync(new URL('../data/subs.json', import.meta.url), JSON.stringify(subs));
  console.log(subs.length, 'subs');
  console.log(subs.slice(2, 8).map((s) => JSON.stringify(s.lines)).join('\n'));
}
