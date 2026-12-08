# 决策记录

每条：日期、决定、理由、证据/出处。新决策加在最上面。

## 2026-12-09 · 采纳独立抽检（PR #13）的 P0/P1：先改流水线，再批量

**决定**

1. **JLPT 打标改成「模型提核心教点 + 脚本确定性查表」**：`overrides` 里只写 `vocab / grammar / model` 教点，级别由 `vocab.tsv` 与 `grammar-map.json` 查出；查表补纯假名与读音精确查找；`kind:"model"` 的依据与词表冲突必须写 `deviate_reason`；`check-data`（第 1 集）与 `check-season`（第 2–24 集）加词表一致性闸门。修 `grammar-map` 已知偏差和第 1 集 cue 126、159、165、362 四处误标。取代上面「第 2 集起不自动落标签、全部模型逐张判断」的做法（那样词表被架空，21/32 张纯词汇卡与词表冲突）。
2. **视频偏移是元数据，不改卡片原始时间轴**：每集 `video_offset_ms`（= t_video − t_ass）和 `offset_measured` 存 `data/season1/offsets.json` 并写进 `cards.json` 顶层；播放器加载时把它加到卡片和字幕所有时间上，`offset_measured:false` 或缺失不平移。第 2 集实测 −1050ms；第 2–14 集用 `scripts/season1/measure-offset.mjs` 测（第 1、2、8 集稳定，其余三段不一致，未测稳）；第 15–24 集无视频，标 false。
3. **三条静态检查进 CI**（汉字后不括注读音；标题与第 1 行教点一致；重复 `level_ref` 与连续出卡告警），**收紧起草/自审提示词**（不编造第 3 行对比、窗口带前 10 句并追溯省略主语、不把隔 2 句以上的场景写进本句），**加一轮独立专项复核**。提示词在 `scripts/season1/prompts/`。
4. 抽检退回线（每集独立抽 20 张）：内容硬错 ≤5%、勉强+错 ≤20%、词表一致性 100%（CI）、非边界级别误标 ≤10%。
5. **密度**：第 3–24 集每集 100–130 张（约 25–32%）。**前端**：新增「折叠」下拉（`jpl.fold`，默认折叠 N5，可选 N5–N4 / N5–N3 / 不折叠），折叠的卡压成一行、点击展开并跳播；**级别筛选改为保留字幕**（只隐藏其他级别的卡与 pin），取代上面「选级别时字幕一并隐藏」的做法。

**理由**：独立抽检发现模型脱离词表盲标（纯词汇卡 65.6% 与词表冲突）、第 3 行对比编造、跨句主语误读、成品视频比字幕早约 1 秒，且 90% 的卡在阅读窗口内互相撞车。这些都在批量之前修比之后返工便宜得多。

**证据**：`docs/review/m1-spotcheck.md`（分支 `m1-spotcheck`，PR #13）；`docs/review/ep02-redo-review.md`（本次重做与前后对比）；`docs/jlpt-sources.md` §3.1；`docs/season1-pipeline.md`；`scripts/ci/{check-season,jlpt.test,season.test,e2e}.mjs`。

## 2026-12-09 · 知识卡级别标签（M1-a，猫猫教室 #609）

**决定**

1. 级别推定来源：词汇用 Tanos（Jonathan Waller，CC BY）经 open-anki-jlpt-decks（MIT）的 CSV，存 `data/jlpt/vocab.tsv`；语法只存本项目自编映射 `data/jlpt/grammar-map.json`；JLPT Sensei、旧《出題基準》、《新完全マスター》作只读的交叉参照。页面和文档不写「官方级别」，只写「推定级别」。
2. 每张卡一个主级别 `level`：`N5/N4/N3/N2/N1`，不在考纲内的用 `日常`（口语、俚语、缩略、语气词）或 `其他`（古风、时代剧、宫廷／官职、作品专有）。以卡片要教的那个点定级，不以句中顺带出现的词定级。附加字段 `level_basis`（vocab / grammar / model）和 `level_ref`，只新增字段，原字段不动。
3. 模型判断的标 `model`，数据校验要求 `model` 必须写依据；抽检看 `model`。
4. 第 2 集起不自动落标签：词表单词条命中误撞率高（第 1 集复核时 164 张里有 77 张自动结果被改写），自动命中只当提示。（此条已被上面 2026-12-09 的「模型提教点 + 脚本查表」取代。）
5. 前端：卡上显示级别徽章；时间轴加级别筛选（`jpl.level`），进度轨上其他级别的 pin 同步隐藏。视觉沿用现有风格，M2 统一改。（字幕是否随筛选隐藏，已被上面 2026-12-09 的 P0/P1 决定改为保留。）
6. 第 2–24 集的原始日文字幕不进公开仓库（coordinator 2026-12-09 补充指示）：样本集只提交我们自己写的卡、cue 与时间、`src_hash`（原句去空白后 sha1 前 8 位）用来在本机对齐；`check-season` 拒绝带 `source_line` 的文件。

**理由**：JLPT 2010 年改版后官方不公布词表，没有可引用的官方清单，必须自己选源并写清是推定；Tanos 是最广泛采用且许可明确的词表；语法表许可不清，所以只存自编映射，避免版权风险。复核证明自动命中不可信，所以新集不自动落标签。

**证据**：`docs/jlpt-sources.md`（来源比较、规则、第 1 集结果与 20 张抽检）；`data/jlpt/README.md`（许可）；`scripts/ci/jlpt.test.mjs`、`scripts/ci/season.test.mjs`、`scripts/ci/check-season.mjs`、`scripts/ci/e2e.mjs` 的级别徽章与筛选断言。
