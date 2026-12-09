// CI 第 5 步：真实浏览器回归——播放页与界面（本机 server.mjs 与 deploy/build.py 公网包两个入口）。
// 视频用 ffmpeg 现生成的 25 分钟灰屏 H.264（约 0.5 MB，不进仓库）；浏览器默认用系统 Google Chrome。
// 视频只有 HEVC，而 CI 的 Linux Chrome 不能解 HEVC：测播放与控件时用 newPage 的 hevc:'play' 桩掉检测（灰屏其实是 H.264，照样能播）；
// 「不支持 HEVC 的提示卡」单独在 hevcGate() 里用 hevc:'block' 测。付费墙见 e2e-paywall.mjs，AI 对话见 e2e-ai.mjs。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { root, results, check, children, tmpDir, start, makeGreyVideo, launch, until, sleep, newPage, watchPage, finish } from './e2e-lib.mjs';

const tmp = tmpDir('maomao-e2e-');
const consumer = fs.readFileSync(path.join(root, 'scripts/ci/contracts/jpl-now-consumer.js'), 'utf8');
const cur = (p) => p.evaluate(() => window.__jpl.v.currentTime);
const playingIs = (p, want) => until(p, (w) => !window.__jpl.v.paused === w, want, 4000).then(() => true, () => false);

