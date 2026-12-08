# 数据与离线脚本

三份前端数据都由 `scripts/` 离线生成后提交：`data/subs.json`（日文字幕 + 注音）、`data/cards.json`（知识卡）、`data/zh-top.json`（烧录中文位置）。页面只读这三份 JSON。

## Sub-features

- 字幕：`npm run subs`（`scripts/build-subs.mjs`）把 `data/ep01.ja.ass` 转成 369 条 `{id, start, end, lines, plain}`，读音括号转成 `{b, r}` ruby 片段
- 知识卡：`scripts/build-cards.mjs` 合并 v1 的 26 张（`data/backup/cards.v1-26.json`，原样保留；一句字幕最多一张卡，id 固定为 `S01E01-{cue}`，同 cue 重复会直接报错）与 `data/new-cards.txt`（`句号|短语|行1|行2|行3`），共 164 张
- 级别标签：`scripts/label-cards.mjs`：模型只在 `data/jlpt/overrides/<集>.json` 写每张卡的核心教点（vocab / grammar / model），级别由脚本查 `vocab.tsv`（含纯假名、按读音）与 `grammar-map.json` 得出，给 `data/cards.json` 每张卡加 `level / level_basis / level_ref`（/ `level_deviate_reason`），不改其他字段；规则与出处见 `docs/jlpt-sources.md`
- 第 2–24 集：`make-windows.mjs`（含前 10 句上文的起草窗口，写到仓库外）→ 起草/二审/专项复核提示词（`scripts/season1/prompts/`）→ `build-episode.mjs --ep N`（`SUBS_ASS_DIR` 指向仓库外的 ASS 目录）从 `data/season1/S01Exx.rows.txt` + 本机字幕 + `offsets.json` 生成 `S01Exx.cards.json`；原始字幕不进公开仓库，见 `docs/season1-pipeline.md`
- 视频偏移：`measure-offset.mjs --ep N [--write]`（需 ffmpeg、`VIDEO_DIR`）测成品 mp4 相对 ASS 的固定偏移，写 `data/season1/offsets.json`；三段不一致或峰值不够标 `offset_measured:false`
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

- `build-cards.mjs` 重建 `cards.json` 会丢 `level*` 字段，必须接着跑 `node scripts/label-cards.mjs`；`npm run ci` 的 `check-data` 会拒绝没有合法级别、或级别与词表/语法映射不一致的卡（`level_basis=vocab` 的级别必须在 `vocab.tsv` 里，`model` 与词表冲突要有 `level_deviate_reason`）。
- `data/season1/*.cards.json` 不能带 `source_line`（原始字幕不进公开仓库），`check-season` 会拒绝（同时拦汉字后括注读音、标题与教点脱节、级别与词表冲突，并对重复教点与连续出卡告警）；对齐靠 `src_hash`，改了本机字幕要重跑 build-episode。
- 卡片时间始终是 ASS 原始时间轴，视频偏移只在 `video_offset_ms` 元数据里（第 2 集 −1050ms，第 1、2、8 集已测稳，3–7、9–14 集三段不一致未测稳，15–24 集无视频）；接进播放器前必须有 `offset_measured:true`，否则点卡会跳偏。`measure-offset` 对第 1 集有 −100ms 系统偏差，脚本里已按它校准。

- `build-cards.mjs` 需要原始 MKV（`MKV=` 或 `video/01.mkv`）和 `ffprobe`，并核对字幕包数等于字幕条数，不等直接报错。没有 MKV 时不要手改 `cards.json` 的时间，改 `new-cards.txt` 后等有源文件再重建。
- 卡的时间以 MKV 播放起点为准，公开站播的是重新编码的 MP4。发布时四处音频抽测偏移为 0 ms（事项 #556）；换片源或重新编码后要重新抽测对齐，否则点卡会跳偏。
- `measure-zh.mjs` 依赖具体片源和 `ffmpeg`，阈值是为这一集的白字黑边调的；换集或换片源后结果需要截图复核，不能直接信。
- `build-subs.mjs` 的正则只认 `{\fs38\c&H…&}（读音）{\r}` 这种 ASS 写法。换字幕组或换格式后，注音可能全部变成括号文字，条数却照样对，只看条数会假通过。
- v1 的 26 张卡已人工核对，脚本刻意原样保留。不要用脚本「顺手」重写 v1 内容。
- 改了 `data/` 下的 JSON 以后，本机站刷新即生效，公开站要重新打包发布，见 [public-deploy](public-deploy.md)。
