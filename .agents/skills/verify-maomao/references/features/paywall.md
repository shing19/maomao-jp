# 付费墙（选集、购买框、解锁状态）

页面右栏顶部的选集：按季分组，每季第 1 集免费，其余集未解锁时点开弹出购买框；第二、三季「即将推出」不可买。设计见 `docs/state-charts/content-access.md`，决策见 `docs/decisions.md` D13。前端在 `public/paywall.js`，样式在 `app.css` 末尾；价目、通票开关在 `server/config.json`（带 `status: proposed` 的数字待 Shing 确认）。

## Sub-features

- 选集（`#eps`）：季标签 `.eps-tab`（第二、三季带「即将推出」，已解锁的季带「已解锁」）、集按钮 `.eps-ep`（`data-state` = `free` / `open` / `locked`，当前集 `.on`）
- 点锁定的集 → `#pw-dlg` 购买框：先选支付方式 `#pw-methods`（支付宝默认选中 / 银行卡 Stripe，选择记在 `jpl.method`；Stripe 配成美元时按钮价格随方式变），单季 `#buy-season`（¥18，赠 50 点，价格来自 `/api/catalog`）、通票 `#buy-pass` / `#buy-pass_points`（`passEnabled` 默认关，没有入口）、「已有激活码？输入」`#to-enter`、「丢了码？用订单号找回」`#to-recover`
- 第二、三季：选集里只有「即将推出」，没有任何购买按钮；通票开着时只出现在购买框里，写明含未上线的季与退款条件
- 其他集：第 1 季第 1 集是原来的 `/video/01.mp4`；其余集走 `/video/s<季>/e<集>/h264.mp4`，切集前先 `HEAD` 问服务端（403 弹购买框，404 提示「视频还没上传」）；只有第 1 集有字幕与知识卡，其余集时间轴写「还在制作中」
- 没有后端 API 的环境（公开站现在就是）：`/api/catalog` 不可用，整个付费墙不出现，页面和以前一样
- 弹窗打开时 `app.js` 的全局快捷键（空格、`F`、`[` `]`、`R`）不响应

## 入口（用户视角）

打开首页 → 右栏第一块是选集；点灰色的「未解锁」集；页头「输入激活码」、页脚「输入激活码 · 丢了码？用订单号找回」。远端预览见 `docs/remote-dev.md`，`MAOMAO_PAYMENT=mock` 时付款框里有「模拟支付成功」。

## 驱动与验证

- 自动：`scripts/ci/paywall.test.mjs`（【内容1】【内容3】【内容4】系列：买单季前后第 2 集 403 → 206、未上线季不可买、通票开关与预付、刷新不重复建单）；`video-access.test.mjs`（服务端校验）
- 手工（真实路径，远端预览 + 新 user-data-dir 的无头 Chrome，`--no-proxy-server`）：点第 1 集播放 → 点第 2 集弹购买框 → 买 → 模拟支付 → 拿到码 → 第 2 集 `#v.currentTime` 前进；选集标签、集按钮状态逐项核对；窄屏 390×844 再看一次购买框
- 必须截图：购买框（含价格）、选集（免费 / 未解锁 / 即将推出三种状态）、手机宽度的付款框

## Gotchas

- 「不依赖前端隐藏」：测试要直接请求视频地址；页面上锁图标对不对不算证据。
- 选集只信 `/api/catalog` 与 `/api/me`，不要在前端写死「第 1 集免费」「¥18」；价格是配置，改了数字页面跟着变。
- 第二、三季没有购买按钮是不变量（内容 3）：新增任何入口前先确认 `eps-soon` 分支里没有按钮。
- 购买框里的价格带「试行价」字样，因为 `config.status` 还是 `proposed`；Shing 确认后改配置，文案跟着去掉。
- 页面刷新或从支付宝跳回，要继续同一个订单（`localStorage` 的 `jpl.order`），不能另建；改 `startPay` 时保留 `reuse`。
- `app.js` 里全局键盘处理要避开弹窗（`dialog[open]`），否则在输入激活码时按空格会触发播放。
- `deploy/site-files.json` 必须包含 `paywall.js`（本机与公开站共用白名单，`unit.test.mjs` 会检查）。
- 页面有 CSP（`script-src 'self'`）：Playwright 的 `waitForFunction` 会因 eval 被拦，浏览器测试里用 `page.evaluate` 轮询（见 `e2e-paywall.mjs` 的 `until`）。
- 浏览器回归 `scripts/ci/e2e-paywall.mjs` 覆盖：即将推出无购买按钮、页头 / 页脚 / 购买框三处「输入激活码」、刷新恢复订单、解绑前按钮灰、领取响应丢失、码被领走时保留订单号、断网 / 网关错误页不抛错。
- 二维码由 `public/qrcode.js` 在页面里自己画（零依赖），不加载任何外部图片；改它要跑 `scripts/ci/qrcode.test.mjs`（和 Python `qrcode` 逐格对比），并保持它在 `deploy/site-files.json` 里。
- 结账框的价格显示走 `priceFor()`：Stripe 配成美元时页面价按 `config.payment.stripe.cnyPerUsd` 折算，公式必须和 `server/plans.mjs` 的 `chargeFor()` 一致（订单里记的才是准）。
