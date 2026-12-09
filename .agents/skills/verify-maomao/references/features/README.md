# 猫猫教室 feature map

行为级清单。Agent 用它决定驱动什么、什么算证据；人用它当回归清单。每个文件四段：`Sub-features`、`入口（用户视角）`、`驱动与验证`、`Gotchas`。

## 基线

- 第 1 话：369 句字幕、164 张知识卡（播放页 `#ep-meta` 显示「369 句字幕 · 164 张知识卡」，页签小字 `#count` 为「369 · 164」）。时长 22:52（1372.07 秒）。
- 固定取样时间点：01:42（第 5 句与第一张知识卡都从 102.37 秒开始）、08:49.62（第 132 句，带假名）、14:50.65（全屏白点复现点）。字幕间距另有六个取样秒数，见 subtitles-ruby。
- 级别：第 1 话 164 张卡每张有 `level`（N5 9 / N4 63 / N3 29 / N2 20 / N1 12 / 日常 28 / 其他 3）；第 2 话样本 107 张卡在 `data/season1/`，尚未接入播放器。
- 页面结构（`public/index.html`，单页，哈希路由）：首页选集 `#/`（`#v-home`：药柜 `#drawers`、季目录 `#seasons`）、播放页 `#/watch[/N]`（`#v-watch`）、我的权益 `#/rights`、点数流水 `#/credits`；弹窗（`#scrim` > `#modal`）：购买框、激活码、找回、解绑、设置、自己的 Router，不换页（`#/paywall`、`#/code`、`#/recover`、`#/settings` 可直达）。顶栏常驻：品牌 `.brand`、选集｜播放、点数芯片 `#pts`、激活码 / 我的权益 `#btn-rights`、日读夜读 `#btn-theme`、设置 `#btn-settings`；手机顶栏下多一条切页条 `.mtabs`。
- 播放页主要选择器：`#v` 视频、`#frame` 画面框、`#overlay` 画面日文层、`#hevc-card` HEVC 提示卡、`#cbar` 画面控制条、`.ctl` 逐句按钮行、`#now-card` 当前句卡片（桌面）、`#track` 进度轨、`#side` 右栏；右栏页签 `#tab-sub` / `#tab-ai`，面板 `#pane-sub`（工具栏 `#f-level`、`#f-fold`、`[data-f]`、`#locate`；列表 `#list` 的 `.row` 与 `.card-h`；`#follow-pill`）、`#pane-ai`；`#jpl-now` 对外契约节点。
- 页面把 `window.__jpl = { v, st, W, P, tl, theme, goto, route }` 暴露出来，只用于读状态；`window.__pw` 是付费墙状态。`<html data-ready="1">` 表示启动完成。
- 宽屏 1440×900 与窄屏 390×844 两档；断点 980px（右栏变面板、导航变切页条）、640px。
- 视觉规范 `docs/visual-spec.md` §13 的七条验收（无横向滚动、`box-shadow:none`、下拉箭头居中、聚焦环、对比度、日读夜读、触控目标）由 `e2e.mjs` 的「视觉」一节自动检查，日读夜读两个主题、桌面手机两个视口各跑一遍。
- 浏览器回归三个脚本共用 `scripts/ci/e2e-lib.mjs`：`e2e.mjs`（播放页与界面）、`e2e-paywall.mjs`（付费墙）、`e2e-ai.mjs`（AI 对话、引用、设置）。

## 改动文件 → 功能区

| 改了什么 | 读哪个文件 |
|---|---|
| `#overlay`、`.overlay*` 样式、`placeOverlay`、`data/zh-top.json`、`#b-ruby`、`#now-card` | [subtitles-ruby](subtitles-ruby.md) |
| `public/timeline.js`、`public/follow.js`、`#list`、`#track`、筛选、折叠、跟随 | [timeline-cards](timeline-cards.md) |
| `public/player.js`、`public/watch.js`、`#cbar`、`.ctl`、快捷键、倍速、画中画、下载、猫猫头像、`#hevc-card`（HEVC 提示卡） | [playback-controls](playback-controls.md) |
| `toggleFs`（`player.js`）、`#player:fullscreen` 样式、`idle`/`ctl-on`、`zimu-fullscreen.js` | [fullscreen](fullscreen.md) |
| `deploy/`、`server.mjs`、视频编码、公开站 | [public-deploy](public-deploy.md) |
| `scripts/`、`data/*.ass`、`data/new-cards.txt`、`data/*.json` 重建 | [data-pipeline](data-pipeline.md) |
| `server/`（API、迁移、存储）、`/api/*`、`MAOMAO_DATA_DIR`、`scripts/ci/backend.test.mjs` | [api-health](api-health.md) |
| `/video/s<季>/e<集>/…`、付费集权限、`/api/activate`、`scripts/ci/video-access.test.mjs` | [video-access](video-access.md) |
| `public/pay.js`、`public/qrcode.js`、`public/app.js` 的药柜与季目录、`#modal` 里的购买框、`#/rights`、支付方式选择 | [paywall](paywall.md) |
| `server/store.mjs`（激活、解绑、找回、领取）、`server/ratelimit.mjs`、`/api/activate` `/api/unbind` `/api/recover`、设备与换绑 | [activation-codes](activation-codes.md) |
| `server/payments/`、`server/orders.mjs`、`server/plans.mjs`、`/api/orders`、`/pay/alipay/notify`、`/pay/stripe/webhook`、点数购买、`server/config.json` 价目 | [payments](payments.md) |
| `public/ai.js`、`public/ai-context.js`、`server/ai/*`、`server/ai-models.json`、`#pane-ai` | [ai-chat](ai-chat.md) |
| 点数、预扣结算、`points_ledger` 的 AI 部分、`ai_usage`、`public/points.js`、`public/ledger.js`（`#/credits`）、`scripts/ai-usage-report.mjs` | [ai-credits](ai-credits.md) |
| `public/ai-router.js`、`public/settings.js`、Router 配置弹窗 `#rt-title`、CSP `connect-src`、`scripts/mock-router.mjs` | [ai-router](ai-router.md) |
| `public/settings.js`、`public/theme-init.js`、`#btn-theme`、`#btn-settings`、`:root[data-theme]` token、`docs/visual-spec.md` | [settings-theme](settings-theme.md) |
| `docs/remote-dev.md`、`scripts/dev-preview.sh`、`scripts/gen-testbars.sh`、远端 Hostinger 开发与预览 | [remote-dev](remote-dev.md) |

