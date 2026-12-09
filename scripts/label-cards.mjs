// 给 data/cards.json 的每张知识卡打 JLPT 级别：node scripts/label-cards.mjs [--cards data/cards.json] [--episode S01E01] [--dry] [--list]
// 分工：模型在 data/jlpt/overrides/<集>.json 里只写每张卡的「核心教点」（kind: vocab / grammar / model），
// 本脚本对 data/jlpt/vocab.tsv 与 grammar-map.json 确定性查表得到 level；没写教点的卡列为 pending 并附提示。
// 只新增 level / level_basis / level_ref（/ level_deviate_reason），不改其他字段。
import fs from 'node:fs';
import { buildVocabIndex, parseVocab, parseGrammar, hints, labelDeck } from './lib/jlpt.mjs';

const dir = new URL('../', import.meta.url).pathname;
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const cardsPath = dir + (arg('--cards') ?? 'data/cards.json');
const deck = JSON.parse(fs.readFileSync(cardsPath, 'utf8'));
const ovPath = `${dir}data/jlpt/overrides/${arg('--episode') ?? deck.episode}.json`;
const tsv = fs.readFileSync(dir + 'data/jlpt/vocab.tsv', 'utf8');
const ctx = {
  vocabIdx: buildVocabIndex(tsv), vocab: parseVocab(tsv),
  grammar: parseGrammar(JSON.parse(fs.readFileSync(dir + 'data/jlpt/grammar-map.json', 'utf8'))),
  overrides: fs.existsSync(ovPath) ? JSON.parse(fs.readFileSync(ovPath, 'utf8')) : {},
};
const { deck: out, pending, errors } = labelDeck(deck, ctx);
if (errors.length) { console.error(errors.map((e) => '✗ ' + e).join('\n')); process.exit(1); }
const count = {}; for (const c of out.cards) if (c.level) { const k = `${c.level}/${c.level_basis}`; count[k] = (count[k] ?? 0) + 1; }
console.log(JSON.stringify(count));
if (process.argv.includes('--list')) for (const c of out.cards) console.log([c.cue, c.phrase, c.level ?? '??', c.level_basis ?? '', c.level_ref ?? ''].join(' | '));
for (const id of pending) { const c = deck.cards.find((x) => x.id === id); console.log(`pending ${c.cue} | ${c.phrase} | 提示：${hints(c, ctx).join(' ') || '无'}`); }
if (pending.length) console.log(`pending ${pending.length} 张：在 ${ovPath.replace(dir, '')} 里补核心教点`);
if (!process.argv.includes('--dry')) { fs.writeFileSync(cardsPath, JSON.stringify(out, null, 2)); console.log(`wrote ${cardsPath.replace(dir, '')}`); }
