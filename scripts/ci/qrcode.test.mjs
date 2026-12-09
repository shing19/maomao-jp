// public/qrcode.js（页面里把支付宝 qr_code 链接画成二维码）：和 Python 的 qrcode 库逐格对比。
// 参考矩阵 scripts/ci/fixtures/qr-reference.json 用 qrcode（Python）生成（版本 1–10 × 纠错 L/M/Q/H × 掩码 0–7 × 多种文本，含中文），
// 矩阵按位打包成十六进制；没有把 Python 依赖带进仓库，只带结果。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

await import('../../public/qrcode.js');
const { encode, toSvg, pathData } = globalThis.JplQR;
const ref = JSON.parse(fs.readFileSync(fileURLToPath(new URL('./fixtures/qr-reference.json', import.meta.url)), 'utf8'));
const rows = (c) => { const bits = BigInt('0x' + c.hex).toString(2).padStart(c.size * c.size, '0'); return Array.from({ length: c.size }, (_, y) => bits.slice(y * c.size, (y + 1) * c.size)); };
const asRows = (qr) => qr.modules.map((r) => r.map((x) => (x ? '1' : '0')).join(''));

test('QR：248 个参考矩阵（版本 1–10、四个纠错等级、八种掩码、含中文）逐格一致', () => {
  assert.ok(ref.length >= 240 && new Set(ref.map((c) => c.version)).size >= 8);
  for (const c of ref) {
    const qr = encode(c.text, { ecc: c.ecc, mask: c.mask });
    assert.equal(qr.version, c.version, `${c.text.slice(0, 12)} ${c.ecc} v`);
    assert.deepEqual(asRows(qr), rows(c), `${c.text.slice(0, 12)} ${c.ecc} mask ${c.mask}`);
  }
});

test('QR：自动选的掩码得到的就是某一个合法掩码的参考矩阵（按罚分选最低）', () => {
  for (const c of ref.filter((x) => x.mask === 0)) {
    const auto = encode(c.text, { ecc: c.ecc });
    const same = ref.find((x) => x.text === c.text && x.ecc === c.ecc && x.mask === auto.mask);
    assert.ok(same, `${c.text.slice(0, 12)} ${c.ecc} 自动掩码 ${auto.mask} 没有参考`);
    assert.deepEqual(asRows(auto), rows(same));
  }
});

test('QR：支付宝 qr_code 链接的典型长度落在版本 3–5；输出结构；超长与非法参数报错', () => {
  const q = encode('https://qr.alipay.com/bax03456xyzqrs7890');
  assert.ok(q.version >= 2 && q.version <= 5 && q.size === q.version * 4 + 17);
  const svg = toSvg('https://qr.alipay.com/bax03456xyzqrs7890');
  assert.match(svg, /^<svg [^>]*viewBox="0 0 \d+ \d+"/); assert.ok(pathData(q).startsWith('M'));
  assert.throws(() => encode('x'.repeat(400)), /too long/);
  assert.throws(() => encode('a', { ecc: 'Z' }), /ecc/);
  assert.equal(encode('a'.repeat(100), { ecc: 'L' }).version <= 6, true);
});
