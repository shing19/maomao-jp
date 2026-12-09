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
async function start(script, env, args = []) {
  const port = nextPort++; // 两个入口端口不同，避免第二个服务没起来时请求落到第一个
  // 子进程的输出留一小段尾巴：启动失败（端口被占、护栏报错）时要能在日志里看到原因，同时必须读走管道，否则输出写满会把子进程卡住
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
  await p.click('#ai-notice button:has-text("改用自己的 Router")');   // 不能用 text=：提示文字本身也含这几个字，会点到文字上
  await p.waitForSelector('#ai-dlg[open]');   // 上一版把这句写在了注释后面，被吞掉了，等于没等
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

// M4：站内点数全链路（带后端的本机服务 + mock 模型）。试看领取 → 提问 → 流式 → 扣点 → 刷新恢复与对账 → 停止 → 失败/过滤退款 → 无 done 断线 →
// 流水页核对；另一个已激活的小额码：余额不足（草稿保留、无请求）→ 购买占位 → 改用自己的 Router（不扣点、无 /api/ai/chat、Key 不外泄）→ 换服务商不沿用旧 Key。
async function aiCredits(browser, base, dataEnv, routerBase, key) {
  const label = '本机+后端';
  const t = (name, cond, detail) => check(`[${label}·点数] ${name}`, cond, detail);
  const pts = (txt) => Number(/([\d.]+) 点/.exec(txt)?.[1]);
  const state = (p) => p.evaluate(() => fetch('/api/ai/state').then((r) => r.json()));
  const seekCue5 = async (p) => { await p.click('.item.card >> nth=0'); await p.waitForFunction(() => document.querySelector('#jpl-now').dataset.cue === '5'); await p.click('#b-play'); };
  const open = async (p) => { await p.goto(base + '/ep01'); await p.waitForFunction(() => document.querySelector('#count').textContent.includes('知识卡')); await seekCue5(p); await p.click('#tab-ai'); };
  const idle = (p) => p.waitForFunction(() => document.querySelector('#ai-send').textContent === '发送');
  const last = (p) => p.locator('.am').last();

  // ---- A：试看账号
  const p = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const pageErrs = []; p.on('pageerror', (e) => pageErrs.push(String(e)));
  await open(p);
  await p.waitForFunction(() => document.querySelector('#ai-balance').textContent.includes('试看赠送'));
  t('第一次打开：显示试看赠送 10 点，引用当前句 #5，标明演示模型', (await p.textContent('#ai-balance')).includes('10 点') && (await p.textContent('#ai-quote-t')).includes('#5「緑青館に薬を届けてくれないか」') && (await p.textContent('#ai-model-note')).includes('mock'));
  await p.click('#ai-quick .chip >> nth=0'); await p.waitForSelector('.am.streaming');
  await p.waitForFunction(() => (document.querySelector('.am.streaming .am-a')?.textContent.length ?? 0) > 12);
  t('流式：回复逐字出现，按钮变「停止」', (await p.textContent('#ai-send')) === '停止');
  await p.waitForFunction(() => /本次 [\d.]+ 点/.test(document.querySelector('.am.done .am-m')?.textContent ?? ''));
  let m = await last(p).locator('.am-m').textContent(); const a1 = await last(p).locator('.am-a').textContent(), c1 = pts(m), s1 = await state(p);
  t('回答用到当前句，显示「本次 X 点」，余额 = 10 − X', a1.includes('緑青館に薬を届けてくれないか') && c1 > 0 && Math.abs(s1.balance_milli / 1000 - (10 - c1)) < 0.06, `${m} ${s1.balance_milli}`);
  // 刷新恢复（B6）：流式中刷新，重开后半截文字还在、标「已中断」并对上服务端结算
  const bal1 = s1.balance_milli;
  await p.fill('#ai-input', '[[mock:slow]] 刷新测试'); await p.click('#ai-send');
  await p.waitForFunction(() => (document.querySelector('.am.streaming .am-a')?.textContent.length ?? 0) > 15);
  await p.waitForTimeout(500);   // 让节流的持久化落一次
  await p.reload(); await p.waitForFunction(() => document.querySelector('#count').textContent.includes('知识卡')); await p.click('#tab-ai');
  await p.waitForFunction(() => document.querySelector('.am:last-child')?.classList.contains('interrupted') && /已中断 · 已按已显示的内容结算 [\d.]+ 点/.test(document.querySelector('.am:last-child .am-m')?.textContent ?? ''), null, { timeout: 10000 });
  m = await last(p).locator('.am-m').textContent(); const s2 = await state(p);
  t('刷新对账后顶栏余额与服务端一致（settleRead 同步）', (await p.textContent('#ai-balance')).includes(`余额 ${(s2.balance_milli / 1000).toFixed(1)} 点`), `${await p.textContent('#ai-balance')} vs ${s2.balance_milli}`);
  t('刷新后：已收到的文字还在，标「已中断 · 已按已显示的内容结算 X 点」，余额与服务端一致', (await last(p).locator('.am-a').textContent()).length > 5 && Math.abs((bal1 - s2.balance_milli) / 1000 - pts(m)) < 0.06 && pts(m) > 0, `${m} ${bal1}->${s2.balance_milli}`);
  // 停止
  const bal2 = s2.balance_milli;
  await p.fill('#ai-input', '[[mock:slow]] 停止测试'); await p.click('#ai-send');
  await p.waitForFunction(() => (document.querySelector('.am.streaming .am-a')?.textContent.length ?? 0) > 15);
  await p.click('#ai-send'); await p.waitForFunction(() => /已停止 · 本次 [\d.]+ 点/.test(document.querySelector('.am:last-child .am-m')?.textContent ?? ''), null, { timeout: 10000 });
  const s3 = await state(p); m = await last(p).locator('.am-m').textContent();
  t('停止：保留已出现的文字，只扣已送达部分，余额 = 之前 − 本次，按钮恢复', Math.abs((bal2 - s3.balance_milli) / 1000 - pts(m)) < 0.06 && pts(m) > 0 && (await p.textContent('#ai-send')) === '发送', `${m}`);
  // 失败 / 内容过滤：全额退回，余额逐毫点不变
  for (const [mark, why] of [['[[mock:fail]]', '首个 token 前失败'], ['[[mock:filter]]', '内容过滤（上游报了 usage 也不扣）']]) {
    const before = (await state(p)).balance_milli; const n = await p.locator('.am.failed').count();
    await p.fill('#ai-input', `${mark} 退款测试`); await p.click('#ai-send');
    await p.waitForFunction((k) => document.querySelectorAll('.am.failed').length > k && document.querySelector('#ai-send').textContent === '发送', n);
    await p.waitForFunction(() => /已退回 [\d.]+ 点/.test(document.querySelector('.am:last-child .am-m')?.textContent ?? ''));
    t(`${why}：「出错了，已退回 X 点」，余额与发起前逐毫点相同`, (await state(p)).balance_milli === before);
    t(`${why}：错误提示条还在（带「重试」），没有被「还剩 X 点」覆盖（余额 < 20 点的试看用户都会触发低余额条）`, await p.evaluate(() => { const n = document.querySelector('#ai-notice'); return !n.hidden && n.textContent.includes('重试') && !n.textContent.includes('约够'); }));
  }
  // 无 done 的断线（B6）：流被代理截断，不能标成「完成」
  await p.route('**/api/ai/chat', (route) => route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'event: meta\ndata: {"request_id":"r_cut","model":"x","hold_milli":1000,"balance_milli":9000}\n\nevent: delta\ndata: {"text":"半截回答"}\n\n' }));
  await p.fill('#ai-input', '断线测试'); await p.click('#ai-send'); await idle(p);
  t('SSE 没有 done 就 EOF：消息标「已中断」且有重试，不是「完成」', await p.evaluate(() => { const li = document.querySelector('.am:last-child'); return li.classList.contains('interrupted') && !li.classList.contains('done') && li.textContent.includes('半截回答') && !!li.querySelector('.am-retry'); }));
  await p.unroute('**/api/ai/chat');
  // 流水页
  await p.goto(base + '/credits.html'); await p.waitForSelector('#cr-table:not([hidden])');
  const body = await p.textContent('#cr-body');
  t('流水页：已完成、已中断、失败退回各有一行，「流水合计 = 余额 ✓」', (await p.textContent('#cr-check')).includes('✓') && body.includes('已完成') && body.includes('已中断') && body.includes('失败，已全额退回'), await p.textContent('#cr-check'));
  const csp = await (await fetch(base + '/credits.html')).headers.get('content-security-policy');
  t('流水页的 CSP connect-src 只有 self', /connect-src 'self';/.test(csp), csp);
  t('A 页无页面异常', pageErrs.length === 0, JSON.stringify(pageErrs)); await p.close();

  // ---- B：只有 0.5 点的激活码
  const issuedRaw = execFileSync(process.execPath, ['--experimental-sqlite', '--disable-warning=ExperimentalWarning', path.join(root, 'server/admin.mjs'), 'issue', '--seasons', '1', '--points', '0.5'], { env: { ...process.env, ...dataEnv } }).toString();
  const issued = JSON.parse(issuedRaw.slice(issuedRaw.indexOf('{\n')));   // 前面可能有结构化日志行
  const q = await browser.newPage({ viewport: { width: 1280, height: 860 } }); const reqs = [];
  q.on('request', (r) => reqs.push({ url: r.url(), headers: r.headers(), post: r.postData() }));
  await q.goto(base + '/ep01'); await q.waitForFunction(() => document.querySelector('#count').textContent.includes('知识卡'));
  t('激活码可用（/api/activate 200）', (await q.evaluate((code) => fetch('/api/activate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) }).then((r) => r.status), issued.code)) === 200);
  await q.reload(); await q.waitForFunction(() => document.querySelector('#count').textContent.includes('知识卡')); await seekCue5(q); await q.click('#tab-ai');
  await q.waitForFunction(() => document.querySelector('#ai-balance').textContent.includes('余额 0.5'));
  const DRAFT = '为什么这里用「てくれないか」？'; const chats0 = reqs.filter((r) => r.url.endsWith('/api/ai/chat')).length;
  await q.fill('#ai-input', DRAFT); await q.click('#ai-send'); await q.waitForSelector('#ai-notice:not([hidden])');
  const nt = await q.textContent('#ai-notice');
  t('余额不足：提示「本次约需 X 点，你还有 0.5 点」，三个按钮；草稿原样保留；没有 /api/ai/chat 请求', /余额不足：本次约需 [\d.]+ 点，你还有 0\.5 点/.test(nt) && ['购买点数', '改用自己的 Router', '取消'].every((x) => nt.includes(x)) && (await q.inputValue('#ai-input')) === DRAFT && reqs.filter((r) => r.url.endsWith('/api/ai/chat')).length === chats0, nt);
  await q.click('#ai-notice button:has-text("购买点数")'); await q.waitForSelector('#buy-dialog[open]'); await q.click('#buy-close');
  t('购买点数：弹出占位购买框（M3 接管 jpl:buy 事件）', !(await q.evaluate(() => document.querySelector('#buy-dialog').open)));
  const ledger0 = (await q.evaluate(() => fetch('/api/credits').then((r) => r.json()))).items.length, bal0 = (await state(q)).balance_milli;
  await q.click('#ai-notice button:has-text("改用自己的 Router")'); await q.waitForSelector('#ai-dlg[open]');
  await q.fill('#rt-base', routerBase); await q.fill('#rt-model', 'mock-router-model'); await q.fill('#rt-key', key); await q.click('#rt-test');
  await q.waitForFunction(() => document.querySelector('#rt-msg').textContent.includes('连接成功'), null, { timeout: 8000 });
  const mark = reqs.length; await q.click('#rt-save'); await q.waitForFunction(() => !document.querySelector('#ai-dlg').open);
  t('保存后：使用自己的 Router · 不扣点；草稿还在', (await q.textContent('#ai-balance')).includes('使用自己的 Router · 不扣点') && (await q.inputValue('#ai-input')) === DRAFT);
  await q.click('#ai-send'); await q.waitForFunction(() => document.querySelector('#ai-send').textContent === '发送' && document.querySelector('.am:last-child')?.classList.contains('done'), null, { timeout: 15000 });
  t('Router 回答完成，标「自己的 Router · 不扣点」', (await last(q).locator('.am-m').textContent()).includes('自己的 Router · 不扣点') && (await last(q).locator('.am-a').textContent()).includes('緑青館'));
  const after = reqs.slice(mark);
  t('不扣点：余额与流水条数都不变；Router 模式没有 /api/ai/chat 请求，也没有 /api/ai/state', (await state(q)).balance_milli === bal0 && (await q.evaluate(() => fetch('/api/credits').then((r) => r.json()))).items.length === ledger0 && !after.some((r) => /\/api\/ai\/(chat|state)/.test(r.url)), JSON.stringify(after.map((r) => r.url)));
  const own = reqs.filter((r) => r.url.startsWith(base));
  t('发往本站的请求里没有 Key，也没有 Authorization 头', !own.some((r) => JSON.stringify(r.headers).includes(key) || (r.post ?? '').includes(key) || r.url.includes(key) || r.headers.authorization));
  // B4：换服务商（不同来源）而密码框留空——不能把旧 Key 发给新地址
  const other = routerBase.replace('127.0.0.1', 'localhost'); const m0 = reqs.length;
  await q.click('#ai-settings'); await q.waitForSelector('#ai-dlg[open]'); await q.fill('#rt-base', other); await q.fill('#rt-key', ''); await q.click('#rt-test');
  t('换了服务商而没重填 Key：提示「请填写 API Key」，不会向新地址发任何请求', (await q.textContent('#rt-msg')).includes('请填写 API Key') && !reqs.slice(m0).some((r) => r.url.startsWith(other.replace('/v1', ''))), await q.textContent('#rt-msg'));
  t('Key 输入框提示「换了服务商：请重新填写」', (await q.getAttribute('#rt-key', 'placeholder')).includes('换了服务商'));
  await q.close();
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
  const routerKey = ['e2e', 'router', 'key', '4242'].join('-');
  const router = await start(path.join(root, 'scripts/mock-router.mjs'), { MOCK_ROUTER_KEY: routerKey });
  await aiPanel(browser, local, '本机', router + '/v1', routerKey);
  const dataDir = path.join(tmp, 'data'); fs.mkdirSync(dataDir);
  const dataEnv = { MAOMAO_DATA_DIR: dataDir };
  const withApi = await start(path.join(root, 'server.mjs'), { VIDEO: video, ...dataEnv }, ['--experimental-sqlite', '--disable-warning=ExperimentalWarning']);
  await aiCredits(browser, withApi, dataEnv, router + '/v1', routerKey);
  const pub = await start(path.join(pkg, 'server.mjs'));
  await run(browser, '公网包', pub, '/video/hevc.mp4');
  await jplNowContract(browser, pub, '公网包');
  await hevcGate(browser, await start(path.join(pkgGate, 'server.mjs')), await start(path.join(root, 'server.mjs'), { VIDEO: path.join(tmp, 'missing/01.mp4') }));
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
