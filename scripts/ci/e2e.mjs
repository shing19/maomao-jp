// CI 第 5 步：真实浏览器回归（本机 server.mjs 与 build.py 产物 + deploy/server.mjs 两个入口）。
// 视频用 ffmpeg 现生成的 25 分钟灰屏 H.264（约 0.5 MB，不进仓库）；浏览器默认用系统 Google Chrome。
// 公网包的 <source> 声明 HEVC，而 CI 的 Linux Chrome 不能解 HEVC：测控件时把 type 改成普通 mp4，让它播这份灰屏；HEVC 提示卡单独在 hevcGate() 里测。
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
  // 级别徽章、筛选、折叠、偏移（M1-a）
  const lvl = await p.evaluate(async () => {
    const cards = (await (await fetch('/data/cards.json')).json()).cards; const n4 = cards.filter((c) => c.level === 'N4').length, n5 = cards.filter((c) => c.level === 'N5').length;
    return { n4, n5, badges: document.querySelectorAll('.item.card .lv').length, first: document.querySelector('.item.card .lv').textContent };
  });
  t('每张知识卡都有级别徽章', lvl.badges === 164 && /^(N[1-5]|日常|其他)$/.test(lvl.first), JSON.stringify(lvl));
  const shown = () => p.evaluate(() => ({ li: [...document.querySelectorAll('#timeline li')].filter((l) => !l.hidden).length, subs: [...document.querySelectorAll('#timeline li:not([hidden]) .item.sub')].length, cards: [...document.querySelectorAll('#timeline li:not([hidden]) .item.card')].length, pins: [...document.querySelectorAll('#track .pin')].filter((x) => !x.hidden).length, folded: document.querySelectorAll('.item.card.folded').length, lv: localStorage.getItem('jpl.level'), fold: localStorage.getItem('jpl.fold') }));
  let sh = await shown();
  t('默认折叠 N5：N5 卡折叠成一行，其余展开', sh.folded === lvl.n5 && sh.cards === 164, JSON.stringify([sh, lvl.n5]));
  await p.click('.item.card.folded');
  t('点折叠的卡：展开并跳播', (await shown()).folded === lvl.n5 - 1 && (await p.evaluate(() => window.__jpl.v.currentTime)) > 0);
  await p.selectOption('#f-fold', 'n4'); sh = await shown();
  t('折叠 N5–N4：N5 与 N4 卡都折叠，选择存 jpl.fold', sh.folded === lvl.n5 + lvl.n4 && sh.fold === '"n4"', JSON.stringify(sh));
  await p.selectOption('#f-fold', 'none'); sh = await shown();
  t('不折叠：没有折叠的卡', sh.folded === 0);
  await p.selectOption('#f-level', 'N4'); sh = await shown();
  t('选 N4：只显示 N4 卡，字幕保留，pin 同步', sh.cards === lvl.n4 && sh.subs === 369 && sh.pins === lvl.n4 && sh.lv === '"N4"', JSON.stringify([sh, lvl.n4]));
  await p.reload(); await loaded();
  t('刷新后级别筛选仍是 N4、折叠仍是不折叠', (await p.inputValue('#f-level')) === 'N4' && (await p.inputValue('#f-fold')) === 'none' && (await shown()).cards === lvl.n4);
  await p.selectOption('#f-level', 'all'); sh = await shown();
  t('回到全部级别：字幕与卡都回来', sh.li === 369 + 164 && sh.pins === 164, JSON.stringify(sh));
  // 偏移：cards.json 带 video_offset_ms 时，卡片与字幕整体平移，且只在 offset_measured 不为 false 时生效
  const probe = async (patch) => {
    const q = await browser.newPage();
    await q.route('**/data/cards.json', async (r) => { const j = await (await r.fetch()).json(); await r.fulfill({ json: { ...j, ...patch } }); });
    await q.goto(base + '/ep01'); await q.waitForFunction(() => document.querySelector('#count').textContent.includes('知识卡'));
    const out = await q.evaluate(() => ({ card: +document.querySelector('.item.card').dataset.start, sub: window.__jpl.st.subs[4].start }));
    await q.close(); return out;
  };
  const base0 = await probe({}), plus = await probe({ video_offset_ms: -1050, offset_measured: true }), unmeasured = await probe({ video_offset_ms: -1050, offset_measured: false });
  t('video_offset_ms 平移卡片与字幕（−1050ms）', Math.abs(plus.card - (base0.card - 1.05)) < 0.002 && Math.abs(plus.sub - (base0.sub - 1.05)) < 0.002, JSON.stringify([base0, plus]));
  t('offset_measured:false 不应用偏移', unmeasured.card === base0.card && unmeasured.sub === base0.sub, JSON.stringify([base0, unmeasured]));
  await p.waitForFunction(() => document.querySelector('#v').readyState >= 1);
  const src = await p.evaluate(() => new URL(document.querySelector('#v').currentSrc).pathname);
  t(`入口正确（视频 ${videoPath}）`, src === videoPath, src);
  if (videoPath === '/video/hevc.mp4') {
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

// 不支持 HEVC 的浏览器不能黑屏：声明 HEVC 的公网包在 canPlayType 与 MediaSource 都不认时显示提示卡；
// 本机版视频加载失败（这里用缺失的文件）也显示；两种情况字幕和知识卡都照常出现
async function hevcGate(browser, pub, localMissing) {
  const ready = (p) => p.waitForFunction(() => document.querySelector('#count').textContent.includes('知识卡'));
  const q = await browser.newPage();
  await q.addInitScript(() => { HTMLMediaElement.prototype.canPlayType = () => ''; Object.defineProperty(window, 'MediaSource', { value: undefined, configurable: true }); });
  await q.goto(pub + '/ep01'); await ready(q);
  const card = await q.evaluate(() => { const c = document.querySelector('#hevc-card'); const r = c && c.getBoundingClientRect(); return c && { hidden: c.hidden, kind: c.dataset.kind, text: c.textContent, w: Math.round(r.width), h: Math.round(r.height), items: document.querySelectorAll('#timeline .item').length }; });
  check('[HEVC 提示卡] 不支持 HEVC：公网包显示提示卡并覆盖视频区', !!card && !card.hidden && card.kind === 'unsupported' && card.w > 200 && card.h > 100 && /Safari/.test(card.text) && /Chrome/.test(card.text), JSON.stringify(card));
  check('[HEVC 提示卡] 不支持 HEVC：字幕和知识卡照常渲染', card && card.items > 100, JSON.stringify(card));
  await q.screenshot({ path: path.join(tmp, 'hevc-card.png') });
  await q.close();
  const ok = await browser.newPage();   // 对照：能解 HEVC（不打桩）的页面里不该出现提示卡
  await ok.goto(pub + '/ep01'); await ready(ok);
  const supported = await ok.evaluate(() => !!(document.querySelector('#v').canPlayType('video/mp4; codecs="hvc1.1.6.L120.90, mp4a.40.2"') || (window.MediaSource && MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L120.90, mp4a.40.2"'))));
  const shown = await ok.evaluate(() => { const c = document.querySelector('#hevc-card'); return !!c && !c.hidden; });
  check('[HEVC 提示卡] 浏览器认 HEVC 时不出现提示卡（不认时必须出现）', supported ? !shown : shown, JSON.stringify({ supported, shown }));
  await ok.close();
  const e = await browser.newPage();
  await e.goto(localMissing + '/ep01'); await ready(e);
  await e.waitForSelector('#hevc-card:not([hidden])', { timeout: 10000 });
  check('[HEVC 提示卡] 视频加载失败：本机版也显示提示卡', await e.evaluate(() => document.querySelector('#hevc-card').dataset.kind === 'error'));
  await e.close();
}

let browser;
try {
  const video = path.join(tmp, 'test.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=gray:s=320x180:r=5', '-f', 'lavfi', '-i', 'anullsrc=r=22050:cl=mono', '-t', '1500', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '16k', '-movflags', '+faststart', video]);
  const pkg = path.join(tmp, 'pkg');
  execFileSync(process.env.PYTHON || 'python3', [path.join(root, 'deploy/build.py'), pkg], { stdio: 'inherit' });
  fs.mkdirSync(path.join(pkg, 'media')); fs.copyFileSync(video, path.join(pkg, 'media/hevc.mp4'));
  const pkgGate = path.join(tmp, 'pkg-gate');   // 原样构建（保留 HEVC type），给提示卡测试用
  execFileSync(process.env.PYTHON || 'python3', [path.join(root, 'deploy/build.py'), pkgGate], { stdio: 'inherit' });
  fs.mkdirSync(path.join(pkgGate, 'media')); fs.copyFileSync(video, path.join(pkgGate, 'media/hevc.mp4'));
  const idx = path.join(pkg, 'site/index.html'), html = fs.readFileSync(idx, 'utf8');
  const plain = html.replace(/ type='video\/mp4; codecs="hvc1[^']*'/, ' type="video/mp4"');
  if (plain === html) throw new Error('build.py 的 HEVC <source> 写法变了，e2e 要同步改');
  fs.writeFileSync(idx, plain);
  const channel = process.env.E2E_CHANNEL || 'chrome';
  browser = await chromium.launch(channel === 'chromium' ? {} : { channel });
  const local = await start(path.join(root, 'server.mjs'), { VIDEO: video });
  await run(browser, '本机', local, '/video/01.mp4');
  await slowData(browser, local);
  await jplNowContract(browser, local, '本机');
  const pub = await start(path.join(pkg, 'server.mjs'));
  await run(browser, '公网包', pub, '/video/hevc.mp4');
  await jplNowContract(browser, pub, '公网包');
  await hevcGate(browser, await start(path.join(pkgGate, 'server.mjs')), await start(path.join(root, 'server.mjs'), { VIDEO: path.join(tmp, 'missing/01.mp4') }));
} finally {
  await browser?.close();
  for (const c of children) c.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`e2e: ${results.length - failed}/${results.length} 项通过`);
process.exit(failed ? 1 : 0);
