// 复核视图（读本机字幕，输出只到终端，不落仓库）：
//   node scripts/season1/review-view.mjs --ep N --dump <目录>          把整集 `句号|原句` 写到仓库外的目录，起草时读
//   node scripts/season1/review-view.mjs --ep N [--sample 20 --seed S]  每张卡带前 2 句上文 + 原句 + 行 2/3 + 级别，供专项复核或抽样自检
//   node scripts/season1/review-view.mjs --ep N --from 100 --to 180     只看某个句号区间
//   加 --compact：只看前 1 句上文 + 原句 + 行 2/3（专项复核三问用，省篇幅）
// 抽样用 mulberry32 + Fisher-Yates（与第 2 集抽检同法）。
import fs from 'node:fs';
import { compileSubs } from '../build-subs.mjs';

const dir = new URL('../../', import.meta.url).pathname;
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const n = String(arg('--ep') ?? '').padStart(2, '0'), assDir = process.env.SUBS_ASS_DIR;
if (!/^\d\d$/.test(n) || !assDir) { console.error('用法：SUBS_ASS_DIR=… --ep N [--dump 目录 | --sample 20 --seed S | --from a --to b]'); process.exit(2); }
const ass = fs.readdirSync(assDir).find((f) => f.startsWith(`S01E${n}.BluRay`) && f.endsWith('.ass'));
const subs = compileSubs(fs.readFileSync(`${assDir}/${ass}`, 'utf8'));
if (arg('--dump')) { fs.mkdirSync(arg('--dump'), { recursive: true }); fs.writeFileSync(`${arg('--dump')}/S01E${n}.txt`, subs.map((s, i) => `${i + 1}|${s.plain}`).join('\n')); console.log(`S01E${n}: ${subs.length} 句 → ${arg('--dump')}`); process.exit(0); }
const mulberry32 = (a) => () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const deck = JSON.parse(fs.readFileSync(`${dir}data/season1/S01E${n}.cards.json`, 'utf8'));
let cards = [...deck.cards];
if (arg('--sample')) { const r = mulberry32(+arg('--seed')); for (let i = cards.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [cards[i], cards[j]] = [cards[j], cards[i]]; } cards = cards.slice(0, +arg('--sample')).sort((a, b) => a.cue - b.cue); }
const compact = process.argv.includes('--compact');
const from = +(arg('--from') ?? 0), to = +(arg('--to') ?? 1e9);
for (const c of cards.filter((x) => x.cue >= from && x.cue <= to)) {
  const L = c.explanation.split('\n'), p = (k) => (subs[c.cue - k]?.plain ?? '');
  if (compact) { console.log(`#${c.cue} [${p(1)}] >> ${subs[c.cue - 1].plain}\n  2:${L[1]}\n  3:${L[2] ?? ''}`); continue; }
  console.log(`#${c.cue} [${p(2)} / ${p(1)}] >> ${subs[c.cue - 1].plain}\n  P:${c.phrase}  (${c.level}/${c.level_basis}:${c.level_ref})\n  1:${L[0]}\n  2:${L[1]}\n  3:${L[2] ?? ''}`);
}
