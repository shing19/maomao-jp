// 离线量取烧录中文字幕的可见字形位置：逐句取中点帧，在画面下部找“白字+深色描边”的横带。
// 输出 data/zh-top.json：每句 {top: 中文最高字形上沿占画面高度的比例, lines, bottom}；无中文时 null。
import fs from 'node:fs'; import { spawn } from 'node:child_process';
const subs = JSON.parse(fs.readFileSync(new URL('../data/subs.json', import.meta.url)));
const VIDEO = process.env.VIDEO || new URL('../video/01.mp4', import.meta.url).pathname; const W = 960, H = 540;
const frame = (t) => new Promise((res, rej) => { const p = spawn('ffmpeg', ['-v', 'error', '-ss', String(t), '-i', VIDEO, '-frames:v', '1', '-vf', `scale=${W}:${H}`, '-f', 'rawvideo', '-pix_fmt', 'gray', '-']); const b = []; p.stdout.on('data', (d) => b.push(d)); p.on('close', () => res(Buffer.concat(b))); p.on('error', rej); });
export function analyze(g) {
  const y0 = Math.floor(H * 0.62), rows = [];
  for (let y = y0; y < H; y++) { let n = 0; for (let x = Math.floor(W * 0.12); x < Math.floor(W * 0.88); x++) { const v = g[y * W + x]; if (v < 238) continue; let dark = false; for (let k = 1; k <= 4 && !dark; k++) { if (g[y * W + x - k] <= 60 || g[y * W + x + k] <= 60) dark = true; } if (dark) n++; } rows.push(n); }
  const T = 6, bands = []; let s = -1;
  for (let i = 0; i <= rows.length; i++) { const on = i < rows.length && rows[i] >= T; if (on && s < 0) s = i; if (!on && s >= 0) { if (i - s >= 6) bands.push([s + y0, i - 1 + y0]); s = -1; } }
  // 从最低的带向上合并（行间距小于 1.2 倍字高的算同一块中文）
  bands.sort((a, b) => b[1] - a[1]); if (!bands.length || bands[0][1] < H * 0.88) return null;
  let top = bands[0][0], bottom = bands[0][1], lines = 1; const lh = bands[0][1] - bands[0][0] + 1;
  for (const b of bands.slice(1)) { if (top - b[1] <= lh * 1.1 && b[1] - b[0] + 1 >= lh * 0.45) { top = b[0]; lines++; } }
  return { top: +(top / H).toFixed(4), bottom: +(bottom / H).toFixed(4), lines };
}
if (process.argv[1].endsWith('measure-zh.mjs')) {
  const only = process.argv[2] ? process.argv[2].split(',').map(Number) : null; const out = {}; const q = subs.map((s, i) => i).filter((i) => !only || only.includes(i + 1));
  let k = 0; await Promise.all(Array.from({ length: 4 }, async () => { while (k < q.length) { const i = q[k++]; const s = subs[i]; const d = s.end - s.start; const r = [];
      for (const f of [0.2, 0.5, 0.8]) r.push(analyze(await frame(s.start + d * f)));
      const hit = r.filter(Boolean); out[i + 1] = hit.length ? { top: Math.min(...hit.map((x) => x.top)), bottom: Math.max(...hit.map((x) => x.bottom)), lines: Math.max(...hit.map((x) => x.lines)), seen: hit.length } : null; } }));
  if (only) console.log(JSON.stringify(out)); else { fs.writeFileSync(new URL('../data/zh-top.json', import.meta.url), JSON.stringify(out)); const v = Object.values(out); console.log('cues', v.length, 'withZh', v.filter(Boolean).length, 'lines', [1, 2, 3].map((n) => v.filter((x) => x?.lines === n).length)); }
}
