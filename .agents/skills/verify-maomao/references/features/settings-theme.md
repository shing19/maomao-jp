# 设置与日读夜读

顶栏的两个图标按钮：月亮 / 太阳 `#btn-theme`（一键切换日读 / 夜读）和齿轮 `#btn-settings`（设置弹窗）。设置只存在这个浏览器里（`localStorage` 的 `jpl.*` 键），改动立即生效，没有「保存」按钮。代码：`public/settings.js`、`public/app.js` 的 `theme`；视觉见 `docs/visual-spec.md` §9。

## Sub-features

- 日读 / 夜读：`<html data-theme="light|dark">` 一个属性决定，所有颜色走 `:root` 的 token，夜读在 `:root[data-theme=dark]` 覆盖同名变量（夜读不是反色：深绿墨底、暖白字、主色提亮、朱改 `#F08074`、关纸张噪点）。默认日读，**不跟随系统**；选择存 `jpl.theme`（JSON 字符串 `"dark"`）。首屏前由 `<head>` 里的 `theme-init.js` 同步设置（页面 CSP 不允许内联脚本），避免闪白
- 设置弹窗（`#modal`，标题 `#st-title`，`#/settings` 可直达）：显示（显示注音 `#set-ruby`、字幕列表跟随播放 `#set-follow`、主题分段控件 `[data-v=light|dark]`）、知识卡（折叠级别 `#set-fold`、只看级别 `#set-level`）、播放（默认倍速 `#set-rate`）、AI 对话（回答来源「站内点数 / 自己的 Router」分段控件、「配置 Router」`#set-router`，见 [ai-router](ai-router.md)）
- 与工具栏 / 播放页同步：注音（`#b-ruby`）、折叠 / 级别（`#f-fold`、`#f-level`）、倍速（`#rate`、更多菜单）、跟随（`jpl.follow`）都是同一份状态的两个入口
- 弹窗行为：Esc、点遮罩、右上 × 关闭；Tab 在弹窗内循环，关闭后焦点回到打开前的位置；打开期间播放页快捷键不响应

## 入口（用户视角）

顶栏齿轮；AI 面板顶栏 ⚙；顶栏月亮 / 太阳。

## 驱动与验证

- 点月亮：`html[data-theme=dark]`、`localStorage['jpl.theme'] === '"dark"'`、图标变太阳；刷新后保持，且首屏不闪白（新 user-data-dir）；设置里的「日读 / 夜读」分段控件与顶栏同步
- 设置里改倍速 / 折叠 / 只看级别：`#rate`、`#f-fold`、`#f-level` 立即同步；关注音：`body.noruby`、`#b-ruby` 的 `aria-pressed` 同步
- 两个主题 × 桌面 1440 / 手机 390 × 首页 / 播放页：无横向滚动，所有按钮类元素 `box-shadow:none`（`e2e.mjs`「视觉」一节）；对比度按 `docs/visual-spec.md` §10 的表人工抽查夜读下的主按钮、徽章、朱印
- 聚焦环：Tab 走前 6 个控件，`outline-width ≥ 2px`、`box-shadow:none`

## Gotchas

- 主题用 `localStorage` 存，复用旧浏览器上下文会直接是上次的主题；视觉类断言先显式设置 `jpl.theme`（`e2e.mjs` 用 `addInitScript`）。
- 药柜与视频占位这类「物件」在两个主题下都用深绿块，不随主题变色，是设计。
- 级别徽章在夜读下换了一套前景 / 背景色，不能只看颜色（徽章里永远有 `N4` 这样的文字）。
- 设置弹窗里的下拉与分段控件重画时不会保留焦点；测键盘操作时每次重新聚焦。
- 夜读下 `prefers-color-scheme` 不参与：测「跟随系统」属于误测。
- `prefers-reduced-motion: reduce` 关掉全部过渡与动画；流式光标闪烁是唯一的循环动画。
