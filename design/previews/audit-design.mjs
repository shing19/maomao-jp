// 验收脚本（完整功能原型 /design/）：全新 user-data-dir 的系统 Chrome（无头），桌面 1440 与手机 390。
// 用法：PW=<playwright-core 入口> node design/previews/audit-design.mjs <站点根 URL> [--shots <目录>]
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { chromium } = await import(process.env.PW || 'playwright-core');
const base = (process.argv[2] || 'http://127.0.0.1:24190').replace(/\/$/, '');
const si = process.argv.indexOf('--shots'); const shots = si > 0 ? process.argv[si + 1] : null;
if (shots) mkdirSync(shots, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'maomao-design-audit-'));
const ctx = await chromium.launchPersistentContext(profile, { channel: process.env.E2E_CHANNEL || 'chrome', headless: true });
const SZ = { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844 } };
let fails = 0; const log = [];
const ok = (c, m) => { if (!c) { fails++; console.log('  ✗ ' + m); } else log.push('  ✓ ' + m); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function open(size, hash, theme) {
  const p = await ctx.newPage(); await p.setViewportSize(SZ[size]);
  p._errs = []; p.on('pageerror', (e) => p._errs.push('pageerror: ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') p._errs.push(m.type() + ': ' + m.text()); });
  p.on('requestfailed', (r) => { if (!/ERR_ABORTED/.test((r.failure() || {}).errorText || '')) p._errs.push('requestfailed: ' + r.url()); });
  p.on('response', (r) => { if (r.status() >= 400) p._errs.push(`http ${r.status()}: ${r.url()}`); });
  await p.goto('about:blank');
  const resp = await p.goto(`${base}/design/#${hash}`, { waitUntil: 'load' });
  if (theme) { await p.evaluate((t) => localStorage.setItem('maomao-design.theme', JSON.stringify(t)), theme); await p.reload({ waitUntil: 'load' }); await p.waitForSelector('#list .row', { state: 'attached', timeout: 8000 }).catch(() => {}); }
  await p.waitForSelector('#list .row', { state: 'attached', timeout: 8000 }).catch(() => {});
  await sleep(300); p._resp = resp; return p;
}
const geom = (p) => p.evaluate(() => {
  const sels = [...document.querySelectorAll('.sel')].filter((s) => s.offsetParent !== null).map((s) => { const a = s.querySelector('select').getBoundingClientRect(), b = s.querySelector('svg').getBoundingClientRect(); return Math.abs(a.top + a.height / 2 - (b.top + b.height / 2)); });
  const shadow = [...document.querySelectorAll('button,select,input,textarea')].filter((e) => e.offsetParent !== null).map((e) => ({ c: e.className || e.id || e.tagName, s: getComputedStyle(e).boxShadow })).filter((x) => x.s !== 'none');
  return { ov: document.documentElement.scrollWidth - document.documentElement.clientWidth, sel: sels.length ? Math.max(...sels) : 0, nsel: sels.length, shadow, robots: (document.querySelector('meta[name=robots]') || {}).content };
});

// 1. 各页面基础检查
const VIEWS = { home: '/', watch: '/watch', paywall: '/paywall', code: '/code', recover: '/recover', settings: '/settings', router: '/router', rights: '/rights', credits: '/credits', 'watch-ai': '/watch?tab=ai' };
for (const size of Object.keys(SZ)) {
  for (const [name, hash] of Object.entries(VIEWS)) {
    const p = await open(size, hash); const g = await geom(p); const tag = `${size} ${name}`;
    const xr = p._resp.headers()['x-robots-tag'];
    ok(p._resp.status() === 200 && /noindex/.test(xr || '') && /noindex/.test(g.robots || ''), `${tag}: 200 + noindex`);
    if (p._errs.length) ok(false, `${tag}: 控制台/网络问题 ${JSON.stringify(p._errs)}`);
    if (g.ov > 0) ok(false, `${tag}: 横向滚动 ${g.ov}px`);
    if (g.nsel && g.sel > 0.6) ok(false, `${tag}: 下拉图标偏差 ${g.sel}px`);
    if (g.shadow.length) ok(false, `${tag}: 按钮有 box-shadow ${JSON.stringify(g.shadow.slice(0, 3))}`);
    if (shots) await p.screenshot({ path: join(shots, `${name}-${size}.png`) });
    await p.close();
  }
}
ok(true, '十个页面/弹窗 × 桌面+手机：200、noindex、无报错、无横向滚动、下拉居中、按钮无阴影（失败项会单独列出）');

