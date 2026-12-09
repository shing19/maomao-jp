// 付费墙前端的浏览器回归（public/pay.js + app.js）：真实 Chrome + 真实 server.mjs（MAOMAO_PAYMENT=mock，临时数据目录与数据库）。
// 覆盖状态图（docs/product-design/state-charts.md 图 1）里只能在页面上看见的不变量：「即将推出」没有购买按钮、购买框与页脚都有「输入激活码」、
// 刷新不另建订单、复制之前「确认解绑」是灰的、领取响应丢了页面仍能拿到码、码被领走时不丢订单号、断网不丢订单、买点数只加点数。
// 两条支付路径都走：支付宝（PC 出二维码，页面里自己画）与 Stripe（跳转到托管付款页再回来；mock 的付款页是本站 /api/dev/stripe/<订单号>）。
// 本机复用已有的服务：BASE=http://127.0.0.1:14527 node scripts/ci/e2e-paywall.mjs（远端预览经 ssh -L；此时不起新服务）。
import fs from 'node:fs';
import path from 'node:path';
import { root, check, results, children, tmpDir, start, SQLITE, makeGreyVideo, launch, until, sleep, newPage, finish } from './e2e-lib.mjs';

const tmp = tmpDir('maomao-e2e-pw-');
let base = process.env.BASE;
const lsGet = (page, k) => page.evaluate((key) => localStorage.getItem('jpl.' + key), k);
const CODE_RE = /^[0-9A-Z]{4}(-[0-9A-Z]{4}){3}$/;
// 关闭上下文时还有在途的路由回调会抛 Target closed：吞掉，不让它变成未处理的 rejection
const safe = (fn) => async (route) => { try { return await fn(route); } catch (e) { if (!/closed|Target|aborted/i.test(String(e))) throw e; } };
const errors = [];
async function fresh(browser, opts = {}) {
  const page = await newPage(browser, { viewport: { width: 1280, height: 860 }, ...opts });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(base + '/'); await until(page, () => document.querySelectorAll('.dr').length === 24 && window.__pw?.st.api);
  return page;
}
const buyDialog = async (page, ep = 2) => { await page.click(`.dr[data-ep="${ep}"]`); await page.waitForSelector('#modal #buy-season'); };
const modalTitle = (page) => page.evaluate(() => document.querySelector('#modal h2')?.textContent ?? '');
const drawerState = (page, ep) => page.getAttribute(`.dr[data-ep="${ep}"]`, 'data-state');
const method = (page, id) => page.locator(`#pw-methods [data-method=${id}]`);

