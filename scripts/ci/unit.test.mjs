// CI 单元测试（node --test）：Range 解析、知识卡生成与 id 规则、站点文件白名单。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { parseRange, UNSATISFIABLE } from '../../deploy/range.mjs';
import { mergeCards } from '../build-cards.mjs';
import { compileSubs } from '../build-subs.mjs';
import { cardId } from '../lib/cards.mjs';

const root = new URL('../../', import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8');
const json = (p) => JSON.parse(read(p));

test('parseRange：合法单段', () => {
  assert.deepEqual(parseRange('bytes=0-99', 4096), { start: 0, end: 99 });
  assert.deepEqual(parseRange('bytes=100-', 4096), { start: 100, end: 4095 });
  assert.deepEqual(parseRange('bytes=-10', 4096), { start: 4086, end: 4095 });
  assert.deepEqual(parseRange('bytes=4000-999999', 4096), { start: 4000, end: 4095 }, '结尾越界截到文件末');
  assert.deepEqual(parseRange('bytes=-999999', 4096), { start: 0, end: 4095 }, '后缀超长取整个文件');
});

test('parseRange：语法无效 / 非 bytes / 多段 → null（忽略 Range），越界 → UNSATISFIABLE，均不抛异常', () => {
  for (const h of ['bytes=abc', 'bytes=-', 'bytes=', 'items=0-1', 'bytes=0-1,5-9', ' bytes=0-1', 'bytes=0-1x', 'bytes=9-1', ''])
    assert.equal(parseRange(h, 4096), null, h);
  for (const h of ['bytes=4096-', 'bytes=-0', 'bytes=99999999999999999999-'])
    assert.equal(parseRange(h, 4096), UNSATISFIABLE, h);
  assert.deepEqual(parseRange('Bytes=0-1', 4096), { start: 0, end: 1 }, '单位大小写不敏感');
  assert.equal(parseRange('bytes=0-', 0), UNSATISFIABLE, '空文件 int-range 不可满足');
  assert.equal(parseRange('bytes=-0', 0), UNSATISFIABLE, '空文件 -0 不可满足');
  assert.equal(parseRange('bytes=-5', 0), null, '空文件非零后缀按 RFC 忽略回 200');
});

test('cardId：现有 cards.json 每张卡都符合 episode-cue，且同一 cue 只有一张', () => {
  const deck = json('data/cards.json');
  const cues = new Set();
  for (const c of deck.cards) { assert.equal(c.id, cardId(deck.episode, c.cue)); assert.ok(!cues.has(c.cue), `cue ${c.cue} 重复`); cues.add(c.cue); }
});

// build-cards 的 ffprobe 输入用冻结件（scripts/ci/fixtures/ep01-card-packets.json），不从期望输出反推
function fakePackets(subs) {
  const { packets } = json('scripts/ci/fixtures/ep01-card-packets.json');
  return subs.map((s, i) => {
    const p = packets[i + 1];
    return p ? { pts_time: String(p[0] / 1000), duration_time: String(p[1] / 1000) } : { pts_time: String(s.start), duration_time: String(s.end - s.start) };
  });
}

test('黄金样本：compileSubs(data/ep01.ja.ass) 逐字段等于 data/subs.json', () => {
  assert.deepEqual(compileSubs(read('data/ep01.ja.ass')), json('data/subs.json'));
});

// mergeCards 只产出原始字段；level/level_basis/level_ref 由 label-cards.mjs 追加，对拍时先剥掉。
const stripLevel = (deck) => ({ ...deck, cards: deck.cards.map(({ level, level_basis, level_ref, ...c }) => c) });

test('黄金样本：只改 cards.json 一张卡 1ms 时间，冻结输入重编就对不上', () => {
  const subs = json('data/subs.json'), deck = stripLevel(json('data/cards.json'));
  const card = deck.cards.find((c) => c.origin === 'v2'); card.cue_end_ms += 1;
  assert.notDeepEqual(mergeCards(json('data/backup/cards.v1-26.json'), read('data/new-cards.txt'), subs, fakePackets(subs)).deck, deck);
});

test('mergeCards：v1 备份 + new-cards.txt 复现 data/cards.json', () => {
  const subs = json('data/subs.json'), deck = stripLevel(json('data/cards.json'));
  const out = mergeCards(json('data/backup/cards.v1-26.json'), read('data/new-cards.txt'), subs, fakePackets(subs));
  assert.deepEqual(out.deck, deck);
});

test('mergeCards：同一 cue 第二张卡直接报错，不再生成 -b 后缀', () => {
  const subs = json('data/subs.json'), deck = json('data/cards.json');
  const v1 = json('data/backup/cards.v1-26.json');
  const row = `${v1.cards[0].cue}|${subs[v1.cards[0].cue - 1].plain}|行1|行2`;
  assert.throws(() => mergeCards(v1, row, subs, fakePackets(subs)), /已有知识卡/);
});

test('mergeCards：cue 非规范写法、越界、v1 内重复、新增行之间重复都报错', () => {
  const subs = json('data/subs.json'), pk = fakePackets(subs);
  const v1 = json('data/backup/cards.v1-26.json'), empty = { ...v1, cards: [] };
  for (const cue of ['01', ' 1', '1.0', '0', String(subs.length + 1), '']) assert.throws(() => mergeCards(empty, `${cue}|x|行1`, subs, pk), /不是/, JSON.stringify(cue));
  assert.throws(() => mergeCards({ ...v1, cards: [v1.cards[0], v1.cards[0]] }, '', subs, pk), /已有知识卡/);
  assert.throws(() => mergeCards({ ...v1, cards: [{ ...v1.cards[0], id: v1.cards[0].id + '-b' }] }, '', subs, pk), /id 应为/);
  assert.throws(() => mergeCards(empty, '1|x|a\n1|y|b', subs, pk), /已有知识卡/);
  const one = mergeCards(empty, '1|x|行1', subs, pk).deck.cards[0];
  assert.equal(one.id, cardId('S01E01', 1)); assert.equal(one.cue, 1);
});

test('站点白名单：deploy/site-files.json 每项存在，public/ 下没有清单外的跟踪文件', () => {
  const files = json('deploy/site-files.json');
  assert.equal(new Set(files).size, files.length, '清单有重复项');
  const src = (f) => new URL((f.startsWith('data/') ? '' : 'public/') + f, root);
  for (const f of files) assert.ok(fs.existsSync(src(f)), `清单文件不存在：${f}`);
  // 只看 git 跟踪的文件，本机的 .DS_Store 之类不算
  const pub = execFileSync('git', ['ls-files', '-z', 'public'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean).map((f) => f.slice('public/'.length));
  for (const f of pub) assert.ok(files.includes(f), `public/${f} 不在 deploy/site-files.json：本机和线上都会 404，要么加进清单，要么删掉`);
});

test('站点白名单：index.html 引用的本站资源都在清单里', () => {
  const files = new Set(json('deploy/site-files.json'));
  const refs = [...read('public/index.html').matchAll(/\b(?:src|href)="([^"#:]+)"/g)].map((m) => m[1].replace(/^\//, '')).filter((r) => !r.startsWith('video/'));
  assert.ok(refs.length >= 4);
  for (const r of refs) assert.ok(files.has(r), `index.html 引用了清单外的 ${r}`);
  for (const m of read('public/app.js').matchAll(/fetch\('\/([^']+)'\)/g)) assert.ok(files.has(m[1]), `app.js 拉取了清单外的 ${m[1]}`);
});
