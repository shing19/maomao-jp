// JLPT 级别标签：数据完整性、确定性查表、词表一致性闸门。规则与出处见 docs/jlpt-sources.md。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { LEVELS, BASES, buildVocabIndex, lookupVocab, parseGrammar, resolveEntry, labelDeck, checkLevelConsistency } from '../lib/jlpt.mjs';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const json = (p) => JSON.parse(read(p));
const ctx = () => ({ vocabIdx: buildVocabIndex(read('data/jlpt/vocab.tsv')), grammar: parseGrammar(json('data/jlpt/grammar-map.json')), overrides: {} });

test('数据完整性：每张卡有合法 level / level_basis / 非空 level_ref', () => {
  const { cards } = json('data/cards.json');
  assert.ok(cards.length > 0);
  for (const c of cards) {
    assert.ok(LEVELS.includes(c.level), `${c.id} level=${c.level}`);
    assert.ok(BASES.includes(c.level_basis), `${c.id} basis=${c.level_basis}`);
    assert.ok(c.level_ref, `${c.id} 缺 level_ref`);
  }
});

test('词表一致性闸门：第 1 集每张卡的级别都与 vocab.tsv / grammar-map 一致', () => {
  const c = ctx(), errs = json('data/cards.json').cards.flatMap((x) => checkLevelConsistency(x, c));
  assert.deepEqual(errs, []);
});

test('重跑标签流水线复现 cards.json（只新增 level 字段，原字段不动）', () => {
  const deck = json('data/cards.json'), c = ctx(); c.overrides = json('data/jlpt/overrides/S01E01.json');
  const stripped = { ...deck, cards: deck.cards.map(({ level, level_basis, level_ref, level_deviate_reason, ...x }) => x) };
  const { deck: out, pending, errors } = labelDeck(stripped, c);
  assert.deepEqual(pending, []); assert.deepEqual(errors, []); assert.deepEqual(out, deck);
});

test('第 1 集抽检出的四处误标已修：126→N4、159→N4、165→N2、362→N3', () => {
  const by = Object.fromEntries(json('data/cards.json').cards.map((c) => [c.cue, c]));
  assert.deepEqual([126, 159, 165, 362].map((k) => by[k].level), ['N4', 'N4', 'N2', 'N3']);
  assert.equal(by[362].level_basis, 'vocab'); assert.equal(by[159].level_ref, '考える');
});

test('词表：每级都有词条；纯假名词与读音精确查找（いわゆる / まだ / むしろ）', () => {
  const idx = buildVocabIndex(read('data/jlpt/vocab.tsv'));
  assert.deepEqual([...new Set(read('data/jlpt/vocab.tsv').trim().split('\n').slice(1).map((l) => l.split('\t')[2]))].sort(), ['N1', 'N2', 'N3', 'N4', 'N5']);
  assert.equal(lookupVocab(idx, 'いわゆる').level, 'N3'); assert.equal(lookupVocab(idx, 'まだ').level, 'N5');
  assert.equal(lookupVocab(idx, 'むしろ').level, 'N3', '词表里是「寧ろ」，要靠读音命中');
  assert.equal(lookupVocab(idx, '〜でも'.slice(1)) !== null, true); // 〜 前缀被规范化掉
  assert.equal(lookupVocab(idx, '頭').levels.length > 1, true); assert.equal(lookupVocab(idx, '頭', 'N1').level, 'N1');
  assert.equal(lookupVocab(idx, '存在しない語'), null);
});

test('grammar-map：规则 id 唯一；已知偏差已修（にすぎない N2、かねない N2、きり 不再吞复合词）', () => {
  const g = parseGrammar(json('data/jlpt/grammar-map.json'));
  assert.equal(g.byId.get('ni-suginai').level, 'N2'); assert.equal(g.byId.get('kakeru-kanenai').level, 'N2');
  for (const w of ['持ちきり', 'かかりきり', 'つきっきり']) assert.equal(g.byId.get('kiri-gen').re.test(w), false, w);
});

