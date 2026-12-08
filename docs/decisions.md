# 决策记录

每条：日期、决定、理由、证据/出处。新决策加在最上面。

## 2026-12-09 · 知识卡级别标签（M1-a，猫猫教室 #609）

**决定**

1. 级别推定来源：词汇用 Tanos（Jonathan Waller，CC BY）经 open-anki-jlpt-decks（MIT）的 CSV，存 `data/jlpt/vocab.tsv`；语法只存本项目自编映射 `data/jlpt/grammar-map.json`；JLPT Sensei、旧《出題基準》、《新完全マスター》作只读的交叉参照。页面和文档不写「官方级别」，只写「推定级别」。
2. 每张卡一个主级别 `level`：`N5/N4/N3/N2/N1`，不在考纲内的用 `日常`（口语、俚语、缩略、语气词）或 `其他`（古风、时代剧、宫廷／官职、作品专有）。以卡片要教的那个点定级，不以句中顺带出现的词定级。附加字段 `level_basis`（vocab / grammar / model）和 `level_ref`，只新增字段，原字段不动。
3. 模型判断的标 `model`，数据校验要求 `model` 必须写依据；抽检看 `model`。
4. 第 2 集起不自动落标签：词表单词条命中误撞率高（第 1 集复核时 164 张里有 77 张自动结果被改写），自动命中只当提示，每张卡由模型逐张判断。
5. 前端：卡上显示级别徽章；时间轴加级别筛选（`jpl.level`），选具体级别时只显示该级别的知识卡（字幕没有级别，一并隐藏），进度轨上其他 pin 同步隐藏。视觉沿用现有风格，M2 统一改。
6. 第 2–24 集的原始日文字幕不进公开仓库（coordinator 2026-12-09 补充指示）：样本集只提交我们自己写的卡、cue 与时间、`src_hash`（原句去空白后 sha1 前 8 位）用来在本机对齐；`check-season` 拒绝带 `source_line` 的文件。

**理由**：JLPT 2010 年改版后官方不公布词表，没有可引用的官方清单，必须自己选源并写清是推定；Tanos 是最广泛采用且许可明确的词表；语法表许可不清，所以只存自编映射，避免版权风险。复核证明自动命中不可信，所以新集不自动落标签。

**证据**：`docs/jlpt-sources.md`（来源比较、规则、第 1 集结果与 20 张抽检）；`data/jlpt/README.md`（许可）；`scripts/ci/jlpt.test.mjs`、`scripts/ci/season.test.mjs`、`scripts/ci/check-season.mjs`、`scripts/ci/e2e.mjs` 的级别徽章与筛选断言。
