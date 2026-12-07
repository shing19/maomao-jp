# 字幕与注音

画面上的日文字幕层 `#overlay`，带可开关的假名注音，紧贴视频里烧录的中文字幕上方；同时把当前句发布到 `#jpl-now` 给猫猫伴读扩展。

## Sub-features

- 画面日文：`sync()` 每帧把当前句渲染进 `#overlay`，每行一个 `.ol`，有假名的行加 `.hasrt`
- 注音：`<ruby>汉字<rt>かな</rt></ruby>`，来自 `data/subs.json` 的 `{b, r}` 片段
- 显示注音开关：顶栏 `#t-ruby`（role=switch），关时 `body.noruby` + `#overlay.off`，存 `jpl.ruby`
- 中日间距：`placeOverlay()` 用 `data/zh-top.json` 的中文上沿比例 + `ZH_GAP = 0.6`（画面高度百分比）设置 `bottom`；无中文的句子按 `ZH_DEFAULT = 0.913` 留位
- 当前句契约：`#jpl-now` 的 `data-episode / data-cue / data-start / data-end / data-text`，只在播放位置落在一句之内时有值

## 入口（用户视角）

打开首页播放即可看到；顶栏「显示注音」开关。当前句也显示在视频下方 `.now`（「字幕」标签 + 原句）。

## 驱动与验证

- 拖进度条到 08:49.62：`#overlay` 应有 3 个 `rt`，`#jpl-now` 为 `cue=132, start=528.05, end=530.38, text=今回も 似たような感じみたい`（2026-12-07 公开站实测）。
- 点「显示注音」：`body.noruby`、`#overlay.off` 同时为真，`localStorage['jpl.ruby'] === 'false'`；时间轴里的 `rt` 也隐藏。再点恢复。
- 间距截图：在 104、175、209、319、552、1218 秒截画面（宽 1440 与 1000 各一套），覆盖单行、双行中文、长日文和无中文的句子。看日文与中文不空一行、不重叠。
- 进出音符句（`♪~`）和句间空隙：`#jpl-now` 的 `cue/text` 应清空。

## Gotchas

- 间距只能靠实际画面判断。中日间距曾经过大（Orca 事项 #519），修法是离线量取每句烧录中文的位置（`scripts/measure-zh.mjs`）。Shing 要求截多个实际播放画面核对，长句、双行中文都要看。只看 CSS 数值算假通过。
- `#overlay.innerText` 会把假名一起读出来（「今回こんかいも…」），和原句比对会假失败。拿 `#jpl-now` 的 `data-text` 或 `subs.json` 的 `plain` 比。
- `zh-top.json` 的键是从 1 开始的句号，`s<N>` 的 id 是从 0 开始（`ZH[+s.id.slice(1) + 1]`）。手改或重建时差一位，整集字幕都会贴错中文。
- `#jpl-now` 是猫猫伴读扩展的读取契约（事项 #517、#521：播放和暂停时引用当前句，间隙和关闭页面时不引用）。改字段名、改清空规则都会让扩展默默失效，页面本身看不出来。
- 音符句（只含 `♪~～` 和空白）刻意不发布到 `#jpl-now`，时间轴里显示为灰色 `.note`。看到 cue 为空不是 bug。
- 字号用 `2.7cqw`（`.frame` 是 inline-size 容器），窄屏和全屏要分别截图，不能用一张宽屏图代表。
