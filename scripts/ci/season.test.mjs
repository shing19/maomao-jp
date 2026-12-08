// 第 2–24 集流水线：episodeCards 的逻辑用第 1 集真实数据对拍；样本集的结构与隐私检查。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { episodeCards, srcHash, verifyAgainstSubs } from '../lib/episode.mjs';
import { checkSeasonDeck } from './check-season.mjs';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const json = (p) => JSON.parse(read(p));

test('episodeCards 用第 1 集 new-cards.txt + subs.json 复现 v2 卡：文字相同，时间与 MKV 字幕包 pts 相差 ≤50ms', () => {
  const subs = json('data/subs.json'), deck = json('data/cards.json');
  const { deck: out, miss } = episodeCards('S01E01', read('data/new-cards.txt'), subs);
  const v2 = deck.cards.filter((c) => c.origin === 'v2');
  assert.equal(out.cards.length, v2.length); assert.deepEqual(miss, []);
  for (const [i, c] of out.cards.entries()) {
    const e = v2[i];
    assert.equal(c.id, e.id); assert.equal(c.phrase, e.phrase); assert.equal(c.explanation, e.explanation); assert.equal(c.lines, e.lines);
    assert.ok(Math.abs(c.cue_start_ms - e.cue_start_ms) <= 50, `${c.id} cue_start`); assert.ok(Math.abs(c.cue_end_ms - e.cue_end_ms) <= 50, `${c.id} cue_end`);
    assert.ok(Math.abs(c.end_ms - e.end_ms) <= 50, `${c.id} end`);
    assert.equal(c.src_hash, srcHash(subs[c.cue - 1].plain)); assert.equal('source_line' in c, false);
  }
  assert.deepEqual(verifyAgainstSubs(out, subs), []);
});

test('episodeCards 拒绝：同 cue 两张、cue 越界、解释行数不对；短语不在原句里会报 miss', () => {
  const subs = json('data/subs.json'), p = subs[4].plain.slice(0, 2);
  assert.throws(() => episodeCards('S01E09', `5|${p}|a|b\n5|${p}|a|b`, subs), /已有知识卡/);
  assert.throws(() => episodeCards('S01E09', `${subs.length + 1}|x|a|b`, subs), /不是 1\.\./);
  assert.throws(() => episodeCards('S01E09', `5|${p}|只有一行`, subs), /2–3 行/);
  assert.deepEqual(episodeCards('S01E09', '5|ぬぬぬぬぬ|a|b', subs).miss, [5]);
});

test('verifyAgainstSubs：字幕改了 src_hash 就对不上', () => {
  const subs = json('data/subs.json'), { deck } = episodeCards('S01E09', `5|${subs[4].plain.slice(0, 2)}|a|b`, subs);
  const changed = structuredClone(subs); changed[4].plain += 'x';
  assert.equal(verifyAgainstSubs(deck, changed).length, 1);
});

test('样本集 data/season1：每集 cards.json 通过结构检查，且不含任何 source_line', () => {
  const files = fs.readdirSync(new URL('../../data/season1/', import.meta.url)).filter((f) => f.endsWith('.cards.json'));
  assert.ok(files.length >= 1);
  for (const f of files) assert.deepEqual(checkSeasonDeck(json(`data/season1/${f}`), read(`data/season1/${f.replace('.cards.json', '.rows.txt')}`)), [], f);
});

test('checkSeasonDeck 反例：带 source_line / 非法级别 / 缺 src_hash / 与 rows 不一致都被拒', () => {
  const deck = json('data/season1/S01E02.cards.json'), rows = read('data/season1/S01E02.rows.txt');
  const bad = (f, re) => { const d = structuredClone(deck); f(d.cards[3]); assert.ok(checkSeasonDeck(d, rows).some((e) => re.test(e)), String(re)); };
  bad((c) => { c.source_line = 'x'; }, /source_line/);
  bad((c) => { c.level = 'N6'; }, /level/);
  bad((c) => { delete c.src_hash; }, /src_hash/);
  bad((c) => { c.explanation += 'x'; c.lines = c.explanation.split('\n').length; }, /rows 不一致/);
});
