# 字幕与注音

画面上的日文字幕层 `#overlay`，带可开关的假名注音，紧贴视频里烧录的中文字幕上方；同时把当前句发布到 `#jpl-now` 给猫猫伴读扩展，桌面播放页视频下方还有「当前句」卡片。

## Sub-features

- 画面日文：`watch.js` 的 `sync()` 在句子变化时把当前句渲染进 `#overlay`，每行一个 `.ol`，有假名的行加 `.hasrt`；描边字、无底板，字号 `2.7cqw`（最小 13px，`#frame` 是 inline-size 容器）
- 注音：`<ruby>汉字<rt>かな</rt></ruby>`，来自 `data/subs.json` 的 `{b, r}` 片段；画面字幕、字幕列表、当前句卡片、知识卡短语里都有
- 显示注音开关（`jpl.ruby`，`body.noruby`）：播放页逐句按钮行的「注音」`#b-ruby`（`aria-pressed`）+ 设置弹窗里的 `#set-ruby`，两处同步
- 中日间距：`placeOverlay()` 用 `data/zh-top.json` 的中文上沿比例 + `ZH_GAP = 0.6`（画面高度百分比）设置 `#overlay` 的 `bottom`；无中文的句子按 `ZH_DEFAULT = 0.913` 留位
- 当前句卡片 `#now-card`（`#cur-ja`、`#cur-k`「当前句 #5 · 1:42」、「问问猫猫」`#cur-ask`）：只在桌面显示，手机隐藏
- 当前句契约：`#jpl-now` 的 `data-episode / data-cue / data-start / data-end / data-text`，只在播放位置落在一句之内时有值（间隙和音符句清空为空串）；`document` 上的 `jpl:refresh` 事件让页面按此刻位置同步一次

## 入口（用户视角）

打开 `#/watch`（首页「免费试看第 1 话」或药柜 01）即可看到；播放页「注音」按钮与设置里的开关。

## 驱动与验证

- 拖进度条到 08:49.62：`#overlay` 应有 3 个 `rt`，`#jpl-now` 为 `cue=132, start=528.05, end=530.38, text=今回も 似たような感じみたい`（2026-12-07 公开站实测）。
- 点「注音」：`body.noruby` 为真，`localStorage['jpl.ruby'] === 'false'`，`#b-ruby` 的 `aria-pressed` 为 false；列表和当前句卡片里的 `rt` 也隐藏。再点恢复；设置弹窗的开关与它同步。
- 间距截图：在 104、175、209、319、552、1218 秒截画面（宽 1440 与 1000 各一套），覆盖单行、双行中文、长日文和无中文的句子。看日文与中文不空一行、不重叠。
- 进出音符句（`♪~`）和句间空隙：`#jpl-now` 的 `cue/text` 应清空。
- 伴读扩展契约：`scripts/ci/contracts/jpl-now-consumer.js` 是消费方副本，`e2e.mjs` 的「契约」一节在真实页面里执行它。

## Gotchas

- 间距只能靠实际画面判断。中日间距曾经过大（Orca 事项 #519），修法是离线量取每句烧录中文的位置（`scripts/measure-zh.mjs`）。Shing 要求截多个实际播放画面核对，长句、双行中文都要看。只看 CSS 数值算假通过。设计原型的占位彩条没有烧录中文，不复现这个间距，**正式实现必须保留 `placeOverlay` 与 `data/zh-top.json`**。
- `#overlay.innerText` 会把假名一起读出来（「今回こんかいも…」），`#cur-ja` 同理，和原句比对会假失败。拿 `#jpl-now` 的 `data-text` 或 `subs.json` 的 `plain` 比。
- `zh-top.json` 的键是从 1 开始的句号，`s<N>` 的 id 是从 0 开始（`cueOf(s) = +s.id.slice(1) + 1`，`timeline.js`）。手改或重建时差一位，整集字幕都会贴错中文；知识卡的 `cue`、AI 引用的句号是同一套。
- `#jpl-now` 是猫猫伴读扩展的读取契约（事项 #517、#521：播放和暂停时引用当前句，间隙和关闭页面时不引用）。改字段名、改清空规则都会让扩展默默失效，页面本身看不出来。
- 音符句（只含 `♪~～` 和空白）刻意不发布到 `#jpl-now`，列表里显示为灰色 `.mus`、没有「问」按钮，AI 引用也不选它。看到 cue 为空不是 bug。
- 窄屏和全屏要分别截图，不能用一张宽屏图代表（字号随画面宽度）。
- 视频被提示卡拦住（不支持 HEVC / 解码出错）时 `#overlay` 隐藏，当前句只在列表高亮和当前句卡片里变化（见 [playback-controls](playback-controls.md)）。
