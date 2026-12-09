// 验收脚本：用全新 user-data-dir 的系统 Chrome（无头）逐方向 × 视图 × 视口检查。
// 用法：node design/previews/audit.mjs <站点根 URL> [--shots <目录>]
// 需要 playwright-core（不在仓库依赖里）：PW=<playwright-core 的入口路径> node design/previews/audit.mjs http://127.0.0.1:24190
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { chromium } = await import(process.env.PW || 'playwright-core');
const base = (process.argv[2] || 'http://127.0.0.1:24190').replace(/\/$/, '');
const shotsIdx = process.argv.indexOf('--shots');
const shots = shotsIdx > 0 ? process.argv[shotsIdx + 1] : null;
if (shots) mkdirSync(shots, { recursive: true });

const profile = mkdtempSync(join(tmpdir(), 'maomao-audit-'));
const ctx = await chromium.launchPersistentContext(profile, { channel: process.env.E2E_CHANNEL || 'chrome', headless: true });
const SIZES = { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844 } };
const DIRS = ['a', 'b', 'c', 'd'];
const VIEWS = ['home', 'watch', 'paywall'];
let fails = 0;
const rows = [];
const bad = (msg) => { fails++; console.log('  ✗ ' + msg); };

for (const dir of DIRS) {
  for (const [sizeName, size] of Object.entries(SIZES)) {
    for (const view of VIEWS) {
      const page = await ctx.newPage();
      await page.setViewportSize(size);
      const problems = [];
      page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
      page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') problems.push('console.' + m.type() + ': ' + m.text()); });
      page.on('requestfailed', (r) => problems.push('requestfailed: ' + r.url()));
      page.on('response', (r) => { if (r.status() >= 400) problems.push(`http ${r.status()}: ${r.url()}`); });
      const url = `${base}/${dir}/#${view}`;
      const resp = await page.goto(url, { waitUntil: 'load' });
      await page.waitForTimeout(350);
      const tag = `${dir.toUpperCase()} ${sizeName} ${view}`;
      const r = await page.evaluate(() => {
        const q = (s) => document.querySelector(s);
        const sels = [...document.querySelectorAll('.sel')].filter((s) => s.offsetParent !== null).map((s) => {
          const sel = s.querySelector('select').getBoundingClientRect();
          const ico = (s.querySelector('svg') || {}).getBoundingClientRect?.call(s.querySelector('svg'));
          return ico ? Math.abs((sel.top + sel.height / 2) - (ico.top + ico.height / 2)) : 99;
        });
        const bar = q('#pvbar');
        const nav = [...document.querySelectorAll('.nav button,.mob-nav button,.mnav button,.tabs button,.mtabs button')].filter((b) => b.offsetParent !== null).length;
        const modal = q('#modal');
        return {
          overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          bodyOverflow: document.body.scrollWidth - document.documentElement.clientWidth,
          robots: (q('meta[name=robots]') || {}).content,
          bar: !!bar, barLinks: bar ? [...bar.querySelectorAll('a')].map((a) => a.getAttribute('href')) : [],
          selMaxOff: sels.length ? Math.max(...sels) : 0, selCount: sels.length,
          navVisible: nav,
          modalOn: !!(modal && modal.classList.contains('on')),
          payDefault: (q('.pay-opt[aria-checked=true]') || {}).dataset?.pay,
          title: document.title,
          watchOn: !!(q('#v-watch') && q('#v-watch').classList.contains('on')),
          homeOn: !!(q('#v-home') && q('#v-home').classList.contains('on')),
        };
      });
      if (dir === 'b') {
        // 方向 B 的扁平按钮：按钮类元素的 computed box-shadow 必须为 none；Tab 能看到 outline 聚焦环
        const shadows = await page.evaluate(() => [...document.querySelectorAll('button,select,input,.btn')]
          .filter((e) => e.offsetParent !== null || getComputedStyle(e).position === 'fixed')
          .map((e) => ({ c: e.className || e.tagName, s: getComputedStyle(e).boxShadow })).filter((x) => x.s !== 'none'));
        if (shadows.length) bad(`${dir.toUpperCase()} ${sizeName} ${view}: 按钮有 box-shadow ${JSON.stringify(shadows.slice(0, 4))}`);
        const rings = [];
        for (let i = 0; i < 4; i++) {
          await page.keyboard.press('Tab');
          rings.push(await page.evaluate(() => { const e = document.activeElement; const c = getComputedStyle(e); return { w: parseFloat(c.outlineWidth), st: c.outlineStyle, sh: c.boxShadow, tag: e.tagName }; }));
        }
        const okRing = rings.filter((x) => x.st !== 'none' && x.w >= 2 && x.sh === 'none');
        if (okRing.length < 3) bad(`${dir.toUpperCase()} ${sizeName} ${view}: Tab 聚焦环不清晰 ${JSON.stringify(rings)}`);
      }
      const status = resp.status();
      const xr = resp.headers()['x-robots-tag'];
      const ok = [];
      if (status !== 200) bad(`${tag}: HTTP ${status}`); else ok.push('200');
      if (!/noindex/.test(xr || '')) bad(`${tag}: 缺 X-Robots-Tag（${xr}）`); else ok.push('X-Robots');
      if (!/noindex/.test(r.robots || '')) bad(`${tag}: 缺 meta robots`);
      if (problems.length) bad(`${tag}: 控制台/网络问题 ${JSON.stringify(problems)}`);
      if (r.overflow > 0 || r.bodyOverflow > 0) bad(`${tag}: 横向滚动 ${r.overflow}/${r.bodyOverflow}`);
      if (!r.bar || r.barLinks.length !== 4) bad(`${tag}: 预览条异常 ${JSON.stringify(r.barLinks)}`);
      if (r.selCount && r.selMaxOff > 0.6) bad(`${tag}: 下拉图标未居中，偏差 ${r.selMaxOff}px`);
      if (sizeName === 'mobile' && view !== 'paywall' && r.navVisible < 2) bad(`${tag}: 手机端导航不可见`);
      if (view === 'paywall') {
        if (!r.modalOn) bad(`${tag}: 付费墙未打开`);
        if (r.payDefault !== 'alipay') bad(`${tag}: 支付方式默认不是支付宝（${r.payDefault}）`);
      }
      if (view === 'watch' && !r.watchOn) bad(`${tag}: 播放页未显示`);
      if (view === 'home' && !r.homeOn) bad(`${tag}: 首页未显示`);
      rows.push(`${tag.padEnd(22)} ${status} noindex=${/noindex/.test(xr || '') && /noindex/.test(r.robots || '')} overflow=${r.overflow} selOff=${r.selMaxOff.toFixed(2)}(${r.selCount}) nav=${r.navVisible} ${view === 'paywall' ? 'pay=' + r.payDefault : ''}`);
      if (shots) await page.screenshot({ path: join(shots, `${dir}-${view}-${sizeName}.png`) });
      await page.close();
    }
  }
}

