# 付费墙（选集、购买框、解锁状态）

首页的药柜选集：24 格抽屉，第 01 话免费试看，其余话没有权益时点开弹购买框；季目录里第二、三季「即将推出」不可买。设计见 `docs/product-design/state-charts.md` 图 1、`docs/state-charts/content-access.md`，决策见 `docs/decisions.md` D22、M5a-D4。前端在 `public/pay.js`（弹窗与我的权益页）与 `public/app.js`（药柜、季目录、选集），样式在 `app.css`；价目、通票开关在 `server/config.json`（带 `status: proposed` 的数字待 Shing 确认）。

## Sub-features

- 药柜 `#drawers`：24 个 `.dr`（`data-ep`、`data-state` = `free` / `owned` / `locked`，锁定的带锁图标）；悬停 / 聚焦时 `#cab-info` 显示「第 NN 话 · 标题」「N 张知识卡 · N 句字幕 · 状态」（只有第 1 话有数据，其余「知识卡整理中」）。点击：01 → 播放页；锁定 → 购买框；已解锁的第 2 话起 → 先 `HEAD` 问服务端（403 重新弹购买框，404 toast「视频还没有上传」）再进播放页，字幕与知识卡写「制作中」
- 季目录 `#seasons`：第一季卡（已解锁 / 试看第 1 话、各级别卡数、「免费试看」/「继续学习」、「解锁 · ¥价格（试行价）」）、第二三季虚线卡「即将推出」，**没有任何按钮**；价格来自 `/api/catalog`
- 购买框（`#modal`，封口条 + 朱印「封」）：单季卡（价格、赠送点数来自配置）、支付方式 `#pw-methods`（`.opt[data-method]`，`role=radio`，支付宝 `alipay_f2f` 默认选中 / 银行卡 `stripe_checkout`，选择记在 `jpl.method`；Stripe 配成美元时价格随方式变）、主按钮 `#buy-season`「用支付宝支付 ¥…」/「用银行卡支付 …」、「已有激活码」分隔线下 `#to-enter`、`#to-recover`；通票 `#buy-pass` / `#buy-pass_points`（`passEnabled` 默认关，没有入口）；`status: proposed` 时有「价格是试行价」说明
- 点数购买用同一个弹窗（`P.openPoints`，`#buy-points`，档位 `[data-pack]`），付款成功只加点数、不发激活码，标题「点数已到账」
- 触发：药柜 / 首页按钮 / 季目录；`#/paywall` 直达；`#/watch/2` 没有权益时回首页并弹购买框
- 没有后端 API 的环境（公开站）：`<meta name="jpl-paywall">` 是 `off`，`pay.init()` 返回 false；药柜与季目录用静态兜底，不显示价格，点锁定的话只 toast「支付暂未开放」
- 弹窗打开时播放页全局快捷键（空格、`F`、`[` `]`、`R`）不响应（`body.modal-open`）；Esc、点遮罩、×（44×44）关闭；Tab 在弹窗内循环，关闭后焦点回到打开前的位置
- 我的权益页 `#/rights`（`P.paintRights`）：已解锁的季（二三季「即将推出」）、AI 点数（`#pw-points`、「购买点数」`#rights-points`、「扣费流水」）、设备 n/3 与「解绑」`#pw-unbind`、激活码（`#pw-show` 显示本机副本）

## 入口（用户视角）

首页药柜 / 「解锁第一季」；顶栏「输入激活码」（已激活后变「我的权益」）、页脚「输入激活码 · 丢了码？用订单号找回」。远端预览见 `docs/remote-dev.md`，`MAOMAO_PAYMENT=mock` 时付款框里有「模拟支付成功」。

## 驱动与验证

- 自动：`scripts/ci/paywall.test.mjs`（【内容1】【内容3】【内容4】系列：买单季前后第 2 集 403 → 206、未上线季不可买、通票开关与预付、刷新不重复建单）；`video-access.test.mjs`（服务端校验）；`e2e-paywall.mjs`（真实 Chrome + 真实 `server.mjs`，mock 支付）
- 手工（真实路径，远端预览 + 新 user-data-dir 的无头 Chrome，`--no-proxy-server`）：点药柜 01 播放 → 点 02 弹购买框 → 买 → 模拟支付 → 拿到码 → 第 2 话 `#v.currentTime` 前进；药柜 / 季卡状态逐项核对；窄屏 390×844 再看一次购买框与我的权益页
- 必须截图：购买框（含价格）、药柜（免费 / 已解锁 / 锁定三种）、季目录（即将推出）、手机宽度的付款框

## Gotchas

- 「不依赖前端隐藏」：测试要直接请求视频地址；页面上锁图标对不对不算证据（`e2e-paywall.mjs` 最后一节直接 `HEAD /video/s1/e02/hevc.mp4` 期望 403）。
- 价格和点数只信 `/api/catalog`、`/api/me`、`/api/ai/state`，不要在前端写死「第 1 集免费」「¥18」「赠 50 点」；`frontend.test.mjs` 会扫 `public/*.js` 里的价格字面量，`e2e-paywall.mjs` 断言页面价格等于配置。
- 第二、三季没有购买按钮是不变量：新增任何入口前先确认「即将推出」分支里没有按钮（`e2e.mjs` 首页一节、`e2e-paywall.mjs` 都断言）。
- 购买框里的价格带「试行价」字样，因为 `config.status` 还是 `proposed`；Shing 确认后改配置，文案跟着去掉。
- 页面刷新或从支付宝 / Stripe 跳回（`/?pay=return`、`?pay=cancel`），要继续同一个订单（`localStorage` 的 `jpl.order`），不能另建；改 `startPay` 时保留 `reuse`；`P.resume()` 在启动末尾调用。
- 页面有 CSP（`script-src 'self'`）：浏览器测试里用 `e2e-lib.mjs` 的 `until`（`page.evaluate` 轮询）代替 `waitForFunction`。
- 支付方式是 `.opt[role=radio]` 按钮，不是 `<input type=radio>`：测试用 `click` 加 `aria-checked`，不要用 `check()`。
- 「我已抄下」是 `role=switch` 的按钮 `#pw-ack`（`click` 切换），不是复选框。
- `deploy/site-files.json` 必须包含 `pay.js`、`points.js` 等全部前端模块（本机与公开站共用白名单，`unit.test.mjs` 会检查）。
- 二维码由 `public/qrcode.js` 在页面里自己画（零依赖），不加载任何外部图片；改它要跑 `scripts/ci/qrcode.test.mjs`（和 Python `qrcode` 逐格对比），并保持它在 `deploy/site-files.json` 里。
- 结账框的价格显示走 `priceFor()`：Stripe 配成美元时页面价按 `config.payment.stripe.cnyPerUsd` 折算，公式必须和 `server/plans.mjs` 的 `chargeFor()` 一致（订单里记的才是准）。
- 订单商品名（支付宝 `subject`、Stripe 商品名）读 `server/config.json` 的 `productName`（M5a-D1），不是前端的 `config.js`；两处值必须一致（`frontend.test.mjs` 校验）。
