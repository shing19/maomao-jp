# data/jlpt

| 文件 | 是什么 | 许可 / 出处 |
| --- | --- | --- |
| `vocab.tsv` | N5–N1 词表（8131 条：表记、读音、级别）。由 jamsinclair/open-anki-jlpt-decks 的 `src/n1..n5.csv` 去掉释义和 guid、合并而成 | 上游仓库 MIT；其词条级别数据源自 Jonathan Waller 的 JLPT 词表（tanos.co.uk/jlpt），该站声明 **CC BY**。使用须署名：「JLPT vocabulary levels © Jonathan Waller, tanos.co.uk, CC BY」。级别是社区推定，不是官方 |
| `grammar-map.json` | 语法/表达形式 → 级别的映射，**本项目自编**，只存匹配模式和级别，不含任何来源的解说文字 | 本项目（与仓库同许可）。分级参考《新完全マスター》各级文型、Tanos / JLPT Sensei 的分级和旧《出題基準》，来源之间有出入时取多数 |
| `overrides/<集>.json` | 逐卡的模型判断（`{ 卡片id: { level, ref } }`），对应卡片 `level_basis: "model"` | 本项目 |

规则、选源理由与限制见 [docs/jlpt-sources.md](../../docs/jlpt-sources.md)。