// ---------- 播放页：数据、级别、折叠、偏移、控件、快捷键、知识卡跳播、#jpl-now ----------
async function run(browser, label, base, videoPath) {
  const p = await watchPage(browser, base);
  const t = (name, cond, detail) => check(`[${label}] ${name}`, cond, detail);
  t('数据加载', (await p.textContent('#ep-meta')) === '369 句字幕 · 164 张知识卡' && (await p.textContent('#count')) === '369 · 164');
  const lvl = await p.evaluate(async () => {
    const cards = (await (await fetch('/data/cards.json')).json()).cards; const n4 = cards.filter((c) => c.level === 'N4').length, n5 = cards.filter((c) => c.level === 'N5').length;
    return { n4, n5, badges: document.querySelectorAll('.card-h .lv').length, first: document.querySelector('.card-h .lv').textContent };
  });
  t('每张知识卡都有级别徽章', lvl.badges === 164 && /^(N[1-5]|日常|其他)$/.test(lvl.first), JSON.stringify(lvl));
  const shown = () => p.evaluate(() => ({ rows: [...document.querySelectorAll('#list .row')].filter((r) => !r.hidden).length, cards: [...document.querySelectorAll('#list .card-h')].filter((c) => !c.hidden).length, folded: [...document.querySelectorAll('#list .card-h.folded')].filter((c) => !c.hidden).length, pins: [...document.querySelectorAll('.pin')].filter((x) => !x.hidden).length, fold: localStorage.getItem('jpl.fold'), lv: localStorage.getItem('jpl.level') }));
  let sh = await shown();
  t('默认折叠 N5：N5 卡折叠成一行，其余展开', sh.folded === lvl.n5 && sh.cards === 164, JSON.stringify([sh, lvl.n5]));
  await p.click('.card-h.folded');
  t('点折叠的卡：展开并跳播', (await shown()).folded === lvl.n5 - 1 && (await cur(p)) > 0);
  await p.selectOption('#f-fold', 'n5n4'); sh = await shown();
  t('折叠 N5–N4：N5 与 N4 卡都折叠，选择存 jpl.fold，已展开的卡回到折叠', sh.folded === lvl.n5 + lvl.n4 && sh.fold === '"n5n4"', JSON.stringify(sh));
  await p.selectOption('#f-fold', 'off'); sh = await shown();
  t('不折叠：没有折叠的卡', sh.folded === 0);
  await p.selectOption('#f-level', 'N4'); sh = await shown();
  t('选 N4：只显示 N4 卡，字幕保留，进度轨标记同步', sh.cards === lvl.n4 && sh.rows === 369 && sh.pins === lvl.n4 && sh.lv === '"N4"', JSON.stringify([sh, lvl.n4]));
  await p.reload(); await until(p, () => window.__jpl?.st.status === 'ok');
  t('刷新后级别筛选仍是 N4、折叠仍是不折叠', (await p.inputValue('#f-level')) === 'N4' && (await p.inputValue('#f-fold')) === 'off' && (await shown()).cards === lvl.n4);
  await p.selectOption('#f-level', 'all'); sh = await shown();
  t('回到全部级别：字幕与卡都回来', sh.rows === 369 && sh.cards === 164 && sh.pins === 164, JSON.stringify(sh));
  await p.click('[data-f=card]'); sh = await shown();
  t('「知识卡」筛选 = 只保留有卡的那些字幕行（164 句），卡挂在行下', sh.rows === 164 && sh.cards === 164, JSON.stringify(sh));
  await p.click('[data-f=sub]'); sh = await shown();
  t('「字幕」筛选：卡全部隐藏，字幕 369 句', sh.rows === 369 && sh.cards === 0, JSON.stringify(sh));
  await p.click('[data-f=all]');
  t('知识卡挂在所属字幕正下方（每张卡的上一个兄弟是同一句的行）', await p.evaluate(() => [...document.querySelectorAll('#list .card-h')].every((c) => c.previousElementSibling?.classList.contains('row') && c.previousElementSibling.dataset.cue === c.dataset.cue)));
  // 偏移：cards.json 带 video_offset_ms 时，卡片与字幕整体平移，且只在 offset_measured 不为 false 时生效
  const probe = async (patch) => {
    const q = await newPage(browser);
    await q.route('**/data/cards.json', async (r) => { const j = await (await r.fetch()).json(); await r.fulfill({ json: { ...j, ...patch } }); });
    await q.goto(base + '/#/watch'); await until(q, () => window.__jpl?.st.status === 'ok');
    const out = await q.evaluate(() => ({ card: +document.querySelector('.card-h').dataset.start, sub: window.__jpl.st.subs[4].start }));
    await q.ctx.close(); return out;
  };
  const base0 = await probe({}), plus = await probe({ video_offset_ms: -1050, offset_measured: true }), unmeasured = await probe({ video_offset_ms: -1050, offset_measured: false });
  t('video_offset_ms 平移卡片与字幕（−1050ms）', Math.abs(plus.card - (base0.card - 1.05)) < 0.002 && Math.abs(plus.sub - (base0.sub - 1.05)) < 0.002, JSON.stringify([base0, plus]));
  t('offset_measured:false 不应用偏移', unmeasured.card === base0.card && unmeasured.sub === base0.sub, JSON.stringify([base0, unmeasured]));
  await until(p, () => document.querySelector('#v').readyState >= 1);
  const src = await p.evaluate(() => new URL(document.querySelector('#v').currentSrc).pathname);
  t(`视频地址是 ${videoPath}（HEVC 检测通过后才设置 src）`, src === videoPath, src);
  t('下载链接跟随视频地址', await p.evaluate(() => new URL(document.querySelector('#c-dl').href).pathname === new URL(document.querySelector('#v').currentSrc).pathname));
  const state = () => p.evaluate(() => ['#c-play', '#b-play'].map((s) => { const e = document.querySelector(s); return [e.dataset.state, e.getAttribute('aria-label'), e.title].join('/'); }).join(' '));
  const settle = async (want) => { try { await until(p, (w) => ['#c-play', '#b-play'].every((s) => document.querySelector(s).dataset.state === w), want, 3000); } catch { /* 返回当前值供断言报错 */ } return state(); };
  await p.click('#b-play'); let st = await settle('playing');
  t('#b-play 播放，两个播放按钮同步', st === 'playing/暂停/暂停 playing/暂停/暂停', st);
  await p.click('#c-play'); st = await settle('paused');
  t('#c-play 暂停，两个播放按钮同步', st === 'paused/播放/播放 paused/播放/播放', st);
  await p.evaluate(() => document.activeElement.blur());
  await p.keyboard.press(' '); t('空格播放', await playingIs(p, true));
  await p.keyboard.press(' '); t('空格暂停', await playingIs(p, false));
  await p.click('#v'); t('点画面播放', await playingIs(p, true));
  await p.click('#v'); t('再点画面暂停', await playingIs(p, false));
  const menu = () => p.evaluate(() => [document.querySelector('#c-menu').hidden, document.querySelector('#player').classList.contains('menu-open'), document.querySelector('#c-more').getAttribute('aria-expanded'), document.activeElement.id].join(','));
  await p.hover('#player'); await p.click('#c-more'); t('更多菜单打开', (await menu()).startsWith('false,true,true'), await menu());
  await p.click('#c-menu [data-r="1.25"]'); t('选倍速后关菜单并回焦', (await menu()) === 'true,false,false,c-more', await menu());
  t('倍速生效并同步下拉框', await p.evaluate(() => document.querySelector('#v').playbackRate === 1.25 && document.querySelector('#rate').value === '1.25'));
  await p.click('#c-more'); await p.keyboard.press('Escape'); t('Esc 关菜单并回焦', (await menu()) === 'true,false,false,c-more', await menu());
  await p.click('#c-more'); await p.click('.crumb .t'); t('点外部关菜单', (await menu()).startsWith('true,false,false'), await menu());
  await p.hover('#player'); await p.click('#c-more');
  await p.evaluate(() => document.querySelector('#c-dl').addEventListener('click', (e) => e.preventDefault(), { once: true }));
  await p.click('#c-dl'); t('点下载项关菜单', (await menu()).startsWith('true,false,false'), await menu());
  await p.reload(); await until(p, () => window.__jpl?.st.status === 'ok');
  t('刷新后保留倍速', await p.evaluate(() => document.querySelector('#v').playbackRate === 1.25 && document.querySelector('#rate').value === '1.25'));
  // 快捷键：[ ] 上下一句、R 重听
  await p.click('#list .row >> nth=40'); await until(p, () => window.__jpl.tl.curI === 40);
  await p.evaluate(() => document.activeElement.blur()); await p.keyboard.press(']');
  t('快捷键 ] 下一句', await until(p, () => window.__jpl.tl.curI === 41, null, 3000).then(() => true, () => false));
  await p.keyboard.press('['); await p.keyboard.press('['); t('快捷键 [ 上一句', await until(p, () => window.__jpl.tl.curI === 39, null, 3000).then(() => true, () => false));
  await p.keyboard.press('r'); t('快捷键 R 重听本句：回到本句起点', await until(p, () => Math.abs(window.__jpl.v.currentTime - window.__jpl.st.subs[39].start) < 1.2, null, 3000).then(() => true, () => false));
  await p.click('#b-next'); t('按钮「下一句」', await until(p, () => window.__jpl.tl.curI === 40, null, 3000).then(() => true, () => false));
  await p.click('#b-prev'); t('按钮「上一句」', await until(p, () => window.__jpl.tl.curI === 39, null, 3000).then(() => true, () => false));
  await p.click('#b-replay'); t('按钮「重听本句」', await until(p, () => Math.abs(window.__jpl.v.currentTime - window.__jpl.st.subs[39].start) < 1.2, null, 3000).then(() => true, () => false));
  // 点知识卡跳播 + #jpl-now 对外契约
  await p.click('#list .card-h >> nth=0'); await until(p, () => document.querySelector('#jpl-now').dataset.cue === '5');
  const now = await p.evaluate(() => ({ ...document.querySelector('#jpl-now').dataset }));
  t('点卡跳播 + #jpl-now 对外契约', now.episode === 'S01E01' && now.cue === '5' && Number(now.start) > 0 && Number(now.end) > Number(now.start) && now.text.length > 0, JSON.stringify(now));
  t('知识卡与进度条标记高亮', await p.evaluate(() => !!document.querySelector('.card-h.cur') && !!document.querySelector('.pin.on')));
  t('当前句卡片显示当前句', (await p.evaluate(() => { const n = document.querySelector('#cur-ja').cloneNode(true); n.querySelectorAll('rt').forEach((x) => x.remove()); return n.textContent; })).includes('緑青館に薬を届けてくれないか') && (await p.textContent('#cur-k')).includes('#5'));
  // 标记很密、会互相遮挡：点屏幕上这个位置，实际命中的是最上面那个标记，跳到的就该是它
  const pin = await p.evaluate(() => { const e = document.querySelectorAll('.pin')[10], r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, top = document.elementFromPoint(x, y); return { x, y, t: +top.dataset.t, isPin: top.classList.contains('pin') }; });
  await p.mouse.click(pin.x, pin.y); t('点进度轨标记：跳到那张卡的起点', pin.isPin && await p.evaluate((tt) => Math.abs(window.__jpl.v.currentTime - tt) < 1.5, pin.t), JSON.stringify(pin));
  await p.click('#b-play');
  t('无 console 错误（含 CSP 拦截）', p.errs.length === 0, JSON.stringify(p.errs));
  await p.ctx.close();
}

