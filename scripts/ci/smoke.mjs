// CI 第 3 步：构建与核心冒烟。不依赖任何真实视频：临时目录里放几 KB 的假 mp4 字节，只验证路由与 Range 逻辑。
// 1) deploy/build.py 构建公网包，检查产物与播放器改写
// 2) deploy/server.mjs 跑在构建产物上：页面/数据/视频 Range/416/405/404/安全头
// 3) 根目录 server.mjs（本机学习站）：白名单/数据/视频 Range（不可满足 416，语法无效按 RFC 忽略回 200）/路径穿越
// 站点文件清单只从 deploy/site-files.json 读，不在这里再写一份
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const siteFiles = JSON.parse(fs.readFileSync(path.join(root, 'deploy/site-files.json'), 'utf8')); // 白名单唯一来源
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maomao-ci-'));
const fakeVideo = Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 7 + (i >> 8)) & 255)); // 按偏移变化，读错位置会被正文比较发现
const slice = async (r, a, b) => Buffer.from(await r.arrayBuffer()).equals(fakeVideo.subarray(a, b));
const children = [];
let checks = 0;
// 原始请求（fetch 会规范化路径、可能丢掉空 header）
const rawGet = (base, opts) => new Promise((res, rej) => http.get(base + '/', opts, (m) => { m.resume(); res(m); }).on('error', rej));
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };

