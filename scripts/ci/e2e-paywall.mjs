// 付费墙前端的浏览器回归（public/paywall.js）：真实 Chrome + 真实 server.mjs（MAOMAO_PAYMENT=mock，临时数据目录与数据库）。
// 覆盖状态图里只能在页面上看见的不变量：「即将推出」没有购买按钮、解锁页与页脚都有「输入激活码」、刷新不另建订单、
// 复制之前「确认解绑」是灰的、领取响应丢了页面仍能拿到码、码被领走时不丢订单号。
// 两条支付路径都走：支付宝（PC 出二维码，页面里自己画）与 Stripe（跳转到托管付款页再回来；mock 的付款页是本站 /api/dev/stripe/<订单号>）。
// 本机复用已有的服务：BASE=http://127.0.0.1:14527 node scripts/ci/e2e-paywall.mjs（远端预览经 ssh -L；此时不起新服务）。
// 依赖：npm i --no-save playwright-core@1.65.2；默认用系统 Google Chrome（E2E_CHANNEL=chromium 改用 Playwright 自带）。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const results = [];
const check = (name, cond, detail = '') => { results.push(`${cond ? 'PASS' : 'FAIL'} ${name}${cond ? '' : ' ' + detail}`); };
let child = null, base = process.env.BASE;

async function startServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'maomao-e2e-pw-'));
  const f = path.join(dir, 'video', 's1', 'e02', 'hevc.mp4'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.alloc(4000, 2));
  const port = 20000 + Math.floor(Math.random() * 20000);
  child = spawn(process.execPath, ['--experimental-sqlite', '--disable-warning=ExperimentalWarning', path.join(root, 'server.mjs')], { env: { ...process.env, PORT: String(port), MAOMAO_DATA_DIR: dir, MAOMAO_PAYMENT: 'mock', VIDEO: path.join(dir, 'none.mp4') }, stdio: 'ignore' });
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 80; i++) { if (child.exitCode !== null) throw new Error('server.mjs 提前退出'); try { if ((await fetch(base + '/api/health')).ok) return; } catch { /* 还没起来 */ } await new Promise((r) => setTimeout(r, 100)); }
  throw new Error('server.mjs 未就绪');
}

const browser = await (async () => {
  if (!base) await startServer();
  return chromium.launch({ channel: process.env.E2E_CHANNEL === 'chromium' ? undefined : 'chrome', headless: true, args: ['--no-proxy-server'] });
})();
const errors = [];
// 关闭上下文时还有在途的路由回调会抛 Target closed：吞掉，不让它变成未处理的 rejection
const safe = (fn) => async (route) => { try { return await fn(route); } catch (e) { if (!/closed|Target|aborted/i.test(String(e))) throw e; } };
async function fresh(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, ...opts });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(base + '/'); await page.waitForSelector('.eps-ep');
  return { ctx, page };
}
// 页面有 CSP（script-src 'self'），Playwright 的 waitForFunction 会用 eval 轮询被拦：自己用 evaluate 轮询
const until = async (page, fn, timeout = 15000) => { const end = Date.now() + timeout; for (;;) { if (await page.evaluate(fn)) return; if (Date.now() > end) throw new Error('until 超时：' + String(fn).slice(0, 80)); await new Promise((r) => setTimeout(r, 100)); } };
const lsGet = (page, k) => page.evaluate((key) => localStorage.getItem('jpl.' + key), k);
const buyDialog = async (page, ep = 2) => { await page.click(`.eps-ep[data-ep="${ep}"]`); await page.waitForSelector('#pw-dlg[open] #buy-season'); };