// ---------- 字幕列表跟随：自动滚动、点击跳转、手动滚动暂停、5 秒恢复、拖进度条恢复、关闭跟随 ----------
async function followTests(browser, base) {
  const t = (name, cond, detail) => check(`[字幕跟随] ${name}`, cond, detail);
  const info = (p) => p.evaluate(() => { const l = document.querySelector('#list'), r = document.querySelector('.row.cur'), lb = l.getBoundingClientRect(), rb = r?.getBoundingClientRect(); return { top: Math.round(l.scrollTop), cur: window.__jpl.tl.curI, inView: !!rb && rb.top >= lb.top - 2 && rb.bottom <= lb.bottom + 2, pill: !document.querySelector('#follow-pill').hidden, paused: window.__jpl.v.paused, t: window.__jpl.v.currentTime }; });
  // 等列表停止滚动（平滑滚动结束）再读，免得读到动画中间值
  const settled = async (p) => { let last = -1; for (let k = 0; k < 40; k++) { const top = await p.evaluate(() => document.querySelector('#list').scrollTop); if (top === last) return; last = top; await sleep(150); } };
  const p = await watchPage(browser, base);
  // 1. 点击跳转：从该句起点播放，列表保持跟随
  await p.click('#list .row >> nth=120');
  const start120 = await p.evaluate(() => window.__jpl.st.subs[120].start);
  let i = await info(p);
  t('点字幕行：跳到该句起点并播放，当前行在视野内，没有「已暂停跟随」', Math.abs(i.t - start120) < 1.5 && !i.paused && i.cur === 120 && i.inView && !i.pill, JSON.stringify(i));
  // 2. 自动滚动：程序把列表拉回顶部（不是用户输入），下一次换句时当前行被带回视野
  await p.evaluate(() => { document.querySelector('#list').scrollTop = 0; });
  await until(p, () => window.__jpl.tl.curI > 120, null, 12000); await sleep(200); await settled(p);
  i = await info(p);
  t('播放换句：当前行自动滚到视野内（程序自己的滚动不触发暂停）', i.cur > 120 && i.inView && i.top > 0 && !i.pill, JSON.stringify(i));
  // 3. 手动滚动（真实滚轮）：出现「已暂停跟随」，之后换几次句列表都不被拉回
  const box = await p.locator('#list').boundingBox(); await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const wheelAt = Date.now(); await p.mouse.wheel(0, -700); await sleep(600); await settled(p);
  const before = await info(p);
  t('手动滚动：出现「已暂停跟随 · 回到当前句」，播放不停', before.pill && !before.paused, JSON.stringify(before));
  // 提示可见的这段时间里每 150ms 采样一次：列表位置必须始终不动，期间高亮至少换了一句
  let drift = 0, curMax = before.cur, mid = before;
  while (Date.now() - wheelAt < 6500) { mid = await info(p); if (!mid.pill) break; drift = Math.max(drift, Math.abs(mid.top - before.top)); curMax = Math.max(curMax, mid.cur); await sleep(150); }
  t('暂停期内换了句，列表位置始终不动（不被拉回），高亮继续换', curMax > before.cur && drift <= 2, JSON.stringify({ before, drift, curMax }));
  // 4. 5 秒没有操作：提示消失；下一次换句才滚动
  await until(p, () => document.querySelector('#follow-pill').hidden, null, 7000);
  const waited = Date.now() - wheelAt;
  t('5 秒没有操作：提示消失（不早于 4.5 秒、不晚于 7.5 秒）', waited > 4400 && waited < 7500, String(waited));
  const quiet = await info(p);
  t('恢复瞬间列表不突然跳（下一次换句才滚动）', Math.abs(quiet.top - before.top) <= 4 || quiet.inView, JSON.stringify([before, quiet]));
  const c0 = quiet.cur; await until(p, (c) => window.__jpl.tl.curI > c, c0, 8000); await sleep(200); await settled(p);
  i = await info(p);
  t('恢复后换句：当前行被带回视野', i.inView && !i.pill, JSON.stringify(i));
  // 5. 「回到当前句」
  await p.mouse.wheel(0, 900); await sleep(400);
  t('再次手动滚动后又出现提示', (await info(p)).pill);
  await p.click('#follow-back'); await sleep(200); await settled(p); i = await info(p);
  t('点「回到当前句」：滚到当前句，提示消失', i.inView && !i.pill, JSON.stringify(i));
  // 6. 拖进度条（真实点击进度条）：当前句跟着变，列表立即恢复跟随并滚到新位置
  await p.mouse.wheel(0, 900); await sleep(400);
  const paused0 = await info(p);
  const sb = await p.locator('#seek').boundingBox();
  await p.mouse.click(sb.x + sb.width * 0.62, sb.y + sb.height / 2); await sleep(200); await settled(p);
  i = await info(p);
  t('拖进度条：列表恢复跟随（提示消失），当前行在视野内', paused0.pill && !i.pill && i.inView && i.cur !== paused0.cur, JSON.stringify([paused0, i]));
  // 7. 键盘 ↑↓ 在列表里选句、Enter 从该句播放；方向键算手动滚动
  await p.evaluate(() => document.querySelector('#list .row[data-i="200"]').focus());
  await p.keyboard.press('ArrowDown'); await sleep(100);
  t('↑↓ 选句：焦点移到下一行，并暂停跟随', await p.evaluate(() => document.activeElement.dataset.i === '201' || document.activeElement.classList.contains('card-h')) && (await info(p)).pill);
  await p.keyboard.press('Enter');
  i = await info(p); t('Enter：从该句起点播放，并恢复跟随', i.cur >= 200 && !i.paused && !i.pill, JSON.stringify(i));
  // 8. 切到 AI 页签再回来：列表仍在原位，回到字幕页签时无动画定位到当前句
  await p.click('#tab-ai'); t('切到 AI 页签：字幕列表隐藏、播放不停', await p.evaluate(() => document.querySelector('#pane-sub').hidden && !document.querySelector('#pane-ai').hidden && !window.__jpl.v.paused));
  await sleep(2500); await p.click('#tab-sub'); await sleep(200); i = await info(p);
  t('切回字幕页签：当前行在视野内', i.inView, JSON.stringify(i));
  await p.ctx.close();
  // 9. 设置里关闭跟随：从不自动滚动；「当前句」按钮仍能定位
  const q = await watchPage(browser, base);
  await q.click('#btn-settings'); await q.click('#set-follow'); await q.keyboard.press('Escape');
  t('设置里关闭跟随后存 jpl.follow=false', (await q.evaluate(() => localStorage.getItem('jpl.follow'))) === 'false');
  await q.click('#list .row >> nth=150'); await q.evaluate(() => { document.querySelector('#list').scrollTop = 0; });
  await until(q, () => window.__jpl.tl.curI > 150, null, 12000); await sleep(400);
  i = await info(q); t('跟随关闭：换句不自动滚动', i.top === 0 && !i.inView && !i.pill, JSON.stringify(i));
  await q.click('#locate'); await sleep(200); await settled(q); i = await info(q);
  t('「当前句」按钮仍可手动定位', i.inView, JSON.stringify(i));
  t('无页面错误', p.errs.length === 0 && q.errs.length === 0, JSON.stringify([p.errs, q.errs]));
  await q.ctx.close();
}