async function start(script, env) {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [script], { env: { ...process.env, PORT: String(port), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  children.push(child);
  let log = ''; child.stdout.on('data', (d) => { log += d; }); child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    if (child.exitCode !== null) throw new Error(`${script} 提前退出：\n${log}`);
    try { await fetch(base + '/'); return base; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error(`${script} 5 秒内未就绪：\n${log}`);
}

try {
  // 1) build.py
  const dest = path.join(tmp, 'build');
  execFileSync(process.env.PYTHON || 'python3', [path.join(root, 'deploy/build.py'), dest], { stdio: 'inherit' });
  for (const f of ['server.mjs', 'range.mjs', 'site-files.json', ...siteFiles.map((n) => 'site/' + n)])
    ok(fs.existsSync(path.join(dest, f)), `构建产物缺少 ${f}`);
  const built = fs.readdirSync(path.join(dest, 'site'), { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).length;
  ok(built === siteFiles.length, `构建产物 site/ 应恰好 ${siteFiles.length} 个文件，实际 ${built}`);
  const html = fs.readFileSync(path.join(dest, 'site/index.html'), 'utf8');
  ok(html.includes('src="/video/hevc.mp4"') && html.includes('src="/video/h264.mp4"'), '构建后 index.html 应含 hevc + h264 两个 <source>');
  ok(!html.includes('src="/video/01.mp4"'), '构建后 index.html 不应再引用 /video/01.mp4');
  ok(fs.readFileSync(path.join(dest, 'site/app.js'), 'utf8').includes('#c-dl").href = v.currentSrc'), '构建后 app.js 应追加下载链接跟随 currentSrc');
  const h264Only = path.join(tmp, 'build-h264');
  execFileSync(process.env.PYTHON || 'python3', [path.join(root, 'deploy/build.py'), h264Only, '--h264-only'], { stdio: 'inherit' });
  ok(!fs.readFileSync(path.join(h264Only, 'site/index.html'), 'utf8').includes('hevc'), '--h264-only 不应含 hevc');

  // 2) deploy/server.mjs on the build output, with fake media
  fs.mkdirSync(path.join(dest, 'media'));
  fs.writeFileSync(path.join(dest, 'media/h264.mp4'), fakeVideo);
  let base = await start(path.join(dest, 'server.mjs'));
  let r = await fetch(base + '/');
  ok(r.status === 200 && (await r.text()).includes('<video'), '公网 / 应返回播放器页面');
  ok(r.headers.get('content-security-policy')?.includes("default-src 'self'") && r.headers.get('x-content-type-options') === 'nosniff', '公网应带 CSP 与 nosniff');
  r = await fetch(base + '/data/cards.json');
  ok(r.status === 200 && Array.isArray((await r.json()).cards), '公网 /data/cards.json 应可读');
  r = await fetch(base + '/video/h264.mp4', { headers: { range: 'bytes=0-99' } });
  ok(r.status === 206 && r.headers.get('content-range') === `bytes 0-99/${fakeVideo.length}` && (await slice(r, 0, 100)), '公网视频 Range 应返回 206 与正确的 100 字节');
  r = await fetch(base + '/video/h264.mp4', { headers: { range: 'bytes=1000-1099' } });
  ok(r.status === 206 && (await slice(r, 1000, 1100)), '公网中段 Range 正文来自正确偏移');
  r = await fetch(base + '/video/h264.mp4', { method: 'HEAD', headers: { range: 'bytes=0-99' } });
  ok(r.status === 200 && r.headers.get('content-length') === String(fakeVideo.length) && (await r.arrayBuffer()).byteLength === 0, '公网 HEAD 忽略 Range（RFC 只对 GET 定义）');
  r = await fetch(base + '/video/h264.mp4', { headers: { range: 'bytes=-10' } });
  ok(r.status === 206 && (await slice(r, 4086, 4096)), '公网后缀 Range 应返回末尾 10 字节');
  r = await fetch(base + '/video/h264.mp4', { headers: { range: 'bytes=999999-' } });
  ok(r.status === 416, '公网越界 Range 应返回 416');
  r = await fetch(base + '/video/h264.mp4', { method: 'HEAD' });
  ok(r.status === 200 && r.headers.get('content-length') === String(fakeVideo.length) && (await r.arrayBuffer()).byteLength === 0, '公网 HEAD 应只返回长度不返回内容');
  r = await fetch(base + '/video/hevc.mp4');
  ok(r.status === 404, '缺失的 hevc 媒体应 404');
  for (const p of siteFiles) { r = await fetch(base + '/' + p); ok(r.status === 200, `公网 /${p} 应 200`); await r.arrayBuffer(); }
  r = await fetch(base + '/video/h264.mp4', { headers: { range: 'bytes=abc' } });
  ok(r.status === 200 && (await r.arrayBuffer()).byteLength === fakeVideo.length, '公网语法无效的 Range 按 RFC 9110 忽略，返回整文件 200');
  ok((await rawGet(base, { path: '/video/h264.mp4', headers: { range: '' } })).statusCode === 200, '公网空 Range 头忽略，返回 200');
  r = await fetch(base + '/video/h264.mp4', { headers: { range: 'Bytes=0-9' } });
  ok(r.status === 206 && (await r.arrayBuffer()).byteLength === 10, '公网 Range 单位大小写不敏感');
  for (const p of ['/server.mjs', '/range.mjs', '/site-files.json', '/assets/pet-sleep-90.png']) { r = await fetch(base + p); ok(r.status === 404, `公网不得提供 ${p}`); }
  r = await fetch(base + '/', { method: 'POST' });
  ok(r.status === 405, '公网 POST 应返回 405');

  // 3) local server.mjs with fake VIDEO
  const video = path.join(tmp, 'fake.mp4');
  fs.writeFileSync(video, fakeVideo);
  base = await start(path.join(root, 'server.mjs'), { VIDEO: video });
  r = await fetch(base + '/ep01');
  ok(r.status === 200 && (await r.text()).includes('src="/video/01.mp4"'), '本机 /ep01 应返回播放器页面');
  for (const p of siteFiles) { r = await fetch(base + '/' + p); ok(r.status === 200, `本机 /${p} 应 200`); await r.arrayBuffer(); }
  r = await fetch(base + '/video/01.mp4', { headers: { range: 'bytes=100-199' } });
  ok(r.status === 206 && r.headers.get('content-range') === `bytes 100-199/${fakeVideo.length}` && (await slice(r, 100, 200)), '本机视频 Range 应返回 206 与正确正文');
  r = await fetch(base + '/video/01.mp4', { method: 'HEAD', headers: { range: 'bytes=0-99' } });
  ok(r.status === 200 && r.headers.get('content-length') === String(fakeVideo.length) && (await r.arrayBuffer()).byteLength === 0, '本机 HEAD 忽略 Range');
  r = await fetch(base + '/video/01.mp4', { headers: { range: 'bytes=-10' } });
  ok(r.status === 206 && (await slice(r, 4086, 4096)), '本机后缀 Range 应返回末尾 10 字节');
  r = await fetch(base + '/video/01.mp4', { headers: { range: 'bytes=999999-' } });
  ok(r.status === 416 && r.headers.get('content-range') === `bytes */${fakeVideo.length}`, '本机越界 Range 应返回 416');
  for (const range of ['bytes=abc', 'bytes=0-1,5-9', 'bytes=9-1']) {
    r = await fetch(base + '/video/01.mp4', { headers: { range } });
    ok(r.status === 200 && (await r.arrayBuffer()).byteLength === fakeVideo.length, `本机 Range ${range} 按 RFC 忽略，返回整文件 200`);
  }
  ok((await rawGet(base, { path: '/video/01.mp4', headers: { range: '' } })).statusCode === 200, '本机空 Range 头忽略，返回 200');
  ok((await rawGet(base, { path: 'http://[' })).statusCode === 400, '本机畸形请求目标返回 400 而不是崩溃');
  r = await fetch(base + '/ep01');
  ok(r.status === 200, '本机收到非法 Range 后服务仍存活'); await r.arrayBuffer();
  r = await fetch(base + '/video/01.mp4', { method: 'HEAD' });
  ok(r.status === 200 && r.headers.get('content-length') === String(fakeVideo.length) && (await r.arrayBuffer()).byteLength === 0, '本机视频 HEAD 应只返回长度不返回内容');
  // fetch 会规范化 ..，这里用原始请求行
  const raw = (await rawGet(base, { path: '/..%2fserver.mjs' })).statusCode;
  ok(raw === 404, '本机路径穿越应 404');
  for (const p of ['/nope.html', '/assets/pet-sleep-90.png', '/server.mjs', '/%E0%A4%A']) { r = await fetch(base + p); ok(r.status === 404, `本机 ${p} 应 404`); await r.arrayBuffer(); }

  console.log(`smoke: ${checks} 项断言通过`);
} finally {
  for (const c of children) c.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
