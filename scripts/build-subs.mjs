// ASS（日文注音）→ data/subs.json。读音括号转为 ruby 片段，不改动原文。
// compileSubs 是纯函数（ASS 文本进、subs 数组出），CI 用它对拍 data/subs.json。
import fs from 'node:fs';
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
  const lines = text.split('\\N').map(segs);
  const plain = lines.map((ls) => ls.map((s) => s.b ?? s.t).join('')).join(' ');
  subs.push({ id: 's' + subs.length, kind: 'sub', start: +start.toFixed(2), end: +end.toFixed(2), lines, plain });
}
return subs;
}
if (process.argv[1]?.endsWith('build-subs.mjs')) {
  const subs = compileSubs(fs.readFileSync(new URL('../data/ep01.ja.ass', import.meta.url), 'utf8'));
  fs.writeFileSync(new URL('../data/subs.json', import.meta.url), JSON.stringify(subs));
  console.log(subs.length, 'subs');
  console.log(subs.slice(2, 8).map((s) => JSON.stringify(s.lines)).join('\n'));
}
