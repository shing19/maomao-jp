// 把紧凑的教点清单转成 data/jlpt/overrides/<集>.json：node scripts/season1/spec-to-overrides.mjs --ep N --spec <文件>
// 每行一张卡：`句号 点 [; 点]`，点的写法：
//   v 词        词表里必有的词（缺了报错）
//   V 词 N3     词表有就查表，没有就按表外的点（model）记 N3，依据写词本身
//   g 规则id    grammar-map.json 里的规则
//   m N2 依据   表外的点（惯用语、语用、口语、古风），模型给级别并写依据
//               若依据正好是词表里的词、级别不同（且不是 日常/其他），自动改按词表（打印出来供复核）
// 级别始终由脚本查表得出；这里只是把「教点」写成 overrides 的 JSON。
import fs from 'node:fs';
import { buildVocabIndex, lookupVocab } from '../lib/jlpt.mjs';

const dir = new URL('../../', import.meta.url).pathname;
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const n = String(arg('--ep') ?? '').padStart(2, '0'), spec = arg('--spec');
if (!/^\d\d$/.test(n) || !spec) { console.error('用法：--ep N --spec 文件'); process.exit(2); }
const idx = buildVocabIndex(fs.readFileSync(dir + 'data/jlpt/vocab.tsv', 'utf8'));
const out = {};
for (const line of fs.readFileSync(spec, 'utf8').split('\n')) {
  if (!line.trim()) continue;
  const [cue, ...rest] = line.trim().split(' '); const pts = [];
  for (const part of rest.join(' ').split(' ; ')) {
    const [k, ...a] = part.split(' ');
    if (k === 'v') pts.push({ kind: 'vocab', key: a.join(' ') });
    else if (k === 'V') { const level = a.pop(), key = a.join(' '); pts.push(lookupVocab(idx, key) ? { kind: 'vocab', key } : { kind: 'model', level, ref: key }); }
    else if (k === 'g') pts.push({ kind: 'grammar', id: a[0] });
    else if (k === 'm') {
      const level = a[0], ref = a.slice(1).join(' '), t = lookupVocab(idx, ref);
      if (t && level !== '日常' && level !== '其他' && !t.levels.includes(level)) { pts.push({ kind: 'vocab', key: ref }); console.log(`改按词表 ${cue} ${ref}: ${level} → ${t.level}`); }
      else pts.push({ kind: 'model', level, ref });
    }
    else { console.error(`行 ${cue}：未知写法 ${k}`); process.exit(1); }
  }
  out[`S01E${n}-${cue}`] = pts.length === 1 ? pts[0] : { points: pts };
}
fs.writeFileSync(`${dir}data/jlpt/overrides/S01E${n}.json`, '{\n' + Object.entries(out).map(([k, v]) => `"${k}": ${JSON.stringify(v)}`).join(',\n') + '\n}\n');
console.log(`S01E${n}: ${Object.keys(out).length} 张卡的教点`);