// 付费墙：切换到银行卡 → 按钮与选中态同步
for (const dir of DIRS) {
  const page = await ctx.newPage();
  await page.setViewportSize(SIZES.desktop);
  await page.goto(`${base}/${dir}/#paywall`, { waitUntil: 'load' });
  await page.click('.pay-opt[data-pay=card]');
  const t = await page.evaluate(() => ({ go: document.getElementById('pay-go').textContent, a: document.querySelector('.pay-opt[data-pay=alipay]').getAttribute('aria-checked'), c: document.querySelector('.pay-opt[data-pay=card]').getAttribute('aria-checked') }));
  if (!(t.c === 'true' && t.a === 'false' && /银行卡/.test(t.go))) bad(`${dir.toUpperCase()}: 银行卡切换失败 ${JSON.stringify(t)}`);
  await page.click('.plan[data-plan=all]');
  const amt = await page.evaluate(() => document.getElementById('pay-amount').textContent);
  if (amt !== '¥198.00') bad(`${dir.toUpperCase()}: 全部季价格未同步（${amt}）`);
  await page.close();
}

// 预览条：从 B 的播放页切到 D，仍在播放页
{
  const page = await ctx.newPage();
  await page.setViewportSize(SIZES.desktop);
  await page.goto(`${base}/b/#watch`, { waitUntil: 'load' });
  await page.click('#pvbar a[data-dir=d]');
  await page.waitForURL(/\/d\/#watch/);
  const on = await page.evaluate(() => document.getElementById('v-watch').classList.contains('on'));
  if (!on) bad('预览条切换后没有停在播放页');
  await page.close();
}

// D：夜读切换可用、跨刷新记住、再切回
for (const [sizeName, size] of Object.entries(SIZES)) {
  const page = await ctx.newPage();
  await page.setViewportSize(size);
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(`${base}/d/#home`, { waitUntil: 'load' });
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const theme = () => page.evaluate(() => document.documentElement.getAttribute('data-theme'));
  const before = await bg();
  const vis = await page.isVisible('[data-theme-set=dark]');
  if (!vis) bad(`D ${sizeName}: 夜读按钮不可见`);
  await page.click('[data-theme-set=dark]');
  const dark = await bg();
  if ((await theme()) !== 'dark' || dark === before) bad(`D ${sizeName}: 切到夜读失败（${before} → ${dark}）`);
  await page.reload({ waitUntil: 'load' });
  if ((await theme()) !== 'dark' || (await bg()) !== dark) bad(`D ${sizeName}: 刷新后没有记住夜读`);
  for (const v of ['watch', 'paywall']) {
    await page.goto('about:blank');
    await page.goto(`${base}/d/#${v}`, { waitUntil: 'load' });
    const ov = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if ((await theme()) !== 'dark' || ov > 0) bad(`D ${sizeName} ${v}: 夜读下异常（theme=${await theme()} overflow=${ov}）`);
    await page.waitForTimeout(400);
    if (shots) await page.screenshot({ path: join(shots, `d-${v}-${sizeName}-dark.png`) });
  }
  await page.goto('about:blank');
  await page.goto(`${base}/d/#home`, { waitUntil: 'load' });
  if (shots) await page.screenshot({ path: join(shots, `d-home-${sizeName}-dark.png`) });
  await page.click('[data-theme-set=light]');
  if ((await bg()) !== before) bad(`D ${sizeName}: 切回日读后底色不一致`);
  if (errs.length) bad(`D ${sizeName}: pageerror ${errs}`);
  rows.push(`D ${sizeName} 夜读切换 ok：${before} → ${dark}，刷新后保持`);
  await page.close();
}

await ctx.close();
rmSync(profile, { recursive: true, force: true });
console.log(rows.join('\n'));
console.log(fails ? `\n✗ ${fails} 项不通过` : '\n✓ 全部通过');
process.exit(fails ? 1 : 0);
