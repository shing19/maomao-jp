// 前端纯逻辑与约定的单元测试（不起浏览器）：字幕跟随状态机、数据偏移与二分、HEVC 检测、产品名只有一个出处、页面里不写死价格。
// 界面行为（滚动、点击、布局、提示卡）在 e2e.mjs / e2e-paywall.mjs / e2e-ai.mjs 里用真实浏览器测。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createFollow, PAUSE_MS } from '../../public/follow.js';
import { withOffset, curIndex, normFold, isNote } from '../../public/data.js';
import { hevcSupported } from '../../public/player.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

// 可控的时钟与定时器
function clock() {
  let t = 0, id = 0; const timers = new Map();
  return {
    now: () => t, setTimer: (fn, ms) => { timers.set(++id, [t + ms, fn]); return id; }, clearTimer: (i) => timers.delete(i),
    advance(ms) { t += ms; for (const [k, [at, fn]] of [...timers]) if (at <= t) { timers.delete(k); fn(); } },
  };
}

test('跟随状态机：手动滚动暂停 5 秒，期间不允许自动滚动，到点恢复并通知', () => {
  const c = clock(), log = []; const f = createFollow({ now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, onChange: (p) => log.push(p) });
  assert.equal(f.canScroll, true); assert.equal(f.paused, false);
  f.userScrolled(); assert.equal(f.paused, true); assert.equal(f.canScroll, false); assert.deepEqual(log, [true]);
  c.advance(PAUSE_MS - 1); assert.equal(f.canScroll, false, '5 秒内无论换几次句都不滚动');
  c.advance(1); assert.equal(f.paused, false); assert.equal(f.canScroll, true); assert.deepEqual(log, [true, false]);
});

test('跟随状态机：每次手动滚动都重新计 5 秒', () => {
  const c = clock(); const f = createFollow({ now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer });
  f.userScrolled(); c.advance(4000); f.userScrolled(); c.advance(4000);
  assert.equal(f.paused, true, '第二次滚动后还没满 5 秒'); c.advance(1000); assert.equal(f.paused, false);
});

test('跟随状态机：用户选了新位置（resume）立即恢复；关闭跟随时滚动不暂停、从不自动滚动', () => {
  const c = clock(), log = []; const f = createFollow({ now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, onChange: (p) => log.push(p) });
  f.userScrolled(); f.resume(); assert.equal(f.canScroll, true); assert.deepEqual(log, [true, false]);
  f.resume(); assert.deepEqual(log, [true, false], '没暂停时 resume 不重复通知');
  f.setEnabled(false); f.userScrolled(); assert.equal(f.paused, false); assert.equal(f.canScroll, false); assert.deepEqual(log, [true, false]);
  f.setEnabled(true); assert.equal(f.canScroll, true, '重新打开后下一次换句生效');
  f.userScrolled(); f.setEnabled(false); assert.equal(f.paused, false, '暂停中关掉跟随：提示消失');
});

test('curIndex：start ≤ t 的最后一句，容差 0.02 秒；片头之前是 -1', () => {
  const starts = [1.6, 6.61, 10.5, 10.5, 20];
  assert.equal(curIndex(starts, 0), -1); assert.equal(curIndex(starts, 1.6), 0); assert.equal(curIndex(starts, 1.59), 0, '容差内算到');
  assert.equal(curIndex(starts, 10.49), 3); assert.equal(curIndex(starts, 999), 4); assert.equal(curIndex([], 5), -1);
});

test('withOffset：video_offset_ms 平移字幕与卡片；offset_measured:false、非有限数、0 都不动', () => {
  const subs = [{ start: 1, end: 2 }], deck = { cards: [{ start_ms: 1000, end_ms: 2000, cue_start_ms: 900, cue_end_ms: 1900 }] };
  const [s, c] = withOffset(subs, { ...deck, video_offset_ms: -500, offset_measured: true });
  assert.deepEqual([s[0].start, s[0].end], [0.5, 1.5]); assert.deepEqual([c[0].start_ms, c[0].cue_end_ms], [500, 1400]);
  for (const bad of [{ video_offset_ms: -500, offset_measured: false }, { video_offset_ms: NaN }, { video_offset_ms: 0 }, {}]) assert.equal(withOffset(subs, { ...deck, ...bad })[0], subs);
  assert.equal(withOffset(subs, { ...deck, video_offset_ms: -5000 })[0][0].start, 0, '不会出现负时间');
});