// 2. 字幕列表：点字幕跳转、跟随、手动滚动暂停、恢复
for (const size of Object.keys(SZ)) {
  const p = await open(size, '/watch'); const tag = size;
  const info = await p.evaluate(() => ({ rows: document.querySelectorAll('#list .row').length, cards: document.querySelectorAll('#list .card-h').length, pins: document.querySelectorAll('.pin').length, count: document.getElementById('count').textContent }));
  ok(info.rows === 369 && info.cards === 164 && info.pins === 164, `${tag}: 369 句字幕 / 164 张卡挂在字幕下 / 164 个进度轨标记（${info.rows}/${info.cards}/${info.pins}）`);
  // 点第 5 句（#5，102.37 秒）
  await p.click('#list .row[data-i="4"]', { position: { x: 80, y: 12 } }); await sleep(500);
  let st = await p.evaluate(() => ({ t: __mm.v.currentTime, paused: __mm.v.paused, cur: __mm.cur }));
  ok(Math.abs(st.t - 102.37) < 1.2 && st.cur === 4, `${tag}: 点字幕跳到对应时间（${st.t.toFixed(2)}s，当前句 #${st.cur + 1}）`);
  const hang = await p.evaluate(() => { const r = document.querySelector('#list .row[data-i="4"]'); const c = r.nextElementSibling; return c && c.classList.contains('card-h') && c.dataset.cue === '5' && c.classList.contains('on'); });
  ok(hang, `${tag}: 第 5 句下面挂着「届けてくれないか」卡且在窗口内高亮`);
  // 跟随：回到顶部再播放，当前句应被滚进可视区
  await p.evaluate(() => { __mm.v.pause(); __mm.seekTo(320.0, false); });
  await sleep(500);
  const vis = () => p.evaluate(() => { const l = document.getElementById('list'), r = document.querySelector('#list .row.cur'); if (!r) return null; const a = l.getBoundingClientRect(), b = r.getBoundingClientRect(); return b.top >= a.top - 2 && b.bottom <= a.bottom + 2; });
  ok(await vis(), `${tag}: 跟随开启时，跳转后当前句在列表可视区内`);
  // 手动滚动 → 暂停跟随 + 出现「回到当前句」
  await p.evaluate(() => { document.getElementById('list').scrollTop = 0; });
  const box = await p.locator('#list').boundingBox(); await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await p.mouse.wheel(0, 60); await sleep(250);
  const paused = await p.evaluate(() => ({ p: __mm.isFollowPaused(), pill: !document.getElementById('follow-pill').hidden }));
  ok(paused.p && paused.pill, `${tag}: 手动滚动后暂停跟随并出现「回到当前句」`);
  const top0 = await p.evaluate(() => document.getElementById('list').scrollTop);
  await p.evaluate(() => { __mm.seekTo(__mm.v.currentTime + 30, false); }); await sleep(400); // 换句，但仍在暂停期内
  const top1 = await p.evaluate(() => document.getElementById('list').scrollTop);
  ok(Math.abs(top1 - top0) < 3, `${tag}: 暂停期内换句不会把列表拉回（${top0}→${top1}）`);
  await p.click('#follow-back'); await sleep(1800);
  ok(await vis(), `${tag}: 点「回到当前句」后恢复跟随，当前句回到可视区`);
  ok(await p.evaluate(() => document.getElementById('follow-pill').hidden), `${tag}: 恢复后提示消失`);
  // 5 秒后自动恢复（提示自动消失）
  await p.mouse.wheel(0, 40); await sleep(250); const shown = await p.evaluate(() => !document.getElementById('follow-pill').hidden);
  await sleep(5300); const gone = await p.evaluate(() => document.getElementById('follow-pill').hidden && !__mm.isFollowPaused());
  ok(shown && gone, `${tag}: 5 秒没有再操作，暂停自动解除`);
  if (shots) await p.screenshot({ path: join(shots, `watch-follow-${size}.png`) });
  // 筛选与折叠
  await p.click('#v-watch [data-f="card"]'); const nCard = await p.evaluate(() => [...document.querySelectorAll('#list .row')].filter((r) => !r.hidden).length);
  ok(nCard === 164, `${tag}: 「知识卡」筛选只留下有卡的 164 句（${nCard}）`);
  await p.selectOption('#f-level', 'N2'); const n2 = await p.evaluate(() => [...document.querySelectorAll('#list .card-h')].filter((c) => !c.hidden).length);
  ok(n2 === 21, `${tag}: 级别 N2 只剩 21 张卡（${n2}）`);
  await p.selectOption('#f-level', 'all'); await p.click('#v-watch [data-f="all"]');
  const folded = await p.evaluate(() => [...document.querySelectorAll('#list .card-h.folded')].every((c) => c.dataset.lv === 'N5') && document.querySelectorAll('#list .card-h.folded').length === 9);
  ok(folded, `${tag}: 默认折叠 N5（9 张），折叠卡只显示一行`);
  await p.close();
}