// ---------- 跨仓库契约：在真实页面里执行伴读扩展的 snapshot()（消费方副本） ----------
async function jplNowContract(browser, base, label) {
  const p = await watchPage(browser, base);
  const subs = JSON.parse(fs.readFileSync(path.join(root, 'data/subs.json'), 'utf8'));
  const snap = (t) => p.evaluate(([code, t]) => { const v = document.querySelector('#v'); v.pause(); v.currentTime = t; return new Function(code + '; return snapshot();')(); }, [consumer, t]);
  const s = subs[4], mid = (s.start + s.end) / 2;
  const a = await snap(mid);
  const c = (name, cond, detail) => results.push(`${cond ? 'PASS' : 'FAIL'} [${label}·契约] ${name}${cond ? '' : ' ' + detail}`);
  c('句中：ok、cue、起止、干净日文与 subs.json 一致', a.ok === true && a.cue === 5 && a.start === s.start && a.end === s.end && a.text === s.plain && a.episode === 'S01E01', JSON.stringify(a));
  const gi = subs.findIndex((x, i) => i + 1 < subs.length && subs[i + 1].start - x.end > 1.5);
  const b = await snap((subs[gi].end + subs[gi + 1].start) / 2);
  c('两句之间的空隙：ok=false reason=gap', b.ok === false && b.reason === 'gap' && b.episode === 'S01E01', JSON.stringify(b));
  const n = subs.findIndex((x) => /^[♪~～\s]+$/.test(x.plain));
  if (n >= 0) { const d = await snap((subs[n].start + subs[n].end) / 2); c('纯音乐符号句不对外发布', d.ok === false, JSON.stringify(d)); }
  const e = await snap(subs[100].start + 0.05);
  c('跳转后立即读取即为新句（jpl:refresh 同步生效）', e.ok === true && e.cue === 101, JSON.stringify(e));
  await p.ctx.close();
}

