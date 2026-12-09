// public/hevc-gate.js：视频只有 HEVC，浏览器不能解码时显示提示卡而不是黑屏。
// 这里用最小的 DOM 桩在 Node 里跑脚本，真实浏览器里的表现（覆盖视频区、字幕和知识卡照常）由 e2e.mjs 的 hevcGate() 验证。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const code = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../public/hevc-gate.js'), 'utf8');
const HEVC_TYPE = `video/mp4; codecs="hvc1.1.6.L120.90, mp4a.40.2"`;

function page({ canPlay = () => '', ms, sources = [HEVC_TYPE] } = {}) {
  const listeners = {}, probed = [];
  const parent = { children: [], appendChild(c) { this.children.push(c); } };
  const v = {
    parentElement: parent,
    canPlayType: (t) => { probed.push(t); return canPlay(t); },
    querySelectorAll: () => sources.map((type) => ({ getAttribute: () => type })),
    addEventListener: (n, f) => { (listeners[n] ||= []).push(f); },
  };
  const doc = {
    getElementById: (id) => (id === 'v' ? v : null),
    createElement: () => ({ dataset: {}, children: [], hidden: false, setAttribute() {}, appendChild(c) { this.children.push(c); this.firstChild = this.children[0]; this.lastChild = c; } }),
  };
  const window = { document: doc, MediaSource: ms };
  vm.runInNewContext(code, { window });
  return { window, listeners, probed, card: () => parent.children[0] };
}
const text = (c) => c.firstChild.textContent + c.lastChild.textContent;

test('声明了 HEVC 而浏览器不认：显示提示卡，建议 Safari / 新版 Chrome、Edge，并说明字幕和知识卡仍可用', () => {
  const p = page();
  const c = p.card();
  assert.ok(c && !c.hidden && c.dataset.kind === 'unsupported' && c.id === 'hevc-card');
  assert.match(text(c), /Safari/); assert.match(text(c), /Chrome/); assert.match(text(c), /Edge/); assert.match(text(c), /字幕和知识卡/);
  assert.equal(c.attributes ?? undefined, undefined);
});

test('hvc1 与 hev1 都会探测；canPlayType 或 MediaSource.isTypeSupported 任一认就不出现提示卡', () => {
  const none = page();
  assert.ok(none.probed.some((t) => /hvc1/.test(t)) && none.probed.some((t) => /hev1/.test(t)));
  assert.equal(page({ canPlay: () => 'probably' }).card(), undefined);
  assert.equal(page({ canPlay: () => 'maybe' }).card(), undefined);
  assert.equal(page({ ms: { isTypeSupported: (t) => /hev1/.test(t) } }).card(), undefined, '只认 hev1 的浏览器也算支持');
  assert.ok(page({ ms: { isTypeSupported: () => false } }).card(), 'MediaSource 说不支持、canPlayType 也空：提示');
});

test('没有声明 HEVC（本机版 <video src>）不做事前判断；真的报错才提示，加载成功后收起', () => {
  const p = page({ sources: [] });
  assert.equal(p.card(), undefined);
  p.listeners.error[0]();
  assert.equal(p.card().dataset.kind, 'error'); assert.equal(p.card().hidden, false);
  assert.match(text(p.card()), /刷新重试/); assert.match(text(p.card()), /字幕和知识卡/);
  p.listeners.loadeddata[0]();
  assert.equal(p.card().hidden, true);
});

test('明确不支持的提示不会被后来的 error 事件改成「加载失败」，也不会被 loadeddata 收起', () => {
  const p = page();
  p.listeners.error[0](); p.listeners.loadeddata[0]();
  assert.equal(p.card().dataset.kind, 'unsupported'); assert.equal(p.card().hidden, false);
  assert.equal(p.window.__jplHevc.hevcSupported({ canPlayType: () => '' }, undefined), false);
});

test('error 监听挂在捕获阶段（<source> 的 error 不冒泡）', () => {
  const calls = [];
  const v = { parentElement: { appendChild() {} }, canPlayType: () => 'probably', querySelectorAll: () => [], addEventListener: (...a) => calls.push(a) };
  vm.runInNewContext(code, { window: { document: { getElementById: () => v, createElement: () => ({ dataset: {}, setAttribute() {}, appendChild() {} }) } } });
  assert.equal(calls.find((a) => a[0] === 'error')[2], true);
});
