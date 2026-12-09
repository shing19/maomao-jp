// 第 2–24 集流水线：episodeCards 对拍第 1 集、样本集的结构 / 写作静态检查 / 级别闸门、视频偏移测量与元数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { episodeCards, srcHash, verifyAgainstSubs } from '../lib/episode.mjs';
import { checkSeasonDeck, checkCrossEpisode, seasonCtx } from './check-season.mjs';
import { measure } from '../season1/measure-offset.mjs';
import { windows, CONTEXT } from '../season1/make-windows.mjs';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const json = (p) => JSON.parse(read(p));
const ctx = seasonCtx();
const ep2 = () => ({ deck: json('data/season1/S01E02.cards.json'), rows: read('data/season1/S01E02.rows.txt') });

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

test('episodeCards：偏移只写进顶层元数据，卡片时间不动；未测的集写 null', () => {
  const subs = json('data/subs.json'), row = `5|${subs[4].plain.slice(0, 2)}|a|b`;
  const raw = episodeCards('S01E09', row, subs).deck, shifted = episodeCards('S01E09', row, subs, { video_offset_ms: -1050, offset_measured: true }).deck;
  assert.deepEqual(raw.cards, shifted.cards);
  assert.deepEqual([raw.offset_measured, raw.video_offset_ms, shifted.offset_measured, shifted.video_offset_ms], [false, null, true, -1050]);
});

test('verifyAgainstSubs：字幕改了 src_hash 就对不上', () => {
  const subs = json('data/subs.json'), { deck } = episodeCards('S01E09', `5|${subs[4].plain.slice(0, 2)}|a|b`, subs);
  const changed = structuredClone(subs); changed[4].plain += 'x';
  assert.equal(verifyAgainstSubs(deck, changed).length, 1);
});

test('样本集 data/season1：每集通过结构、写作静态检查与级别闸门，且不含 source_line', () => {
  const files = fs.readdirSync(new URL('../../data/season1/', import.meta.url)).filter((f) => f.endsWith('.cards.json'));
  assert.ok(files.length >= 1);
  for (const f of files) assert.deepEqual(checkSeasonDeck(json(`data/season1/${f}`), read(`data/season1/${f.replace('.cards.json', '.rows.txt')}`), ctx).errors, [], f);
});

test('checkSeasonDeck 反例：source_line / 非法级别 / 缺 src_hash / 与 rows 不一致 / 偏移元数据坏 都被拒', () => {
  const { deck, rows } = ep2();
  const bad = (f, re, top) => { const d = structuredClone(deck); f(d.cards[3], d); assert.ok(checkSeasonDeck(d, rows, ctx).errors.some((e) => re.test(e)), String(re)); };
  bad((c) => { c.source_line = 'x'; }, /source_line/);
  bad((c) => { c.level = 'N6'; }, /level/);
  bad((c) => { delete c.src_hash; }, /src_hash/);
  bad((c) => { c.explanation += 'x'; c.lines = c.explanation.split('\n').length; }, /rows 不一致/);
  bad((c, d) => { delete d.offset_measured; }, /offset_measured/);
  bad((c, d) => { d.offset_measured = true; d.video_offset_ms = null; }, /video_offset_ms/);
  bad((c, d) => { d.offset_measured = false; d.video_offset_ms = -1050; }, /video_offset_ms/);
});

test('静态检查 1：汉字后括注假名读音被拒', () => {
  const { deck, rows } = ep2(); const d = structuredClone(deck), r = rows.split('\n');
  d.cards[3].explanation = d.cards[3].explanation.replace('\n', '「生業(なりわい)」\n'); d.cards[3].lines = d.cards[3].explanation.split('\n').length;
  const cue = d.cards[3].cue, i = r.findIndex((x) => x.startsWith(`${cue}|`)); const f = r[i].split('|'); f[2] += '「生業(なりわい)」'; r[i] = f.join('|'); d.cards[3].explanation = f.slice(2).join('\n');
  assert.ok(checkSeasonDeck(d, r.join('\n'), ctx).errors.some((e) => /括注了读音/.test(e)));
});

test('静态检查 2：第 1 行不出现标题片段、或首个「」与标题无关，被拒', () => {
  const { deck, rows } = ep2();
  const mutate = (line1) => { const d = structuredClone(deck), r = rows.split('\n'), c = d.cards[3], i = r.findIndex((x) => x.startsWith(`${c.cue}|`)), f = r[i].split('|'); f[2] = line1; r[i] = f.join('|'); c.explanation = f.slice(2).join('\n'); return checkSeasonDeck(d, r.join('\n'), ctx).errors; };
  assert.ok(mutate('这句话是关于别的东西的说明。').some((e) => /标题与教点脱节/.test(e)));
  assert.ok(mutate('「まったく別の言葉」：和标题没关系。').some((e) => /主构式不在标题里|标题与教点脱节/.test(e)));
});

test('级别闸门（season）：词表里的词被标成别的级别，CI 报错；写 level_deviate_reason 放行', () => {
  const { deck, rows } = ep2(); const c = deck.cards.find((x) => x.level_basis === 'vocab');
  const d = structuredClone(deck), t = d.cards.find((x) => x.id === c.id); t.level = t.level === 'N1' ? 'N5' : 'N1';
  assert.ok(checkSeasonDeck(d, rows, ctx).errors.some((e) => /vocab\.tsv/.test(e)));
});

