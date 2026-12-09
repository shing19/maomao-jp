// 测每集成品 mp4 相对 BluRay ASS 时间线的固定偏移：node scripts/season1/measure-offset.mjs --ep 2 [--write]
// 原理：把字幕里「有人说话」的时段做成 0/1 掩码，在 ±6 秒内滑动，找视频音频能量与掩码最吻合的位置。
// 约定：video_offset_ms = t_video − t_ass（−1000 表示视频里同一句话比 ASS 早 1.0 秒出现）；播放器加载时把它加到所有时间上。
// 环境：SUBS_ASS_DIR（仓库外的 ASS 目录）、VIDEO_DIR（存放 NN.mp4 的目录，默认 ~/Downloads/影）。需要 ffmpeg。
// 结果写 data/season1/offsets.json；三段（前/中/后）结果互差超过 150ms 或峰值不突出时 offset_measured=false 并说明原因。
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { compileSubs } from '../build-subs.mjs';

const STEP = 0.05, RANGE = 6; // 秒
// 校准：第 1 集的 mp4 与 ASS 实际无偏移（事项 #556 四点抽测为 0 ms），本方法对它得到 −100 ms，
// 即「字幕比开口早约 100 ms」造成的系统偏差，所以所有结果加回 100 ms。
const BIAS_MS = 100;
const dir = new URL('../../', import.meta.url).pathname;

export function speechMask(subs, nFrames) {
  const m = new Uint8Array(nFrames);
  for (const s of subs) {
    const t = s.plain.replace(/\s/g, '');
    if (!t || /^[♪~～]+$/.test(t)) continue;
    const spoken = t.replace(/\([^)]*\)/g, '').replace(/[♪~～]/g, ''); // 去掉 (音效/说话人) 括注后还剩文字才算有人说话
    if (!spoken) continue;
    for (let i = Math.floor(s.start / STEP); i < Math.min(nFrames, Math.ceil(s.end / STEP)); i++) m[i] = 1;
  }
  return m;
}

export function energy(pcm /* Int16Array 8kHz */) {
  const per = Math.round(8000 * STEP), n = Math.floor(pcm.length / per), e = new Float64Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < per; j++) { const v = pcm[i * per + j] / 32768; s += v * v; } e[i] = Math.log(Math.sqrt(s / per) + 1e-4); }
  const w = 40, out = new Float64Array(n); // 去掉 2 秒滑动均值，压掉背景音乐的缓变
  let acc = 0; for (let i = 0; i < n; i++) { acc += e[i]; if (i >= w) acc -= e[i - w]; out[i] = e[i] - acc / Math.min(i + 1, w); }
  return out;
}

// offset 以 STEP 为单位；返回 [{ lag, score }]，score = 说话时段平均能量 − 非说话时段平均能量
export function scan(e, mask, from, to) {
  const res = [];
  for (let lag = -Math.round(RANGE / STEP); lag <= Math.round(RANGE / STEP); lag++) {
    let a = 0, an = 0, b = 0, bn = 0;
    for (let t = from; t < to; t++) { const k = t + lag; if (k < 0 || k >= e.length) continue; if (mask[t]) { a += e[k]; an++; } else { b += e[k]; bn++; } }
    if (an > 50 && bn > 50) res.push({ lag, score: a / an - b / bn });
  }
  return res;
}
const best = (r) => r.reduce((x, y) => (y.score > x.score ? y : x));

export function measure(subs, pcm, bias = BIAS_MS) {
  const e = energy(pcm), n = e.length, mask = speechMask(subs, n);
  const parts = [[0, n / 3], [n / 3, 2 * n / 3], [2 * n / 3, n]].map(([a, b]) => best(scan(e, mask, Math.floor(a), Math.floor(b))).lag * STEP * 1000);
  const all = scan(e, mask, 0, n), top = best(all);
  const sorted = all.map((x) => x.score).sort((x, y) => x - y), median = sorted[sorted.length >> 1];
  return { offset_ms: Math.round(top.lag * STEP * 1000) + bias, parts_ms: parts.map((x) => Math.round(x) + bias), peak: +(top.score - median).toFixed(3) };
}

if (process.argv[1]?.endsWith('measure-offset.mjs')) {
  const i = process.argv.indexOf('--ep'); const n = String(process.argv[i + 1] ?? '').padStart(2, '0');
  const assDir = process.env.SUBS_ASS_DIR, vdir = process.env.VIDEO_DIR ?? `${os.homedir()}/Downloads/影`;
  if (!/^\d\d$/.test(n) || !assDir) { console.error('用法：SUBS_ASS_DIR=… node scripts/season1/measure-offset.mjs --ep N [--write]'); process.exit(2); }
  const ep = `S01E${n}`, ass = fs.readdirSync(assDir).find((f) => f.startsWith(`${ep}.BluRay`) && f.endsWith('.ass')), video = `${vdir}/${n}.mp4`;
  if (!ass || !fs.existsSync(video)) { console.error(`${ep}: 缺 ASS 或视频`); process.exit(2); }
  const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', video, '-vn', '-ac', '1', '-ar', '8000', '-f', 's16le', '-'], { maxBuffer: 1 << 30 });
  const r = measure(compileSubs(fs.readFileSync(`${assDir}/${ass}`, 'utf8')), new Int16Array(raw.buffer, raw.byteOffset, raw.length >> 1));
  const spread = Math.max(...r.parts_ms) - Math.min(...r.parts_ms);
  const ok = spread <= 150 && r.peak >= 0.3;
  const rec = { video_offset_ms: ok ? r.offset_ms : null, offset_measured: ok, method: 'audio-energy vs speech-mask, ±6s, 50ms step', parts_ms: r.parts_ms, peak: r.peak, ...(ok ? {} : { note: `三段结果相差 ${spread}ms 或峰值 ${r.peak} 不够突出，需要人工抽测` }) };
  console.log(ep, JSON.stringify(rec));
  if (process.argv.includes('--write')) {
    const f = `${dir}data/season1/offsets.json`, all = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
    all[ep] = rec; fs.writeFileSync(f, JSON.stringify(Object.fromEntries(Object.entries(all).sort()), null, 2) + '\n');
  }
}
