'use strict';
// 零依赖的 QR 码生成（字节模式，版本 1–10，纠错 L/M/Q/H）：支付宝当面付 precreate 返回的 qr_code 链接在页面里自己画成二维码，
// 不把订单链接交给任何第三方二维码图片服务。算法按 ISO/IEC 18004 与 Nayuki 的参考实现（MIT）重写，
// scripts/ci/qrcode.test.mjs 用 segno（Python）生成的参考矩阵逐格对比，版本 1–10 × 四个纠错等级 × 指定掩码都一致。
// 浏览器里是 window.JplQR；Node 里 import 之后在 globalThis.JplQR。
(function (root) {
  const ECC_ORDINAL = { L: 0, M: 1, Q: 2, H: 3 }, ECC_FORMAT_BITS = { L: 1, M: 0, Q: 3, H: 2 };
  // 每块纠错码字数、纠错块数：按版本 1–10（下标 0 占位），顺序 L M Q H
  const ECC_PER_BLOCK = [
    [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18],
    [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26],
    [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24],
    [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28],
  ];
  const NUM_BLOCKS = [
    [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4],
    [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5],
    [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8],
    [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8],
  ];
  const getBit = (x, i) => ((x >>> i) & 1) !== 0;

  function numRawDataModules(ver) {
    let r = (16 * ver + 128) * ver + 64;
    if (ver >= 2) { const na = Math.floor(ver / 7) + 2; r -= (25 * na - 10) * na - 55; if (ver >= 7) r -= 36; }
    return r;
  }
  const numDataCodewords = (ver, ecc) => Math.floor(numRawDataModules(ver) / 8) - ECC_PER_BLOCK[ECC_ORDINAL[ecc]][ver] * NUM_BLOCKS[ECC_ORDINAL[ecc]][ver];

  // GF(256) / x^8+x^4+x^3+x^2+1，Reed–Solomon
  function gfMul(x, y) { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11D); z ^= ((y >>> i) & 1) * x; } return z; }
  function rsDivisor(degree) {
    const result = new Array(degree).fill(0); result[degree - 1] = 1;
    let root_ = 1;
    for (let i = 0; i < degree; i++) { for (let j = 0; j < result.length; j++) { result[j] = gfMul(result[j], root_); if (j + 1 < result.length) result[j] ^= result[j + 1]; } root_ = gfMul(root_, 0x02); }
    return result;
  }
  function rsRemainder(data, divisor) {
    const result = divisor.map(() => 0);
    for (const b of data) { const factor = b ^ result.shift(); result.push(0); divisor.forEach((coef, i) => { result[i] ^= gfMul(coef, factor); }); }
    return result;
  }

  function utf8Bytes(text) { return Array.from(new TextEncoder().encode(text)); }

  function dataBits(bytes, ver, ecc) {
    const bits = [];
    const put = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
    put(0x4, 4); put(bytes.length, ver < 10 ? 8 : 16);
    for (const b of bytes) put(b, 8);
    const cap = numDataCodewords(ver, ecc) * 8;
    if (bits.length > cap) return null;
    put(0, Math.min(4, cap - bits.length));
    put(0, (8 - (bits.length % 8)) % 8);
    for (let pad = 0xEC; bits.length < cap; pad ^= 0xEC ^ 0x11) put(pad, 8);
    const out = new Array(bits.length / 8).fill(0);
    bits.forEach((b, i) => { out[i >>> 3] |= b << (7 - (i & 7)); });
    return out;
  }

  function addEccAndInterleave(data, ver, ecc) {
    const e = ECC_ORDINAL[ecc], numBlocks = NUM_BLOCKS[e][ver], blockEccLen = ECC_PER_BLOCK[e][ver];
    const rawCodewords = Math.floor(numRawDataModules(ver) / 8), numShort = numBlocks - (rawCodewords % numBlocks), shortLen = Math.floor(rawCodewords / numBlocks);
    const blocks = [], div = rsDivisor(blockEccLen);
    for (let i = 0, k = 0; i < numBlocks; i++) {
      const dat = data.slice(k, k + shortLen - blockEccLen + (i < numShort ? 0 : 1)); k += dat.length;
      const eccBytes = rsRemainder(dat, div);
      if (i < numShort) dat.push(0);
      blocks.push(dat.concat(eccBytes));
    }
    const result = [];
    for (let i = 0; i < blocks[0].length; i++) blocks.forEach((block, j) => { if (i !== shortLen - blockEccLen || j >= numShort) result.push(block[i]); });
    return result;
  }

  function alignmentPositions(ver) {
    if (ver === 1) return [];
    const n = Math.floor(ver / 7) + 2, size = ver * 4 + 17, step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (n * 2 - 2)) * 2;
    const r = [6]; for (let pos = size - 7; r.length < n; pos -= step) r.splice(1, 0, pos);
    return r;
  }

  function build(ver, ecc, codewords, maskFixed) {
    const size = ver * 4 + 17;
    const modules = Array.from({ length: size }, () => new Array(size).fill(false)), isFn = Array.from({ length: size }, () => new Array(size).fill(false));
    const setFn = (x, y, dark) => { modules[y][x] = dark; isFn[y][x] = true; };
    for (let i = 0; i < size; i++) { setFn(6, i, i % 2 === 0); setFn(i, 6, i % 2 === 0); }
    const finder = (x, y) => { for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)), xx = x + dx, yy = y + dy; if (xx >= 0 && xx < size && yy >= 0 && yy < size) setFn(xx, yy, d !== 2 && d !== 4); } };
    finder(3, 3); finder(size - 4, 3); finder(3, size - 4);
    const ap = alignmentPositions(ver), na = ap.length;
    for (let i = 0; i < na; i++) for (let j = 0; j < na; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === na - 1) || (i === na - 1 && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) setFn(ap[i] + dx, ap[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
    const drawFormat = (mask) => {
      const data = (ECC_FORMAT_BITS[ecc] << 3) | mask; let rem = data;
      for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      const bits = ((data << 10) | rem) ^ 0x5412;
      for (let i = 0; i <= 5; i++) setFn(8, i, getBit(bits, i));
      setFn(8, 7, getBit(bits, 6)); setFn(8, 8, getBit(bits, 7)); setFn(7, 8, getBit(bits, 8));
      for (let i = 9; i < 15; i++) setFn(14 - i, 8, getBit(bits, i));
      for (let i = 0; i < 8; i++) setFn(size - 1 - i, 8, getBit(bits, i));
      for (let i = 8; i < 15; i++) setFn(8, size - 15 + i, getBit(bits, i));
      setFn(8, size - 8, true);
    };
    drawFormat(0);   // 先占位，保证 isFn 标记正确
    if (ver >= 7) {
      let rem = ver; for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
      const bits = (ver << 12) | rem;
      for (let i = 0; i < 18; i++) { const bit = getBit(bits, i), a = size - 11 + (i % 3), b = Math.floor(i / 3); setFn(a, b, bit); setFn(b, a, bit); }
    }
    let i = 0;   // 之字形放数据
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) {
        const x = right - j, upward = ((right + 1) & 2) === 0, y = upward ? size - 1 - vert : vert;
        if (!isFn[y][x] && i < codewords.length * 8) { modules[y][x] = getBit(codewords[i >>> 3], 7 - (i & 7)); i++; }
      }
    }
    const applyMask = (mask) => {
      for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
        const inv = [(x + y) % 2 === 0, y % 2 === 0, x % 3 === 0, (x + y) % 3 === 0, (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, ((x * y) % 2) + ((x * y) % 3) === 0, ((((x * y) % 2) + ((x * y) % 3)) % 2) === 0, ((((x + y) % 2) + ((x * y) % 3)) % 2) === 0][mask];
        if (!isFn[y][x] && inv) modules[y][x] = !modules[y][x];
      }
    };
    let mask = maskFixed;
    if (mask === undefined) {
      let best = Infinity;
      for (let m = 0; m < 8; m++) { applyMask(m); drawFormat(m); const p = penalty(modules, size); if (p < best) { mask = m; best = p; } applyMask(m); }
    }
    applyMask(mask); drawFormat(mask);
    return { size, modules, version: ver, mask, ecc };
  }

  function penalty(modules, size) {
    let result = 0;
    const addHistory = (run, h) => { if (h[0] === 0) run += size; h.pop(); h.unshift(run); };
    const countPatterns = (h) => { const n = h[1], core = n > 0 && h[2] === n && h[3] === n * 3 && h[4] === n && h[5] === n; return (core && h[0] >= n * 4 && h[6] >= n ? 1 : 0) + (core && h[6] >= n * 4 && h[0] >= n ? 1 : 0); };
    const terminate = (color, run, h) => { if (color) { addHistory(run, h); run = 0; } run += size; addHistory(run, h); return countPatterns(h); };
    for (const get of [(a, b) => modules[a][b], (a, b) => modules[b][a]]) {   // 先按行、再按列
      for (let a = 0; a < size; a++) {
        let color = false, run = 0; const h = [0, 0, 0, 0, 0, 0, 0];
        for (let b = 0; b < size; b++) {
          if (get(a, b) === color) { run++; if (run === 5) result += 3; else if (run > 5) result++; }
          else { addHistory(run, h); if (!color) result += countPatterns(h) * 40; color = get(a, b); run = 1; }
        }
        result += terminate(color, run, h) * 40;
      }
    }
    for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) { const c = modules[y][x]; if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) result += 3; }
    let dark = 0; for (const row of modules) for (const c of row) if (c) dark++;
    const total = size * size;
    result += (Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1) * 10;
    return result;
  }

  // 返回 { size, modules: boolean[][], version, mask, ecc }。ecc 默认 M；mask 缺省按罚分自动选（测试里可指定）。装不下（超过版本 10）抛错。
  function encode(text, { ecc = 'M', mask, minVersion = 1 } = {}) {
    if (!(ecc in ECC_ORDINAL)) throw new RangeError('ecc must be L/M/Q/H');
    const bytes = utf8Bytes(String(text));
    for (let ver = minVersion; ver <= 10; ver++) {
      const data = dataBits(bytes, ver, ecc);
      if (data) return build(ver, ecc, addEccAndInterleave(data, ver, ecc), mask);
    }
    throw new RangeError('text too long for QR version 10');
  }

  // 一条 <path> 画全部深色格，外加 4 格静区；用于测试与 SVG 字符串；页面里用同样的 d 构造 DOM
  function pathData(qr, border = 4) { let d = ''; qr.modules.forEach((row, y) => row.forEach((dark, x) => { if (dark) d += `M${x + border} ${y + border}h1v1h-1z`; })); return d; }
  function toSvg(text, opts = {}) { const qr = encode(text, opts), n = qr.size + 8; return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${pathData(qr)}" fill="#000"/></svg>`; }

  root.JplQR = { encode, toSvg, pathData };
})(typeof window !== 'undefined' ? window : globalThis);
