// 给 data/cards.json 的每张知识卡打 JLPT 级别：node scripts/label-cards.mjs [--episode S01E01] [--dry]
// 输入：data/jlpt/vocab.tsv（词表）、data/jlpt/grammar-map.json（自编语法映射）、
//       data/jlpt/overrides/<episode>.json（模型/人工判断，{ cardId: { level, ref } }，basis 记为 model）。
// 没有任何依据又没有 override 的卡不写 level，列在 pending 里，由模型补 overrides 后重跑。
// 只新增 level / level_basis / level_ref，不改其他字段。
import fs from 'node:fs';
import { parseVocab, parseGrammar, labelDeck } from './lib/jlpt.mjs';

const dir = new URL('../', import.meta.url).pathname;
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const cardsPath = dir + (arg('--cards') ?? 'data/cards.json');
const deck = JSON.parse(fs.readFileSync(cardsPath, 'utf8'));
const ovPath = `${dir}data/jlpt/overrides/${arg('--episode') ?? deck.episode}.json`;
const overrides = fs.existsSync(ovPath) ? JSON.parse(fs.readFileSync(ovPath, 'utf8')) : {};
const ctx = {
  vocab: parseVocab(fs.readFileSync(dir + 'data/jlpt/vocab.tsv', 'utf8')),
  grammar: parseGrammar(JSON.parse(fs.readFileSync(dir + 'data/jlpt/grammar-map.json', 'utf8'))),
  overrides,
};
const { deck: out, pending } = labelDeck(deck, ctx);
const count = {}; for (const c of out.cards) if (c.level) { const k = `${c.level}/${c.level_basis}`; count[k] = (count[k] ?? 0) + 1; }
console.log(JSON.stringify(count));
if (process.argv.includes('--list')) for (const c of out.cards) console.log([c.cue, c.phrase, c.level ?? '??', c.level_basis ?? '', c.level_ref ?? ''].join(' | '));
if (pending.length) console.log(`pending（需模型判断，写进 ${ovPath.replace(dir, '')}）：${pending.join(' ')}`);
if (!process.argv.includes('--dry')) { fs.writeFileSync(cardsPath, JSON.stringify(out, null, 2)); console.log(`wrote ${cardsPath.replace(dir, '')}`); }
