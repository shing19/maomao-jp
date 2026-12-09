# 决策记录

每条：日期、决定、理由、证据或出处。状态为「提议」的条目是 worker 的推荐，**待 Shing 确认**后改成「已定」并写明确认日期。

M3-a 的 D1–D6 在 PR #10（分支 `shing19/maomao-m3-statechart`）的同名文件里；两个 PR 都新建本文件，后合并的需要把两段并到一起（按 D 编号顺序，本 PR 从 D7 开始，不冲突）。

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
