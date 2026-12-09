// 浏览器回归：站内 AI 对话面板与设置（public/ai.js、settings.js）。
// ① 自带 Router（本机与公网包都没有后端，站内点数不可用，这正是公开站的真实状态）：页签、没打开面板时零 /api/ 请求、「站内点数暂不可用」→ 改用自己的 Router、
//    测试连接、Key 只发给 Router 且不在任何发往本站的请求里、流式、停止、CSP（回环 http 放行 / 其他明文 http 拦截）；
// ② 站内点数全链路（带后端的本机服务 + mock 模型）：第一次打开领试看赠送 → 提问 → 流式 → 扣点 → 刷新恢复与对账 → 停止 → 失败 / 过滤退款 → 无 done 断线 → 流水页核对；
//    余额不足（草稿保留、无请求）→ 购买点数 → 改用自己的 Router（不扣点、无 /api/ai/chat、Key 不外泄）→ 换服务商不沿用旧 Key；
// ③ 引用当前句的四种状态（跟随 / 已固定 / 输入中已冻结 / 不引用）与三处「问」入口；手机布局。回答来自 scripts/mock-router.mjs（和站内 mock 同一个本地 mock 模型）。
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { root, results, check, children, tmpDir, start, SQLITE, makeGreyVideo, launch, until, sleep, newPage, watchPage, finish } from './e2e-lib.mjs';

const tmp = tmpDir('maomao-e2e-ai-');
const CUE5 = '緑青館に薬を届けてくれないか';
const seekCue5 = async (p) => { await p.click('#list .card-h >> nth=0'); await until(p, () => document.querySelector('#jpl-now').dataset.cue === '5'); await p.click('#b-play'); };
const idle = (p) => until(p, () => document.querySelector('#ai-send').dataset.state === 'idle', null, 20000);
const quoteText = (p) => p.textContent('#ai-quote');
const modeText = (p) => p.textContent('#ai-quote-mode').catch(() => '');
const lastAi = (p) => p.locator('.msg.ai').last();