// 确定性复现加载竞态：卡片数据压到视频 loadedmetadata 之后才放行，全程不得有页面异常，之后能正常跳播
async function slowData(browser, base) {
  const p = await newPage(browser);
  let release; const gate = new Promise((r) => { release = r; });
  await p.route('**/data/cards.json', async (route) => { await gate; await route.continue(); });
  await p.goto(base + '/#/watch');
  await until(p, () => document.querySelector('#v').readyState >= 1);
  const ctl = () => p.evaluate(() => [document.querySelector('#v').paused, ...['#c-play', '#b-play'].map((s) => document.querySelector(s).getAttribute('aria-label')), document.querySelector('#c-time').textContent.endsWith('/ 25:00')].join(','));
  const settleCtl = async (w) => { try { await until(p, (w) => document.querySelector('#v').paused === w && ['#c-play', '#b-play'].every((s) => document.querySelector(s).dataset.state === (w ? 'paused' : 'playing')), w, 3000); } catch { /* 返回当前值 */ } return ctl(); };
  await p.click('#b-play'); let c = await settleCtl(false);
  check('[本机] 数据未到时播放：按钮显示暂停、时钟有时长', c === 'false,暂停,暂停,true', c);
  await p.click('#c-play'); c = await settleCtl(true);
  check('[本机] 数据未到时暂停：按钮显示播放', c === 'true,播放,播放,true', c);
  release();
  await until(p, () => window.__jpl.st.status === 'ok');
  await p.click('#list .card-h >> nth=0'); await until(p, () => document.querySelector('#jpl-now').dataset.cue === '5');
  check('[本机] 视频元数据先于卡片数据到达：无页面异常且可跳播', p.errs.length === 0, JSON.stringify(p.errs));
  await p.ctx.close();
}

// ---------- 首页（无后端：公开站的真实状态）：药柜、季目录、导航 ----------
async function homeTests(browser, base) {
  const t = (name, cond, detail) => check(`[首页] ${name}`, cond, detail);
  const p = await newPage(browser); await p.goto(base + '/'); await until(p, () => document.querySelectorAll('.dr').length === 24 && document.querySelector('#cab-info').textContent.includes('张知识卡'));
  t('标题与品牌位都是「猫猫教室」', (await p.title()) === '猫猫教室' && (await p.textContent('.brand b')) === '猫猫教室');
  t('页面上没有残留旧名「猫猫陪你学日语」', !(await p.evaluate(() => document.body.innerText + document.title)).includes('猫猫陪你学日语'));
  t('药柜 24 格：第 01 格免费试看，其余锁定', (await p.locator('.dr.free').count()) === 1 && (await p.locator('.dr.locked').count()) === 23 && (await p.locator('.dr').first().textContent()) === '01');
  await p.hover('.dr >> nth=0'); t('悬停抽屉：详情条显示话数、标题、知识卡数', /第 01 话 · 猫猫/.test(await p.textContent('#cab-info')) && /164 张知识卡/.test(await p.textContent('#cab-info')), await p.textContent('#cab-info'));
  const seasons = await p.evaluate(() => [...document.querySelectorAll('#seasons .season')].map((s) => ({ soon: s.classList.contains('soon'), text: s.textContent, buttons: s.querySelectorAll('button').length })));
  t('季目录三张卡：二、三季「即将推出」且没有任何按钮', seasons.length === 3 && seasons[1].soon && seasons[2].soon && seasons[1].buttons === 0 && seasons[2].buttons === 0 && /即将推出/.test(seasons[1].text) && /即将推出/.test(seasons[2].text), JSON.stringify(seasons.map((s) => [s.soon, s.buttons])));
  t('没有后端：不显示点数芯片、激活码按钮和购买按钮', await p.evaluate(() => document.querySelector('#pts').hidden && document.querySelector('#btn-rights').hidden && document.querySelector('#home-buy').hidden));
  await p.click('.dr >> nth=1'); await sleep(200);
  t('没有后端时点锁定的话：只提示，不跳转', (await p.textContent('#toast')).includes('支付暂未开放') && (await p.evaluate(() => location.hash)) !== '#/watch/2');
  await p.click('#home-try'); await until(p, () => location.hash === '#/watch' && document.querySelector('#v-watch').classList.contains('on'));
  t('「免费试看第 1 话」进入播放页，面包屑与标签正确', (await p.textContent('#ep-title')) === '第 01 话 · 猫猫' && (await p.textContent('#ep-badge')) === '免费试看' && (await p.title()) === '猫猫教室 · 第 01 话 · 猫猫');
  await p.click('.brand'); await until(p, () => document.querySelector('#v-home').classList.contains('on'));
  t('点品牌回到首页，离开播放页时视频暂停', await p.evaluate(() => window.__jpl.v.paused));
  await p.goto(base + '/ep01'); await until(p, () => document.querySelector('#v-watch').classList.contains('on'));
  t('旧入口 /ep01 直接进播放页', true);
  await p.ctx.close();
}