try {
  // 1. 选集：即将推出没有购买按钮；第 1 集免费、其余未解锁
  { const { ctx, page } = await fresh();
    const tabs = await page.locator('.eps-tab').allTextContents();
    check('选集：第二、三季显示「即将推出」', tabs.length === 3 && tabs[1].includes('即将推出') && tabs[2].includes('即将推出'), tabs.join('|'));
    for (const s of [2, 3]) { await page.click(`.eps-tab[data-season="${s}"]`); check(`第 ${s} 季：没有任何购买按钮`, (await page.locator('#eps-buy, #buy-season, #buy-pass').count()) === 0 && (await page.locator('.eps-soon').textContent()).includes('即将推出')); }
    await page.click('.eps-tab[data-season="1"]');
    check('第 1 季：第 1 集免费、第 2 集未解锁、共 24 集', (await page.locator('.eps-ep[data-ep="1"]').getAttribute('data-state')) === 'free' && (await page.locator('.eps-ep[data-ep="2"]').getAttribute('data-state')) === 'locked' && (await page.locator('.eps-ep').count()) === 24);
    // 激活 4：页头、页脚、购买框三处都有「输入激活码」
    check('页头与页脚有「输入激活码」', (await page.locator('#pw-enter').isVisible()) && (await page.locator('#pw-foot-enter').isVisible()));
    await buyDialog(page);
    check('购买框里有「输入激活码」与「订单号找回」', (await page.locator('#to-enter').count()) === 1 && (await page.locator('#to-recover').count()) === 1);
    await page.click('#to-enter'); check('点「输入激活码」进入输入页', await page.locator('#pw-code-in').isVisible());
    await ctx.close(); }

  // 2. 购买：二维码、刷新不另建订单、模拟付款、发码、第 2 集切换；解绑前保存码
  { const { ctx, page } = await fresh();
    await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
    await buyDialog(page);
    check('结账框有支付方式选择，默认选中支付宝', (await page.locator('#pw-methods input[name=method]').count()) === 2 && await page.locator('#pw-methods input[value=alipay_f2f]').isChecked() && !(await page.locator('#pw-methods input[value=stripe_checkout]').isChecked()));
    check('支付方式标签：支付宝、银行卡（Stripe）', (await page.locator('#pw-methods').textContent()).includes('支付宝') && (await page.locator('#pw-methods').textContent()).includes('银行卡'));
    await page.click('#buy-season'); await page.waitForSelector('#pw-qr');
    check('支付宝：页面里画出二维码（svg，深色格不少于 200 个）', (await page.evaluate(() => document.querySelector('#pw-qr').tagName.toLowerCase())) === 'svg' && (await page.evaluate(() => (document.querySelector('#pw-qr path').getAttribute('d').match(/M/g) ?? []).length)) > 200);
    const orderNo = await page.locator('#pw-orderno').textContent();
    await page.reload(); await page.waitForSelector('#pw-status');
    check('内容 4：刷新后继续同一个订单，不另建', (await page.locator('#pw-orderno').textContent()) === orderNo && (await page.locator('#pw-status').textContent()).includes('确认'));
    await page.click('#mock-pay'); await page.waitForSelector('#pw-code', { timeout: 15000 });
    const code = (await page.locator('#pw-code').textContent()).trim();
    check('付款后显示激活码，订单记录已清理', /^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/.test(code) && (await lsGet(page, 'order')) === null);
    await page.click('#pw-done');
    await until(page, () => window.__jpl.v.currentSrc.includes('/video/s1/e02/'));
    check('「我已保存」后切到第 2 集（HEAD 通过权益校验）', true);
    check('选集里第 1 季标已解锁、第 2 集不再是未解锁', (await page.locator('.eps-tab[data-season="1"]').textContent()).includes('已解锁') && (await page.locator('.eps-ep[data-ep="2"]').getAttribute('data-state')) === 'open');
    // 激活 3：复制之前「确认解绑」是灰的；复制（或勾选已抄下）之后才可点
    await page.click('#pw-enter'); await page.waitForSelector('#pw-unbind'); await page.click('#pw-unbind');
    check('解绑：复制之前「确认解绑」是灰的', await page.locator('#pw-unbind-ok').isDisabled());
    await page.click('#pw-copy'); await until(page, () => document.querySelector('#pw-copy-note').textContent.length > 0);
    if ((await page.locator('#pw-copy-note').textContent()).includes('失败')) { check('复制失败时仍是灰的，要勾选「我已抄下」', await page.locator('#pw-unbind-ok').isDisabled()); await page.check('#pw-ack'); }
    check('解绑：复制（或勾选）之后「确认解绑」可点', !(await page.locator('#pw-unbind-ok').isDisabled()));
    await page.click('#pw-unbind-ok'); await page.waitForSelector('#pw-title:has-text("已解绑")');
    check('解绑后第 2 集回到未解锁、本地码副本已清除', (await page.locator('.eps-ep[data-ep="2"]').getAttribute('data-state')) === 'locked' && (await lsGet(page, 'code')) === null);
    // 同一个码在新浏览器上下文里输入激活
    const other = await fresh();
    await other.page.click('#pw-enter'); await other.page.fill('#pw-code-in', code.toLowerCase()); await other.page.click('#pw-activate');
    await until(other.page, () => document.querySelector('.eps-ep[data-ep="2"]').dataset.state === 'open');
    check('解绑后码仍有效：新上下文输入即解锁', true);
    await other.ctx.close(); await ctx.close(); }

  // 2b. Stripe 路径：选银行卡 → 跳到托管付款页（mock）→ 付款成功回到本站 → 自动继续同一个订单 → 发码 → 第 2 集
  { const { ctx, page } = await fresh();
    await buyDialog(page);
    await page.check('#pw-methods input[value=stripe_checkout]');
    check('选了银行卡后选择被记住（刷新结账框仍是银行卡）', (await page.locator('#pw-methods input[value=stripe_checkout]').isChecked()) && (await lsGet(page, 'method')) === '"stripe_checkout"');
    await page.click('#buy-season');
    await page.waitForURL(/\/api\/dev\/stripe\/[0-9A-Z]{12}$/, { timeout: 15000 });
    check('Stripe：跳转到付款页（mock 付款页，不出二维码）', (await page.locator('h1').textContent()).includes('Stripe') && (await page.locator('#stripe-pay').count()) === 1);
    await page.click('#stripe-pay');
    await page.waitForURL(/\/\?pay=return$/, { timeout: 15000 });
    await page.waitForSelector('#pw-code', { timeout: 20000 });
    const code = (await page.locator('#pw-code').textContent()).trim();
    check('Stripe：付完回到本站，自动继续同一个订单并发码', /^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/.test(code) && (await lsGet(page, 'order')) === null);
    await page.click('#pw-done'); await until(page, () => window.__jpl.v.currentSrc.includes('/video/s1/e02/'));
    check('Stripe：第 2 集解锁并切换', (await page.locator('.eps-ep[data-ep="2"]').getAttribute('data-state')) === 'open');
    await ctx.close(); }
  { const { ctx, page } = await fresh();   // 取消路径：在 Stripe 页点取消，回到本站，订单可以放弃，再选支付宝
    await buyDialog(page); await page.check('#pw-methods input[value=stripe_checkout]'); await page.click('#buy-season');
    await page.waitForURL(/\/api\/dev\/stripe\//, { timeout: 15000 }); await page.click('#stripe-cancel');
    await page.waitForURL(/\/\?pay=cancel$/); await page.waitForSelector('#pay-cancel', { timeout: 15000 });
    check('Stripe：取消回来后订单仍在「支付确认中」，可以放弃', (await page.locator('#pw-status').textContent()).includes('确认'));
    await page.click('#pay-cancel'); await page.waitForSelector('#buy-season');
    check('放弃后回到结账框，记住的是银行卡', await page.locator('#pw-methods input[value=stripe_checkout]').isChecked());
    await page.check('#pw-methods input[value=alipay_f2f]'); await page.click('#buy-season'); await page.waitForSelector('#pw-qr');
    check('改选支付宝后出二维码', true);
    await ctx.close(); }

  // 3. B5：领取响应丢了（请求到了服务端、响应没回到页面），页面下一次轮询拿到同一个码
  { const { ctx, page } = await fresh();
    let dropped = 0;
    await page.route('**/api/orders/*', safe(async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const resp = await route.fetch(); const j = await resp.json();
      if (j.status === 'claimed' && dropped === 0) { dropped++; return route.abort(); }
      return route.fulfill({ response: resp });
    }));
    await buyDialog(page); await page.click('#buy-season'); await page.waitForSelector('#mock-pay'); await page.click('#mock-pay');
    await page.waitForSelector('#pw-code', { timeout: 20000 });
    check('B5：第一次领取的响应丢了，下一次轮询仍拿到激活码', dropped === 1 && /^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/.test((await page.locator('#pw-code').textContent()).trim()));
    await ctx.close(); }

  // 4. B5：码已被领走（窗口过后）：不删订单号，引导用订单号找回
  { const { ctx, page } = await fresh();
    await page.route('**/api/orders/*', safe(async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const resp = await route.fetch(); const j = await resp.json();
      if (j.status === 'claimed') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'claimed', fresh: false, alreadyClaimed: true, attached: false, code: null }) });
      return route.fulfill({ response: resp });
    }));
    await buyDialog(page); await page.click('#buy-season'); await page.waitForSelector('#mock-pay');
    const orderNo = await page.locator('#pw-orderno').textContent(); await page.click('#mock-pay');
    await page.waitForSelector('#pw-go-recover', { timeout: 20000 });
    const kept = JSON.parse(await lsGet(page, 'order') ?? 'null');
    check('B5：码已被领走：不说「权益已加到现有码」，保留订单号并引导找回', kept?.orderNo === orderNo && !(await page.locator('#pw-title').textContent()).includes('已解锁') && (await page.locator('#pw-orderno').textContent()) === orderNo);
    await page.click('#pw-go-recover'); await page.fill('#pw-order-in', orderNo); await page.click('#pw-recover');
    await page.waitForSelector('#pw-code', { timeout: 15000 });
    check('用订单号找回得到新码', true);
    await ctx.close(); }

  // 5. R4：断网 / 网关错误不抛错、不丢订单
  { const { ctx, page } = await fresh();
    await buyDialog(page); await page.click('#buy-season'); await page.waitForSelector('#mock-pay');
    const before = await lsGet(page, 'order');
    await page.route('**/api/orders/*', (route) => (route.request().method() === 'GET' ? route.abort() : route.continue()));
    await page.waitForTimeout(4500);
    check('R4：轮询断网时订单记录不被删，页面没有未捕获错误', (await lsGet(page, 'order')) === before && errors.length === 0, errors.join('|'));
    await page.unroute('**/api/orders/*');
    await page.route('**/api/orders', (route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<html>bad gateway</html>' }));
    await page.click('#pay-cancel'); await page.waitForSelector('#buy-season'); await page.click('#buy-season');
    await page.waitForSelector('#pw-title:has-text("出错了")');
    check('R4：建单遇到网关 HTML 错误页：提示出错，没有未捕获错误', errors.length === 0, errors.join('|'));
    await ctx.close(); }

  check('整个过程没有未捕获的页面错误', errors.length === 0, errors.join('|'));
} catch (e) {
  results.push('FAIL 脚本异常 ' + (e.stack ?? e));
} finally {
  await browser.close().catch(() => {});
  child?.kill();
}
console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`e2e-paywall: ${results.length - failed}/${results.length} 项通过`);
process.exit(failed ? 1 : 0);
