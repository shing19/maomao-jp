// 运行时护栏（deploy/runtime.mjs）：空 id、"undefined" 进路径/配置、NaN 时间写入数据都要快速失败。
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { nonEmpty, portFrom, finiteTime, reqFields, rangeKind, InvariantError } from '../../deploy/runtime.mjs';
import { UNSATISFIABLE } from '../../deploy/range.mjs';
import fs from 'node:fs';
import { compileSubs, gateSubs } from '../build-subs.mjs';
import { mergeCards } from '../build-cards.mjs';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const fails = (fn) => assert.throws(fn, InvariantError);

test('nonEmpty：拒绝空串与拼进来的 "undefined"/"null"/"NaN"，放行正常值', () => {
  for (const v of ['', '  ', 'undefined', 'null', 'NaN', '/tmp/undefined.mp4', 'video/undefined/01.mp4', 'S01E01-undefined', 'x=null', 'video/episode.undefined.mp4', undefined, null, 3])
    fails(() => nonEmpty(v, 'v'));
  for (const v of ['/tmp/ep01.mp4', 'S01E01-12', 'nullable.mp4', 'data/undefinedness.json', 'video/ep.final.mp4', '名前']) assert.equal(nonEmpty(v, 'v'), v);
});

test('portFrom：未设置走默认，设置了必须是 1..65535 的十进制整数', () => {
  assert.equal(portFrom(undefined, 4517), 4517);
  assert.equal(portFrom('', 4517), 4517);
  assert.equal(portFrom('20001', 4517), 20001);
  for (const v of ['undefined', '0', '65536', '-1', '1e3', ' 80', '80 ', '0x50', '4517.0']) fails(() => portFrom(v, 4517));
});

test('finiteTime：NaN / Infinity / 负数 / 非数字拒绝；integer 时拒绝小数', () => {
  for (const v of [NaN, Infinity, -1, null, undefined, '1']) fails(() => finiteTime(v, 't'));
  fails(() => finiteTime(1.5, 't', { integer: true }));
  assert.equal(finiteTime(0, 't'), 0);
  assert.equal(finiteTime(1.25, 't'), 1.25);
});

test('reqFields：日志不带未知路径、查询串与 Range 原文，Range 只记处理时的实际类别', () => {
  const known = (p) => p === '/index.html';
  const MARK = 'SECRET-MARK';
  const line = JSON.stringify([
    reqFields({ method: 'GET', url: `/index.html?token=${MARK}`, headers: { range: `bytes=${MARK}` } }, known, rangeKind(null)),
    reqFields({ method: `GE${MARK}`, url: `/${MARK}/x`, headers: { range: 'bytes=0-1' } }, known),
    reqFields({ method: 'GET', url: '/index.html', headers: { range: 'bytes=999-' } }, known, rangeKind(UNSATISFIABLE)),
  ]);
  assert.ok(!line.includes(MARK), line);
  assert.deepEqual(JSON.parse(line).map((f) => [f.route, f.range]), [['/index.html', 'ignored'], ['unknown', 'not_applied'], ['/index.html', 'unsatisfiable']]);
  assert.ok(!('range' in reqFields({ method: 'GET', url: '/', headers: {} }, known)));
});

test('护栏报错不回显被拒绝的原值（误把凭据填进 PORT/VIDEO 也不会进 stderr）', () => {
  for (const fn of [() => portFrom('sk-SECRET', 1), () => nonEmpty('/x/undefined/sk-SECRET', 'VIDEO')])
    assert.throws(fn, (e) => e instanceof InvariantError && !e.message.includes('SECRET'));
});

test('compileSubs：时间戳坏掉或 end < start 直接报错，不写出 null', () => {
  const dlg = (a, b) => `Dialogue: 0,${a},${b},Default,,0,0,0,,テスト`;
  assert.equal(compileSubs(dlg('0:00:01.00', '0:00:02.00')).length, 1);
  fails(() => compileSubs(dlg('0:00:xx', '0:00:02.00')));
  fails(() => compileSubs(dlg('0:00:03.00', '0:00:02.00')));
  fails(() => compileSubs(dlg('0:00:01.00', '0:00:01.00')));
  fails(() => compileSubs(dlg('0:00:01.001', '0:00:01.004')), '保留两位小数后相等');
});

