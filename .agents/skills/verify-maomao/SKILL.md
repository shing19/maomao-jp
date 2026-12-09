---
name: verify-maomao
description: "验收「猫猫教室」学习站（本机 127.0.0.1:4517 与公开站 maomao.shing19.cc）的行为。改动播放器、字幕注音、时间轴知识卡、控制条快捷键、全屏、数据脚本或公开部署后，用它决定要驱动哪些路径、拿什么当证据，并逐条排查 Gotchas。"
disable-model-invocation: true
---

# Verify Maomao

「猫猫教室」是单页站（哈希路由，ES 模块，无构建步骤）：`public/index.html` + `public/app.js`（路由、首页）+ `watch.js` / `player.js` / `timeline.js`（播放页）+ `pay.js`（付费墙）+ `settings.js` 等，数据在 `data/*.json`。产品名读 `public/config.js`。本机由 `server.mjs` 提供，公开站由 `deploy/build.py` 打包、`deploy/server.mjs` 提供。

## 什么时候用

- 改了 `public/`、`data/`、`scripts/`、`deploy/` 里的任何文件，交付前做验收。
- 有人报告学习站的显示或播放问题，先按功能区复现再派修。
- 公开站重新发布后做回归。

纯文案（README、`docs/`）改动不需要。

## 怎么找功能区

1. 打开 [`references/features/README.md`](references/features/README.md)，按改动文件或用户描述找到功能区。
2. 读对应文件的四段：Sub-features（统一叫法）、入口、驱动与验证、Gotchas。
3. 改动跨区（例如全屏里的字幕），每个相关文件都要读。广泛回归就按 README 从上到下走一遍。

## 环境

- **本机**：`VIDEO=/path/to/01.mp4 node server.mjs`，打开 `http://127.0.0.1:4517/`。仓库不含视频，没有 `VIDEO` 时 `/video/01.mp4` 会报错。
- **公开站**：`https://maomao.shing19.cc/`，匿名可看。只读验证，不改线上运行环境；重新发布走 `hostinger-cloudflare-tunnel-deploy` skill。
- **远端开发机**：后端（`server/`、`/api/*`、付费视频）在 Hostinger 上开发和预览，Mac 只交换代码，做法见 [remote-dev](references/features/remote-dev.md)。远端不能出站也不能连 127.0.0.1 TCP，预览走 Unix socket 加 `ssh -L`。
- **浏览器**：用隔离的无头浏览器（新 user-data-dir 的 Google Chrome，或 Playwright），不碰 Shing 日常 Chrome 和 Orca 内置浏览器的标签。视频只有 HEVC：能解码的浏览器只有 Safari 和带系统 HEVC 支持的 Chrome / Edge，Playwright 自带 Chromium 不行（会显示提示卡），见 [public-deploy](references/features/public-deploy.md)。
- 每次用全新浏览器上下文：开关、筛选、倍速存在 `localStorage` 的 `jpl.*` 键里，旧状态会让测试假通过或假失败。

## 证据标准

- 走用户真实路径：点按钮、按快捷键、拖进度条。`page.evaluate` 只用来在操作之后读状态（`v.currentTime`、`#jpl-now` 的 data 属性、类名、`localStorage`），不用来直接调内部函数代替操作。
- 涉及画面的改动（字幕位置、注音、全屏、控制条）必须截实际播放画面，至少覆盖对应文件列出的固定时间点。只看 DOM 不算。
- 同时记录触发动作和稳定后的结果；需要持久化的，再刷新一次核对。
- 路径够不到时（如真机 iPhone、需加载真实扩展），写明被什么挡住，并做最接近的那条真实路径。

## 必须逐条过 Gotchas

验收结论里列出所读功能区的每条 Gotcha，逐条写「已查 / 不适用（原因）/ 未能查（阻塞）」。Gotchas 里的坑都真实发生过或会造成假通过，跳过任何一条都不能算验收通过。

新踩到的坑写回对应功能区文件的 Gotchas，附出处（commit、Orca 事项号或证据截图）；功能、入口或叫法变了，同步改 Sub-features 和入口段。
