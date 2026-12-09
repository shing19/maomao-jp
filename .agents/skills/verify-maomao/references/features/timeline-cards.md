# 时间轴与知识卡

右侧「本集时间轴」（右栏的第一个页签，第二个页签是 [AI 对话](ai-chat.md)）把字幕和知识卡按时间排在一起，点任一条从起点播放；视频下方的进度轨 `#track` 用绿色竖线标出每张卡的位置。

## Sub-features

- 时间轴列表：`#timeline` 里 `.item.sub`（字幕）和 `.item.card`（知识卡，带「知识卡」标签、短语标题、解释段落）
- 当前高亮：字幕取「start ≤ 当前时间」的最后一句，加 `.cur` 和 `aria-current`；知识卡在 `[start, cue_end + 0.4s)` 窗口内高亮
- 字幕进度条：当前字幕底部 `.bar` 按句内进度伸长；知识卡没有进度条
- 筛选：顶栏分段按钮 `全部 / 字幕 / 知识卡`（`data-f=all|sub|card`），存 `jpl.filter`
- 级别徽章：每张 `.item.card` 里 `.lv`（`data-level` = N5/N4/N3/N2/N1/日常/其他），按钮上也有 `data-level`；级别是推定值，规则见 `docs/jlpt-sources.md`
- 级别筛选：顶栏 `#f-level` 下拉（全部 / N5…N1 / 日常 / 其他），存 `jpl.level`。选具体级别后其他级别的卡和它们的 `.pin`（加 `hidden`）隐藏，**字幕保留**；和 `全部/字幕/知识卡` 分段筛选叠加
- 折叠：顶栏 `#f-fold` 下拉（不折叠 / N5 / N5–N4 / N5–N3），存 `jpl.fold`，默认 `n5`。被折叠级别的卡加 `.folded`，只显示一行（徽章 + 短语），点击展开并从该卡跳播（展开状态只在本次会话内，换折叠档位后重置）；折叠不影响筛选和 pin
- 视频偏移：`cards.json` 顶层有有限数 `video_offset_ms` 且 `offset_measured !== false` 时，卡片和字幕的所有时间加上它（`withOffset`）；缺字段（第 1 集）或未测不平移
- 时间轴跟随播放：`#t-follow` 开关，存 `jpl.follow`；滚轮或触摸后暂停跟随 5 秒
- 进度轨：`#track` 的 `.fill`、播放头 `.head`、164 个 `.pin`；点 pin 跳到该卡，点空白处按比例跳转
- 计数：`#count`「369 句字幕 · 164 张知识卡」

## 入口（用户视角）

首页右栏；窄屏（≤980px）在视频下方整页滚动。键盘：在时间轴条目上按 ↑ ↓ 移动焦点、Enter 从起点播放。

## 驱动与验证

- 新上下文打开：`#count` 文本、`.item.card` 数量 164、`#track .pin` 数量 164；第一个 pin 的 `left` 约 7.46%（102.37 / 1372.07）。
- 拖到 01:42 后的 102.5 秒（第 5 句从 102.37 秒开始）：第 5 句与卡「届けてくれないか」同时 `.cur`，对应 pin 有 `.on`，只有字幕显示进度条（事项 #525 验收点）。截图。
- 级别：新上下文里 `.item.card .lv` 共 164 个；默认折叠 N5：`.item.card.folded` 数 = N5 卡数（9），点一张展开并跳播；选「N5–N4」折叠数 = N5+N4 卡数，选「不折叠」为 0；选 N4 后可见的 `.item.card` 数 = N4 卡数（当前 63）、字幕 369 条仍在、`.pin` 可见数 = 63；刷新后 `#f-level`、`#f-fold` 仍是所选，`jpl.level`、`jpl.fold` 为对应 JSON 字符串；切回「全部」恢复 369+164。截图宽窄屏各一张。
- 偏移：用 devtools 或路由给 `/data/cards.json` 加 `"video_offset_ms":-1050,"offset_measured":true`，第一张卡 `dataset.start` 与 `st.subs[4].start` 都比原值少 1.05；`offset_measured:false` 时不变（e2e 已覆盖）。
- 点「知识卡」筛选：可见 `li` 为 164；点第 N 张卡后 `v.currentTime ≈ 卡的 start_ms/1000` 且在播放。刷新后筛选仍是「知识卡」。
- 跟随：播放中滚轮滚走时间轴，5 秒内不被拉回，之后换句时被拉回。

## Gotchas

- 级别筛选保留字幕是设计（要对照上下文台词）；「知识卡」分段 + 级别筛选叠加时才只剩卡。`jpl.level` / `jpl.fold` 存了旧值会让新上下文一开始就是过滤或折叠状态，计数类断言先清 localStorage；默认 `jpl.fold` 为 `n5`，所以新上下文里就有 9 张卡折叠。
- 折叠卡的 `p` 被 CSS 隐藏但仍在 DOM 里，按文本找解释会假通过；要看是否展开用 `.folded` 类。
- `.pin[hidden]` 需要 CSS `display:none` 才生效（`.pin` 自己设了 position），去掉那条规则筛选后 pin 仍然全显示。

- 右栏现在是页签：切到「AI 对话」时 `#timeline` 与 `#count` 是 `hidden`。测时间轴前先确认 `#tab-tl` 的 `aria-selected` 为 true；`#count` 的文本断言在 AI 页签下读到的是隐藏元素（M4 起）。
- 知识卡底部的出处段（「出自 07:16「…」· 点击回到这句」）已按事项 #522 从页面移除，来源句和时间只保留在数据（`source_line`、`cue_start_ms`）和按钮的 `data-src`、`data-cue` 上。看到出处文字重新出现就是回归。
- 卡与字幕同时高亮是设计（窗口从卡的 start 开始，到原句结束后 0.4 秒）。只有字幕有 `.bar` 进度条（事项 #525）。
- pin 位置要等 `loadedmetadata` 后才有 `left`。在视频元数据加载前读取会全是空值，假失败。
- 筛选、注音、跟随、倍速都存在 `localStorage`。复用旧浏览器上下文时，打开就是上次的筛选，计数类断言会假失败或假通过。
- 窄屏下 `#timeline` 的 `overflow-y` 是 `visible`，跟随改用 `scrollIntoView` 滚整页。宽屏测过不能代表窄屏。
- 测跟随时注意 5 秒的用户滚动保护期，固定 sleep 太短会误判「不跟随」。