let browser;
try {
  if (!base) {
    const dir = tmpDir('maomao-e2e-pwdata-'); const grey = makeGreyVideo(tmp, 60);
    for (const e of ['e01', 'e02']) { const f = path.join(dir, 'video', 's1', e, 'hevc.mp4'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.copyFileSync(grey, f); }
    base = await start(path.join(root, 'server.mjs'), { MAOMAO_DATA_DIR: dir, MAOMAO_PAYMENT: 'mock', VIDEO: grey }, SQLITE);
  }
  browser = await launch();

  // 1. 选集：即将推出没有购买按钮；第 1 话免费、其余未解锁；购买框、页脚都有「输入激活码」
  { const page = await fresh(browser);
    const seasons = await page.evaluate(() => [...document.querySelectorAll('#seasons .season')].map((s) => [s.classList.contains('soon'), s.querySelectorAll('button').length]));
    check('选集：第二、三季「即将推出」且没有任何购买按钮', seasons.length === 3 && seasons[1][0] && seasons[2][0] && seasons[1][1] === 0 && seasons[2][1] === 0, JSON.stringify(seasons));
    check('第 1 季：第 01 话免费、第 02 话未解锁、共 24 话', (await drawerState(page, 1)) === 'free' && (await drawerState(page, 2)) === 'locked' && (await page.locator('.dr').count()) === 24);
    check('顶栏、页脚有「输入激活码」，点数芯片显示「送 10」', (await page.textContent('#btn-rights')).includes('激活码') && (await page.textContent('#foot-code')) === '输入激活码' && (await page.textContent('#pts-n')) === '送 10');
    await buyDialog(page);
    check('购买框：解锁第一季、试行价、默认支付宝、没有第二三季购买入口', (await modalTitle(page)).includes('解锁') && (await page.textContent('#modal')).includes('试行价') && !(await page.locator('#buy-pass, #buy-pass_points').count()));
    check('购买框里有「输入激活码」与「订单号找回」', (await page.locator('#to-enter').count()) === 1 && (await page.locator('#to-recover').count()) === 1);
    await page.click('#to-enter'); check('点「输入激活码」进入输入页', await page.locator('#pw-code-in').isVisible());
    await page.fill('#pw-code-in', 'AAAA-BBBB-CCCC-DDDD'); await page.click('#pw-activate'); await page.waitForSelector('#pw-err:not(:empty)');
    check('错码：提示「无效或已失效」，输入保留', (await page.textContent('#pw-err')).includes('无效或已失效') && (await page.inputValue('#pw-code-in')) === 'AAAA-BBBB-CCCC-DDDD');
    await page.ctx.close(); }

  // 2. 购买：二维码、刷新不另建订单、模拟付款、发码、切到第 2 话；解绑前保存码
  { const page = await fresh(browser);
    await page.ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
    await buyDialog(page);
    check('结账框有支付方式选择，默认选中支付宝', (await page.locator('#pw-methods [data-method]').count()) === 2 && (await method(page, 'alipay_f2f').getAttribute('aria-checked')) === 'true' && (await method(page, 'stripe_checkout').getAttribute('aria-checked')) === 'false');
    check('支付方式标签：支付宝、银行卡；主按钮「用支付宝支付 ¥…」，价格来自配置', (await page.textContent('#pw-methods')).includes('支付宝') && (await page.textContent('#pw-methods')).includes('银行卡') && /^用支付宝支付 ¥\d+/.test(await page.textContent('#buy-season')));
    const priceCfg = await page.evaluate(async () => { const c = await (await fetch('/api/catalog')).json(); return c.catalog.seasonCents / 100; });
    check('页面显示的价格等于 /api/catalog 的配置（没有写死）', (await page.textContent('#buy-season')).includes('¥' + priceCfg), String(priceCfg));
    await page.click('#buy-season'); await page.waitForSelector('#pw-qr');
    check('支付宝：页面里画出二维码（svg，深色格不少于 200 个）', (await page.evaluate(() => document.querySelector('#pw-qr').tagName.toLowerCase())) === 'svg' && (await page.evaluate(() => (document.querySelector('#pw-qr path').getAttribute('d').match(/M/g) ?? []).length)) > 200);
    const orderNo = await page.locator('#pw-orderno').textContent();
    await page.reload(); await page.waitForSelector('#pw-status');
    check('刷新后继续同一个订单，不另建', (await page.locator('#pw-orderno').textContent()) === orderNo && (await page.locator('#pw-status').textContent()).includes('确认'));
    await page.click('#mock-pay'); await page.waitForSelector('#pw-code', { timeout: 15000 });
    const code = (await page.locator('#pw-code').textContent()).trim();
    check('付款后显示激活码（只此一次），订单记录已清理', CODE_RE.test(code) && (await lsGet(page, 'order')) === null);
    await page.click('#pw-done');
    await until(page, () => location.hash === '#/watch/2' && window.__jpl.v.currentSrc.includes('/video/s1/e02/'));
    check('「我已保存」后进入第 2 话（HEAD 通过权益校验，视频走 /video/s1/e02/hevc.mp4）', true);
    check('点数 +赠送：芯片显示余额', /^\d+(\.\d)?$/.test(await page.textContent('#pts-n')), await page.textContent('#pts-n'));
    await page.click('.brand'); await until(page, () => document.querySelector('#v-home').classList.contains('on'));
    check('首页：药柜 02 号解锁、季卡「已解锁」、顶栏变「我的权益」', (await drawerState(page, 2)) === 'owned' && (await page.textContent('#seasons .season:first-child')).includes('已解锁') && (await page.textContent('#btn-rights')) === '我的权益');
    // 我的权益页：季、点数、设备；买点数只加点数
    await page.click('#btn-rights'); await until(page, () => document.querySelector('#v-rights').classList.contains('on') && document.querySelector('#pw-points'));
    const rights = await page.textContent('#rights');
    check('我的权益：第一季已解锁、二三季即将推出、设备 1/3、没有第二三季购买按钮', rights.includes('已解锁') && (rights.match(/即将推出/g) ?? []).length === 2 && /设备 1\/3/.test(rights) && !(await page.locator('#rights button:has-text("第二季"), #rights button:has-text("第三季")').count()));
    const pts0 = await page.evaluate(async () => (await (await fetch('/api/me')).json()).points);
    await page.click('#rights-points'); await page.waitForSelector('#buy-points'); await page.click('#modal [data-pack="1"]');
    await page.click('#buy-points'); await page.waitForSelector('#mock-pay'); await page.click('#mock-pay');
    await page.waitForSelector('#pw-done', { timeout: 15000 });
    check('买点数：付款成功只加点数，不再发激活码', (await modalTitle(page)).includes('点数已到账') && !(await page.locator('#pw-code').count()));
    await page.click('#pw-done'); const pts1 = await page.evaluate(async () => (await (await fetch('/api/me')).json()).points);
    check('点数按所选档位增加', pts1 > pts0, `${pts0} → ${pts1}`);
    // 解绑：复制之前「确认解绑」是灰的；复制（或勾选已抄下）之后才可点
    await page.click('#pw-unbind'); await page.waitForSelector('#pw-unbind-ok');
    check('解绑：复制之前「确认解绑」是灰的', await page.locator('#pw-unbind-ok').isDisabled());
    await page.click('#pw-copy'); await until(page, () => document.querySelector('#pw-copy-note').textContent.length > 0);
    if ((await page.locator('#pw-copy-note').textContent()).includes('失败')) { check('复制失败时仍是灰的，要勾选「我已抄下」', await page.locator('#pw-unbind-ok').isDisabled()); await page.click('#pw-ack'); }
    check('解绑：复制（或勾选）之后「确认解绑」可点', !(await page.locator('#pw-unbind-ok').isDisabled()));
    await page.click('#pw-unbind-ok'); await page.waitForSelector('#modal h2:has-text("已解绑")');
    await page.click('#modal .btn.primary'); await page.click('.brand'); await until(page, () => document.querySelector('#v-home').classList.contains('on'));
    check('解绑后第 02 话回到未解锁、本地码副本已清除、顶栏回到「输入激活码」', (await drawerState(page, 2)) === 'locked' && (await lsGet(page, 'code')) === null && (await page.textContent('#btn-rights')).includes('激活码'));
    // 同一个码在新浏览器上下文里输入激活
    const other = await fresh(browser);
    await other.click('#btn-rights'); await other.fill('#pw-code-in', code.toLowerCase()); await other.click('#pw-activate');
    await until(other, () => document.querySelector('.dr[data-ep="2"]').dataset.state === 'owned');
    check('解绑后码仍有效：新上下文输入（小写也行）即解锁', true);
    await other.ctx.close(); await page.ctx.close(); }

  // 2b. Stripe 路径：选银行卡 → 跳到托管付款页（mock）→ 付款成功回到本站 → 自动继续同一个订单 → 发码 → 第 2 话
  { const page = await fresh(browser);
    await buyDialog(page);
    await method(page, 'stripe_checkout').click();
    check('选了银行卡后选择被记住，主按钮变「用银行卡支付」', (await method(page, 'stripe_checkout').getAttribute('aria-checked')) === 'true' && (await lsGet(page, 'method')) === '"stripe_checkout"' && (await page.textContent('#buy-season')).startsWith('用银行卡支付'));
    await page.click('#buy-season');
    await page.waitForURL(/\/api\/dev\/stripe\/[0-9A-Z]{12}$/, { timeout: 15000 });
    check('Stripe：跳转到付款页（mock 付款页，不出二维码）', (await page.locator('h1').textContent()).includes('Stripe') && (await page.locator('#stripe-pay').count()) === 1);
    await page.click('#stripe-pay');
    await page.waitForURL(/\/\?pay=return$/, { timeout: 15000 });
    await page.waitForSelector('#pw-code', { timeout: 20000 });
    const code = (await page.locator('#pw-code').textContent()).trim();
    check('Stripe：付完回到本站，自动继续同一个订单并发码', CODE_RE.test(code) && (await lsGet(page, 'order')) === null);
    await page.click('#pw-done'); await until(page, () => window.__jpl.v.currentSrc.includes('/video/s1/e02/'));
    check('Stripe：第 2 话解锁并切换', true);
    await page.ctx.close(); }
  { const page = await fresh(browser);   // 取消路径：在 Stripe 页点取消，回到本站，订单可以放弃，再选支付宝
    await buyDialog(page); await method(page, 'stripe_checkout').click(); await page.click('#buy-season');
    await page.waitForURL(/\/api\/dev\/stripe\//, { timeout: 15000 }); await page.click('#stripe-cancel');
    await page.waitForURL(/\/\?pay=cancel$/); await page.waitForSelector('#pay-cancel', { timeout: 15000 });
    check('Stripe：取消回来后订单仍在「支付确认中」，可以放弃', (await page.locator('#pw-status').textContent()).includes('确认'));
    await page.click('#pay-cancel'); await page.waitForSelector('#buy-season');
    check('放弃后回到结账框，记住的是银行卡', (await method(page, 'stripe_checkout').getAttribute('aria-checked')) === 'true');
    await method(page, 'alipay_f2f').click(); await page.click('#buy-season'); await page.waitForSelector('#pw-qr');
    check('改选支付宝后出二维码', true);
    await page.ctx.close(); }

  // 3. 领取响应丢了（请求到了服务端、响应没回到页面），页面下一次轮询拿到同一个码
  { const page = await fresh(browser); let dropped = 0;
    await page.route('**/api/orders/*', safe(async (route) => {
      if (route.request().method() !== 'GET') return route.continue();
      const resp = await route.fetch(); const j = await resp.json();
      if (j.status === 'claimed' && dropped === 0) { dropped++; return route.abort(); }
      return route.fulfill({ response: resp });
    }));
    await buyDialog(page); await page.click('#buy-season'); await page.waitForSelector('#mock-pay'); await page.click('#mock-pay');
    await page.waitForSelector('#pw-code', { timeout: 20000 });
    check('第一次领取的响应丢了，下一次轮询仍拿到激活码', dropped === 1 && CODE_RE.test((await page.locator('#pw-code').textContent()).trim()));
    await page.ctx.close(); }

  // 4. 码已被领走（窗口过后）：不删订单号，引导用订单号找回
  { const page = await fresh(browser);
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
    check('码已被领走：不说「已解锁」，保留订单号并引导找回', kept?.orderNo === orderNo && !(await modalTitle(page)).includes('已解锁') && (await page.locator('#pw-orderno').textContent()) === orderNo);
    await page.click('#pw-go-recover'); await page.fill('#pw-order-in', orderNo); await page.click('#pw-recover');
    await page.waitForSelector('#pw-code', { timeout: 15000 });
    check('用订单号找回得到新码（旧码作废）', CODE_RE.test((await page.locator('#pw-code').textContent()).trim()));
    await page.ctx.close(); }

  // 5. 断网 / 网关错误不抛错、不丢订单
  { const page = await fresh(browser);
    await buyDialog(page); await page.click('#buy-season'); await page.waitForSelector('#mock-pay');
    const before = await lsGet(page, 'order');
    await page.route('**/api/orders/*', (route) => (route.request().method() === 'GET' ? route.abort() : route.continue()));
    await sleep(4500);
    check('轮询断网时订单记录不被删，页面没有未捕获错误', (await lsGet(page, 'order')) === before && errors.length === 0, errors.join('|'));
    await page.unroute('**/api/orders/*');
    await page.route('**/api/orders', (route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<html>bad gateway</html>' }));
    await page.click('#pay-cancel'); await page.waitForSelector('#buy-season'); await page.click('#buy-season');
    await page.waitForSelector('#modal h2:has-text("出错了")');
    check('建单遇到网关 HTML 错误页：提示出错，没有未捕获错误', errors.length === 0, errors.join('|'));
    await page.ctx.close(); }

  // 6. 没有权益直接访问 #/watch/2：回到首页弹购买框；服务端 403 才是底线
  { const page = await fresh(browser);
    await page.goto(base + '/#/watch/2'); await page.waitForSelector('#modal #buy-season');
    check('URL 直达 #/watch/2 没有权益：回到首页并弹购买框', await page.evaluate(() => document.querySelector('#v-home').classList.contains('on')));
    check('服务端：没有权益请求第 2 话视频 403', (await page.evaluate(() => fetch('/video/s1/e02/hevc.mp4', { method: 'HEAD' }).then((r) => r.status))) === 403);
    await page.ctx.close(); }
  check('整个过程没有未捕获的页面错误', errors.length === 0, errors.join('|'));
} catch (e) {
  results.push('FAIL 脚本异常 ' + (e.stack ?? e));
} finally {
  await browser?.close().catch(() => {});
  for (const c of children) c.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(finish('e2e-paywall'));