test('resolveEntry：vocab 查表、grammar 查规则、model 表外；多点取最高；日常/其他优先', () => {
  const c = ctx();
  assert.deepEqual(resolveEntry({ kind: 'vocab', key: '余る' }, c), { level: 'N2', basis: 'vocab', ref: '余る' });
  assert.equal(resolveEntry({ kind: 'grammar', id: 'ni-suginai' }, c).level, 'N2');
  assert.equal(resolveEntry({ points: [{ kind: 'vocab', key: '出世' }, { kind: 'grammar', id: 'te-shimau' }] }, c).level, 'N1');
  assert.equal(resolveEntry({ points: [{ kind: 'vocab', key: '余る' }, { kind: 'model', level: '日常', ref: '縮約' }] }, c).level, '日常');
});

test('resolveEntry 闸门：词表里没有的 vocab 点、未知语法 id、与词表冲突的 model 点都被拒，deviate_reason 可放行', () => {
  const c = ctx();
  assert.throws(() => resolveEntry({ kind: 'vocab', key: '存在しない語' }, c, 'x'), /词表里没有/);
  assert.throws(() => resolveEntry({ kind: 'grammar', id: 'nope' }, c, 'x'), /没有规则/);
  assert.throws(() => resolveEntry({ kind: 'model', level: 'N3', ref: '余る' }, c, 'x'), /deviate_reason/);
  assert.equal(resolveEntry({ points: [{ kind: 'model', level: 'N3', ref: '余る' }], deviate_reason: '这里是别的义项' }, c).level, 'N3');
  assert.throws(() => resolveEntry({ kind: 'model', level: 'N9', ref: 'x' }, c, 'x'), /level 非法/);
});

test('checkLevelConsistency 反例：vocab 级别被改、model 标成与词表不同的级别（无 deviate_reason）都报错', () => {
  const c = ctx(), base = { id: 'E-1', level: 'N2', level_basis: 'vocab', level_ref: '余る' };
  assert.deepEqual(checkLevelConsistency(base, c), []);
  assert.equal(checkLevelConsistency({ ...base, level: 'N3' }, c).length, 1);
  assert.equal(checkLevelConsistency({ ...base, level_basis: 'model', level: 'N3' }, c).length, 1);
  assert.deepEqual(checkLevelConsistency({ ...base, level_basis: 'model', level: 'N3', level_deviate_reason: 'x' }, c), []);
  assert.equal(checkLevelConsistency({ ...base, level_basis: 'grammar', level_ref: '〜にすぎない', level: 'N1' }, c).length, 1);
});

test('labelDeck：没写教点的卡不写 level，列入 pending；出错的教点进 errors；键顺序不动', () => {
  const c = ctx(); const base = { id: 'E-1', cue: 1, phrase: 'x', lines: 1 };
  c.overrides = { 'E-2': { kind: 'grammar', id: 'ni-suginai' }, 'E-3': { kind: 'vocab', key: '存在しない語' } };
  const { deck, pending, errors } = labelDeck({ cards: [base, { ...base, id: 'E-2' }, { ...base, id: 'E-3' }] }, c);
  assert.deepEqual(pending, ['E-1']); assert.equal(errors.length, 1); assert.equal('level' in deck.cards[0], false);
  assert.deepEqual(Object.keys(deck.cards[1]), [...Object.keys(base), 'level', 'level_basis', 'level_ref']);
});

test('lookupVocab：1–2 个假名不走读音回退（が/や/まい/め/いく 不再撞上蛾/矢/枚/目/幾）', () => {
  const idx = buildVocabIndex('表記\t読み\t級\n枚\tまい\tN5\n目\tめ\tN5\n幾\tいく\tN2\n矢\tや\tN1\n寧ろ\tむしろ\tN3\n');
  for (const k of ['まい', 'め', 'いく', 'や', 'が']) assert.equal(lookupVocab(idx, k), null, k);
  assert.equal(lookupVocab(idx, 'むしろ').level, 'N3', '3 个假名以上仍可读音回退');
  assert.equal(lookupVocab(idx, '枚').level, 'N5');
  const ctx = { vocabIdx: idx, grammar: parseGrammar({ rules: [] }) };
  assert.throws(() => resolveEntry({ kind: 'vocab', key: 'まい' }, ctx), /词表里没有/);
});
