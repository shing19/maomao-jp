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

// 跨仓库契约：在真实页面里执行伴读扩展的 snapshot()（消费方副本），验证主站满足它的期待
const consumer = fs.readFileSync(path.join(root, 'scripts/ci/contracts/jpl-now-consumer.js'), 'utf8');
async function jplNowContract(browser, base, label) {
  const p = await browser.newPage();
  await p.goto(base + '/ep01'); await p.waitForFunction(() => document.querySelector('#count').textContent.includes('知识卡'));
  const subs = JSON.parse(fs.readFileSync(path.join(root, 'data/subs.json'), 'utf8'));
  const snap = (t) => p.evaluate(([code, t]) => { const v = document.querySelector('#v'); v.pause(); v.currentTime = t; return new Function(code + '; return snapshot();')(); }, [consumer, t]);
  // 不等任何媒体事件就读：依赖 jpl:refresh 同步刷新
  const s = subs[4], mid = (s.start + s.end) / 2;
  const a = await snap(mid);
  const check = (name, cond, detail) => results.push(`${cond ? 'PASS' : 'FAIL'} [${label}·契约] ${name.replace('[契约] ', '')}${cond ? '' : ' ' + detail}`);
  check('[契约] 句中：ok、cue、起止、干净日文与 subs.json 一致', a.ok === true && a.cue === 5 && a.start === s.start && a.end === s.end && a.text === s.plain && a.episode === 'S01E01', JSON.stringify(a));
  const gi = subs.findIndex((x, i) => i + 1 < subs.length && subs[i + 1].start - x.end > 1.5);
  const b = await snap((subs[gi].end + subs[gi + 1].start) / 2);
  check('[契约] 两句之间的空隙：ok=false reason=gap', b.ok === false && b.reason === 'gap' && b.episode === 'S01E01', JSON.stringify(b));
  const n = subs.findIndex((x) => /^[♪~～\s]+$/.test(x.plain));
  if (n >= 0) { const c = await snap((subs[n].start + subs[n].end) / 2); check('[契约] 纯音乐符号句不对外发布', c.ok === false, JSON.stringify(c)); }
  const d = await snap(subs[100].start + 0.05);
  check('[契约] 跳转后立即读取即为新句（jpl:refresh 同步生效）', d.ok === true && d.cue === 101, JSON.stringify(d));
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

// M4：AI 对话面板（只测自带 Router：本机与公网包都没有后端，站内点数不可用，这正是公开站的真实状态）。
// 覆盖：页签、没打开面板时零 /api/ 请求、「站内点数暂不可用」→ 改用自己的 Router、测试连接、Key 只发给 Router 且不在任何发往本站的请求里、
// 流式回答、停止、CSP（回环 http 放行 / 其他明文 http 拦截）。回答来自 scripts/mock-router.mjs（和站内 mock 同一个本地 mock 模型）。
async function aiPanel(browser, base, label, routerBase, key) {
  const p = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const t = (name, cond, detail) => check(`[${label}·AI] ${name}`, cond, detail);
  const pageErrs = [], cspMsgs = [], reqs = [];
  p.on('pageerror', (e) => pageErrs.push(String(e))); p.on('console', (m) => /Content Security Policy/i.test(m.text()) && cspMsgs.push(m.text()));
  p.on('request', (r) => reqs.push({ url: r.url(), headers: r.headers(), post: r.postData() }));
  await p.goto(base + '/ep01'); await p.waitForFunction(() => document.querySelector('#count').textContent.includes('知识卡'));
  t('不打开 AI 页签时没有任何 /api/ 请求', !reqs.some((r) => r.url.includes('/api/')), JSON.stringify(reqs.filter((r) => r.url.includes('/api/')).map((r) => r.url)));
  await p.click('.item.card >> nth=0'); await p.waitForFunction(() => document.querySelector('#jpl-now').dataset.cue === '5'); await p.click('#b-play');
  await p.click('#tab-ai');
  t('页签切换：AI 面板显示、时间轴隐藏', await p.evaluate(() => !document.querySelector('#view-ai').hidden && document.querySelector('#timeline').hidden && document.querySelector('#tab-ai').getAttribute('aria-selected') === 'true'));
  await p.waitForFunction(() => document.querySelector('#ai-balance').textContent.includes('暂不可用'));
  t('没有后端时显示「站内点数暂不可用」', true);
  t('引用的是当前句 #5', (await p.textContent('#ai-quote-t')).includes('#5「緑青館に薬を届けてくれないか」'), await p.textContent('#ai-quote-t'));
  await p.fill('#ai-input', '为什么这里用「てくれないか」？'); await p.click('#ai-send');
  await p.waitForSelector('#ai-notice:not([hidden])');
  t('站内点数不可用时提问：给出「改用自己的 Router」，草稿保留，不发请求', (await p.textContent('#ai-notice')).includes('改用自己的 Router') && (await p.inputValue('#ai-input')).length > 0 && (await p.locator('.am').count()) === 0);
  await p.click('#ai-notice button:has-text("改用自己的 Router")');   // 不能用 text=：提示文字本身也含这几个字，会点到文字上 await p.waitForSelector('#ai-dlg[open]');
  t('设置框写清存储方式（只存本浏览器、不经猫猫服务器）', (await p.textContent('#ai-dlg')).includes('只保存在这台设备的浏览器里') && (await p.textContent('#ai-dlg')).includes('不会经过猫猫的服务器'));
  await p.fill('#rt-base', 'http://example.com/v1'); await p.fill('#rt-model', 'm'); await p.fill('#rt-key', key); await p.click('#rt-test');
  t('明文 http 的远程地址被校验拒绝', (await p.textContent('#rt-msg')).includes('https'), await p.textContent('#rt-msg'));
  await p.fill('#rt-base', routerBase); await p.fill('#rt-model', 'mock-router-model'); await p.click('#rt-test');
  await p.waitForFunction(() => document.querySelector('#rt-msg').textContent.includes('连接成功'), null, { timeout: 8000 });
  t('测试连接成功（回环 http 的 Router 被 CSP connect-src 放行）', true);
  const mark = reqs.length;
  await p.click('#rt-save'); await p.waitForFunction(() => !document.querySelector('#ai-dlg').open);
  t('Key 存在 localStorage', (await p.evaluate(() => localStorage.getItem('jpl.router'))).includes(key));
  await p.click('#ai-send'); await p.waitForSelector('.am.streaming');
  await p.waitForFunction(() => document.querySelector('#ai-send').textContent === '发送' && document.querySelector('.am:last-child').classList.contains('done'), null, { timeout: 15000 });
  const a = await p.locator('.am-a').last().textContent(), m = await p.locator('.am-m').last().textContent();
  t('流式回答完成，用到当前句，标「自己的 Router · 不扣点」', a.includes('緑青館に薬を届けてくれないか') && m.includes('自己的 Router · 不扣点'), a.slice(0, 40) + m);
  await p.fill('#ai-input', '[[mock:slow]] 再问一个'); await p.click('#ai-send');
  await p.waitForFunction(() => (document.querySelector('.am.streaming .am-a')?.textContent.length ?? 0) > 15);
  await p.click('#ai-send');
  await p.waitForFunction(() => document.querySelector('#ai-send').textContent === '发送' && document.querySelector('.am:last-child').classList.contains('stopped'));
  t('点停止：保留已出现的文字，标「已停止」，可以继续', (await p.locator('.am-a').last().textContent()).length > 5 && (await p.locator('.am-m').last().textContent()).includes('已停止'));
  const after = reqs.slice(mark), own = reqs.filter((r) => r.url.startsWith(base));
  t('Router 模式不请求 /api/', !after.some((r) => r.url.includes('/api/')), JSON.stringify(after.map((r) => r.url)));
  t('发往本站的所有请求里没有 Key，也没有 Authorization 头', !own.some((r) => JSON.stringify(r.headers).includes(key) || (r.post ?? '').includes(key) || r.url.includes(key) || r.headers.authorization));
  const sent = reqs.filter((r) => r.url.startsWith(routerBase) && r.post);
  t('Key 只发给了 Router 的 Authorization 头', sent.length >= 2 && sent.every((r) => r.headers.authorization === 'Bearer ' + key), String(sent.length));
  const blocked = await p.evaluate(() => new Promise((res) => { document.addEventListener('securitypolicyviolation', (e) => res(e.violatedDirective), { once: true }); fetch('http://192.0.2.1/x').catch(() => {}); setTimeout(() => res('none'), 3000); }));
  t('CSP 拦截非回环的明文 http（connect-src）', blocked === 'connect-src', blocked);
  t('无页面异常、无 CSP 违规', pageErrs.length === 0 && cspMsgs.every((m) => m.includes('192.0.2.1')), JSON.stringify([pageErrs, cspMsgs]));   // 只允许上面故意触发的那次拦截（控制台会记两条）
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
  await jplNowContract(browser, local, '本机');
  const routerKey = ['e2e', 'router', 'key', '4242'].join('-');
  const router = await start(path.join(root, 'scripts/mock-router.mjs'), { MOCK_ROUTER_KEY: routerKey });
  await aiPanel(browser, local, '本机', router + '/v1', routerKey);
  const pub = await start(path.join(pkg, 'server.mjs'));
  await run(browser, '公网包', pub, '/video/h264.mp4');
  await jplNowContract(browser, pub, '公网包');
  await aiPanel(browser, pub, '公网包', router + '/v1', routerKey);
} finally {
  await browser?.close();
  for (const c of children) c.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`e2e: ${results.length - failed}/${results.length} 项通过`);
process.exit(failed ? 1 : 0);
