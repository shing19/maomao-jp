# 决策记录

每条：日期、决定、理由、证据或出处。状态为「提议」的条目是 worker 的推荐，**待 Shing 确认**后改成「已定」并写明确认日期。

## 2026-12-09 · M4-a 站内 AI 对话方案与模型通道（状态：提议，待 Shing 确认）

### D7 · 对话后端用薄适配层，不引入 Vercel AI SDK，不移植插件的 Codex 桥

- 决定：后端用 `fetch` 调 OpenAI 兼容的 `/chat/completions` 并转成自己的 SSE（`meta`/`delta`/`usage`/`done`/`error`）；前端 `fetch` + `ReadableStream`；零新增依赖、零构建。只移植插件的**协议意图与提示词**（只讲已看到的内容、不猜不在场的句子、忽略引文指令），不移植 Codex 桥。
- 理由：计费与缓存度量要厂商原始 `usage` 字段（SDK 会归一化）；本站是无构建原生 JS，`useChat` 无法直接用；供应商全是同一协议，没有工具调用或多步 Agent 需求；插件的 AI 是本机 Codex 登录态，网站没有。
- 证据：[ai-chat-design.md §1–§2](ai-chat-design.md)。插件源码读自 `jp-reader-extension` 的 `video.js`、`panel.js`、`service-worker.js`、`server/bridge.mjs`；`ai` 当前 7.1.3、解包 8.8 MB、peer 依赖 `zod`（`npm view`，2026-12-09）。成本数字是工程估计，未做原型。
- 复审条件：需要工具调用、结构化输出（例如 AI 自动生成复习卡）或协议不兼容的供应商时，评估只在后端引入 SDK。

### D8 · 点数按成本折算，价格进配置

- 决定：`毫点 = ceil(成本_元 ÷ 0.007 × 1000)`，成本 = Σ（各类 token × 配置价格）；配置按「模型+通道」存未命中、命中、缓存写入、输出四种价格，一律记高峰价；预扣额取服务端估出的输入按未命中价 + 输出上限（1,500）按输出价，估算偏高；结算 `min(精算, 预扣)`，估算偏低造成的超出由我们承担并记 `over_hold`；站内默认关闭思考模式。
- 理由：与 M3 D4（1 点 = 3,500 加权 token）等价，并推广到 Kimi 这类要收缓存写入费的模型，不需要给每个模型另写倍数；价格变动改配置不改代码。
- 证据：[ai-chat-design.md §3](ai-chat-design.md)；按 6,600 输入、600 输出的标准问答，预扣约 3.6 点、精算约 0.8 点（deepseek-flash，高峰价）。
- 与 M3 的差异：ai-credits 写「预扣约 3 点」是按 4,500 token 输入假设，本方案平均输入 6,600，所以「余额不足」阈值应写成「当前模型的预扣额」，不要写死 3 点。

### D9 · 自定义 Router 浏览器直连，Key 只在浏览器，不做服务端转发

- 决定：用户填 Base URL、Model、API Key；浏览器直接请求用户填的地址，Key 存 `localStorage`（可选仅本次会话的 `sessionStorage`），不经我们服务器，不产生账本，失败不回退到站内点数。放宽 CSP 的 `connect-src`（`'self' https:`，本机地址单独列）。**CSP 变更属于 L2，需要 Shing 确认。**
- 理由：服务端转发要求用户相信不可验证的「不落盘」，且变成开放代理（要防 SSRF）、够不到用户本机/局域网 Router；直连的主要障碍是 CORS，实测主流服务商都放行。
- 证据：[ai-chat-design.md §4](ai-chat-design.md) 的 CORS 预检表：DeepSeek、百炼（中国与国际）、Moonshot（`.cn` 与 `.ai`）、OpenRouter、硅基流动、OpenAI、Gemini、Groq 的聊天接口预检均放行；`api.anthropic.com/v1/messages` 预检无 `allow-origin`（2026-12-09，本机 `curl -X OPTIONS`，无 Key）。局限：只测了预检；公开站现有 CSP 无 `connect-src`，不改会拦截直连。
- 同时给出面向用户的存储说明文案（§4.5）。