// ---------- 视觉规范验收（docs/visual-spec.md §13）：无横向滚动、扁平无阴影、下拉箭头居中、聚焦环、日读夜读 ----------
async function visualTests(browser, base) {
  const t = (name, cond, detail) => check(`[视觉] ${name}`, cond, detail);
  for (const [w, h, label] of [[1440, 900, '桌面 1440'], [390, 844, '手机 390']]) {
    for (const theme of ['light', 'dark']) {
      const p = await newPage(browser, { viewport: { width: w, height: h } });
      await p.addInitScript((th) => { try { localStorage.setItem('jpl.theme', JSON.stringify(th)); } catch { /* 忽略 */ } }, theme);
      for (const route of ['/', '/#/watch']) {
        await p.goto(base + route); await until(p, () => window.__jpl && document.documentElement.dataset.ready === '1'); await sleep(300);
        if (route === '/#/watch') await until(p, () => window.__jpl.st.status === 'ok');
        const m = await p.evaluate(() => ({ theme: document.documentElement.getAttribute('data-theme'), over: document.documentElement.scrollWidth - innerWidth, shadows: [...document.querySelectorAll('button,.btn,select,input,.opt,.chip,.dr,.seg')].filter((e) => e.offsetParent !== null && getComputedStyle(e).boxShadow !== 'none').map((e) => e.className || e.tagName).slice(0, 5), bg: getComputedStyle(document.body).backgroundColor }));
        t(`${label} ${theme} ${route}：主题生效、无横向滚动、所有控件 box-shadow:none`, m.theme === theme && m.over <= 0 && m.shadows.length === 0, JSON.stringify(m));
      }
      await p.ctx.close();
    }
  }
  const p = await watchPage(browser, base);
  const arrows = await p.evaluate(() => [...document.querySelectorAll('.sel')].filter((s) => s.offsetParent !== null).map((s) => { const a = s.querySelector('select').getBoundingClientRect(), b = s.querySelector('svg').getBoundingClientRect(); return Math.abs((a.top + a.height / 2) - (b.top + b.height / 2)); }));
  t('下拉图标与文字垂直中线差 0（容差 0.6px）', arrows.length >= 3 && arrows.every((d) => d <= 0.6), JSON.stringify(arrows));
  await p.evaluate(() => document.activeElement?.blur());
  const rings = [];
  for (let i = 0; i < 6; i++) { await p.keyboard.press('Tab'); rings.push(await p.evaluate(() => { const e = document.activeElement, c = getComputedStyle(e); return { tag: e.tagName + '#' + e.id, w: parseFloat(c.outlineWidth), s: c.outlineStyle, sh: c.boxShadow }; })); }
  t('Tab 走过前 6 个控件：聚焦环 ≥ 2px、不用 box-shadow', rings.every((r) => r.w >= 2 && r.s !== 'none' && r.sh === 'none'), JSON.stringify(rings));
  const sizes = await p.evaluate(() => [...document.querySelectorAll('.btn:not(.sm):not(.icon), .btn.sm')].filter((e) => e.offsetParent !== null).map((e) => [e.className, Math.round(e.getBoundingClientRect().height)]));
  t('触控目标：主按钮 ≥ 44px、小按钮 ≥ 36px', sizes.every(([c, h]) => (c.includes('sm') ? h >= 36 : h >= 44)), JSON.stringify(sizes.filter(([c, h]) => (c.includes('sm') ? h < 36 : h < 44))));
  // 日读夜读：顶栏一键切换、刷新后保持
  await p.click('#btn-theme'); const dark = await p.evaluate(() => [document.documentElement.getAttribute('data-theme'), localStorage.getItem('jpl.theme')]);
  await p.reload(); await until(p, () => window.__jpl && document.documentElement.dataset.ready === '1');
  t('夜读：顶栏一键切换，存 jpl.theme，刷新后保持', dark[0] === 'dark' && dark[1] === '"dark"' && (await p.evaluate(() => document.documentElement.getAttribute('data-theme'))) === 'dark');
  await p.click('#btn-settings'); await p.click('#modal [data-v=light]');
  t('设置里的「日读 / 夜读」分段控件同步生效', (await p.evaluate(() => document.documentElement.getAttribute('data-theme'))) === 'light' && (await p.getAttribute('#modal [data-v=light]', 'aria-pressed')) === 'true');
  await p.ctx.close();
}