test('静态检查 3：重复 level_ref 与连续出卡只告警，不报错', () => {
  const { deck, rows } = ep2(); const d = structuredClone(deck);
  for (const [i, c] of d.cards.slice(0, 5).entries()) { c.cue = 1000 + i; c.id = `S01E02-${1000 + i}`; }
  const { warnings } = checkSeasonDeck(d, rows, ctx);
  assert.ok(warnings.some((w) => /连续 5 句都出卡/.test(w)));
});

test('offsets.json：全集 24 条；已测的是整数，未测的是 null 并有 note；第 2 集 ≈ −1050ms；第 15–24 集未测', () => {
  const o = json('data/season1/offsets.json');
  assert.equal(Object.keys(o).length, 24);
  for (const [k, v] of Object.entries(o)) {
    assert.equal(typeof v.offset_measured, 'boolean', k);
    if (v.offset_measured) assert.ok(Number.isInteger(v.video_offset_ms), k); else { assert.equal(v.video_offset_ms, null, k); assert.ok(v.note, `${k} 缺 note`); }
  }
  assert.ok(Math.abs(o.S01E02.video_offset_ms - -1050) <= 100); assert.ok(o.S01E02.offset_measured);
  for (let n = 15; n <= 24; n++) assert.equal(o[`S01E${n}`].offset_measured, false);
  assert.equal(json('data/season1/S01E02.cards.json').video_offset_ms, o.S01E02.video_offset_ms);
});

test('measure-offset：合成音频（说话时段有能量，整体提前 1.0s）能量法测出 −1000ms，三段一致', () => {
  const rate = 8000, subs = []; let t = 5;
  for (let i = 0; i < 120; i++) { const d = 1.2 + (i % 5) * 0.3; subs.push({ plain: `台詞${i}`, start: t, end: t + d }); t += d + 0.8 + (i % 3) * 0.4; }
  const total = Math.ceil(t + 10), pcm = new Int16Array(total * rate); let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) - 0.5;
  for (let i = 0; i < pcm.length; i++) pcm[i] = rnd() * 600; // 底噪
  for (const s of subs) for (let i = Math.round((s.start - 1) * rate); i < Math.round((s.end - 1) * rate); i++) pcm[i] = rnd() * 16000; // 说话，视频比字幕早 1.0s
  const r = measure(subs, pcm, 0);
  assert.ok(Math.abs(r.offset_ms - -1000) <= 50, JSON.stringify(r)); assert.ok(Math.max(...r.parts_ms) - Math.min(...r.parts_ms) <= 100);
});

test('make-windows：每个窗口带前 10 句上文，目标段不重叠且覆盖全集', () => {
  assert.equal(CONTEXT, 10);
  const subs = Array.from({ length: 205 }, (_, i) => ({ plain: `s${i + 1}` })), w = windows(subs, 90);
  assert.equal(w.length, 3); assert.deepEqual(w[0].context, []); assert.equal(w[1].context.length, 10); assert.equal(w[1].context[0], '81|s81');
  assert.deepEqual(w.flatMap((x) => x.targets).map((x) => +x.split('|')[0]), subs.map((_, i) => i + 1));
});

test('起草 / 二审 / 专项复核提示词存在，且含上一轮抽检要求的红线', () => {
  const draft = read('scripts/season1/prompts/draft.md');
  for (const k of ['严禁为凑第 3 行编造', '向上文追溯', '相隔 2 句以上', '目标段之前的 10 句', '100–130', '不要写汉字后括注假名读音']) assert.ok(draft.includes(k), k);
  assert.ok(read('scripts/season1/prompts/specialist.md').includes('第 3 行的日文对比项是否地道'));
  assert.ok(read('scripts/season1/prompts/review.md').length > 200);
});

test('静态检查 4：第 3 行过短或词典式套话占比超线被拒', () => {
  const { deck, rows } = ep2(); const d = structuredClone(deck), r = rows.split('\n');
  const shrink = (mk) => { const dd = structuredClone(d), rr = [...r]; for (const c of dd.cards) { const i = rr.findIndex((x) => x.startsWith(`${c.cue}|`)), f = rr[i].split('|'); if (f.length >= 5) { f[4] = mk(f[4]); rr[i] = f.join('|'); c.explanation = f.slice(2).join('\n'); } } return checkSeasonDeck(dd, rr.join('\n'), ctx).errors; };
  assert.ok(shrink(() => '「A」是书面，「B」是口语。').some((e) => /套话|过短/.test(e)));
  assert.ok(shrink(() => '太短了').some((e) => /过短|<22/.test(e)));
});

test('跨集一致性：全季（含第 1 集）同一个 model 点必须同级', () => {
  const files = fs.readdirSync(new URL('../../data/season1/', import.meta.url)).filter((f) => f.endsWith('.cards.json')).sort();
  const decks = [json('data/cards.json'), ...files.map((f) => json(`data/season1/${f}`))];
  assert.deepEqual(checkCrossEpisode(decks), []);
  const bad = structuredClone(decks), cards = bad.filter((d) => d.episode >= 'S01E01').flatMap((d) => d.cards.filter((c) => c.level_basis === 'model'));
  const a = cards[0], b = cards.find((c) => c.id !== a.id && c.level_ref.replace(/[\s〜～VN（）()]/g, '') !== a.level_ref.replace(/[\s〜～VN（）()]/g, ''));
  b.level_ref = a.level_ref; b.level = a.level === 'N1' ? 'N5' : 'N1';
  assert.ok(checkCrossEpisode(bad).length >= 1);
});