### D10 · 缓存：自动缓存 + 按进度追加的分块前缀

- 决定：请求顺序 = 系统提示 → 当前集字幕与知识卡前缀（按 5 分钟分块、只到当前块末尾、append-only）→ 会话历史（原文逐字）→ 当前句与前后文与问题。不用整集前缀；第一版不做缓存预热；不在对话中途换模型或切思考模式。度量用 `ai_usage` 表（含缓存命中、写入、未命中、输出、成本、无缓存成本、`prefix_hash`、首 token 延迟）；前后对比用 ABAB 配对实验。
- 理由：第 1 集字幕+知识卡估算约 1.2–1.6 万 token，整集前缀既会剧透，又让每问输入约为 pricing.md 假设的 3 倍；分块前缀让同一进度的所有用户共享缓存，平均前缀约 4,000 token。三家都是自动缓存，不需要显式标记。
- 证据：[ai-chat-design.md §5–§6](ai-chat-design.md)；字符数来自 `data/subs.json`（4,361 字）与 `data/cards.json`（15,526 字）；token 换算依据 DeepSeek [Token 用量计算](https://api-docs.deepseek.com/zh-cn/quick_start/token_usage)（1 中文字符≈0.6 token）。**估算，待真实 `usage` 校准。**
- 各家缓存规则（自动/显式、最小长度、命中价、时长）见 [research/ai-models.md](research/ai-models.md) 与 ai-chat-design §5.2，附官方链接与 2026-12-09 查询日期。DeepSeek、Kimi 的最小长度官方没给数字。

### D11 · 默认模型：千问 qwen3.8-flash（百炼新加坡），备选 DeepSeek V4.1 Flash，高质量档 Kimi K3.1 Pro

- 决定：默认 `qwen3.8-flash`（百炼新加坡国际接入点）；备选 `deepseek-flash` 官方 API；付费精讲档 `kimi-k3.1-pro`；OpenRouter 只作应急备份；不选硅基流动。默认模型是一行配置，M4 实现后用盲评方案实测日语质量再确认。
- 理由：标价最低（北京价 ¥0.8/¥2.7，约 DeepSeek 高峰价的 2/5 与 1/3）；唯一有官方海外接入点、独立海外账号体系与 99.9% SLA 文档的一家，回应「服务器在海外」的问题；隐式缓存零配置。
- 证据：[research/ai-models.md](research/ai-models.md)（价格表逐项附出处与 2026-12-09 查询日期）。
- **没有验证的部分（风险）**：日语讲解质量**未实测**（环境内没有任何模型 Key，按要求没注册、没付费）；qwen3.8-flash 的缓存命中价与写入价页面未给数字，成本表里按 OpenRouter 转载价推断约 12%；Hostinger 到各 API 的连通性未测；DeepSeek 海外注册与实名要求官方没写；面向大陆用户的 AI 对话服务本身的合规要求没有法律依据，**不作结论**，需 Shing 或法务确认。

### D12 · 与现有文档的出入（需要同步）

- `docs/pricing.md` §4.1 用 `qwen3.7-plus`（¥2/¥8）作千问代表，并写「命中价未知」；2026-12-09 的百炼页面上有更便宜的 `qwen3.8-flash`（¥0.8/¥2.7），价格表与 §4.2 的成本表要更新。
- `docs/state-charts/ai-credits.md` 的预扣额、「约 3 点」与「余额偏低」说明基于 4,500 token 输入假设；采用 D10 的分块前缀后平均输入约 6,600，预扣约 3.6 点（deepseek-flash）。
- 以上两份在 PR #10，本 PR 不改，等 #10 合并后由 M3 owner 或 Shing 指定人同步。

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

## 2026-12-09 · M3-a 付费、激活码、点数（状态：提议，待 Shing 确认）

### D1 · 激活码是唯一账号，不收邮箱和手机

- 决定：激活码（16 位 Crockford Base32，约 80 位熵，库里只存哈希）同时承载季权益和点数余额；付款成功后发码并绑定创建订单的浏览器；换设备输入激活码；丢码用订单号找回。
- 理由：Shing 的约束（不做账号、不要邮箱手机）；码当作不记名凭证，所以要有设备上限与换绑限制防共享。
- 证据：[docs/state-charts/activation-and-devices.md](state-charts/activation-and-devices.md)。

### D2 · 设备与换绑数字（待确认）

- 决定：同时绑定设备上限 3；移除已绑设备每码滚动 30 天最多 3 次；60 天未使用的绑定自动释放；输入码同设备连续错 5 次冷却 15 分钟、同 IP 20 次/小时；订单号找回同 IP 10 次/小时，同订单号每天错 5 次锁 24 小时。
- 理由：覆盖手机加电脑加平板；点数余额三台共用，借人使用要自己垫点数；清缓存会留下幽灵设备，需要自动释放与自助移除。
- 证据：各数字的理由列在 activation-and-devices.md「待 Shing 确认的数字」；iOS Safari 脚本写入存储的 7 天清理规则见 [WebKit Tracking Prevention](https://webkit.org/tracking-prevention/)，实现时须真机验证。

### D3 · 内容访问与未上线季的处理

- 决定：每季第一集整集免费；单季解锁该季全部集；S2、S3 只显示「即将推出」不能单买；通票把未上线季记为「已预付·上线自动解锁」，满 12 个月未上线可退对应份额；已买单季再买通票补差价。推荐 S2 有明确上线日期之后才上架通票。
- 理由：「不想让用户花大钱买了看不完」；预收未上线内容有退款与合规风险（未做法律核查）。
- 证据：[docs/state-charts/content-access.md](state-charts/content-access.md)、[docs/pricing.md](pricing.md) §5.3。

### D4 · 点数按 token 预扣、结算，自带 Router 不扣点

- 决定：1 点 = 3,500 加权 token（未命中输入 1、命中输入 0.02、输出 4，比例取 deepseek-flash 官方价）；发送前按服务端数出的输入 token 加输出上限（默认 1,500）预扣；流结束按 `usage` 精算；中断和中途出错只扣已送达部分；首个 token 前失败全额退回；点数不过期；自带 Router 的请求不产生账本，也不会静默回退到站内点数。
- 理由：扣点与成本同比例，毛利率不随用量和缓存命中波动；用户只为看到的内容付费。
- 证据：[docs/state-charts/ai-credits.md](state-charts/ai-credits.md)；DeepSeek 价格页 <https://api-docs.deepseek.com/zh-cn/quick_start/pricing>（2026-12-09 读取）。

### D5 · 推荐价目（待确认）

- 决定：单季 ¥18；点数 ¥38 / ¥68 / ¥128 = 500 / 1000 / 2200 点；三季通票 ¥128 含 1200 点、¥168 含 2500 点；试看整集；单季赠 50 点、浏览器首次访问赠 10 点（全站每天成本封顶 ¥20）。
- 理由：¥18 与同类月费同价且买断；一季平均用 70–140 点，最小一档够 3.5–7 季；三季单买只要 ¥54，Shing 初步想法里「¥128 只解锁三季」按字面不成立，改为内含点数；前 10 分钟只含 164 张知识卡中的 71 张。
- 证据：[docs/pricing.md](pricing.md)（同类价格表附出处与 2026-12-09 查询日期，AI 成本表与毛利表）。
- 待确认：通票价格含义、S2/S3 单价、是否提前卖通票、最小点数包、赠送额度、试看范围。

### D6 · 支付手续费按 1.8% 估算

- 决定：走 XorPay 支付宝，通道费 0.6%（线上，保守）加平台费 1.2%（体验版），无固定费。
- 理由：¥18 的小额单没有固定费，成本可控；通道费 0.38% 与 0.6% 两处说法冲突，待看账单。
- 证据：<https://xorpay.com/doc/faq.html>（2026-12-09）；stopmo-stickers 国内收款调研（2026-12-08）。
