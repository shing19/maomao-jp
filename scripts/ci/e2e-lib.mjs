// 浏览器回归共用：起服务、结果收集、新建页面（可选桩掉 HEVC 检测，让 CI 里不能解 HEVC 的 Linux Chrome 也能播放灰屏测试视频）。
// e2e.mjs（播放页与界面）、e2e-paywall.mjs（付费墙）、e2e-ai.mjs（AI 对话）共用这一份，避免三份起服务逻辑漂移。
// 依赖：npm i --no-save playwright-core@1.65.2；ffmpeg；E2E_CHANNEL=chromium 可改用 Playwright 自带浏览器。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';

export const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
export const results = [];
export const check = (name, cond, detail = '') => results.push(`${cond ? 'PASS' : 'FAIL'} ${name}${cond ? '' : ' ' + detail}`);
export const children = [];
export const tmpDir = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));

let nextPort = 20000 + Math.floor(Math.random() * 20000);
// 子进程的输出留一小段尾巴：启动失败（端口被占、护栏报错）时要能在日志里看到原因，同时必须读走管道，否则输出写满会把子进程卡住
export async function start(script, env = {}, args = []) {
  const port = nextPort++;   // 每个服务端口不同，避免第二个服务没起来时请求落到第一个
  const child = spawn(process.execPath, [...args, script], { env: { ...process.env, PORT: String(port), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let tail = '';
  for (const out of [child.stdout, child.stderr]) out.on('data', (c) => { tail = (tail + c).slice(-4000); });
  children.push(child);
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`${script} 提前退出（PORT=${port}，退出码 ${child.exitCode}，信号 ${child.signalCode}）\n--- 子进程输出（最后 4000 字符）---\n${tail.trim() || '（无输出）'}`);
    try { await fetch(base + '/'); return base; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error(`${script} 未就绪`);
}
export const SQLITE = ['--experimental-sqlite', '--disable-warning=ExperimentalWarning'];

export function makeGreyVideo(dir, seconds = 1500) {
  const video = path.join(dir, 'test.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=320x180:r=5', '-f', 'lavfi', '-i', 'anullsrc=r=22050:cl=mono', '-t', String(seconds), '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '16k', '-movflags', '+faststart', video]);
  return video;
}
export const launch = () => chromium.launch({ channel: process.env.E2E_CHANNEL === 'chromium' ? undefined : 'chrome', headless: true, args: ['--no-proxy-server'] });

// 页面有 CSP（script-src 'self'），自己用 evaluate 轮询，不依赖 waitForFunction 的内部实现
export const until = async (page, fn, arg, timeout = 15000) => {
  const end = Date.now() + timeout;
  for (;;) {
    let ok = false; try { ok = await page.evaluate(fn, arg); } catch { /* 页面正在跳转：下一轮再试 */ }
    if (ok) return true;
    if (Date.now() > end) throw new Error('until 超时：' + String(fn).slice(0, 100));
    await new Promise((r) => setTimeout(r, 80));
  }
};
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// hevc: 'play'（默认）= 桩掉检测，认为能解 HEVC（测试视频其实是 H.264 灰屏，Chrome 照样能播）；'block' = 认为不能解；'native' = 不动
export async function newPage(browser, { viewport = { width: 1440, height: 900 }, hevc = 'play', ...ctxOpts } = {}) {
  const ctx = await browser.newContext({ viewport, ...ctxOpts });
  if (hevc === 'play') await ctx.addInitScript(() => { const o = HTMLMediaElement.prototype.canPlayType; HTMLMediaElement.prototype.canPlayType = function (t) { return /hvc1|hev1/.test(t) ? 'maybe' : o.call(this, t); }; });
  if (hevc === 'block') await ctx.addInitScript(() => { HTMLMediaElement.prototype.canPlayType = () => ''; Object.defineProperty(window, 'MediaSource', { value: undefined, configurable: true }); });
  const page = await ctx.newPage(), errs = [];
  page.on('console', (m) => m.type() === 'error' && errs.push(m.text())); page.on('pageerror', (e) => errs.push(String(e)));
  page.errs = errs; page.ctx = ctx;
  return page;
}
// 打开播放页并等字幕与知识卡渲染完
export async function watchPage(browser, base, opts = {}) {
  const p = await newPage(browser, opts);
  await p.goto(base + (opts.path ?? '/#/watch'));
  await until(p, () => window.__jpl?.st.status === 'ok' && document.querySelectorAll('#list .row').length > 100);
  return p;
}
export function finish(name, extra) {
  console.log(results.join('\n'));
  const failed = results.filter((r) => r.startsWith('FAIL')).length;
  console.log(`${name}: ${results.length - failed}/${results.length} 项通过`);
  return failed ? 1 : 0;
}
