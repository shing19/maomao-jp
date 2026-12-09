// 生成起草窗口：node scripts/season1/make-windows.mjs --ep 3 [--size 90] [--out <目录>]
// 每个窗口 = 「上文」前 10 句（只供理解，不出卡）+「目标段」约 90 句。原句只写到仓库外的目录（默认系统临时目录），
// 不会落进仓库。读 SUBS_ASS_DIR 里的 ASS。输出的 .txt 直接贴给起草模型，配 scripts/season1/prompts/draft.md。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compileSubs } from '../build-subs.mjs';

export const CONTEXT = 10;
export function windows(subs, size = 90, context = CONTEXT) {
  const out = [];
  for (let a = 0; a < subs.length; a += size) {
    const b = Math.min(subs.length, a + size), c0 = Math.max(0, a - context);
    out.push({ index: out.length + 1, context: subs.slice(c0, a).map((s, i) => `${c0 + i + 1}|${s.plain}`), targets: subs.slice(a, b).map((s, i) => `${a + i + 1}|${s.plain}`) });
  }
  return out;
}

if (process.argv[1]?.endsWith('make-windows.mjs')) {
  const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
  const n = String(arg('--ep', '')).padStart(2, '0'), size = +arg('--size', 90), assDir = process.env.SUBS_ASS_DIR;
  if (!/^\d\d$/.test(n) || !assDir) { console.error('用法：SUBS_ASS_DIR=… node scripts/season1/make-windows.mjs --ep N [--size 90] [--out 目录]'); process.exit(2); }
  const ass = fs.readdirSync(assDir).find((f) => f.startsWith(`S01E${n}.BluRay`) && f.endsWith('.ass'));
  const outDir = arg('--out', path.join(os.tmpdir(), `maomao-S01E${n}-windows`));
  fs.mkdirSync(outDir, { recursive: true });
  for (const w of windows(compileSubs(fs.readFileSync(`${assDir}/${ass}`, 'utf8')), size)) {
    fs.writeFileSync(`${outDir}/win${String(w.index).padStart(2, '0')}.txt`, `## 上文（只用来理解，不要出卡）\n${w.context.join('\n') || '（无）'}\n\n## 目标段\n${w.targets.join('\n')}\n`);
  }
  console.log(`写到 ${outDir}（仓库外，不要提交）`);
}
