// 性质测试（固定种子，可复现）：用独立实现 / 不变量对拍，覆盖手写用例想不到的组合。
// 2026-12-08 首跑抓到：segs 在行首丢假名；parseRange 对语法无效 / 多段 / 大写单位的处理违反 RFC 9110。
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRange, UNSATISFIABLE } from '../../deploy/range.mjs';
import { segs } from '../build-subs.mjs';

// mulberry32：32 位整数运算，输入多样性远高于浮点 LCG（审查实测旧 LCG 2 万轮只产生 1290 个不同 header）
const rng = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

// RFC 9110 §14 的独立参考实现：只服务单段，多段按 RFC 允许忽略
function rfcRange(h, size) {
  const m = /^([!#$%&'*+.^_`|~0-9A-Za-z-]+)=(.*)$/.exec(h);
  if (!m || m[1].toLowerCase() !== 'bytes') return { status: 200 };
  const parsed = [];
  for (const sp of m[2].split(/[ \t]*,[ \t]*/)) {
    let r;
    if ((r = /^(\d+)-(\d*)$/.exec(sp))) { const f = BigInt(r[1]); if (r[2] && BigInt(r[2]) < f) return { status: 200 }; parsed.push({ f, l: r[2] ? BigInt(r[2]) : null }); }
    else if ((r = /^-(\d+)$/.exec(sp))) parsed.push({ n: BigInt(r[1]) });
    else return { status: 200 };
  }
  if (parsed.length !== 1) return { status: 200 };
  const p = parsed[0], S = BigInt(size);
  if (p.n !== undefined) return p.n === 0n ? { status: 416 } : S === 0n ? { status: 200 } : { status: 206, start: Number(p.n >= S ? 0n : S - p.n), end: size - 1 };
  if (p.f >= S) return { status: 416 };
  return { status: 206, start: Number(p.f), end: Number(p.l === null || p.l >= S ? S - 1n : p.l) };
}

test('parseRange 与 RFC 9110 参考实现在 20000 个随机 header 上一致', () => {
  const rnd = rng(7), pick = (a) => a[Math.floor(rnd() * a.length)];
  for (let i = 0; i < 20000; i++) {
    const size = pick([0, 1, 2, 100, 4096]);
    const num = () => pick(['0', '1', '007', String(size - 1), String(size), String(size + 1), '18446744073709551616', String(Math.floor(rnd() * 5000))]);
    const spec = () => pick([() => `${num()}-${num()}`, () => `${num()}-`, () => `-${num()}`, () => '-', () => num(), () => 'abc', () => `${num()}-${num()}x`])();
    const h = pick(['bytes', 'bytes', 'bytes', 'Bytes', 'BYTES', 'items']) + pick(['=', '=', '=', ' =', '= ']) + (rnd() < 0.15 ? `${spec()}${pick([',', ', '])}${spec()}` : spec());
    const r = parseRange(h, size);
    const got = r === UNSATISFIABLE ? { status: 416 } : r ? { status: 206, ...r } : { status: 200 };
    assert.deepEqual(got, rfcRange(h, size), `${JSON.stringify(h)} size=${size}`);
  }
});

test('segs 回归：行首汉字+假名、读音不含该假名时不丢假名（性质测试首跑抓到的最小例）', () => {
  assert.deepEqual(segs('喃う{\\fs38\\c&HE3ED8B&}（ナあい）{\\r}'), [{ b: '喃', r: 'ナあい' }, { t: 'う' }]);
  assert.deepEqual(segs('あ{\\fs38\\c&HE3ED8B&}（い）{\\r}'), [{ t: 'あ（い）' }], '前面没有汉字的读音保留为括号文字');
});

test('segs：去掉注音标记后原文不丢不重，ruby 基底非空（10000 个随机行）', () => {
  const rnd = rng(1), pick = (a) => a[Math.floor(rnd() * a.length)];
  const KANJI = [...'猫薬屋少女呢喃梨花妃声音鳴々'], KANA = [...'あいうえおかなるのをアイウカナー'], OTHER = [...'(),!？ 　a1…'];
  const RE = /\{\\fs38\\c&H[0-9A-Fa-f]+&\}（([^）]*)）\{\\r\}/g;
  const mark = () => `{\\fs38\\c&HE3ED8B&}（${Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => pick(KANA)).join('')}）{\\r}`;
  for (let n = 0; n < 10000; n++) {
    let line = '';
    for (let i = 0, len = 1 + Math.floor(rnd() * 8); i < len; i++) { const k = rnd(); line += k < 0.35 ? pick(KANJI) : k < 0.65 ? pick(KANA) : k < 0.8 ? pick(OTHER) : mark(); }
    const out = segs(line), got = out.map((s) => s.b ?? s.t).join(''), want = line.replace(RE, '');
    // 前面没有汉字的读音保留为「（读音）」文字，这是有意行为
    assert.ok(got === want || got.replace(/（[^）]*）/g, '') === want, `${JSON.stringify(line)} → ${JSON.stringify(got)}`);
    assert.ok(out.every((s) => (s.b === undefined || (s.b && s.r)) && (s.t === undefined || s.t)), JSON.stringify(out));
  }
});