## 功能区

- [subtitles-ruby](subtitles-ruby.md)：画面上的日文字幕与假名注音、贴着烧录中文的定位、给伴读扩展的 `#jpl-now` 契约。
- [timeline-cards](timeline-cards.md)：播放页右栏字幕列表（知识卡挂在所属字幕下）、筛选与折叠、跟随播放（含手动滚动暂停、拖进度条恢复）、进度轨上的知识卡标记。
- [playback-controls](playback-controls.md)：画面控制条、下方逐句按钮、倍速、画中画、下载、键盘快捷键、猫猫头像状态、HEVC 检测与提示卡。
- [fullscreen](fullscreen.md)：播放器容器全屏、控制条与指针自动隐藏、「一字幕」扩展空浮层兼容。
- [public-deploy](public-deploy.md)：公开站打包（不再改写页面）、显式路由、单 HEVC 源、Range 直出、无后端时的静态兜底。
- [data-pipeline](data-pipeline.md)：ASS→字幕、知识卡合并、烧录中文位置离线量取。
- [api-health](api-health.md)：`/api/health`、SQLite 迁移与表结构、点数流水只追加、余额等于流水之和、运维发码命令。
- [video-access](video-access.md)：每季第 1 集免费、付费集 403 / 有权益才给、Range 保留、设备 cookie 会话与 `/api/activate`。
- [paywall](paywall.md)：药柜选集与季目录、每季第 1 话免费、锁定话弹购买框、第二三季「即将推出」、价目来自配置、通票开关默认关、我的权益页。
- [activation-codes](activation-codes.md)：激活码（服务端只存哈希）、领取与绑定、设备上限与换绑频率、解绑前保存码、订单号找回（作废旧码签发新码）、输错与找回限频、审计。
- [payments](payments.md)：支付宝当面付直连（RSA2、PC 二维码 / 手机跳转）与 Stripe Checkout（跳转）两个通道、结账页支付方式选择（默认支付宝）、回调验签与幂等入账、回调丢失补单、点数购买、告警、真实通道默认关。
- [ai-chat](ai-chat.md)：右栏「AI 对话」页签：引用当前句（跟随 / 已固定 / 输入中已冻结 / 不引用）、三处「问」入口、流式输出与停止、快捷追问、mock 与真实通道开关、固定前缀的上下文顺序。
- [ai-credits](ai-credits.md)：AI 点数：试看赠送、预扣、结算、中断与失败退款、顶栏点数芯片与低余额提示、点数不足与购买点数、扣费流水页 `#/credits`、缓存与成本度量脚本。
- [ai-router](ai-router.md)：自带 Router：设置里的回答来源与配置弹窗、Base URL / Model / Key 只存浏览器、浏览器直连、不扣点、失败不回退、CSP connect-src（L2）。
- [settings-theme](settings-theme.md)：设置弹窗（注音、跟随、主题、折叠、级别、倍速、AI 来源）、日读 / 夜读、视觉规范验收项。
- [remote-dev](remote-dev.md)：Hostinger 远端开发环境（用户态 Node、git over ssh、tmux、Unix socket 预览、网络限制）。

## 全量回归顺序

subtitles-ruby → timeline-cards → playback-controls → fullscreen → settings-theme → public-deploy（只在发布时）→ data-pipeline（只在重建数据时）；改后端时再加 api-health → video-access；改付费墙、激活码、支付时再加 paywall → activation-codes → payments（改远端环境时加 remote-dev）；改 AI 对话时走 ai-chat → ai-credits → ai-router，并回归 timeline-cards（右栏是页签）。