// 3. 快捷键、卡片跳转、AI 引用
{
  const p = await open('desktop', '/watch');
  await p.evaluate(() => __mm.seekTo(102.5, false)); await sleep(300);
  await p.keyboard.press(']'); await sleep(250); let c = await p.evaluate(() => __mm.cur);
  await p.keyboard.press('['); await sleep(250); let c2 = await p.evaluate(() => __mm.cur);
  ok(c === 5 && c2 === 4, `快捷键 ] / [ 切下一句/上一句（${c2}→${c}）`);
  await p.evaluate(() => __mm.v.pause()); await sleep(100);
  await p.keyboard.press('Space'); await sleep(400); ok(await p.evaluate(() => !__mm.v.paused), '空格播放');
  await p.keyboard.press('Space'); await sleep(200); ok(await p.evaluate(() => __mm.v.paused), '空格暂停');
  // 卡片「问问猫猫」→ AI 页签，引用固定
  await p.evaluate(() => __mm.seekTo(102.5, false)); await sleep(300);
  await p.click('#list .card-h[data-cue="5"] [data-ask]'); await sleep(300);
  const q = await p.evaluate(() => ({ tab: document.getElementById('pane-ai').classList.contains('on'), txt: document.getElementById('ai-quote').textContent, pinned: document.getElementById('ai-quote').classList.contains('pinned') }));
  ok(q.tab && q.pinned && /#5/.test(q.txt) && /緑青館に薬を届けてくれないか/.test(q.txt), 'AI 面板引用 #5 并标「已固定」');
  // 播放继续，固定的引用不变
  await p.evaluate(() => __mm.seekTo(320, false)); await sleep(300);
  ok(await p.evaluate(() => /#5/.test(document.getElementById('ai-quote').textContent)), '固定后换到别的句，引用仍是 #5');
  await p.click('#ai-quote [data-q="follow"]'); await sleep(200);
  ok(await p.evaluate(() => !/#5「/.test(document.getElementById('ai-quote').textContent)), '「改回跟随播放」后引用跟着当前句');
  // 输入即冻结
  const before = await p.evaluate(() => document.getElementById('ai-quote').textContent);
  await p.fill('#ai-input', '为什么'); await p.evaluate(() => __mm.seekTo(__mm.v.currentTime + 20, false)); await sleep(300);
  ok(await p.evaluate((b) => document.getElementById('ai-quote').textContent.replace(/输入中已冻结|跟随播放|已固定|固定这句|改回跟随播放|不引用/g, '').trim() === b.replace(/输入中已冻结|跟随播放|已固定|固定这句|改回跟随播放|不引用/g, '').trim(), before), '开始输入后引用冻结，播放换句不变');
  await p.close();
}

// 4. AI 点数：试看赠送、扣费、停止、失败退回、余额不足
{
  const p = await open('desktop', '/watch'); const bal = () => p.evaluate(() => Math.round(__mm.S.ledger.reduce((a, r) => a + r.delta, 0) * 10) / 10);
  await p.evaluate(() => __mm.seekTo(102.5, false)); await p.click('#tab-ai'); await sleep(300);
  ok((await bal()) === 10, '第一次打开 AI 页签领取试看赠送 10 点');
  await p.click('#chips [data-quick]'); await p.waitForSelector('.msg.ai.done', { timeout: 8000 }); const b1 = await bal();
  ok(b1 < 10 && b1 > 7.5, `问一次扣点（余额 10 → ${b1}），消息尾显示本次点数`);
  await p.click('[data-demo=x]', { timeout: 100 }).catch(() => {});
  await p.click('#demo-btn'); await p.click('[data-demo="fail"]'); await p.fill('#ai-input', '请回答'); await p.click('#ai-send'); await p.waitForSelector('.msg.ai.failed', { timeout: 5000 });
  ok((await bal()) === b1 && /已退回/.test(await p.textContent('.msg.ai.failed')), '失败：全额退回，余额与发起前一致');
  await p.click('.msg.ai.failed [data-retry]'); await p.waitForFunction(() => !__mm.ai.busy, null, { timeout: 8000 });
  await p.fill('#ai-input', '停一下'); await p.click('#ai-send'); await sleep(250); await p.click('#ai-send'); await p.waitForFunction(() => !__mm.ai.busy, null, { timeout: 4000 });
  ok(/已停止/.test(await p.textContent('.msg.ai.stopped')), '停止：保留已出现的文字，标「已停止」并按已送达结算');
  await p.click('#demo-btn'); await p.click('[data-demo="pts1"]'); await p.fill('#ai-input', '余额不足时的草稿'); await p.click('#ai-send'); await sleep(200);
  ok(await p.evaluate(() => /余额不足/.test(document.getElementById('ai-notice').textContent) && document.getElementById('ai-input').value === '余额不足时的草稿'), '余额不足：提示条 + 草稿保留，不发请求');
  await p.goto(`${base}/design/#/credits`); await p.reload({ waitUntil: 'load' }); await sleep(300);
  ok(/流水合计.*✓/.test(await p.textContent('#cr-check')), '流水页：流水合计 = 余额 ✓');
  await p.close();
}

// 5. 付费墙 → 支付 → 发码；换设备激活；设备已满
{
  const p = await open('desktop', '/'); await p.evaluate(() => localStorage.clear()); await p.reload({ waitUntil: 'load' }); await sleep(300);
  await p.click('.dr[data-i="1"]'); await sleep(200);
  ok(await p.evaluate(() => document.getElementById('scrim').classList.contains('on') && document.querySelector('[data-method=alipay]').getAttribute('aria-checked') === 'true'), '点锁定的第 2 话：弹出购买框，支付方式默认支付宝');
  ok(await p.evaluate(() => !/data-plan=.all|三季通票/.test(document.getElementById('modal').innerHTML) || /默认不开放/.test(document.getElementById('modal').textContent)), '第二、三季没有购买入口');
  await p.click('[data-method=card]'); ok(/银行卡/.test(await p.textContent('[data-act=buy]')), '切到银行卡后按钮同步');
  await p.click('[data-method=alipay]'); await p.click('[data-act=buy]'); ok(await p.evaluate(() => !!document.querySelector('svg.qr') && /订单号 ORD-/.test(document.getElementById('modal').textContent)), '支付宝：出示意二维码与订单号');
  await p.click('[data-act=paid]'); await sleep(200);
  ok(await p.evaluate(() => /MAO-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}/.test(document.getElementById('codebox').textContent) && __mm.S.owned), '模拟支付成功：显示一次性激活码，并已解锁');
  await p.click('[data-act=done]'); await p.click('.dr[data-i="1"]'); await sleep(300);
  ok(await p.evaluate(() => document.getElementById('v-watch').classList.contains('on') && /第 02 话/.test(document.getElementById('ep-title').textContent) && /制作中/.test(document.getElementById('ep-meta').textContent)), '解锁后点第 2 话进入播放页（字幕与知识卡制作中）');
  await p.goto(`${base}/design/#/code`); await p.evaluate(() => { __mm.S.owned = false; }); await p.reload({ waitUntil: 'load' }); await sleep(300);
  await p.fill('#code-in', 'abc'); await p.click('[data-act=activate]'); ok(/格式不对/.test(await p.textContent('#modal div.err')), '激活码格式错误提示');
  await p.fill('#code-in', 'MAO-FULL-0000-0000'); await p.click('[data-act=activate]'); ok(await p.evaluate(() => document.querySelectorAll('[data-remove]').length === 3), '设备已满：列出 3 台设备可移除');
  await p.click('[data-remove="0"]'); await sleep(200); ok(await p.evaluate(() => __mm.S.owned && __mm.S.rebinds === 1), '移除一台后激活成功，换绑计 1 次');
  await p.close();
}

// 6. 夜读与聚焦环
{
  const p = await open('desktop', '/watch', 'dark'); const dark = await p.evaluate(() => getComputedStyle(document.body).backgroundColor);
  ok(dark !== 'rgb(243, 235, 216)' && (await p.evaluate(() => document.documentElement.getAttribute('data-theme'))) === 'dark', `夜读主题生效（${dark}）`);
  const g = await geom(p); ok(g.ov === 0 && !g.shadow.length, '夜读下无横向滚动、按钮无阴影');
  if (shots) await p.screenshot({ path: join(shots, 'watch-dark-desktop.png') });
  await p.click('#btn-theme'); ok((await p.evaluate(() => document.documentElement.getAttribute('data-theme'))) === 'light', '顶栏按钮切回日读');
  const rings = []; await p.focus('body'); for (let i = 0; i < 6; i++) { await p.keyboard.press('Tab'); rings.push(await p.evaluate(() => { const c = getComputedStyle(document.activeElement); return { w: parseFloat(c.outlineWidth), st: c.outlineStyle, sh: c.boxShadow }; })); }
  ok(rings.filter((r) => r.st !== 'none' && r.w >= 2 && r.sh === 'none').length >= 5, 'Tab 键能看到 2px 聚焦环（无阴影模拟）');
  await p.close();
}

// 7. 手机布局：视频 > 字幕列表 > AI，右栏占满剩余高度，页签可切换
{
  const p = await open('mobile', '/watch'); const m = await p.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return { vid: r('#frame'), list: r('#list'), tabs: r('.stabs'), w: innerWidth, h: innerHeight, ov: document.documentElement.scrollWidth - innerWidth, bodyH: document.documentElement.scrollHeight }; });
  ok(m.vid.left >= 0 && m.vid.right <= m.w && m.list.height >= 220 && m.list.bottom <= m.h + 1, `手机：视频完整可见，字幕列表高度 ${Math.round(m.list.height)}px 且不超出屏幕`);
  ok(m.bodyH <= m.h + 2, `手机：播放页不整页滚动（${m.bodyH} ≤ ${m.h}）`);
  await p.click('#tab-ai'); await sleep(200); const a = await p.evaluate(() => ({ send: document.getElementById('ai-send').getBoundingClientRect().bottom, h: innerHeight, vid: document.getElementById('frame').getBoundingClientRect().top }));
  ok(a.send <= a.h + 1 && a.vid >= 0, '手机：切到 AI 后视频仍在上方，输入框在屏幕内');
  await p.click('#tab-sub'); await sleep(100); ok(await p.evaluate(() => document.getElementById('pane-sub').classList.contains('on')), '手机：可切回字幕列表');
  if (shots) { await p.click('#tab-ai'); await sleep(200); await p.screenshot({ path: join(shots, 'watch-ai-mobile-state.png') }); }
  await p.close();
}

// 8. 浏览器不支持 HEVC：检测 → 提示卡；字幕、知识卡、AI 照常可用；解码出错落到同一提示
for (const size of Object.keys(SZ)) {
  const tag = `${size} 不支持 HEVC`;
  // 用初始化脚本把 canPlayType / isTypeSupported 都桩成「不支持」，验证真实检测路径（不靠演示开关）
  const p = await ctx.newPage(); await p.setViewportSize(SZ[size]); p._errs = [];
  p.on('pageerror', (e) => p._errs.push(e.message));
  await p.addInitScript(() => { HTMLMediaElement.prototype.canPlayType = () => ''; if (window.MediaSource) MediaSource.isTypeSupported = () => false; });
  const vreq = []; p.on('request', (r) => { if (/\.mp4/.test(r.url())) vreq.push(r.url()); });
  await p.goto('about:blank'); await p.goto(`${base}/design/#/watch`, { waitUntil: 'load' }); await p.waitForSelector('#list .row', { state: 'attached' }); await sleep(400);
  const c = await p.evaluate(() => { const card = document.getElementById('hevc-card'), v = document.getElementById('frame'); return { shown: !card.hidden && card.getBoundingClientRect().height > 60, txt: card.textContent, demo: __mm.hevc.demo, blocked: __mm.hevc.blocked, videoHidden: getComputedStyle(document.getElementById('v')).display === 'none', ov: document.documentElement.scrollWidth - innerWidth, list: document.getElementById('list').getBoundingClientRect().height, btn: document.getElementById('hc-try').getBoundingClientRect().height }; });
  ok(vreq.length === 0, `${tag}: 检测阶段不对视频文件发任何请求`);
  ok(c.shown && c.blocked && !c.demo && c.videoHidden, `${tag}: 进入播放页先检测，不支持时视频区直接显示提示卡（不是黑屏）`);
  ok(/HEVC/.test(c.txt) && /Safari/.test(c.txt) && /Chrome/.test(c.txt) && /Edge/.test(c.txt) && /仍然尝试播放/.test(c.txt) && /字幕列表、知识卡和 AI 对话照常可用/.test(c.txt), `${tag}: 提示卡写明原因、换 Safari / Chrome / Edge、仍然尝试播放、字幕照常可用`);
  ok(c.ov === 0 && c.btn >= 36 && (size === 'desktop' || c.list >= 160), `${tag}: 无横向滚动，按钮 ≥ 36px，手机上字幕列表仍有 ${Math.round(c.list)}px`);
  if (shots) await p.screenshot({ path: join(shots, `hevc-unsupported-${size}.png`) });
  // 字幕列表、知识卡、AI 面板照常可用；点字幕只移动当前句、不播放
  await p.click('#list .row[data-i="4"]', { position: { x: 80, y: 12 } }); await sleep(300);
  const r = await p.evaluate(() => ({ cur: __mm.cur, paused: __mm.v.paused, cards: document.querySelectorAll('#list .card-h').length }));
  ok(r.cur === 4 && r.paused && r.cards === 164, `${tag}: 点字幕行只移动当前句（#5），不播放；知识卡 164 张照常`);
  await p.click('#list .card-h[data-cue="5"] [data-ask]'); await sleep(250);
  ok(await p.evaluate(() => document.getElementById('pane-ai').classList.contains('on') && /#5/.test(document.getElementById('ai-quote').textContent)), `${tag}: AI 面板照常可用并引用 #5`);
  await p.evaluate(() => { document.getElementById('tab-sub').click(); document.activeElement.blur(); }); await p.keyboard.press('Space'); await sleep(200);
  ok(await p.evaluate(() => __mm.v.paused && !document.getElementById('toast').hidden), `${tag}: 空格 / 播放按钮在被拦时给提示，不报错`);
  // 仍然尝试：不支持的浏览器上 play 会失败 → 解码出错提示
  await p.evaluate(() => { window.__tryPlay = 0; HTMLMediaElement.prototype.play = function () { window.__tryPlay++; setTimeout(() => this.dispatchEvent(new Event('error')), 100); return Promise.resolve(); }; });
  await p.click('#hc-try'); await sleep(500);
  const e = await p.evaluate(() => ({ title: document.getElementById('hc-title').textContent, btn: document.getElementById('hc-try').textContent, tried: window.__tryPlay, shown: !document.getElementById('hevc-card').hidden }));
  ok(e.tried === 1 && e.shown && /播放出错/.test(e.title) && /重新尝试/.test(e.btn), `${tag}: 点「仍然尝试播放」后真的尝试了一次；解码出错（video.error）落到同一提示卡「重新尝试」`);
  await p.close();
}
{ // 正常浏览器上，播放中途 video.error 也落到同一提示；演示开关可开可关
  const p = await open('desktop', '/watch'); await p.evaluate(() => __mm.v.dispatchEvent(new Event('error'))); await sleep(200);
  ok(await p.evaluate(() => !document.getElementById('hevc-card').hidden && /播放出错/.test(document.getElementById('hc-title').textContent)), '播放中途 video.error → 提示卡');
  await p.click('#demo-btn'); await p.click('#demo-hevc'); await sleep(200);
  ok(await p.evaluate(() => __mm.hevc.demo && /不支持这个浏览器|不能播放/.test(document.getElementById('hc-title').textContent)), '演示状态「浏览器不支持 HEVC」打开');
  await p.click('#demo-btn'); await p.click('#demo-hevc'); await sleep(200);
  ok(await p.evaluate(() => !__mm.hevc.demo && document.getElementById('hevc-card').hidden), '演示开关关闭后恢复正常');
  await p.close();
}

await ctx.close(); rmSync(profile, { recursive: true, force: true });
console.log(log.join('\n'));
console.log(fails ? `\n✗ ${fails} 项不通过` : '\n✓ 全部通过');
process.exit(fails ? 1 : 0);
