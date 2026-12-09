# 猫猫陪你学日语 feature map

行为级清单。Agent 用它决定驱动什么、什么算证据；人用它当回归清单。每个文件四段：`Sub-features`、`入口（用户视角）`、`驱动与验证`、`Gotchas`。

## 基线

- 第 1 集：369 句字幕、164 张知识卡（`#count` 显示「369 句字幕 · 164 张知识卡」）。时长 22:52（1372.07 秒）。
- 固定取样时间点：01:42（第 5 句与第一张知识卡都从 102.37 秒开始）、08:49.62（第 132 句，带假名）、14:50.65（全屏白点复现点）。字幕间距另有六个取样秒数，见 subtitles-ruby。
- 级别：第 1 集 164 张卡每张有 `level`（N5 9 / N4 63 / N3 29 / N2 20 / N1 12 / 日常 28 / 其他 3）；第 2 集样本 107 张卡在 `data/season1/`，尚未接入播放器。
- 主要选择器：`#f-level` 级别筛选、`#f-fold` 折叠、`#v` 视频、`#overlay` 画面日文层、`#timeline` 时间轴、`#track` 进度轨、`#cbar` 画面控制条、`.ctl` 画面下方按钮区、`#jpl-now` 对外契约节点；右栏页签 `#tab-tl` / `#tab-ai`，AI 面板 `#view-ai`（`#ai-balance`、`#ai-msgs`、`#ai-input`、`#ai-send`、`#ai-notice`、`#ai-dlg`）。
- 页面把 `window.__jpl = { v, st }` 暴露出来，只用于读状态。
- 宽屏 1440×900 与窄屏 390×844 两档；断点 980px。

## 改动文件 → 功能区

| 改了什么 | 读哪个文件 |
|---|---|
| `#overlay`、`.overlay*` 样式、`placeOverlay`、`data/zh-top.json`、`#t-ruby` | [subtitles-ruby](subtitles-ruby.md) |
| `build()`、`sync()` 时间轴部分、`#track`、筛选、跟随 | [timeline-cards](timeline-cards.md) |
| `#cbar`、`.ctl`、快捷键、倍速、画中画、下载、猫猫头像 | [playback-controls](playback-controls.md) |
| `toggleFs`、`#player:fullscreen` 样式、`idle`/`ctl-on`、`zimu-fullscreen.js` | [fullscreen](fullscreen.md) |
| `deploy/`、`server.mjs`、视频编码、公开站 | [public-deploy](public-deploy.md) |
| `scripts/`、`data/*.ass`、`data/new-cards.txt`、`data/*.json` 重建 | [data-pipeline](data-pipeline.md) |
| `server/`（API、迁移、存储）、`/api/*`、`MAOMAO_DATA_DIR`、`scripts/ci/backend.test.mjs` | [api-health](api-health.md) |
| `/video/s<季>/e<集>/…`、付费集权限、`/api/activate`、`scripts/ci/video-access.test.mjs` | [video-access](video-access.md) |
| `public/paywall.js`、`public/qrcode.js`、`#eps`、`#pw-dlg`、`.eps*` / `.pw-*` 样式、选集、购买框与支付方式选择 | [paywall](paywall.md) |
| `server/store.mjs`（激活、解绑、找回、领取）、`server/ratelimit.mjs`、`/api/activate` `/api/unbind` `/api/recover`、设备与换绑 | [activation-codes](activation-codes.md) |
| `server/payments/`、`server/orders.mjs`、`server/plans.mjs`、`/api/orders`、`/pay/alipay/notify`、`/pay/stripe/webhook`、点数购买、`server/config.json` 价目 | [payments](payments.md) |
| `public/ai-chat.js`、`public/ai-context.js`、`server/ai/*`、`server/ai-models.json`、`#view-ai` | [ai-chat](ai-chat.md) |
| 点数、预扣结算、`points_ledger` 的 AI 部分、`ai_usage`、`/credits.html`、`scripts/ai-usage-report.mjs`、`jpl:buy` | [ai-credits](ai-credits.md) |
| `public/ai-router.js`、设置框 `#ai-dlg`、CSP `connect-src`、`scripts/mock-router.mjs` | [ai-router](ai-router.md) |
| `docs/remote-dev.md`、`scripts/dev-preview.sh`、`scripts/gen-testbars.sh`、远端 Hostinger 开发与预览 | [remote-dev](remote-dev.md) |

## 功能区

- [subtitles-ruby](subtitles-ruby.md)：画面上的日文字幕与假名注音、贴着烧录中文的定位、给伴读扩展的 `#jpl-now` 契约。
- [timeline-cards](timeline-cards.md)：右侧本集时间轴（字幕 + 知识卡）、筛选、跟随播放、进度轨上的知识卡标记。
- [playback-controls](playback-controls.md)：画面控制条、下方逐句按钮、倍速、画中画、下载、键盘快捷键、猫猫头像状态。
- [fullscreen](fullscreen.md)：播放器容器全屏、控制条与指针自动隐藏、「一字幕」扩展空浮层兼容。
- [public-deploy](public-deploy.md)：公开站打包、显式路由、单 HEVC 源与不支持时的提示卡、Range 直出。
- [data-pipeline](data-pipeline.md)：ASS→字幕、知识卡合并、烧录中文位置离线量取。
- [api-health](api-health.md)：`/api/health`、SQLite 迁移与表结构、点数流水只追加、余额等于流水之和、运维发码命令。
- [video-access](video-access.md)：每季第 1 集免费、付费集 403 / 有权益才给、Range 保留、设备 cookie 会话与 `/api/activate`。
- [paywall](paywall.md)：按季选集、每季第 1 集免费、锁定集弹购买框、第二三季「即将推出」、价目来自配置、通票开关默认关。
- [activation-codes](activation-codes.md)：激活码（服务端只存哈希）、领取与绑定、设备上限与换绑频率、解绑前保存码、订单号找回（作废旧码签发新码）、输错与找回限频、审计。
- [payments](payments.md)：支付宝当面付直连（RSA2、PC 二维码 / 手机跳转）与 Stripe Checkout（跳转）两个通道、结账页支付方式选择（默认支付宝）、回调验签与幂等入账、回调丢失补单、点数购买、告警、真实通道默认关。
- [ai-chat](ai-chat.md)：右栏「AI 对话」页签：引用当前句、流式输出与停止、快捷追问、mock 与真实通道开关、固定前缀的上下文顺序。
- [ai-credits](ai-credits.md)：AI 点数：预扣、结算、中断与失败退款、余额与低余额提示、点数不足与购买引导占位、扣费流水页、缓存与成本度量脚本。
- [ai-router](ai-router.md)：自带 Router：Base URL / Model / Key 只存浏览器、浏览器直连、不扣点、失败不回退、CSP connect-src（L2）。
- [remote-dev](remote-dev.md)：Hostinger 远端开发环境（用户态 Node、git over ssh、tmux、Unix socket 预览、网络限制）。

## 全量回归顺序

subtitles-ruby → timeline-cards → playback-controls → fullscreen → public-deploy（只在发布时）→ data-pipeline（只在重建数据时）；改后端时再加 api-health → video-access；改付费墙、激活码、支付时再加 paywall → activation-codes → payments（改远端环境时加 remote-dev）；改 AI 对话时走 ai-chat → ai-credits → ai-router，并回归 timeline-cards（右栏现在是页签）。
