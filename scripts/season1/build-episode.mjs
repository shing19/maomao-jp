// node scripts/season1/build-episode.mjs --ep 2   （SUBS_ASS_DIR 指向仓库外的 ASS 目录）
// 读 data/season1/S01E<NN>.rows.txt + 本机 ASS → 写 data/season1/S01E<NN>.cards.json（不含字幕原文）→ 打级别标签。
// 级别 overrides：data/jlpt/overrides/S01E<NN>.json。无依据的卡列为 pending，由模型补 overrides 后重跑。
import fs from 'node:fs';
import { compileSubs } from '../build-subs.mjs';
import { episodeCards } from '../lib/episode.mjs';
import { buildVocabIndex, parseVocab, parseGrammar, hints, labelDeck } from '../lib/jlpt.mjs';

const dir = new URL('../../', import.meta.url).pathname;
const i = process.argv.indexOf('--ep'); const n = String(process.argv[i + 1] ?? '').padStart(2, '0');
if (!/^\d\d$/.test(n)) { console.error('用法：--ep <集号>'); process.exit(2); }
const ep = `S01E${n}`;
const assDir = process.env.SUBS_ASS_DIR;
if (!assDir) { console.error('请设置 SUBS_ASS_DIR 为仓库外存放 S01Exx.BluRay.日语学习.ass 的目录（原始字幕不进公开仓库）'); process.exit(2); }
const assFile = fs.readdirSync(assDir).find((f) => f.startsWith(`${ep}.BluRay`) && f.endsWith('.ass'));
if (!assFile) { console.error(`${assDir} 里找不到 ${ep}.BluRay*.ass`); process.exit(2); }
const subs = compileSubs(fs.readFileSync(`${assDir}/${assFile}`, 'utf8'));
const offsets = JSON.parse(fs.readFileSync(`${dir}data/season1/offsets.json`, 'utf8'));
if (!offsets[ep]) { console.error(`data/season1/offsets.json 里没有 ${ep}：先跑 measure-offset.mjs，或登记为 offset_measured:false`); process.exit(2); }
const { deck, miss } = episodeCards(ep, fs.readFileSync(`${dir}data/season1/${ep}.rows.txt`, 'utf8'), subs, offsets[ep]);
const ovPath = `${dir}data/jlpt/overrides/${ep}.json`;
// 模型只写核心教点（vocab / grammar / model），级别由脚本查 vocab.tsv 与 grammar-map 得出；没写的卡列为 pending 并附提示。
const tsv = fs.readFileSync(dir + 'data/jlpt/vocab.tsv', 'utf8');
const ctx = {
  vocabIdx: buildVocabIndex(tsv), vocab: parseVocab(tsv),
  grammar: parseGrammar(JSON.parse(fs.readFileSync(dir + 'data/jlpt/grammar-map.json', 'utf8'))),
  overrides: fs.existsSync(ovPath) ? JSON.parse(fs.readFileSync(ovPath, 'utf8')) : {},
};
const { deck: out, pending, errors } = labelDeck(deck, ctx);
if (errors.length) { console.error(errors.map((e) => '✗ ' + e).join('\n')); process.exit(1); }
for (const id of pending) { const c = deck.cards.find((x) => x.id === id); console.log(`pending ${c.cue} | ${c.phrase} | 提示：${hints(c, ctx).join(' ') || '无'}`); }
fs.writeFileSync(`${dir}data/season1/${ep}.cards.json`, JSON.stringify(out, null, 2) + '\n');
console.log(`${ep}: ${subs.length} 句字幕，${out.cards.length} 张卡；视频偏移 ${out.offset_measured ? out.video_offset_ms + ' ms' : '未测'}`);
console.log('phrase-not-in-source cues:', JSON.stringify(miss));
if (pending.length) console.log(`pending ${pending.length} 张：在 data/jlpt/overrides/${ep}.json 里补核心教点`);
