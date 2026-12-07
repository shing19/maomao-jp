// ASS（日文注音）→ data/subs.json。读音括号转为 ruby 片段，不改动原文。
import fs from 'node:fs';
const src = fs.readFileSync(new URL('../data/ep01.ja.ass', import.meta.url), 'utf8');
const kanji = /[㐀-鿿々〆ヶ]/;
const kana = /[ぁ-ゟ゠-ヿ]/;
const t2s = (t) => { const [h, m, s] = t.split(':'); return +h * 3600 + +m * 60 + parseFloat(s); };
function segs(line) {
  const out = []; const re = /\{\\fs38\\c&H[0-9A-Fa-f]+&\}（([^）]*)）\{\\r\}/g;
  let last = 0, m; let buf = '';
  const flush = () => { if (buf) { out.push({ t: buf }); buf = ''; } };
  while ((m = re.exec(line))) {
    buf += line.slice(last, m.index); last = re.lastIndex;
    const rt = m[1]; let i = buf.length;
    while (i > 0 && kana.test(buf[i - 1])) i--;         // 尾部假名
    let j = i; while (j > 0 && kanji.test(buf[j - 1])) j--; // 汉字串
    let k = buf.slice(i); let base;
    if (j < i && k && rt.endsWith(k)) base = buf.slice(j); // 含送假名
    else { base = buf.slice(j, i); k = ''; if (!base) { buf += `（${rt}）`; continue; } }
    const rest = buf.slice(0, k ? j : j);
    buf = rest.length && !(k) ? buf.slice(0, j) + buf.slice(i) : rest;
    if (!k) { const tail = buf.slice(j); buf = buf.slice(0, j); flush(); out.push({ b: base, r: rt }); buf = tail; }
    else { buf = buf.slice(0, j); flush(); out.push({ b: base, r: rt }); }
  }
  buf += line.slice(last); flush(); return out;
}
const subs = [];
for (const l of src.split(/\r?\n/)) {
  if (!l.startsWith('Dialogue:')) continue;
  const p = l.split(','); const start = t2s(p[1]), end = t2s(p[2]); const text = p.slice(9).join(',');
  const lines = text.split('\\N').map(segs);
  const plain = lines.map((ls) => ls.map((s) => s.b ?? s.t).join('')).join(' ');
  subs.push({ id: 's' + subs.length, kind: 'sub', start: +start.toFixed(2), end: +end.toFixed(2), lines, plain });
}
fs.writeFileSync(new URL('../data/subs.json', import.meta.url), JSON.stringify(subs));
console.log(subs.length, 'subs');
console.log(subs.slice(2, 8).map((s) => JSON.stringify(s.lines)).join('\n'));