// ---------- 手机布局：视频固定在上，标签面板占满剩余高度并在内部滚动 ----------
async function mobileTests(browser, base) {
  const t = (name, cond, detail) => check(`[手机 390] ${name}`, cond, detail);
  const p = await watchPage(browser, base, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const m = await p.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(), v = r('#frame'), side = r('#side'), l = document.querySelector('#list'), vis = (s) => document.querySelector(s).offsetParent !== null; return { vTop: Math.round(v.top), vW: Math.round(v.width), sideBottom: Math.round(side.bottom), sideTop: Math.round(side.top), vh: innerHeight, pageH: document.scrollingElement.scrollHeight, listScroll: l.scrollHeight > l.clientHeight + 50, listH: Math.round(l.clientHeight), now: vis('#now-card'), track: vis('#track'), mute: vis('#c-mute'), vol: vis('#c-vol'), bfull: vis('#b-full'), mtabs: vis('.mtabs .wrap'), tabs: vis('.tabs'), pill: vis('#tab-sub') }; });
  t('视频在最上方（顶栏 + 切页条之下）、宽度占满', m.vTop < 150 && m.vW >= 360, JSON.stringify(m));
  t('页面不整页滚动：内容高度不超过屏高', m.pageH <= m.vh + 1, JSON.stringify(m));
  t('标签面板占满剩余高度（底边贴近屏底）并在内部滚动', m.sideBottom >= m.vh - 16 && m.sideBottom <= m.vh && m.sideTop > m.vTop + 100 && m.listScroll && m.listH > 150, JSON.stringify(m));
  t('手机精简：隐藏当前句卡片、进度轨、静音与音量、重复的全屏按钮；保留切页条', !m.now && !m.track && !m.mute && !m.vol && !m.bfull && m.mtabs && !m.tabs, JSON.stringify(m));
  const before = await p.evaluate(() => document.querySelector('#list').scrollTop);
  await p.touchscreen.tap(190, 700); await sleep(200);
  await p.evaluate(() => { document.querySelector('#list').scrollTop = 600; });
  const tops = await p.evaluate(() => ({ list: document.querySelector('#list').scrollTop, win: scrollY, vTop: Math.round(document.querySelector('#frame').getBoundingClientRect().top) }));
  t('列表内部滚动时视频位置不变、页面不滚', tops.list === 600 && tops.win === 0 && tops.vTop === m.vTop, JSON.stringify([before, tops]));
  await p.click('#tab-ai');
  const ai = await p.evaluate(() => { const s = document.querySelector('#side').getBoundingClientRect(); return { pageH: document.scrollingElement.scrollHeight, bottom: Math.round(s.bottom), vh: innerHeight, frame: Math.round(document.querySelector('#frame').getBoundingClientRect().top) }; });
  t('切到 AI 页签：面板仍占满剩余高度，视频仍在上方', ai.pageH <= ai.vh + 1 && ai.bottom >= ai.vh - 16 && ai.frame === m.vTop, JSON.stringify(ai));
  await p.goto(base + '/'); await until(p, () => document.querySelectorAll('.dr').length === 24);
  const cols = await p.evaluate(() => { const d = [...document.querySelectorAll('.dr')], top = d[0].getBoundingClientRect().top; return d.filter((x) => Math.abs(x.getBoundingClientRect().top - top) < 2).length; });
  t('首页药柜 4 列，无横向滚动', cols === 4 && (await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth)), String(cols));
  await p.ctx.close();
}