test('mergeCards：ffprobe 给出 "N/A" 时间、空标题或空解释直接报错', () => {
  const orig = { cards: [], media: {} };
  const subs = [{ plain: 'テスト' }];
  const pk = (pts, dur = '1.5') => [{ pts_time: pts, duration_time: dur }];
  assert.equal(mergeCards(orig, '1|テスト|説明', subs, pk('1.0')).deck.cards[0].cue_start_ms, 1000);
  fails(() => mergeCards(orig, '1|テスト|説明', subs, pk('N/A')));
  fails(() => mergeCards(orig, '1|テスト|説明', subs, pk('1.0', 'N/A')));
  fails(() => mergeCards(orig, '1|テスト|説明', subs, pk('1.0', '0')));
  fails(() => mergeCards(orig, '1|テスト|説明', subs, pk('1.0', '9')), '字幕比卡片显示时间长');
  fails(() => mergeCards(orig, '1||説明', subs, pk('1.0')));
  fails(() => mergeCards(orig, '1|テスト', subs, pk('1.0')));
});

test('服务启动：配置成 "undefined"/非法端口时立即退出并说明原因', () => {
  const { MAOMAO_SOCKET, VIDEO, ...base } = process.env; // 不继承本机的 socket/视频配置，每条只测自己那一项
  const run = (script, env) => spawnSync(process.execPath, [path.join(root, script)], { env: { ...base, PORT: '', ...env }, encoding: 'utf8', timeout: 5000 });
  for (const [script, env, want] of [
    ['server.mjs', { VIDEO: 'undefined' }, 'VIDEO'],
    ['server.mjs', { PORT: '0' }, 'PORT'],
    ['deploy/server.mjs', { MAOMAO_SOCKET: 'undefined' }, 'MAOMAO_SOCKET'],
    ['deploy/server.mjs', { PORT: 'undefined' }, 'PORT'],
  ]) {
    const r = run(script, env);
    assert.notEqual(r.status, 0, `${script} ${JSON.stringify(env)} 应退出`);
    assert.equal(r.signal, null, `${script} ${JSON.stringify(env)} 应立即退出而不是挂着等超时`);
    assert.match(r.stderr, new RegExp(`InvariantError.*${want}`), r.stderr);
  }
});

test('字幕写盘闸门：改一句文字放行（提示重建卡片），截短会让卡片 cue 失效则拒绝', () => {
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const deck = JSON.parse(read('data/cards.json')), zh = JSON.parse(read('data/zh-top.json'));
  const ass = read('data/ep01.ja.ass').split('\n');
  const cue = deck.cards[0].cue; // 改一句有卡片引用的字幕，末尾加句号
  let k = 0; const edited = ass.map((l) => (l.startsWith('Dialogue:') && ++k === cue ? l.replace(/\r?$/, '。') : l)).join('\n');
  const g = gateSubs(compileSubs(edited), deck, zh);
  assert.deepEqual(g.blocking, []);
  assert.equal(g.stale.length, 1);
  assert.ok(gateSubs(compileSubs(read('data/ep01.ja.ass')).slice(0, 10), deck, zh).blocking.length > 0);
  // 每句都改了文字（旧文本错误远超 50 条）再截掉末尾几句：越界仍必须拦住
  const all = ass.map((l) => (l.startsWith('Dialogue:') ? l.replace(/\r?$/, '。') : l)).join('\n');
  const g2 = gateSubs(compileSubs(all).slice(0, 361), deck, zh);
  assert.ok(g2.blocking.some((e) => e.includes('zh-top.json')), JSON.stringify(g2.blocking));
  // 小数 cue、前导零键：无法指向任何一句字幕，也要拦
  const subs = compileSubs(read('data/ep01.ja.ass'));
  assert.ok(gateSubs(subs, { ...deck, cards: [{ ...deck.cards[0], cue: 1.5 }] }, {}).blocking.length > 0);
  assert.ok(gateSubs(subs, { ...deck, cards: [] }, { '01': null }).blocking.length > 0);
});