test('normFold：旧值迁到新值，未知值回到默认折叠 N5', () => {
  assert.deepEqual(['none', 'n4', 'n3', 'n5', 'off', 'n5n4', 'n5n4n3', 'x', undefined].map(normFold), ['off', 'n5n4', 'n5n4n3', 'n5', 'off', 'n5n4', 'n5n4n3', 'n5', 'n5']);
});
test('isNote：音符与波浪线句不是字幕句', () => { assert.equal(isNote({ plain: '♪~' }), true); assert.equal(isNote({ plain: ' ～♪ ' }), true); assert.equal(isNote({ plain: 'ああ…' }), false); });

test('hevcSupported：canPlayType 或 isTypeSupported 任一认就算支持；接口缺失或抛异常按不支持', () => {
  const yes = () => 'probably', no = () => '', boom = () => { throw new Error('x'); };
  assert.equal(hevcSupported({ canPlayType: yes }, undefined), true);
  assert.equal(hevcSupported({ canPlayType: no }, { isTypeSupported: () => true }), true, '旧 iOS 反过来：只有 MediaSource 认');
  assert.equal(hevcSupported({ canPlayType: no }, { isTypeSupported: () => false }), false);
  assert.equal(hevcSupported({ canPlayType: no }, undefined), false);
  assert.equal(hevcSupported({ canPlayType: boom }, { isTypeSupported: boom }), false);
  assert.equal(hevcSupported({ canPlayType: boom }, { isTypeSupported: () => true }), true, '一个接口抛错不影响另一个');
  const seen = []; hevcSupported({ canPlayType: (t) => { seen.push(t); return ''; } }, undefined);
  assert.ok(seen.some((t) => t.includes('hvc1')) && seen.some((t) => t.includes('hev1')), 'hvc1 与 hev1 都要问');
});

test('产品名：只有两个出处（public/config.js 与 server/config.json），值相同，静态页面一致', () => {
  const front = /productName:\s*'([^']+)'/.exec(read('public/config.js'))?.[1], back = JSON.parse(read('server/config.json')).productName;
  assert.equal(front, '猫猫教室'); assert.equal(back, front, '前后端产品名必须一致');
  assert.match(read('public/index.html'), new RegExp(`<title>${front}</title>`), 'index.html 静态标题（首屏、爬虫、JS 失败时）与配置一致');
  assert.match(read('public/index.html'), new RegExp(`<b data-product>${front}</b>`));
  assert.match(read('README.md'), new RegExp(`^# ${front}`)); assert.match(read('docs/product-plan.md'), new RegExp(`^# ${front}`));
});

test('产品名：仓库里没有残留旧名「猫猫陪你学日语」（历史决定记录、设计稿对照表、签名测试向量与测试里的字面量除外）', () => {
  const old = '猫猫陪你学日语', allow = new Set(['docs/decisions.md', 'docs/product-design/mapping.md', 'scripts/ci/fixtures/alipay-rsa2-vector.json', 'scripts/ci/fixtures/qr-reference.json', 'scripts/ci/payments.test.mjs', 'scripts/ci/frontend.test.mjs', 'scripts/ci/e2e.mjs']);
  const files = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8' }).split('\0').filter(Boolean).filter((f) => !/\.(png|jpe?g|gif|ico|mp4|woff2?)$/.test(f) && fs.existsSync(path.join(root, f)));
  const hits = files.filter((f) => !allow.has(f) && fs.readFileSync(path.join(root, f), 'utf8').includes(old));
  assert.deepEqual(hits, [], `这些文件还有旧产品名：${hits.join('、')}`);
});

test('价格与点数不写死：public/ 的脚本里没有 ¥ 数字、没有「赠 N 点」「N 点」这类字面量（读 /api/catalog 与 /api/ai/state）', () => {
  const bad = [];
  for (const f of fs.readdirSync(path.join(root, 'public')).filter((x) => /\.js$/.test(x) && !['qrcode.js', 'paywall.js', 'ai-chat.js', 'hevc-gate.js', 'credits.js'].includes(x))) {
    const src = read('public/' + f).split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');
    for (const m of src.matchAll(/[¥￥]\s*\d|[赠送]\s*\d+\s*点|['"`]\s*\d+\s*点/g)) bad.push(`${f}: ${m[0]}`);
  }
  assert.deepEqual(bad, []);
  assert.doesNotMatch(read('public/index.html'), /[¥￥]\s*\d|\d+\s*点/, 'index.html 里也没有价格或点数数字');
});