// ---------- 不支持 HEVC：提示卡取代视频区，其余功能照常（state-charts 图 5） ----------
async function hevcGate(browser, base, missingBase) {
  const t = (name, cond, detail) => check(`[HEVC 提示卡] ${name}`, cond, detail);
  const q = await newPage(browser, { hevc: 'block' }); const reqs = [];
  q.on('request', (r) => reqs.push(r.url()));
  await q.goto(base + '/#/watch'); await until(q, () => window.__jpl?.st.status === 'ok');
  const card = await q.evaluate(() => { const c = document.querySelector('#hevc-card'), r = c.getBoundingClientRect(), v = document.querySelector('#v'); return { hidden: c.hidden, kind: c.dataset.kind, text: c.textContent, w: Math.round(r.width), h: Math.round(r.height), videoShown: v.offsetParent !== null, src: v.getAttribute('src'), role: c.getAttribute('role'), rows: document.querySelectorAll('#list .row').length, cards: document.querySelectorAll('#list .card-h').length }; });
  t('不支持：直接显示提示卡（role=alert），含原因、Safari / Chrome / Edge 建议、绿条与按钮', !card.hidden && card.kind === 'unsupported' && card.role === 'alert' && card.w > 200 && card.h > 100 && /不能播放本站的视频/.test(card.text) && /Safari/.test(card.text) && /Edge/.test(card.text) && /字幕列表、知识卡和 AI 对话照常可用/.test(card.text) && /仍然尝试播放/.test(card.text), JSON.stringify(card));
  t('不支持：视频不显示、没有 src，对视频文件没有任何请求', !card.videoShown && card.src === null && !reqs.some((u) => u.includes('/video/')), JSON.stringify([card.src, reqs.filter((u) => u.includes('/video/'))]));
  t('不支持：369 句字幕与 164 张知识卡照常渲染', card.rows === 369 && card.cards === 164, JSON.stringify(card));
  await q.click('#list .row >> nth=80');
  const moved = await q.evaluate(() => ({ cur: window.__jpl.tl.curI, paused: window.__jpl.v.paused, ja: document.querySelector('#cur-ja').textContent, play: document.querySelector('#b-play').dataset.state }));
  t('被拦期间点字幕：只移动当前句（高亮、当前句卡片），视频不播放、没有视频请求', moved.cur === 80 && moved.paused && moved.play === 'paused' && moved.ja.length > 1 && !reqs.some((u) => u.includes('/video/')), JSON.stringify(moved));
  await q.click('#c-play'); await sleep(100);
  t('被拦期间点播放：toast 提示，焦点送到卡片按钮，不抛错', (await q.textContent('#toast')).includes('视频暂时无法播放') && (await q.evaluate(() => document.activeElement.id)) === 'hc-try' && q.errs.length === 0, JSON.stringify(q.errs));
  await q.keyboard.press('Escape'); await q.click('.crumb .t'); await q.keyboard.press(' '); await sleep(100);
  t('被拦期间按空格：同样 toast，不空转', (await q.textContent('#toast')).includes('视频暂时无法播放'));
  await q.click('#tab-ai'); t('被拦期间 AI 页签、设置照常可用', await q.evaluate(() => !document.querySelector('#pane-ai').hidden)); await q.click('#tab-sub');
  await q.screenshot({ path: path.join(tmp, 'hevc-card.png') });
  await q.click('#hc-try');
  // 请求与加载是异步的（点击瞬间 src、播放状态已设置，但媒体请求还没发出）：等到真的拿到元数据再断言
  const tried = await until(q, () => document.querySelector('#hevc-card').hidden && !document.querySelector('#v').paused && document.querySelector('#v').readyState >= 1, null, 10000).then(() => true, () => false);
  t('点「仍然尝试播放」：真的请求视频，成功后提示卡消失、可以播放', tried && reqs.some((u) => u.includes('/video/01.mp4')), JSON.stringify(await q.evaluate(() => ({ hidden: document.querySelector('#hevc-card').hidden, src: document.querySelector('#v').getAttribute('src'), paused: document.querySelector('#v').paused, err: document.querySelector('#v').error?.code ?? null, ready: document.querySelector('#v').readyState })).catch(() => null)));
  await q.ctx.close();
  const ok = await newPage(browser, { hevc: 'native' });   // 对照：能解 HEVC（不打桩）的页面里不该出现提示卡
  await ok.goto(base + '/#/watch'); await until(ok, () => window.__jpl?.st.status === 'ok');
  const supported = await ok.evaluate(() => !!(document.querySelector('#v').canPlayType('video/mp4; codecs="hvc1.1.6.L120.90, mp4a.40.2"') || (window.MediaSource && MediaSource.isTypeSupported('video/mp4; codecs="hvc1.1.6.L120.90, mp4a.40.2"'))));
  await sleep(300);
  const shown = await ok.evaluate(() => !document.querySelector('#hevc-card').hidden);
  t('浏览器认 HEVC 时不出现提示卡（不认时必须出现）', supported ? !shown : shown, JSON.stringify({ supported, shown }));
  await ok.ctx.close();
  const e = await newPage(browser);   // 视频加载失败（这里用缺失的文件）→ 解码出错卡，按钮「重新尝试」，不自动重试
  await e.goto(missingBase + '/#/watch'); await until(e, () => window.__jpl?.st.status === 'ok');
  await until(e, () => document.querySelector('#hevc-card').dataset.kind === 'error', null, 10000);
  const err = await e.evaluate(() => ({ title: document.querySelector('#hc-title').textContent, btn: document.querySelector('#hc-try').textContent, why: document.querySelector('#hc-why').textContent }));
  t('视频出错：卡片「视频播放出错了」+ 错误代码，按钮「重新尝试」', err.title === '视频播放出错了' && err.btn === '重新尝试' && /代码/.test(err.why), JSON.stringify(err));
  await e.click('#list .row >> nth=30');
  t('出错期间点字幕也只移动当前句', await e.evaluate(() => window.__jpl.tl.curI === 30 && window.__jpl.v.paused));
  await e.click('#hc-try'); await sleep(1500);
  t('重新尝试失败后回到出错卡，不循环重试', await e.evaluate(() => document.querySelector('#hevc-card').dataset.kind === 'error' && !document.querySelector('#hevc-card').hidden));
  await e.ctx.close();
}

let browser;
try {
  const video = makeGreyVideo(tmp);
  const pkg = path.join(tmp, 'pkg');
  execFileSync(process.env.PYTHON || 'python3', [path.join(root, 'deploy/build.py'), pkg], { stdio: 'inherit' });
  fs.mkdirSync(path.join(pkg, 'media')); fs.copyFileSync(video, path.join(pkg, 'media/hevc.mp4'));
  browser = await launch();
  const local = await start(path.join(root, 'server.mjs'), { VIDEO: video });
  const pub = await start(path.join(pkg, 'server.mjs'));
  const missing = await start(path.join(root, 'server.mjs'), { VIDEO: path.join(tmp, 'missing/01.mp4') });
  await run(browser, '本机', local, '/video/01.mp4');
  await run(browser, '公网包', pub, '/video/01.mp4');
  await followTests(browser, local);
  await homeTests(browser, local);
  await visualTests(browser, local);
  await mobileTests(browser, local);
  await slowData(browser, local);
  await jplNowContract(browser, local, '本机');
  await jplNowContract(browser, pub, '公网包');
  await hevcGate(browser, pub, missing);
} finally {
  await browser?.close();
  for (const c of children) c.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(finish('e2e'));
