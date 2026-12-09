# 决策记录

每条：日期、决定、理由、证据或出处。状态为「提议」的条目是 worker 的推荐，**待 Shing 确认**后改成「已定」并写明确认日期。

## 2026-12-09 · M0 远端开发环境与后端骨架（状态：已实施；D13、D14 待 Shing 确认选型）

### D13 · 存储选 Node 内置 `node:sqlite`，不引入 better-sqlite3（待确认）

- 决定：SQLite 访问用 Node 内置 `node:sqlite`（`DatabaseSync`），Node 固定 22.12.0（与 CI 一致），启动参数加 `--experimental-sqlite`；封装只在 `server/db.mjs` 一处，业务代码不直接依赖它。迁移是 `server/migrations/NNN_*.sql` 顺序文件，`schema_migrations` 记校验和，已应用的文件被改会直接报错。数据库路径只走环境变量（`MAOMAO_DB`，或 `MAOMAO_DATA_DIR/maomao.sqlite`），不进仓库。
- 理由：整个仓库目前零运行时依赖，保持下去；开发机不能出站，`npm install` 与原生模块编译根本做不了，better-sqlite3 需要下载预编译包或本机编译；生产以专用服务 UID 运行，同样要避免原生依赖的升级与编译链。写入量是几百笔/天的订单与点数流水，SQLite 单写者加 `BEGIN IMMEDIATE` 事务足够，「设备数小于上限再插入」「余额不够就预扣失败」靠事务和触发器保证。
- 代价与退路：22.12 里 `node:sqlite` 仍标「实验性」，接口可能变（22.13 起不再需要参数）。风险被限制在 `server/db.mjs` 的 `openDb`/`migrate` 和 `DatabaseSync` 的 `prepare/exec/run/get/all` 五个调用上，换成 better-sqlite3 只改这一个文件；Node 升级时先看变更日志。
- 证据：`scripts/ci/backend.test.mjs`（14 条，含迁移回滚、两个连接抢最后一个设备位）在 Node 22.12.0 上通过；远端 `node --experimental-sqlite` 实测可用。

### D14 · 付费视频用设备 cookie 会话校验，不用签名 URL（待确认）

- 决定：浏览器激活（`POST /api/activate`）后拿到 HttpOnly、SameSite=Lax 的 `maomao_device` cookie（128 位随机令牌，库里只存哈希）；每个视频请求（包括每次 Range）都用 cookie 查「设备 → 激活码 → 本季权益」。每季第 1 集免费，不查；没有权益一律 **403**（含没 cookie、伪造 cookie、没买这一季、权益已退款、码已吊销），响应带 `Cache-Control: private, no-store`；未上线的季和不存在的集是 404。付费集响应 `private, no-cache`，免费集保留原来的 `private, max-age=3600`。
- 理由：播放 23 分钟的视频会反复发 Range 请求（拖动、缓冲），短期签名 URL 要么过期时间短到中途失效，要么长到等于泄露一个可转发的链接；cookie 与图二的「设备令牌」是同一个东西，退款、吊销、解绑立刻生效，不用等 URL 过期。URL 不带任何权益信息，转发链接没用。
- 状态码：状态图写的是 403，任务书允许 401/403；全部用 403，不区分「没登录」和「没权益」，避免泄露设备令牌是否有效。
- 证据：`scripts/ci/video-access.test.mjs`（9 条）；远端预览用新 user-data-dir 的 Google Chrome 实测：第 1 集 `currentTime` 前进、第 2 集 `fetch` 403 且 `<video>` 报 `error.code=4`、激活后同一请求 206。
- 未做（M3）：激活码输入与找回的限速、换绑与「移除一台设备」、订单创建与回调验签；`/api/activate` 现在只有「设备上限 3」「自动释放 60 天未用」和统一的无效码回答。

### D15 · 视频放远端数据目录，按季按集分文件，保留旧路由（编码部分已被 D18 取代：只有 HEVC）

- 决定：视频放 `$MAOMAO_DATA_DIR/video/s<季>/e<两位集号>/{h264,hevc}.mp4`，不进仓库；新路由 `/video/s<季>/e<两位集号>/<codec>.mp4`；旧的 `/video/01.mp4`、`/video/h264.mp4`、`/video/hevc.mp4` 保持原样（等于第 1 季第 1 集，免费），公网现状不变。集数、季上线状态、设备上限、价目在 `server/config.json`（价目是 D5 的待确认值，做成配置）。HEVC 与 H.264 双源继续：`<source>` 顺序和 `type` 的 codecs 串由前端决定，服务端只按文件名提供，缺哪个源就 404 让浏览器回退。
- 理由：权限判断只依赖「季、集号」两个整数（路径用严格正则匹配，不拼用户输入），不会被路径穿越绕过；`..` 先被规范化再判权限（测试覆盖 `%2e%2e`）。旧路由不动，公网包和 CI 冒烟不受影响。
- 证据：`/api/health` 会统计各编码的文件数；Mac 上 `~/Downloads/影/01–03.mp4`（H.264，各约 900 MB）已 rsync 到远端数据目录，端到端取第 2 集 `bytes=1000000-1000099` 得 206 与正确的 `Content-Range`。
- 待办（不在 M0）：前端还没有分集切换界面，页面仍只播第 1 集；`deploy/` 公网包还没有装配 API（见 remote-dev.md 末节）。