// ---------- ① 自带 Router，无后端 ----------
async function aiPanel(browser, base, label, routerBase, key) {
  const t = (name, cond, detail) => check(`[${label}·AI] ${name}`, cond, detail);
  const p = await watchPage(browser, base); const reqs = [], cspMsgs = [];
  p.on('request', (r) => reqs.push({ url: r.url(), headers: r.headers(), post: r.postData() })); p.on('console', (m) => /Content Security Policy/i.test(m.text()) && cspMsgs.push(m.text()));
  t('不打开 AI 页签时没有任何 /api/ 请求', !reqs.some((r) => r.url.includes('/api/')), JSON.stringify(reqs.filter((r) => r.url.includes('/api/')).map((r) => r.url)));
  await seekCue5(p); await p.click('#tab-ai');
  t('页签切换：AI 面板显示、字幕列表隐藏', await p.evaluate(() => !document.querySelector('#pane-ai').hidden && document.querySelector('#pane-sub').hidden && document.querySelector('#tab-ai').getAttribute('aria-selected') === 'true'));
  t('没有后端时显示「站内点数暂不可用」，且仍没有 /api/ 请求', (await p.textContent('#ai-mode')).includes('暂不可用') && !reqs.some((r) => r.url.includes('/api/')));
  t('引用的是当前句 #5（跟随播放）', (await quoteText(p)).includes(`#5「${CUE5}」`) && (await modeText(p)) === '跟随播放', await quoteText(p));
  await p.fill('#ai-input', '为什么这里用「てくれないか」？'); await p.click('#ai-send');
  await p.waitForSelector('#ai-notice:not([hidden])');
  t('站内点数不可用时提问：给出「改用自己的 Router」，草稿保留，不发请求', (await p.textContent('#ai-notice')).includes('改用自己的 Router') && (await p.inputValue('#ai-input')).length > 0 && (await p.locator('.msg.ai').count()) === 0);
  await p.click('#ai-notice button:has-text("改用自己的 Router")');
  await p.waitForSelector('#rt-title');
  const dlg = await p.textContent('#modal');
  t('设置框写清存储方式（只存本浏览器、不经猫猫服务器）', dlg.includes('只保存在这台设备的浏览器里') && dlg.includes('不会经过猫猫的服务器'));
  await p.fill('#rt-base', 'http://example.com/v1'); await p.fill('#rt-model', 'm'); await p.fill('#rt-key', key); await p.click('#rt-test');
  t('明文 http 的远程地址被校验拒绝', (await p.textContent('#rt-msg')).includes('https'), await p.textContent('#rt-msg'));
  await p.fill('#rt-base', routerBase); await p.fill('#rt-model', 'mock-router-model'); await p.click('#rt-test');
  await until(p, () => document.querySelector('#rt-msg').textContent.includes('连接成功'), null, 8000);
  t('测试连接成功（回环 http 的 Router 被 CSP connect-src 放行）', true);
  const mark = reqs.length;
  await p.click('#rt-save'); await until(p, () => !document.querySelector('#scrim').classList.contains('on'));
  t('Key 存在 localStorage', (await p.evaluate(() => localStorage.getItem('jpl.router'))).includes(key));
  t('保存后顶栏：使用自己的 Router · 不扣点（host · model）', /使用自己的 Router · 不扣点（127\.0\.0\.1:\d+ · mock-router-model）/.test(await p.textContent('#ai-mode')), await p.textContent('#ai-mode'));
  await p.click('#ai-send'); await p.waitForSelector('.msg.ai.streaming'); await idle(p);
  const a = await lastAi(p).locator('.am-a').textContent(), m = await lastAi(p).locator('.am-m').textContent();
  t('流式回答完成，用到当前句，标「自己的 Router · 不扣点」', a.includes(CUE5) && m.includes('自己的 Router · 不扣点') && (await p.evaluate(() => document.querySelector('.msg.ai:last-of-type').classList.contains('done'))), a.slice(0, 40) + m);
  await p.fill('#ai-input', '[[mock:slow]] 再问一个'); await p.click('#ai-send');
  await until(p, () => (document.querySelector('.msg.ai.streaming .am-a')?.textContent.length ?? 0) > 15);
  await p.click('#ai-send'); await idle(p);
  t('点停止：保留已出现的文字，标「已停止」，可以继续', (await lastAi(p).locator('.am-a').textContent()).length > 5 && (await lastAi(p).locator('.am-m').textContent()).includes('已停止'));
  const after = reqs.slice(mark), own = reqs.filter((r) => r.url.startsWith(base));
  t('Router 模式不请求 /api/', !after.some((r) => r.url.includes('/api/')), JSON.stringify(after.map((r) => r.url)));
  t('发往本站的所有请求里没有 Key，也没有 Authorization 头', !own.some((r) => JSON.stringify(r.headers).includes(key) || (r.post ?? '').includes(key) || r.url.includes(key) || r.headers.authorization));
  const sent = reqs.filter((r) => r.url.startsWith(routerBase) && r.post);
  t('Key 只发给了 Router 的 Authorization 头', sent.length >= 2 && sent.every((r) => r.headers.authorization === 'Bearer ' + key), String(sent.length));
  const blocked = await p.evaluate(() => new Promise((res) => { document.addEventListener('securitypolicyviolation', (e) => res(e.violatedDirective), { once: true }); fetch('http://192.0.2.1/x').catch(() => {}); setTimeout(() => res('none'), 3000); }));
  t('CSP 拦截非回环的明文 http（connect-src）', blocked === 'connect-src', blocked);
  t('无页面异常、无 CSP 违规', p.errs.filter((e) => !e.includes('192.0.2.1') && !/Content Security Policy/.test(e)).length === 0 && cspMsgs.every((x) => x.includes('192.0.2.1')), JSON.stringify([p.errs, cspMsgs]));   // 只允许上面故意触发的那次拦截
  await p.ctx.close();
}

