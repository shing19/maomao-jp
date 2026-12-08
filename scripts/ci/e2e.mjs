// CI 第 5 步：真实浏览器回归（本机 server.mjs 与 build.py 产物 + deploy/server.mjs 两个入口）。
// 视频用 ffmpeg 现生成的 25 分钟灰屏 H.264（约 0.5 MB，不进仓库）；浏览器默认用系统 Google Chrome（含 H.264）。
// 依赖：npm i --no-save playwright-core@1.65.2；ffmpeg；可用 E2E_CHANNEL=chromium 改用 Playwright 自带浏览器。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'maomao-e2e-'));
const children = [];
const results = [];
const check = (name, cond, detail = '') => results.push(`${cond ? 'PASS' : 'FAIL'} ${name}${cond ? '' : ' ' + detail}`);

let nextPort = 20000 + Math.floor(Math.random() * 20000);
async function start(script, env) {
  const port = nextPort++; // 两个入口端口不同，避免第二个服务没起来时请求落到第一个
  const child = spawn(process.execPath, [script], { env: { ...process.env, PORT: String(port), ...env }, stdio: 'ignore' });
  children.push(child);
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 50; i++) {
    if (child.exitCode !== null) throw new Error(`${script} 提前退出`);
    try { await fetch(base + '/'); return base; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error(`${script} 未就绪`);
}

async function run(browser, label, base, videoPath) {
  const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errs = [];
  p.on('console', (m) => m.type() === 'error' && errs.push(m.text())); p.on('pageerror', (e) => errs.push(String(e)));
  const t = (name, cond, detail) => check(`[${label}] ${name}`, cond, detail);
  const loaded = () => p.waitForFunction(() => document.querySelector('#count').textContent.includes('知识卡'));
  await p.goto(base + '/ep01'); await loaded();
  t('数据加载', (await p.textContent('#count')) === '369 句字幕 · 164 张知识卡');
  await p.waitForFunction(() => document.querySelector('#v').readyState >= 1);
  const src = await p.evaluate(() => new URL(document.querySelector('#v').currentSrc).pathname);
  t(`入口正确（视频 ${videoPath}）`, src === videoPath, src);
  if (videoPath === '/video/h264.mp4') {
    let same = true; try { await p.waitForFunction(() => document.querySelector('#v').readyState >= 1 && document.querySelector('#c-dl').href === document.querySelector('#v').currentSrc, null, { timeout: 5000 }); } catch { same = false; }
    t('公网包下载链接跟随 currentSrc', same);
  }
  const state = () => p.evaluate(() => ['#c-play', '#b-play'].map((s) => { const e = document.querySelector(s); return [e.dataset.state, e.getAttribute('aria-label'), e.title].join('/'); }).join(' '));
  // 等按钮重绘到期望状态（play/pause 事件异步触发），超时则返回当前值供断言报错
  const settle = async (want) => { try { await p.waitForFunction((w) => ['#c-play', '#b-play'].every((s) => document.querySelector(s).dataset.state === w), want, { timeout: 3000 }); } catch {} return state(); };
  const playingIs = async (want) => { try { await p.waitForFunction((w) => !document.querySelector('#v').paused === w, want, { timeout: 3000 }); return true; } catch { return false; } };
  await p.click('#b-play'); let st = await settle('playing');
  t('#b-play 播放，两个播放按钮同步', st === 'playing/暂停/暂停 playing/暂停/暂停', st);
  await p.click('#c-play'); st = await settle('paused');
  t('#c-play 暂停，两个播放按钮同步', st === 'paused/播放/播放 paused/播放/播放', st);
  await p.evaluate(() => document.activeElement.blur());
  await p.keyboard.press(' '); t('空格播放', await playingIs(true));
  await p.keyboard.press(' '); t('空格暂停', await playingIs(false));
  await p.click('#v'); t('点画面播放', await playingIs(true));
  await p.click('#v'); t('再点画面暂停', await playingIs(false));
  const menu = () => p.evaluate(() => [document.querySelector('#c-menu').hidden, document.querySelector('#player').classList.contains('menu-open'), document.querySelector('#c-more').getAttribute('aria-expanded'), document.activeElement.id].join(','));
  await p.hover('#player'); await p.click('#c-more'); t('更多菜单打开', (await menu()).startsWith('false,true,true'), await menu());
  await p.click('#c-menu [data-r="1.25"]'); t('选倍速后关菜单并回焦', (await menu()) === 'true,false,false,c-more', await menu());
  t('倍速生效并同步下拉框', await p.evaluate(() => document.querySelector('#v').playbackRate === 1.25 && document.querySelector('#rate').value === '1.25'));
  await p.click('#c-more'); await p.keyboard.press('Escape'); t('Esc 关菜单并回焦', (await menu()) === 'true,false,false,c-more', await menu());
  await p.click('#c-more'); await p.click('h1'); t('点外部关菜单', (await menu()).startsWith('true,false,false'), await menu());
  await p.hover('#player'); await p.click('#c-more');
  await p.evaluate(() => document.querySelector('#c-dl').addEventListener('click', (e) => e.preventDefault(), { once: true }));
  await p.click('#c-dl'); t('点下载项关菜单', (await menu()).startsWith('true,false,false'), await menu());
  await p.reload(); await loaded();
  t('刷新后保留倍速', await p.evaluate(() => document.querySelector('#v').playbackRate === 1.25));
  await p.click('.item.card >> nth=0'); await p.waitForFunction(() => document.querySelector('#jpl-now').dataset.cue === '5');
  const now = await p.evaluate(() => ({ ...document.querySelector('#jpl-now').dataset }));
  t('点卡跳播 + #jpl-now 对外契约', now.episode === 'S01E01' && now.cue === '5' && Number(now.start) > 0 && Number(now.end) > Number(now.start) && now.text.length > 0, JSON.stringify(now));
  t('知识卡与进度条标记高亮', await p.evaluate(() => !!document.querySelector('.item.card.cur') && !!document.querySelector('.pin.on')));
  await p.click('#b-play');
  t('无 console 错误（含 CSP 拦截）', errs.length === 0, JSON.stringify(errs));
  await p.close();
}

// 确定性复现加载竞态：卡片数据压到视频 loadedmetadata 之后才放行，全程不得有页面异常，之后能正常跳播
async function slowData(browser, base) {
  const p = await browser.newPage();
  const errs = []; p.on('pageerror', (e) => errs.push(String(e)));
  let release; const gate = new Promise((r) => { release = r; });
  await p.route('**/data/cards.json', async (route) => { await gate; await route.continue(); });
  await p.goto(base + '/ep01');
  await p.waitForFunction(() => document.querySelector('#v').readyState >= 1);
  // 数据未到时也要能播放/暂停，且两个按钮和时钟照常更新
  const ctl = () => p.evaluate(() => [document.querySelector('#v').paused, ...['#c-play', '#b-play'].map((s) => document.querySelector(s).getAttribute('aria-label')), document.querySelector('#clock').textContent.endsWith('/ 25:00')].join(','));
  const settleCtl = async (want) => { try { await p.waitForFunction((w) => { const pa = document.querySelector('#v').paused; return pa === w && ['#c-play', '#b-play'].every((s) => document.querySelector(s).dataset.state === (w ? 'paused' : 'playing')); }, want, { timeout: 3000 }); } catch {} return ctl(); };
  await p.click('#b-play'); let c = await settleCtl(false);
  check('[本机] 数据未到时播放：按钮显示暂停、时钟有时长', c === 'false,暂停,暂停,true', c);
  await p.click('#c-play'); c = await settleCtl(true);
  check('[本机] 数据未到时暂停：按钮显示播放', c === 'true,播放,播放,true', c);
  release();
  await p.waitForFunction(() => document.querySelector('#count').textContent.includes('知识卡'));
  await p.click('.item.card >> nth=0'); await p.waitForFunction(() => document.querySelector('#jpl-now').dataset.cue === '5');
  check('[本机] 视频元数据先于卡片数据到达：无页面异常且可跳播', errs.length === 0, JSON.stringify(errs));
  await p.close();
}

let browser;
try {
  const video = path.join(tmp, 'test.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=320x180:r=5', '-f', 'lavfi', '-i', 'anullsrc=r=22050:cl=mono', '-t', '1500', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '16k', '-movflags', '+faststart', video]);
  const pkg = path.join(tmp, 'pkg');
  execFileSync(process.env.PYTHON || 'python3', [path.join(root, 'deploy/build.py'), pkg, '--h264-only'], { stdio: 'inherit' });
  fs.mkdirSync(path.join(pkg, 'media')); fs.copyFileSync(video, path.join(pkg, 'media/h264.mp4'));
  const channel = process.env.E2E_CHANNEL || 'chrome';
  browser = await chromium.launch(channel === 'chromium' ? {} : { channel });
  const local = await start(path.join(root, 'server.mjs'), { VIDEO: video });
  await run(browser, '本机', local, '/video/01.mp4');
  await slowData(browser, local);
  await run(browser, '公网包', await start(path.join(pkg, 'server.mjs')), '/video/h264.mp4');
} finally {
  await browser?.close();
  for (const c of children) c.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`e2e: ${results.length - failed}/${results.length} 项通过`);
process.exit(failed ? 1 : 0);
