// JLPT 级别标签：数据完整性 + 标签逻辑。规则与出处见 docs/jlpt-sources.md。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { LEVELS, BASES, parseVocab, parseGrammar, labelCard, labelDeck } from '../lib/jlpt.mjs';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const json = (p) => JSON.parse(read(p));
const ctx = () => ({ vocab: parseVocab(read('data/jlpt/vocab.tsv')), grammar: parseGrammar(json('data/jlpt/grammar-map.json')), overrides: {} });

test('数据完整性：每张卡有合法 level / level_basis / level_ref', () => {
  const { cards } = json('data/cards.json');
  assert.ok(cards.length > 0);
  for (const c of cards) {
    assert.ok(LEVELS.includes(c.level), `${c.id} level=${c.level}`);
    assert.ok(BASES.includes(c.level_basis), `${c.id} basis=${c.level_basis}`);
    assert.equal(typeof c.level_ref, 'string');
    if (c.level_basis === 'model') assert.ok(c.level_ref, `${c.id} model 标签缺依据`);
  }
});

test('overrides 的每个 id 都是现有卡，级别合法，且 cards.json 里对应卡为 model', () => {
  const deck = json('data/cards.json'), ov = json('data/jlpt/overrides/S01E01.json');
  const byId = new Map(deck.cards.map((c) => [c.id, c]));
  for (const [id, o] of Object.entries(ov)) {
    assert.ok(byId.has(id), `${id} 不存在`); assert.ok(LEVELS.includes(o.level)); assert.ok(o.ref);
    assert.equal(byId.get(id).level, o.level); assert.equal(byId.get(id).level_basis, 'model');
  }
});

test('重跑标签流水线复现 cards.json（只新增 level 三字段，原字段不动）', () => {
  const deck = json('data/cards.json'), c = ctx(); c.overrides = json('data/jlpt/overrides/S01E01.json');
  const stripped = { ...deck, cards: deck.cards.map(({ level, level_basis, level_ref, ...x }) => x) };
  const { deck: out, pending } = labelDeck(stripped, c);
  assert.deepEqual(pending, []); assert.deepEqual(out, deck);
});

test('词表：每级都有词条，来源 CSV 的级别只出现 N5..N1', () => {
  const rows = read('data/jlpt/vocab.tsv').trim().split('\n').slice(1).map((l) => l.split('\t'));
  const seen = new Set(rows.map((r) => r[2]));
  assert.deepEqual([...seen].sort(), ['N1', 'N2', 'N3', 'N4', 'N5']);
  assert.ok(rows.length > 8000);
});

test('标签逻辑：override 优先 → 日常规则 → 语法/词表最高级 → 无依据返回 null', () => {
  const c = ctx(); const card = (id, phrase) => ({ id, phrase });
  assert.deepEqual(labelCard(card('x', '届けてくれないか'), { ...c, overrides: { x: { level: 'N1', ref: 'r' } } }), { level: 'N1', basis: 'model', ref: 'r' });
  assert.equal(labelCard(card('a', '行っちゃった'), c).level, '日常');
  assert.equal(labelCard(card('b', '疑うとすれば'), c).level, 'N2');
  assert.equal(labelCard(card('c', '申し訳ない'), c).basis, 'vocab');
  assert.equal(labelCard(card('d', 'ぬぬぬ'), c), null);
});

test('labelDeck：无依据的卡不写 level，列入 pending；已有字段与键顺序不动', () => {
  const c = ctx(); const base = { id: 'E-1', cue: 1, phrase: 'ぬぬぬ', lines: 1 };
  const { deck, pending } = labelDeck({ cards: [base, { ...base, id: 'E-2', phrase: '疑うとすれば' }] }, c);
  assert.deepEqual(pending, ['E-1']); assert.equal('level' in deck.cards[0], false);
  assert.deepEqual(Object.keys(deck.cards[1]), [...Object.keys(base), 'level', 'level_basis', 'level_ref']);
});