### D16 · 远端开发机的网络限制与应对（已由宿主管理员 Fairy 确认）

- 事实：远端 `shing` 用户（uid 59915）不能出站、不能连 `127.0.0.1` 的 TCP（宿主 nft `output` 链默认丢弃，按服务 UID 放行）。Fairy 的答复：默认拒绝、按服务 UID 授权是有意的，不给共享登录用户放开回环，也不要切换到现有服务账户。
- 决定：Node 与仓库由 Mac 经 rsync / git over ssh 传入；开发预览与新测试一律用 Unix socket；`smoke`/`replay`/`e2e` 这类 TCP 回环脚本在远端标「待验」，完整 `npm run ci` 以 GitHub Actions 为准；上线时以专用服务 UID 运行，监听方式与出站目的地清单写在 `docs/remote-dev.md` 末节，由 Shing 确认后交宿主维护人配置。
- 证据：`curl --connect-timeout`、`ping 127.0.0.1`、`unshare -rn`（被 apparmor 拒）的实测输出；`sudo nft list ruleset` 只读查看（只读一次，未改动）。

### D17 · 发现：状态图里「找回显示明文激活码」与「库里只存哈希」矛盾（待 M3 决定）

- 问题：activation-and-devices.md 一边说库里只存激活码哈希，一边说订单号找回成功要「显示该订单对应的激活码」。只存哈希就无法再显示明文。M0 的表按「只存哈希」建（`codes.code_hash`）。
- 选项：A）找回时作废旧码、重新发一个新码并迁移权益与设备绑定（库里仍只有哈希，但换码后其他设备要重新输入）；B）额外存用服务端密钥 AES-GCM 加密的码密文，找回时解密显示（需要一把长期密钥，泄露库加密钥才等于泄露码）。推荐 A：不增加需要保管的密钥，找回本来就是低频应急；若 Shing 更看重「找回后原码继续可用」再选 B。该选择会改 `codes` 表，M3 开始前定。

### D18 · 第 1 季每集只有 HEVC（CRF 28），不再有 H.264（Shing 2026-12-09 决定）

- 决定：视频只发 `hevc.mp4` 一份。后端路由与 `/api/health` 以 `hevc.mp4` 为唯一正式源（第 1 集免费集也是 HEVC），`/video/s<季>/e<集>/h264.mp4` 不再提供（落到外层服务得 404）；`/api/health` 的 `video` 只统计 `hevc`；有权益或免费但缺 `hevc.mp4` 返回明确的 404（正文 `video file not available`），没权益仍先得 403。公网包 `deploy/build.py` 去掉 `--h264-only` 与双 `<source>`，只写一个带完整 codecs 串的 HEVC `<source>`；`deploy/server.mjs` 只有 `/video/hevc.mp4`，`/video/01.mp4` 指向它。
- 播放器：新增 `public/hevc-gate.js`，用 `video.canPlayType` 与 `MediaSource.isTypeSupported` 探测 hvc1/hev1；不支持，或视频出错时，视频区盖一张提示卡（建议 Safari、新版 Chrome、Edge），字幕和知识卡照常。文案和样式先简单实现，正式样式按 PR #22 设计稿统一。
- 理由：单一编码省一半存储与上传（每季 24 集，H.264 约 187 MiB/集、HEVC 约 125 MiB/集，见 pricing.md §6），也去掉「选哪个源」的分支。代价：不能解 HEVC 的浏览器（旧版 Chrome/Edge、没有系统解码器的 Linux、部分 Firefox）看不了视频，所以必须有提示卡而不是黑屏。
- 证据与影响：`scripts/ci/video-access.test.mjs`（只有 hevc、缺文件 404、h264 路径 404）、`scripts/ci/hevc-gate.test.mjs`、`e2e.mjs` 的 `hevcGate()`、`smoke.mjs`/`replay.mjs` 的单源包；CI 的 Linux Chrome 解不了 HEVC，e2e 测控件时把 type 改成普通 mp4 喂 H.264 灰屏。远端数据目录里旧的 `h264.mp4`（M0 回归用）不删，由 #614 清理。`doctor` 不再比较 `--h264-only` 构建。D15 里「HEVC 与 H.264 双源继续」被本条取代。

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