// ---------- ② 站内点数全链路 ----------
async function aiCredits(browser, base, dataEnv, routerBase, key) {
  const t = (name, cond, detail) => check(`[本机+后端·点数] ${name}`, cond, detail);
  const ptsOf = (txt) => Number(/([\d.]+) 点/.exec(txt)?.[1]);
  const state = (p) => p.evaluate(() => fetch('/api/ai/state').then((r) => r.json()));
  const open = async (p) => { await seekCue5(p); await p.click('#tab-ai'); };

  // ---- A：试看账号
  const p = await watchPage(browser, base, { viewport: { width: 1280, height: 860 } });
  await open(p);
  await until(p, () => document.querySelector('#pts-n').textContent === '10.0');
  t('第一次打开 AI 页签：自动领试看赠送（toast），顶栏芯片由「送 10」变余额 10.0', (await p.textContent('#toast')).includes('试看赠送') && (await p.textContent('#pts-n')) === '10.0' && (await p.textContent('#ai-balance')).includes('10.0 点'), `${await p.textContent('#toast')} ${await p.textContent('#pts-n')}`);
  t('引用当前句 #5，标明演示模型（mock）', (await quoteText(p)).includes(`#5「${CUE5}」`) && (await p.textContent('#ai-model-note')).includes('mock') && (await p.textContent('#ai-mode')).includes('mock'));
  await p.click('#chips .chip >> nth=0'); await p.waitForSelector('.msg.ai.streaming');
  await until(p, () => (document.querySelector('.msg.ai.streaming .am-a')?.textContent.length ?? 0) > 12);
  t('流式：回复逐字出现，发送键变「停止」、快捷追问禁用', (await p.getAttribute('#ai-send', 'aria-label')) === '停止回复' && await p.evaluate(() => [...document.querySelectorAll('#chips .chip')].every((c) => c.disabled)));
  await until(p, () => /本次 [\d.]+ 点/.test(document.querySelector('.msg.ai.done .am-m')?.textContent ?? ''));
  let m = await lastAi(p).locator('.am-m').textContent(); const a1 = await lastAi(p).locator('.am-a').textContent(), c1 = ptsOf(m), s1 = await state(p);
  t('回答用到当前句，显示「本次 X 点」，余额 = 10 − X，顶栏芯片同步', a1.includes(CUE5) && c1 > 0 && Math.abs(s1.balance_milli / 1000 - (10 - c1)) < 0.06 && Math.abs(ptsOf(await p.textContent('#pts-n') + ' 点') - s1.balance_milli / 1000) < 0.06, `${m} ${s1.balance_milli}`);
  // 刷新恢复：流式中刷新，重开后半截文字还在、标「已中断」并对上服务端结算
  const bal1 = s1.balance_milli;
  await p.fill('#ai-input', '[[mock:slow]] 刷新测试'); await p.click('#ai-send');
  await until(p, () => (document.querySelector('.msg.ai.streaming .am-a')?.textContent.length ?? 0) > 15);
  await sleep(500);   // 让节流的持久化落一次
  await p.reload(); await until(p, () => window.__jpl?.st.status === 'ok'); await p.click('#tab-ai');
  await until(p, () => /已中断 · 已按已显示的内容结算 [\d.]+ 点/.test(document.querySelector('.msg.ai:last-of-type .am-m')?.textContent ?? ''), null, 12000);
  m = await lastAi(p).locator('.am-m').textContent(); const s2 = await state(p);
  t('刷新对账后顶栏余额与服务端一致（settleRead 同步）', (await p.textContent('#ai-balance')).includes(`${(s2.balance_milli / 1000).toFixed(1)} 点`) && (await p.textContent('#pts-n')) === (s2.balance_milli / 1000).toFixed(1), `${await p.textContent('#ai-balance')} vs ${s2.balance_milli}`);
  t('刷新后：已收到的文字还在，标「已中断 · 已按已显示的内容结算 X 点」，余额与服务端一致', (await lastAi(p).locator('.am-a').textContent()).length > 5 && Math.abs((bal1 - s2.balance_milli) / 1000 - ptsOf(m)) < 0.06 && ptsOf(m) > 0, `${m} ${bal1}->${s2.balance_milli}`);
  // 停止
  const bal2 = s2.balance_milli;
  await p.fill('#ai-input', '[[mock:slow]] 停止测试'); await p.click('#ai-send');
  await until(p, () => (document.querySelector('.msg.ai.streaming .am-a')?.textContent.length ?? 0) > 15);
  await p.click('#ai-send'); await until(p, () => /已停止 · 本次 [\d.]+ 点/.test(document.querySelector('.msg.ai:last-of-type .am-m')?.textContent ?? ''), null, 10000);
  const s3 = await state(p); m = await lastAi(p).locator('.am-m').textContent();
  t('停止：保留已出现的文字，只扣已送达部分，余额 = 之前 − 本次，按钮恢复', Math.abs((bal2 - s3.balance_milli) / 1000 - ptsOf(m)) < 0.06 && ptsOf(m) > 0 && (await p.getAttribute('#ai-send', 'aria-label')) === '发送', `${m}`);
  // 失败 / 内容过滤：全额退回，余额逐毫点不变
  for (const [mark, why] of [['[[mock:fail]]', '首个 token 前失败'], ['[[mock:filter]]', '内容过滤（上游报了 usage 也不扣）']]) {
    const before = (await state(p)).balance_milli; const n = await p.locator('.msg.ai.failed').count();
    await p.fill('#ai-input', `${mark} 退款测试`); await p.click('#ai-send');
    await until(p, (k) => document.querySelectorAll('.msg.ai.failed').length > k && document.querySelector('#ai-send').dataset.state === 'idle', n);
    await until(p, () => /已退回 [\d.]+ 点/.test(document.querySelector('.msg.ai:last-of-type .am-m')?.textContent ?? ''));
    t(`${why}：「出错了，已退回 X 点」，余额与发起前逐毫点相同`, (await state(p)).balance_milli === before);
    t(`${why}：错误提示条还在（带「重试」），没有被「还剩 X 点」覆盖`, await p.evaluate(() => { const n = document.querySelector('#ai-notice'); return !n.hidden && n.textContent.includes('重试') && !n.textContent.includes('约够'); }));
  }
  // 无 done 的断线：流被代理截断，不能标成「完成」
  await p.route('**/api/ai/chat', (route) => route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'event: meta\ndata: {"request_id":"r_cut","model":"x","hold_milli":1000,"balance_milli":9000}\n\nevent: delta\ndata: {"text":"半截回答"}\n\n' }));
  await p.fill('#ai-input', '断线测试'); await p.click('#ai-send'); await idle(p);
  t('SSE 没有 done 就 EOF：消息标「已中断」且有重试，不是「完成」', await p.evaluate(() => { const li = document.querySelector('.msg.ai:last-of-type'); return li.classList.contains('interrupted') && !li.classList.contains('done') && li.textContent.includes('半截回答') && !!li.querySelector('.am-retry'); }));
  await p.unroute('**/api/ai/chat');
  // 流水页 #/credits
  await p.click('#ai-ledger'); await until(p, () => document.querySelector('#v-credits').classList.contains('on') && document.querySelector('#cr-check'));
  const body = await p.textContent('#credits table');
  t('流水页：已完成、已中断、失败退回各有一行，「流水合计 = 余额 ✓」', (await p.textContent('#cr-check')).includes('✓') && body.includes('已完成') && body.includes('已中断') && body.includes('失败，已全额退回'), await p.textContent('#cr-check'));
  t('流水页：试看赠送一行', body.includes('赠送'));
  t('A 页无页面异常', p.errs.filter((e) => !/Failed to load resource/.test(e)).length === 0, JSON.stringify(p.errs)); await p.ctx.close();

  // ---- B：只有 0.5 点的激活码
  const issuedRaw = execFileSync(process.execPath, [...SQLITE, path.join(root, 'server/admin.mjs'), 'issue', '--seasons', '1', '--points', '0.5'], { env: { ...process.env, ...dataEnv } }).toString();
  const issued = JSON.parse(issuedRaw.slice(issuedRaw.indexOf('{\n')));   // 前面可能有结构化日志行
  const q = await newPage(browser, { viewport: { width: 1280, height: 860 } }); const reqs = [];
  q.on('request', (r) => reqs.push({ url: r.url(), headers: r.headers(), post: r.postData() }));
  await q.goto(base + '/#/watch'); await until(q, () => window.__jpl?.st.status === 'ok');
  t('激活码可用（/api/activate 200）', (await q.evaluate((code) => fetch('/api/activate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) }).then((r) => r.status), issued.code)) === 200);
  await q.reload(); await until(q, () => window.__jpl?.st.status === 'ok'); await seekCue5(q); await q.click('#tab-ai');
  await until(q, () => document.querySelector('#ai-balance')?.textContent.includes('0.5'));
  const DRAFT = '为什么这里用「てくれないか」？'; const chats0 = reqs.filter((r) => r.url.endsWith('/api/ai/chat')).length;
  await q.fill('#ai-input', DRAFT); await q.click('#ai-send'); await q.waitForSelector('#ai-notice:not([hidden])');
  const nt = await q.textContent('#ai-notice');
  t('余额不足：提示「本次约需 X 点，你还有 0.5 点」，三个按钮；草稿原样保留；没有 /api/ai/chat 请求', /余额不足：本次约需 [\d.]+ 点，你还有 0\.5 点/.test(nt) && ['购买点数', '改用自己的 Router', '取消'].every((x) => nt.includes(x)) && (await q.inputValue('#ai-input')) === DRAFT && reqs.filter((r) => r.url.endsWith('/api/ai/chat')).length === chats0, nt);
  await q.click('#ai-notice button:has-text("购买点数")'); await q.waitForSelector('#modal #buy-points');
  t('购买点数：弹出点数购买框（档位与价格来自配置）', (await q.locator('#modal [data-pack]').count()) >= 3);
  await q.keyboard.press('Escape');
  const ledger0 = (await q.evaluate(() => fetch('/api/credits').then((r) => r.json()))).items.length, bal0 = (await state(q)).balance_milli;
  await q.click('#ai-notice button:has-text("改用自己的 Router")'); await q.waitForSelector('#rt-title');
  await q.fill('#rt-base', routerBase); await q.fill('#rt-model', 'mock-router-model'); await q.fill('#rt-key', key); await q.click('#rt-test');
  await until(q, () => document.querySelector('#rt-msg').textContent.includes('连接成功'), null, 8000);
  const mark = reqs.length; await q.click('#rt-save'); await until(q, () => !document.querySelector('#scrim').classList.contains('on'));
  t('保存后：使用自己的 Router · 不扣点；草稿还在', (await q.textContent('#ai-mode')).includes('使用自己的 Router · 不扣点') && (await q.inputValue('#ai-input')) === DRAFT);
  await q.click('#ai-send'); await idle(q);
  t('Router 回答完成，标「自己的 Router · 不扣点」', (await lastAi(q).locator('.am-m').textContent()).includes('自己的 Router · 不扣点') && (await lastAi(q).locator('.am-a').textContent()).includes('緑青館'));
  const after = reqs.slice(mark);
  t('不扣点：余额与流水条数都不变；Router 模式没有 /api/ai/chat 请求', (await state(q)).balance_milli === bal0 && (await q.evaluate(() => fetch('/api/credits').then((r) => r.json()))).items.length === ledger0 && !after.some((r) => /\/api\/ai\/chat/.test(r.url)), JSON.stringify(after.map((r) => r.url)));
  const own = reqs.filter((r) => r.url.startsWith(base));
  t('发往本站的请求里没有 Key，也没有 Authorization 头', !own.some((r) => JSON.stringify(r.headers).includes(key) || (r.post ?? '').includes(key) || r.url.includes(key) || r.headers.authorization));
  // 换服务商（不同来源）而密码框留空——不能把旧 Key 发给新地址；入口：设置弹窗里的「配置 Router」
  const other = routerBase.replace('127.0.0.1', 'localhost'); const m0 = reqs.length;
  await q.click('#ai-settings'); await q.waitForSelector('#set-router'); await q.click('#set-router'); await q.waitForSelector('#rt-title');
  await q.fill('#rt-base', other); await q.fill('#rt-key', ''); await q.click('#rt-test');
  t('换了服务商而没重填 Key：提示「请填写 API Key」，不会向新地址发任何请求', (await q.textContent('#rt-msg')).includes('请填写 API Key') && !reqs.slice(m0).some((r) => r.url.startsWith(other.replace('/v1', ''))), await q.textContent('#rt-msg'));
  t('Key 输入框提示「换了服务商：请重新填写」', (await q.getAttribute('#rt-key', 'placeholder')).includes('换了服务商'));
  await q.ctx.close();
}

// ---------- ③ 引用当前句：四种状态、三处「问」入口、冻结（Shing 已定，M5a-D3） ----------
async function quoteTests(browser, base, routerBase, key) {
  const t = (name, cond, detail) => check(`[AI 引用] ${name}`, cond, detail);
  const p = await watchPage(browser, base);
  await p.evaluate(([b, k]) => { localStorage.setItem('jpl.router', JSON.stringify({ baseUrl: b, model: 'mock-router-model', apiKey: k })); localStorage.setItem('jpl.ai.source', '"router"'); }, [routerBase, key]);
  await p.reload(); await until(p, () => window.__jpl?.st.status === 'ok');
  // 入口 1：字幕行右侧的「问」。不暂停、不跳转：先播放，再点问
  await p.click('#list .row >> nth=60'); await until(p, () => window.__jpl.tl.curI === 60);
  const t0 = await p.evaluate(() => window.__jpl.v.currentTime);
  await p.locator('#list .row[data-i="70"] .ask-mini').click({ force: true });
  await until(p, () => document.activeElement?.id === 'ai-input', null, 2000).catch(() => {});
  const st1 = await p.evaluate(() => ({ ai: !document.querySelector('#pane-ai').hidden, mode: document.querySelector('#ai-quote-mode').textContent, quote: document.querySelector('#ai-quote').textContent, focus: document.activeElement.id, t: window.__jpl.v.currentTime, paused: window.__jpl.v.paused }));
  const cue71 = await p.evaluate(() => window.__jpl.W.cuePlain(71));
  t('字幕行「问」：切到 AI 页签、引用条「已固定 #71」、光标进输入框；视频继续播放、不跳转', st1.ai && st1.mode === '已固定' && st1.quote.includes(`#71「${cue71}」`) && st1.focus === 'ai-input' && !st1.paused && st1.t >= t0 && st1.t < t0 + 3, JSON.stringify(st1));
  // 已固定：换句、暂停、拖进度都不变
  await p.click('#b-next'); await p.click('#b-play'); await sleep(200);
  t('已固定：播放换句、暂停后引用不变', (await quoteText(p)).includes('#71「') && (await modeText(p)) === '已固定');
  const sb = await p.locator('#seek').boundingBox(); await p.mouse.click(sb.x + sb.width * 0.8, sb.y + sb.height / 2); await sleep(200);
  t('已固定：拖进度条后引用仍是 #71', (await quoteText(p)).includes('#71「'));
  // 改回跟随播放
  await p.click('#ai-quote [data-q=follow]'); const cur = await p.evaluate(() => window.__jpl.W.lastCue);
  t('「改回跟随播放」：引用立刻变成此刻的当前句', (await modeText(p)) === '跟随播放' && (cur ? (await quoteText(p)).includes(`#${cur}「`) : (await quoteText(p)).includes('当前没有字幕句')), `${cur} ${await quoteText(p)}`);
  // 入口 2：知识卡「问问猫猫」；入口 3：当前句卡片
  await p.click('#tab-sub'); await p.locator('#list .card-h[data-cue="5"] [data-ask]').click({ force: true });
  t('知识卡「问问猫猫」：固定该卡所属句 #5', (await quoteText(p)).includes(`#5「${CUE5}」`) && (await modeText(p)) === '已固定');
  await p.click('#tab-sub'); await p.click('#list .row >> nth=100'); await until(p, () => window.__jpl.tl.curI === 100); await p.click('#cur-ask');
  const c100 = await p.evaluate(() => window.__jpl.W.lastCue);
  t('当前句卡片「问问猫猫」：固定当前句', (await modeText(p)) === '已固定' && (await quoteText(p)).includes(`#${c100}「`), await quoteText(p));
  // 跟随 → 输入中冻结：打字后播放换句，引用不变；清空后恢复跟随当前句
  await p.click('#ai-quote [data-q=follow]');
  await p.fill('#ai-input', ''); await p.locator('#ai-input').pressSequentially('这句');   // 真实键入（input 事件）
  const frozenCue = await p.evaluate(() => window.__jplAi.Q.frozen);
  t('输入框出现第一个字：标签变「输入中已冻结」', (await modeText(p)) === '输入中已冻结' && frozenCue === c100, `${await modeText(p)} ${frozenCue} ${c100}`);
  await p.click('#b-next'); await p.click('#b-next'); await sleep(200);
  const nowCue = await p.evaluate(() => window.__jpl.W.lastCue);
  t('冻结期间播放换句（视频已到别的句），引用不变', nowCue !== c100 && (await quoteText(p)).includes(`#${c100}「`) && (await modeText(p)) === '输入中已冻结', `${nowCue} ${await quoteText(p)}`);
  await p.fill('#ai-input', '');
  t('清空输入框：恢复跟随当前句', (await modeText(p)) === '跟随播放' && (await quoteText(p)).includes(`#${nowCue}「`), `${await modeText(p)} ${await quoteText(p)}`);
  // 冻结 → 发送：消息带发送瞬间的引用快照；发送后恢复跟随
  await p.fill('#ai-input', ''); await p.locator('#ai-input').pressSequentially('这句是什么意思'); const sendCue = await p.evaluate(() => window.__jplAi.Q.frozen);
  await p.click('#b-next'); await p.click('#ai-send'); await p.waitForSelector('.msg.me'); await idle(p);
  const mq = await p.locator('.msg.me .mq').last().textContent();
  t('发送：用户消息带冻结时那一句的引用小字（不是发送时播放到的句子）', mq.startsWith(`#${sendCue}「`), mq);
  const afterSend = await p.evaluate(() => window.__jpl.W.lastCue);
  await p.click('#b-next'); await sleep(200);
  t('发送后：引用条恢复跟随当前句；已发送消息的引用不随播放变化', (await modeText(p)) === '跟随播放' && (await p.locator('.msg.me .mq').last().textContent()) === mq && afterSend !== sendCue);
  // 不引用
  await p.click('#ai-quote [data-q=none]');
  t('「不引用」：引用条写「不引用 · 本次提问不带当前句」，有「恢复引用」', (await quoteText(p)).includes('不引用') && (await quoteText(p)).includes('本次提问不带当前句') && (await p.locator('#ai-quote [data-q=follow]').textContent()) === '恢复引用');
  await p.fill('#ai-input', '不带引用的提问'); await p.click('#ai-send'); await idle(p);
  t('不引用时发送：消息没有引用小字', (await p.locator('.msg.me').last().locator('.mq').count()) === 0);
  await p.click('#ai-quote [data-q=follow]'); t('「恢复引用」回到跟随播放', (await modeText(p)) === '跟随播放');
  // 回复期间：重复发送被忽略，快捷追问禁用，草稿可写
  await p.fill('#ai-input', '[[mock:slow]] 慢一点'); await p.click('#ai-send'); await until(p, () => document.querySelector('#ai-send').dataset.state === 'busy');
  const n = await p.locator('.msg.me').count(); await p.fill('#ai-input', '第二条'); await p.keyboard.press('Enter'); await sleep(200);
  t('回复期间第二次发送被忽略（草稿保留），快捷追问禁用', (await p.locator('.msg.me').count()) === n && (await p.inputValue('#ai-input')) === '第二条' && await p.evaluate(() => [...document.querySelectorAll('#chips .chip')].every((c) => c.disabled)));
  await p.click('#ai-send'); await idle(p);
  t('无页面异常', p.errs.length === 0, JSON.stringify(p.errs));
  await p.ctx.close();
}

// ---------- 设置弹窗与手机布局 ----------
async function settingsAndMobile(browser, base, routerBase, key) {
  const t = (name, cond, detail) => check(`[设置·手机] ${name}`, cond, detail);
  const p = await watchPage(browser, base);
  await p.click('#btn-settings'); await p.waitForSelector('#st-title');
  const txt = await p.textContent('#modal');
  t('设置弹窗：注音、跟随、主题、折叠级别、只看级别、默认倍速、AI 回答来源 + Router 入口都在', ['显示注音', '字幕列表跟随播放', '日读', '夜读', '折叠级别', '只看级别', '默认倍速', '回答来源', '站内点数', '自己的 Router', '配置 Router'].every((x) => txt.includes(x)), txt.slice(0, 120));
  await p.selectOption('#set-rate', '0.75'); await p.selectOption('#set-fold', 'n5n4'); await p.selectOption('#set-level', 'N3');
  t('设置里的选项立即生效并与工具栏同步（倍速、折叠、级别）', await p.evaluate(() => window.__jpl.v.playbackRate === 0.75 && document.querySelector('#rate').value === '0.75' && document.querySelector('#f-fold').value === 'n5n4' && document.querySelector('#f-level').value === 'N3'));
  await p.click('#set-ruby'); t('设置里关闭注音：body.noruby、播放页「注音」按钮同步', await p.evaluate(() => document.body.classList.contains('noruby') && document.querySelector('#b-ruby').getAttribute('aria-pressed') === 'false'));
  await p.click('#modal [data-v=router]'); await p.waitForSelector('#rt-title');
  t('回答来源切到「自己的 Router」而没配置：打开 Router 配置弹窗，不静默切换', (await p.evaluate(() => JSON.parse(localStorage.getItem('jpl.ai.source') ?? '"credits"'))) !== 'router');
  await p.click('#rt-cancel'); t('取消后弹窗关闭', !(await p.evaluate(() => document.querySelector('#scrim').classList.contains('on'))));
  await p.keyboard.press('Escape'); await p.ctx.close();
  // 手机：输入框贴在面板底部，聚焦不让页面滚走，视频仍在上方
  const m = await watchPage(browser, base, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await m.click('#tab-ai');
  const geo = await m.evaluate(() => { const r = (s) => document.querySelector(s).getBoundingClientRect(); return { comp: Math.round(r('.composer').bottom), vh: innerHeight, side: Math.round(r('#side').bottom), frame: Math.round(r('#frame').top), pageH: document.scrollingElement.scrollHeight, quote: Math.round(r('#ai-quote').top) }; });
  t('手机 AI 页签：输入框贴在面板底部（在屏内）、页面不滚、引用条在视频下方', geo.comp <= geo.vh && geo.comp >= geo.vh - 40 && geo.pageH <= geo.vh + 1 && geo.quote > geo.frame + 100, JSON.stringify(geo));
  await m.fill('#ai-input', '手机输入'); const sc = await m.evaluate(() => scrollY);
  t('手机聚焦输入并打字：页面没有被滚走，视频位置不变', sc === 0 && (await m.evaluate(() => Math.round(document.querySelector('#frame').getBoundingClientRect().top))) === geo.frame);
  await m.ctx.close();
}

let browser;
try {
  const video = makeGreyVideo(tmp);
  const pkg = path.join(tmp, 'pkg');
  execFileSync(process.env.PYTHON || 'python3', [path.join(root, 'deploy/build.py'), pkg], { stdio: 'inherit' });
  fs.mkdirSync(path.join(pkg, 'media')); fs.copyFileSync(video, path.join(pkg, 'media/hevc.mp4'));
  browser = await launch();
  const routerKey = ['e2e', 'router', 'key', '4242'].join('-');
  const router = await start(path.join(root, 'scripts/mock-router.mjs'), { MOCK_ROUTER_KEY: routerKey });
  const local = await start(path.join(root, 'server.mjs'), { VIDEO: video });
  const pub = await start(path.join(pkg, 'server.mjs'));
  const dataDir = path.join(tmp, 'data'); fs.mkdirSync(dataDir);
  const dataEnv = { MAOMAO_DATA_DIR: dataDir };
  const withApi = await start(path.join(root, 'server.mjs'), { VIDEO: video, ...dataEnv }, SQLITE);
  await aiPanel(browser, local, '本机', router + '/v1', routerKey);
  await aiPanel(browser, pub, '公网包', router + '/v1', routerKey);
  await aiCredits(browser, withApi, dataEnv, router + '/v1', routerKey);
  await quoteTests(browser, local, router + '/v1', routerKey);
  await settingsAndMobile(browser, local, router + '/v1', routerKey);
} finally {
  await browser?.close();
  for (const c of children) c.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(finish('e2e-ai'));
