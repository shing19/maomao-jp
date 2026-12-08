// 数据契约测试：生产方（build-subs / build-cards / measure-zh）→ 校验方（checkData）→ 消费方（public/app.js）。
// 1) 消费方读取的每个字段，被删掉或换成错误类型时，checkData 必须拒绝（否则线上才会坏）。
// 2) 消费方依赖的不变量（排序、cue 范围、时间窗）被破坏时，checkData 必须拒绝。
// 3) 每条校验规则至少有一个反例（2026-12-08 变异测试：此前 checkData 只在合法数据上跑过，变异存活率 67%）。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { checkData } from './check-data.mjs';

const json = (p) => JSON.parse(fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8'));
const base = { subs: json('data/subs.json'), deck: json('data/cards.json'), zh: json('data/zh-top.json') };
const clone = () => structuredClone(base);
const run = (d) => checkData(d.subs, d.deck, d.zh).errors;

// public/app.js 实际读取的字段（build / sync / placeOverlay / publish）
const CONSUMED = {
  sub: { id: 's0', start: 1, end: 2, lines: [], plain: '' },
  card: { id: '', cue: 1, start_ms: 1, end_ms: 1, cue_start_ms: 1, cue_end_ms: 1, origin: '', phrase: '', explanation: '', source_line: '', level: '' },
  zh: { top: 0.5 },
};
const wrongType = (v) => (typeof v === 'number' ? String(v) : typeof v === 'string' ? 42 : 'x');

test('合法数据通过', () => assert.deepEqual(run(base), []));

for (const [kind, fields] of Object.entries(CONSUMED)) {
  for (const [field, sample] of Object.entries(fields)) {
    const target = (d) => (kind === 'sub' ? d.subs[3] : kind === 'card' ? d.deck.cards[3] : d.zh[Object.keys(d.zh).find((k) => d.zh[k])]);
    test(`消费字段 ${kind}.${field}：缺失或类型错误都被拒绝`, () => {
      let d = clone(); delete target(d)[field]; assert.notDeepEqual(run(d), [], '缺失未被拒绝');
      d = clone(); target(d)[field] = wrongType(sample); assert.notDeepEqual(run(d), [], '类型错误未被拒绝');
    });
  }
}

// 每条规则一个反例：[说明, 篡改函数, 错误信息片段]
const CASES = [
  ['subs 不是数组', (d) => { d.subs = {}; }, '非空数组'],
  ['subs 为空', (d) => { d.subs = []; d.deck.cards = []; d.zh = {}; }, '非空数组'],
  ['sub id 不连续', (d) => { d.subs[5].id = 's6'; }, 'id 应为 s5'],
  ['sub kind 错', (d) => { d.subs[5].kind = 'card'; }, 'kind 应为 sub'],
  ['sub end == start', (d) => { d.subs[5].end = d.subs[5].start; }, '时间无效'],
  ['sub 起点为负', (d) => { d.subs[0].start = -1; }, '时间无效'],
  ['sub 未按时间排序（app.js 二分查找依赖）', (d) => { d.subs[6].start = d.subs[5].start - 1; d.subs[6].end = d.subs[6].start + 0.5; }, '未按时间排序'],
  ['sub lines 为空', (d) => { d.subs[5].lines = []; }, 'lines 必须是非空数组'],
  ['片段既有 t 又有 b', (d) => { d.subs[5].lines[0][0] = { t: 'x', b: 'y', r: 'z' }; }, '片段格式无效'],
  ['片段有 t 又带 r', (d) => { d.subs[5].lines[0][0] = { t: d.subs[5].lines[0][0].t ?? 'x', r: 'z' }; }, '片段格式无效'],
  ['ruby 读音为空', (d) => { const s = d.subs.find((x) => x.lines.flat().some((g) => g.b)); s.lines.flat().find((g) => g.b).r = ''; }, '片段格式无效'],
  ['plain 与 lines 不一致', (d) => { d.subs[5].plain += 'x'; }, 'plain 与 lines'],
  ['cards.json 缺 episode', (d) => { delete d.deck.episode; }, '缺少字段 episode'],
  ['cards.json 缺 version', (d) => { delete d.deck.version; }, '缺少字段 version'],
  ['cards 不是数组', (d) => { d.deck.cards = {}; }, 'cards 必须是数组'],
  ['卡片 lines 非整数', (d) => { d.deck.cards[3].lines = 1.5; }, 'lines 必须是整数'],
  ['卡片缺 level_basis', (d) => { delete d.deck.cards[3].level_basis; }, 'level_basis'],
  ['卡片 level 不在合法集合', (d) => { d.deck.cards[3].level = 'N6'; }, 'level 必须是'],
  ['model 标签没写依据', (d) => { const c = d.deck.cards[3]; c.level_basis = 'model'; c.level_ref = ''; }, 'level_ref'],
  ['卡片 id 重复', (d) => { d.deck.cards[4] = { ...d.deck.cards[3] }; }, 'id 重复'],
  ['卡片 id 不符合 episode-cue', (d) => { d.deck.cards[3].id += '-b'; }, 'id 应为'],
  ['卡片 start_ms 晚于 cue_start_ms', (d) => { const c = d.deck.cards[3]; c.start_ms = c.cue_start_ms + 1; }, '时间区间无效'],
  ['卡片 cue_start_ms == cue_end_ms', (d) => { const c = d.deck.cards[3]; c.cue_end_ms = c.cue_start_ms; }, '时间区间无效'],
  ['卡片 cue_end_ms 晚于 end_ms', (d) => { const c = d.deck.cards[3]; c.end_ms = c.cue_end_ms - 1; }, '时间区间无效'],
  ['卡片 lines 与解释行数不符', (d) => { d.deck.cards[3].lines += 1; }, '行数不一致'],
  ['卡片 cue 超出字幕范围', (d) => { const c = d.deck.cards[3]; c.cue = d.subs.length + 1; c.id = `${d.deck.episode}-${c.cue}`; }, '超出字幕范围'],
  ['卡片 cue 为 0', (d) => { const c = d.deck.cards[3]; c.cue = 0; c.id = `${d.deck.episode}-0`; }, '超出字幕范围'],
  ['卡片原句与字幕不符', (d) => { d.deck.cards[3].source_line += 'x'; }, 'source_line'],
  ['卡片起点与字幕差 60ms', (d) => { const c = d.deck.cards[3]; c.cue_start_ms += 60; c.start_ms = Math.min(c.start_ms, c.cue_start_ms); }, '相差超过 50ms'],
  ['zh-top 为 null（不得抛异常）', (d) => { d.zh = null; }, '必须是对象'],
  ['zh-top 是数组', (d) => { d.zh = []; }, '必须是对象'],
  ['zh-top 键为 0', (d) => { d.zh['0'] = null; }, '不是有效 cue'],
  ['zh-top 键超出', (d) => { d.zh[String(d.subs.length + 1)] = null; }, '不是有效 cue'],
  ['zh-top 键有前导零（app.js 用 ZH[cue] 读不到）', (d) => { d.zh['01'] = d.zh['1']; delete d.zh['1']; }, '不是有效 cue'],
  ['zh-top 键非整数', (d) => { d.zh['1.5'] = null; }, '不是有效 cue'],
  ['zh-top top >= bottom', (d) => { const k = Object.keys(d.zh).find((x) => d.zh[x]); d.zh[k].top = d.zh[k].bottom; }, 'top/bottom 无效'],
  ['zh-top bottom > 1', (d) => { const k = Object.keys(d.zh).find((x) => d.zh[x]); d.zh[k].bottom = 1.01; }, 'top/bottom 无效'],
  ['zh-top top < 0', (d) => { const k = Object.keys(d.zh).find((x) => d.zh[x]); d.zh[k].top = -0.01; }, 'top/bottom 无效'],
  ['zh-top lines 为 0', (d) => { const k = Object.keys(d.zh).find((x) => d.zh[x]); d.zh[k].lines = 0; }, 'lines 必须是正整数'],
];
for (const [name, mutate, msg] of CASES) {
  test(`规则反例：${name}`, () => {
    const d = clone(); mutate(d);
    const errs = run(d);
    assert.ok(errs.some((e) => e.includes(msg)), `期望含「${msg}」，实际 ${JSON.stringify(errs.slice(0, 3))}`);
  });
}

test('两句字幕同一时刻开始被接受（排序是非降序）', () => {
  const d = clone(); const used = new Set(d.deck.cards.map((c) => c.cue));
  const i = d.subs.findIndex((s, n) => n > 0 && !used.has(n + 1) && s.end > d.subs[n - 1].start);
  d.subs[i].start = d.subs[i - 1].start;
  assert.deepEqual(run(d), []);
});

test('卡片起点与字幕：每张卡恰好差 ±50ms 都接受，±51ms 都拒绝（整数毫秒，无浮点误判）', () => {
  for (const [delta, ok] of [[50, true], [-50, true], [51, false], [-51, false]]) {
    const d = clone();
    for (const c of d.deck.cards) {
      const t = Math.round(d.subs[c.cue - 1].start * 1000) + delta;
      c.start_ms = Math.min(c.start_ms, t); c.cue_start_ms = t; c.cue_end_ms = Math.max(c.cue_end_ms, t + 1); c.end_ms = Math.max(c.end_ms, c.cue_end_ms);
    }
    const errs = run(d).filter((e) => e.includes('50ms'));
    assert.equal(errs.length === 0, ok, `delta=${delta}: ${errs.slice(0, 2)}`);
  }
});

test('卡片时间窗边界：start_ms == cue_start_ms、cue_end_ms == end_ms 被接受', () => {
  const d = clone(); const c = d.deck.cards[3]; c.start_ms = c.cue_start_ms; c.end_ms = c.cue_end_ms;
  assert.deepEqual(run(d), []);
});

test('sub 起点为 0 被接受；起点为 NaN / Infinity 被拒绝', () => {
  let d = clone(); d.subs[0].start = 0; assert.deepEqual(run(d), []);
  d = clone(); d.subs[0].start = NaN; assert.notDeepEqual(run(d), []);
  d = clone(); d.subs[0].end = Infinity; assert.notDeepEqual(run(d), []);
});

test('错误信息最多收集 50 条，不会无限增长', () => {
  const d = clone(); d.subs.forEach((s) => { s.kind = 'x'; });
  assert.equal(run(d).length, 50);
});

test('边界值仍被接受：起点差 40ms、top=0、bottom=1、null 中文位置', () => {
  const d = clone(); const c = d.deck.cards[3];
  c.cue_start_ms = Math.round(d.subs[c.cue - 1].start * 1000) + 40; c.start_ms = Math.min(c.start_ms, c.cue_start_ms);
  const [k, k2] = Object.keys(d.zh).filter((x) => d.zh[x]); d.zh[k].top = 0; d.zh[k].bottom = 1; d.zh[k2] = null;
  assert.deepEqual(run(d), []);
});
