// 用全新 user-data-dir 的系统 Chrome（无头）截方向 × 三个视图 × 桌面/手机。
// 需要：npm i --no-save playwright-core@1.65.2 与本机 Google Chrome。用法：node design/prototypes/shoot.mjs [honzo ...]
import { chromium } from 'playwright-core';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'shots');
mkdirSync(out, { recursive: true });
const profile = mkdtempSync(join(tmpdir(), 'maomao-shot-'));
const ctx = await chromium.launchPersistentContext(profile, { channel: process.env.E2E_CHANNEL || 'chrome', headless: true });
const sizes = { desktop: { width: 1440, height: 900 }, mobile: { width: 390, height: 844 } };
const dirs = process.argv.slice(2).length ? process.argv.slice(2) : ['suzaku', 'yakusou', 'honzo'];
for (const dir of dirs) {
  for (const view of ['home', 'watch', 'modal']) {
    for (const [name, size] of Object.entries(sizes)) {
      const page = await ctx.newPage();
      await page.setViewportSize(size);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.goto(pathToFileURL(join(here, dir, 'index.html')).href + '#' + view);
      await page.waitForTimeout(500);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      await page.screenshot({ path: join(out, `${dir}-${view}-${name}.png`) });
      if (view !== 'modal') await page.screenshot({ path: join(out, `${dir}-${view}-${name}-full.png`), fullPage: true });
      console.log(dir, view, name, 'overflowX=' + overflow, errors.length ? errors : '');
      await page.close();
    }
  }
}
await ctx.close();
rmSync(profile, { recursive: true, force: true });
