# 数据与离线脚本

三份前端数据都由 `scripts/` 离线生成后提交：`data/subs.json`（日文字幕 + 注音）、`data/cards.json`（知识卡）、`data/zh-top.json`（烧录中文位置）。页面只读这三份 JSON。

## Sub-features

- 字幕：`npm run subs`（`scripts/build-subs.mjs`）把 `data/ep01.ja.ass` 转成 369 条 `{id, start, end, lines, plain}`，读音括号转成 `{b, r}` ruby 片段
- 知识卡：`scripts/build-cards.mjs` 合并 v1 的 26 张（`data/backup/cards.v1-26.json`，原样保留；一句字幕最多一张卡，id 固定为 `S01E01-{cue}`，同 cue 重复会直接报错）与 `data/new-cards.txt`（`句号|短语|行1|行2|行3`），共 164 张
- 中文位置：`scripts/measure-zh.mjs` 在每句 20%、50%、80% 处抽帧，找画面下部白字黑边的横带，输出中文上沿比例；可传句号只量部分句子
- 时间基准：卡的 `start_ms` 等取自 MKV 字幕包 pts，`timebase` 写在 `cards.json` 里

## 入口（用户视角）

无用户入口。效果体现在 [subtitles-ruby](subtitles-ruby.md) 和 [timeline-cards](timeline-cards.md)。

## 驱动与验证

- 重建字幕后：`subs.json` 条数仍为 369，抽查 08:49 附近一句的 `lines` 里 `{b, r}` 与 ASS 读音一致，再按 subtitles-ruby 截图。
- 重建知识卡后：看脚本输出的 `cards 164 v1 26 v2 138` 和 `phrase-not-in-source`（短语没在原句里找到的行），后者应为空或逐条确认。
- 重量中文位置后：按 subtitles-ruby 的六个取样秒数重新截图比对间距。
- 三份数据变了都要重新打包发布，线上不会自动更新。

## Gotchas

- `build-cards.mjs` 需要原始 MKV（`MKV=` 或 `video/01.mkv`）和 `ffprobe`，并核对字幕包数等于字幕条数，不等直接报错。没有 MKV 时不要手改 `cards.json` 的时间，改 `new-cards.txt` 后等有源文件再重建。
- 卡的时间以 MKV 播放起点为准，公开站播的是重新编码的 MP4。发布时四处音频抽测偏移为 0 ms（事项 #556）；换片源或重新编码后要重新抽测对齐，否则点卡会跳偏。
- `measure-zh.mjs` 依赖具体片源和 `ffmpeg`，阈值是为这一集的白字黑边调的；换集或换片源后结果需要截图复核，不能直接信。
- `build-subs.mjs` 的正则只认 `{\fs38\c&H…&}（读音）{\r}` 这种 ASS 写法。换字幕组或换格式后，注音可能全部变成括号文字，条数却照样对，只看条数会假通过。
- v1 的 26 张卡已人工核对，脚本刻意原样保留（同一句有 v1 时 v2 的 id 加 `-b`）。不要用脚本「顺手」重写 v1 内容。
- 改了 `data/` 下的 JSON 以后，本机站刷新即生效，公开站要重新打包发布，见 [public-deploy](public-deploy.md)。
