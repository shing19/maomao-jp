# 决策记录

每条：日期、决定、理由、证据或出处。状态为「提议」的条目是 worker 的推荐，**待 Shing 确认**后改成「已定」并写明确认日期。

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

## 2026-12-09 · M0 远端开发环境与后端骨架（状态：已实施；D7、D8 待 Shing 确认选型）

### D7 · 存储选 Node 内置 `node:sqlite`，不引入 better-sqlite3（待确认）

- 决定：SQLite 访问用 Node 内置 `node:sqlite`（`DatabaseSync`），Node 固定 22.12.0（与 CI 一致），启动参数加 `--experimental-sqlite`；封装只在 `server/db.mjs` 一处，业务代码不直接依赖它。迁移是 `server/migrations/NNN_*.sql` 顺序文件，`schema_migrations` 记校验和，已应用的文件被改会直接报错。数据库路径只走环境变量（`MAOMAO_DB`，或 `MAOMAO_DATA_DIR/maomao.sqlite`），不进仓库。
- 理由：整个仓库目前零运行时依赖，保持下去；开发机不能出站，`npm install` 与原生模块编译根本做不了，better-sqlite3 需要下载预编译包或本机编译；生产以专用服务 UID 运行，同样要避免原生依赖的升级与编译链。写入量是几百笔/天的订单与点数流水，SQLite 单写者加 `BEGIN IMMEDIATE` 事务足够，「设备数小于上限再插入」「余额不够就预扣失败」靠事务和触发器保证。
- 代价与退路：22.12 里 `node:sqlite` 仍标「实验性」，接口可能变（22.13 起不再需要参数）。风险被限制在 `server/db.mjs` 的 `openDb`/`migrate` 和 `DatabaseSync` 的 `prepare/exec/run/get/all` 五个调用上，换成 better-sqlite3 只改这一个文件；Node 升级时先看变更日志。
- 证据：`scripts/ci/backend.test.mjs`（14 条，含迁移回滚、两个连接抢最后一个设备位）在 Node 22.12.0 上通过；远端 `node --experimental-sqlite` 实测可用。

### D8 · 付费视频用设备 cookie 会话校验，不用签名 URL（待确认）

- 决定：浏览器激活（`POST /api/activate`）后拿到 HttpOnly、SameSite=Lax 的 `maomao_device` cookie（128 位随机令牌，库里只存哈希）；每个视频请求（包括每次 Range）都用 cookie 查「设备 → 激活码 → 本季权益」。每季第 1 集免费，不查；没有权益一律 **403**（含没 cookie、伪造 cookie、没买这一季、权益已退款、码已吊销），响应带 `Cache-Control: private, no-store`；未上线的季和不存在的集是 404。付费集响应 `private, no-cache`，免费集保留原来的 `private, max-age=3600`。
- 理由：播放 23 分钟的视频会反复发 Range 请求（拖动、缓冲），短期签名 URL 要么过期时间短到中途失效，要么长到等于泄露一个可转发的链接；cookie 与图二的「设备令牌」是同一个东西，退款、吊销、解绑立刻生效，不用等 URL 过期。URL 不带任何权益信息，转发链接没用。
- 状态码：状态图写的是 403，任务书允许 401/403；全部用 403，不区分「没登录」和「没权益」，避免泄露设备令牌是否有效。
- 证据：`scripts/ci/video-access.test.mjs`（9 条）；远端预览用新 user-data-dir 的 Google Chrome 实测：第 1 集 `currentTime` 前进、第 2 集 `fetch` 403 且 `<video>` 报 `error.code=4`、激活后同一请求 206。
- 未做（M3）：激活码输入与找回的限速、换绑与「移除一台设备」、订单创建与回调验签；`/api/activate` 现在只有「设备上限 3」「自动释放 60 天未用」和统一的无效码回答。

### D9 · 视频放远端数据目录，按季按集分文件，保留旧路由

- 决定：视频放 `$MAOMAO_DATA_DIR/video/s<季>/e<两位集号>/{h264,hevc}.mp4`，不进仓库；新路由 `/video/s<季>/e<两位集号>/<codec>.mp4`；旧的 `/video/01.mp4`、`/video/h264.mp4`、`/video/hevc.mp4` 保持原样（等于第 1 季第 1 集，免费），公网现状不变。集数、季上线状态、设备上限、价目在 `server/config.json`（价目是 D5 的待确认值，做成配置）。HEVC 与 H.264 双源继续：`<source>` 顺序和 `type` 的 codecs 串由前端决定，服务端只按文件名提供，缺哪个源就 404 让浏览器回退。
- 理由：权限判断只依赖「季、集号」两个整数（路径用严格正则匹配，不拼用户输入），不会被路径穿越绕过；`..` 先被规范化再判权限（测试覆盖 `%2e%2e`）。旧路由不动，公网包和 CI 冒烟不受影响。
- 证据：`/api/health` 会统计各编码的文件数；Mac 上 `~/Downloads/影/01–03.mp4`（H.264，各约 900 MB）已 rsync 到远端数据目录，端到端取第 2 集 `bytes=1000000-1000099` 得 206 与正确的 `Content-Range`。
- 待办（不在 M0）：前端还没有分集切换界面，页面仍只播第 1 集；`deploy/` 公网包还没有装配 API（见 remote-dev.md 末节）。

### D10 · 远端开发机的网络限制与应对（已由宿主管理员 Fairy 确认）

- 事实：远端 `shing` 用户（uid 59915）不能出站、不能连 `127.0.0.1` 的 TCP（宿主 nft `output` 链默认丢弃，按服务 UID 放行）。Fairy 的答复：默认拒绝、按服务 UID 授权是有意的，不给共享登录用户放开回环，也不要切换到现有服务账户。
- 决定：Node 与仓库由 Mac 经 rsync / git over ssh 传入；开发预览与新测试一律用 Unix socket；`smoke`/`replay`/`e2e` 这类 TCP 回环脚本在远端标「待验」，完整 `npm run ci` 以 GitHub Actions 为准；上线时以专用服务 UID 运行，监听方式与出站目的地清单写在 `docs/remote-dev.md` 末节，由 Shing 确认后交宿主维护人配置。
- 证据：`curl --connect-timeout`、`ping 127.0.0.1`、`unshare -rn`（被 apparmor 拒）的实测输出；`sudo nft list ruleset` 只读查看（只读一次，未改动）。

### D11 · 发现：状态图里「找回显示明文激活码」与「库里只存哈希」矛盾（待 M3 决定）

- 问题：activation-and-devices.md 一边说库里只存激活码哈希，一边说订单号找回成功要「显示该订单对应的激活码」。只存哈希就无法再显示明文。M0 的表按「只存哈希」建（`codes.code_hash`）。
- 选项：A）找回时作废旧码、重新发一个新码并迁移权益与设备绑定（库里仍只有哈希，但换码后其他设备要重新输入）；B）额外存用服务端密钥 AES-GCM 加密的码密文，找回时解密显示（需要一把长期密钥，泄露库加密钥才等于泄露码）。推荐 A：不增加需要保管的密钥，找回本来就是低频应急；若 Shing 更看重「找回后原码继续可用」再选 B。该选择会改 `codes` 表，M3 开始前定。

## 2026-12-09 · M4-a 站内 AI 对话方案与模型通道（状态：提议，待 Shing 确认）

### M4a-D7 · 对话后端用薄适配层，不引入 Vercel AI SDK，不移植插件的 Codex 桥

- 决定：后端用 `fetch` 调 OpenAI 兼容的 `/chat/completions` 并转成自己的 SSE（`meta`/`delta`/`usage`/`done`/`error`）；前端 `fetch` + `ReadableStream`；零新增依赖、零构建。只移植插件的**协议意图与提示词**（只讲已看到的内容、不猜不在场的句子、忽略引文指令），不移植 Codex 桥。
- 理由：计费与缓存度量要厂商原始 `usage` 字段（SDK 会归一化）；本站是无构建原生 JS，`useChat` 无法直接用；供应商全是同一协议，没有工具调用或多步 Agent 需求；插件的 AI 是本机 Codex 登录态，网站没有。
- 证据：[ai-chat-design.md §1–§2](ai-chat-design.md)。插件源码读自 `jp-reader-extension` 的 `video.js`、`panel.js`、`service-worker.js`、`server/bridge.mjs`；`ai` 当前 7.1.3、解包 8.8 MB、peer 依赖 `zod`（`npm view`，2026-12-09）。成本数字是工程估计，未做原型。
- 复审条件：需要工具调用、结构化输出（例如 AI 自动生成复习卡）或协议不兼容的供应商时，评估只在后端引入 SDK。

### M4a-D8 · 点数按成本折算，价格进配置

- 决定：`毫点 = ceil(成本_元 ÷ 0.007 × 1000)`，成本 = Σ（各类 token × 配置价格）；配置按「模型+通道」存未命中、命中、缓存写入、输出四种价格，一律记高峰价；预扣额取服务端估出的输入按未命中价 + 输出上限（1,500）按输出价，估算偏高；结算 `min(精算, 预扣)`，估算偏低造成的超出由我们承担并记 `over_hold`；站内默认关闭思考模式。
- 理由：与 M3 D4（1 点 = 3,500 加权 token）等价，并推广到 Kimi 这类要收缓存写入费的模型，不需要给每个模型另写倍数；价格变动改配置不改代码。
- 证据：[ai-chat-design.md §3](ai-chat-design.md)；按 6,600 输入、600 输出的标准问答，预扣约 3.6 点、精算约 0.8 点（deepseek-flash，高峰价）。
- 与 M3 的差异：ai-credits 写「预扣约 3 点」是按 4,500 token 输入假设，本方案平均输入 6,600，所以「余额不足」阈值应写成「当前模型的预扣额」，不要写死 3 点。

### M4a-D9 · 自定义 Router 浏览器直连，Key 只在浏览器，不做服务端转发

- 决定：用户填 Base URL、Model、API Key；浏览器直接请求用户填的地址，Key 存 `localStorage`（可选仅本次会话的 `sessionStorage`），不经我们服务器，不产生账本，失败不回退到站内点数。放宽 CSP 的 `connect-src`（`'self' https:`，本机地址单独列）。**CSP 变更属于 L2，需要 Shing 确认。**
- 理由：服务端转发要求用户相信不可验证的「不落盘」，且变成开放代理（要防 SSRF）、够不到用户本机/局域网 Router；直连的主要障碍是 CORS，实测主流服务商都放行。
- 证据：[ai-chat-design.md §4](ai-chat-design.md) 的 CORS 预检表：DeepSeek、百炼（中国与国际）、Moonshot（`.cn` 与 `.ai`）、OpenRouter、硅基流动、OpenAI、Gemini、Groq 的聊天接口预检均放行；`api.anthropic.com/v1/messages` 预检无 `allow-origin`（2026-12-09，本机 `curl -X OPTIONS`，无 Key）。局限：只测了预检；公开站现有 CSP 无 `connect-src`，不改会拦截直连。
- 同时给出面向用户的存储说明文案（§4.5）。

### M4a-D10 · 缓存：自动缓存 + 按进度追加的分块前缀

- 决定：请求顺序 = 系统提示 → 当前集字幕与知识卡前缀（按 5 分钟分块、只到当前块末尾、append-only）→ 会话历史（原文逐字）→ 当前句与前后文与问题。不用整集前缀；第一版不做缓存预热；不在对话中途换模型或切思考模式。度量用 `ai_usage` 表（含缓存命中、写入、未命中、输出、成本、无缓存成本、`prefix_hash`、首 token 延迟）；前后对比用 ABAB 配对实验。
- 理由：第 1 集字幕+知识卡估算约 1.2–1.6 万 token，整集前缀既会剧透，又让每问输入约为 pricing.md 假设的 3 倍；分块前缀让同一进度的所有用户共享缓存，平均前缀约 4,000 token。三家都是自动缓存，不需要显式标记。
- 证据：[ai-chat-design.md §5–§6](ai-chat-design.md)；字符数来自 `data/subs.json`（4,361 字）与 `data/cards.json`（15,526 字）；token 换算依据 DeepSeek [Token 用量计算](https://api-docs.deepseek.com/zh-cn/quick_start/token_usage)（1 中文字符≈0.6 token）。**估算，待真实 `usage` 校准。**
- 各家缓存规则（自动/显式、最小长度、命中价、时长）见 [research/ai-models.md](research/ai-models.md) 与 ai-chat-design §5.2，附官方链接与 2026-12-09 查询日期。DeepSeek、Kimi 的最小长度官方没给数字。

### M4a-D11 · 默认模型：千问 qwen3.8-flash（百炼新加坡），备选 DeepSeek V4.1 Flash，高质量档 Kimi K3.1 Pro

- 决定：默认 `qwen3.8-flash`（百炼新加坡国际接入点）；备选 `deepseek-flash` 官方 API；付费精讲档 `kimi-k3.1-pro`；OpenRouter 只作应急备份；不选硅基流动。默认模型是一行配置，M4 实现后用盲评方案实测日语质量再确认。
- 理由：标价最低（北京价 ¥0.8/¥2.7，约 DeepSeek 高峰价的 2/5 与 1/3）；唯一有官方海外接入点、独立海外账号体系与 99.9% SLA 文档的一家，回应「服务器在海外」的问题；隐式缓存零配置。
- 证据：[research/ai-models.md](research/ai-models.md)（价格表逐项附出处与 2026-12-09 查询日期）。
- **没有验证的部分（风险）**：日语讲解质量**未实测**（环境内没有任何模型 Key，按要求没注册、没付费）；qwen3.8-flash 的缓存命中价与写入价页面未给数字，成本表里按 OpenRouter 转载价推断约 12%；Hostinger 到各 API 的连通性未测；DeepSeek 海外注册与实名要求官方没写；面向大陆用户的 AI 对话服务本身的合规要求没有法律依据，**不作结论**，需 Shing 或法务确认。

### M4a-D12 · 与现有文档的出入（需要同步）

- `docs/pricing.md` §4.1 用 `qwen3.7-plus`（¥2/¥8）作千问代表，并写「命中价未知」；2026-12-09 的百炼页面上有更便宜的 `qwen3.8-flash`（¥0.8/¥2.7），价格表与 §4.2 的成本表要更新。
- `docs/state-charts/ai-credits.md` 的预扣额、「约 3 点」与「余额偏低」说明基于 4,500 token 输入假设；采用 D10 的分块前缀后平均输入约 6,600，预扣约 3.6 点（deepseek-flash）。
- 以上两份在 PR #10，本 PR 不改，等 #10 合并后由 M3 owner 或 Shing 指定人同步。

## 2026-12-09 · M4-b 站内 AI 对话实现（状态：已实施，用 mock 验证；M4b-D5 是 L2，待 Shing 确认）

### M4b-D1 · 真实通道默认关，没有 Key 时全部走本地 mock，mock 与真实走同一条适配层代码

- 决定：`server/ai/mock-upstream.mjs` 是一个和真实上游同协议的 `fetch` 实现（OpenAI 兼容 `/chat/completions` + SSE，模拟流式、慢速、HTTP 失败、流中途断开、没有 usage、DeepSeek 与千问/Kimi 两种缓存字段、按最长公共前缀的缓存命中）。真实通道由环境变量开关：`MAOMAO_AI_REAL=all|<模型键,…>` 且对应 Key 环境变量存在才走真实上游；缺 Key 的模型报「暂时不可用」，**不悄悄退回 mock**。默认模型是配置 `server/ai-models.json` 的 `defaultModel`（按 M4a-D11 为 qwen3.8-flash，`MAOMAO_AI_MODEL` 可覆盖）。
- 理由：没有真实 Key，也不能出站；mock 若是另一套代码，测过的就不是上线的那一套。让 mock 只是 `fetch` 的替身，`streamChat` 的请求构造、SSE 解析、usage 归一化在每次测试里都是真代码。
- 证据：`scripts/ci/ai-chat.test.mjs`（适配层、两种 usage 格式、错误映射、「真实通道开关」测试用 stub `globalThis.fetch` 断言 URL、`Authorization`、`max_tokens`、`stream_options`，缺 Key 时不会请求上游）。**没有验证的**：真实上游的字段细节（`extra` 里关闭思考的参数、`deepseek-flash`/`kimi-k3.1-pro` 的上游模型名、qwen3.8-flash 的命中价 0.096 是推断）要等有 Key 时核对。

### M4b-D2 · 上下文构造浏览器与服务端共用一份；前缀按 5 分钟分块只追加；历史的用户回合由服务端重建

- 决定：`public/ai-context.js`（纯函数，浏览器与服务端同一份）。顺序：系统提示 + 本集字幕与知识卡（合成同一条 `system` 消息，分块、只到当前块末尾、只追加）→ 历史（assistant 回合原文；user 回合由「句号 + 问题」确定性重建）→ 当前句 + 前后各 3 句 + 当前句的知识卡 + 问题。前缀里没有播放状态、时间戳、请求 ID、块号（块号会让前后块的前缀不再是前缀关系）。服务端不信客户端：只认 `{episode, cue, t, question, history[{cue,q,a}], model}`，历史最多 6 轮、限长。
- 理由：站内点数与自带 Router 两条路给模型的字节必须一致，缓存实验与回归才只需测一处；用户回合由服务端从数据重建，客户端无法把脏内容塞进「固定前缀」，也不必存发送时的原文。
- 证据：测试覆盖同一块内不同当前句、问题、历史、播放时刻下前缀逐字节相同；前一块前缀是后一块前缀的开头；黄金样本（每块的 sha256、字符数、token 估算）冻结在 `scripts/ci/fixtures/ai-prefix-golden.json`。
- **（已被 M4b-D8 修订：知识卡移出前缀后，末块前缀约 7.8 千 token，均值约 4.9 千。）发现（与 M4a-D10 假设有出入）**：第 1 集前缀按「估算口径」（中日文 1 token/字）块 0 约 3.9 千、块 1 约 9.6 千、块 2 约 1.5 万、块 3 约 2 万、块 4 约 2.1 万 token。M4a-D10 假设「平均前缀约 4,000」，实际**平均约 1.3 万**（估算口径，真实分词器约 0.6–0.8 token/字时约 0.8–1 万）。原因是知识卡（15,526 字）比字幕（4,361 字）多得多，且前缀从开头累积。后果：晚期分块的预扣额约 3.6 点（qwen3.8-flash，按估算口径），余额不足阈值不是常数；缓存命中后成本仍低（命中价约未命中的 1/10–1/50）。可调旋钮：块缩短不会让前缀变短（累积），只有「只给当前句附近的知识卡」或「不给知识卡全文」才会，这会改变上下文策略，留给 Shing 决定。**需要用真实 `prompt_tokens` 校准。**

### M4b-D3 · 账务：预扣 → 流式 → 结算，复用 M0 的表，只加迁移 002

- 决定：账本沿用 M0 的 `points_ledger`（只追加，触发器保证余额不为负）与 `ai_usage`；迁移 `002_ai_usage_metrics.sql` 只新增列（请求 ID、集、句、块、通道、前缀哈希、缓存写入、推理 token、`over_hold`、成本与无缓存成本（微元整数）、价格版本、首 token 与总时长、`layout`）。流程：服务端估输入（中日文 1 token、其余 0.5，×1.1）→ 预扣额 = 输入按未命中价 + 输出上限 1,500 按输出价 → `hold`；首个 token 前失败或停止 → `release` 全额；正常结束 → 按上游 `usage` 精算 `min(精算, 预扣)`，多预扣的 `settle` 退回；无 `usage`、用户停止、流中途出错 → 输入按全额未命中 + 已送达字符 × 1.5 token 估算，不超过预扣额。精算超过预扣额时我们承担差额并记 `over_hold`。同一设备同一时刻只受理一条（内存锁，`busy`）；5 分钟以上的在途预扣由清扫任务整笔 `release`。
- 与状态图的出入：**停止发生在首个 token 之前按失败处理，全额退回**（状态图只有「流式输出 → 已中断」一条，没写这种情况；「用户看到的部分才计费」推出此结论）。代价：用户可以反复发送后立即停止来白用上游输入成本，靠试看封顶与 IP 限流兜底，真实滥用数据出来后再看。
- 不做的：不做按 `request_id` 的幂等重放（设计 §3.5）。`request_id` 由服务端每次生成，重试就是新请求、新预扣；重复点击靠设备锁挡住。理由：失败的请求本来就全额退回，重放没有价值，而成功请求的重复发送在 UI 上不会发生。
- 证据：不变量测试（`ai-chat.test.mjs`）：余额 = 流水之和 = 累计入账 − 已结算消耗 − 在途预扣、不为负；首个 token 前失败余额逐毫点相同；停止/出错 `settle ≤ hold`；两台设备抢最后一次额度恰好一个成功；清扫幂等；160 步随机序列每一步都核对。

### M4b-D4 · 试看赠送挂内部激活码，全站日封顶，单 IP 限频；之后不迁移

- 决定：第一次提问时 `POST /api/ai/trial`：建一个用户看不到的内部激活码、绑定当前设备、写 `maomao_device` cookie、记一笔 `grant`（`idem_key = trial:<codeId>`）。全站每个 UTC 日赠送总量封顶（配置，默认 2,850 点 ≈ ¥20 成本）；单 IP 每小时 3 次（内存计数，不写库、不进日志；IP 取 `cf-connecting-ip`，没有就 `x-forwarded-for`）。之后用户激活真实的码，设备改绑到新码，**试看点数不迁移**。
- 理由：账本按激活码记账（M3 D1），先让没付款的人也能摸到 AI；清 cookie 可以重复领，所以必须有全站封顶。
- 没验证 / 留给 M3：Cloudflare 后面能否拿到真实 IP（头名假设）；试看点数是否在激活时并入新码。

### M4b-D5 · CSP 放宽 `connect-src`（L2，需要 Shing 确认）

- 决定：播放页（`/`、`/ep01`、`/index.html`）的 `Content-Security-Policy` 增加 `connect-src 'self' https: http://localhost:* http://127.0.0.1:*`（**M4b-D8 起其余页面与 `/api/*` 仍是 `connect-src 'self'`**）；其余指令不变（`default-src 'self'; script-src 'self'; …`）。字符串放在 `deploy/runtime.mjs` 的 `CSP`，公网 `deploy/server.mjs` 与本机 `server.mjs` **共用**（本机原来没有 CSP，现在与公网一致，本机能跑的线上不会被拦）。
- 理由：自定义 Router 由浏览器直连用户填的地址（M4a-D9），不放宽就被浏览器拦。只放 https（不放 `http:` 通配、`*`、`ws:`），本机回环的 http 单独列出供 Ollama 等使用。`script-src` 仍只有 `'self'`，这是 Key 留在浏览器的前提：任何内联或第三方脚本都能读 `localStorage` 里的 Key。
- 风险：`connect-src https:` 意味着页面脚本（若被注入）可以把 Key 或字幕发到任意 https 站点；目前没有内联脚本、没有第三方脚本，靠 `script-src 'self'` 防注入。
- 证据：`ai-chat.test.mjs` 的 CSP 字典测试（connect-src 恰好等于上面四项，没有 `*`、`http:`、`ws:`；script-src 只有 self）；`smoke.mjs` 对公网包与本机服务的响应头断言；`e2e.mjs`/远端预览里 `fetch('http://192.0.2.1/x')` 触发 `securitypolicyviolation`，`violatedDirective === 'connect-src'`，回环 Router 请求通过。
- 同批 L2：本 PR 没有改 `deploy/` 的上线行为、没有改隧道与域名；公开站没有 API 层，AI 面板在那里只能用自带 Router。

### M4b-D6 · 前端：右栏页签、懒初始化、购买入口用事件占位

- 决定：右栏「本集时间轴 / AI 对话」两个页签（现有样式，不做视觉大改）。AI 面板第一次打开时才初始化、才请求 `/api/ai/*`；不打开就没有任何 `/api/` 请求。当前句只读 `#jpl-now`（对外契约）。聊天记录存浏览器 `localStorage`（最近 40 条），服务端只存账本与用量，不存问答正文（M4a 的推荐）。购买入口：触发 `document` 上的 `jpl:buy` 事件，没人处理就打开占位对话框；M3 的购买框监听该事件并 `preventDefault()` 即可接管。
- 理由：公开站没有后端，页面加载就取余额会多一条 404 的 console 错误，e2e「无 console 错误」会失败；事件占位让 M3 不必改 `ai-chat.js`。

### M4b-D7 · 缓存度量脚本与 mock 前后对比

- 决定：`scripts/ai-usage-report.mjs --db <库> [--by model|layout|episode|block|day]` 从 `ai_usage` 算 token 命中率、前缀命中率（`min(cached, prefix_tokens_est) ÷ prefix_tokens_est`）、单次平均成本、无缓存成本、缓存节省、平均点数、平均首 token 延迟；估算行（`estimated=1`）计数但不进比率。`--demo` 用 mock 把同一个观看序列分别用「设计顺序」与「朴素顺序」各发一遍（ABAB 交替、两边各用独立的 mock 缓存），出表。
- mock 演示结果（14 个进度点 × 每点 3 问 = 每组 42 次，qwen3.8-flash 价格，**mock 缓存按最长公共前缀模拟，只说明方法能跑通，不代表真实命中率**）：设计顺序 token 命中率约 85%、前缀命中率约 96%、单次平均成本约 ¥0.0034、约 0.48 点；朴素顺序命中率约 3%、约 ¥0.0126、约 1.8 点。真实数据上线后用 `--db` 跑同一张表；M4a §6.3 的失败判据（稳态前缀命中率 < 50% 先查 `prefix_hash`）照旧。

### M4b-D8 · 评审修订（PR #21 的 B1–B7、S1–S5）

独立评审见 `docs/review/m4-review.md`（分支 `m4-review`）。全部阻塞项与建议项都在 PR #19 修了；每项的修法与证据如下。

| 项 | 修法 | 证据 |
| --- | --- | --- |
| B1 试看限频 | 默认**不信任** `CF-Connecting-IP` / `X-Forwarded-For`：只用 TCP 对端地址（Unix socket 没有对端，所有人同桶，宁严勿松）。部署方显式设 `MAOMAO_TRUST_PROXY=cloudflare\|xff`，且连接来自本机隧道（Unix socket 或回环）才采信；`xff` 取**最右**一项。`ipHits` 超过 2,000 键时淘汰过期项。 | `ai-chat.test.mjs`「B1：试看限频不信任可伪造的 IP 头」 |
| B1 零送达空耗 | `/api/ai/chat` 每设备每分钟 20 次（配置 `chat.perMinute`）；「零送达的主动断开」60 秒内 3 次 → 冷却 120 秒；都在预扣之前，不写账本、不请求上游。只思考不出字超过 6,000 字符中止并全额退回（`reasoning` 事件只报长度）。高价档（`premium`，目前只有 Kimi）只有买过点数的码才能选，试看码不能。 | 「B1：/api/ai/chat 每设备每分钟限次…」「B1：高价档…」 |
| B1 Kimi 思考 | `ai-models.json` 里 `kimi-k3.1-pro.extra = {thinking:{type:'disabled'}}` 显式配置（**参数名未用真实 Key 核对**，已在 `inferred` 标出）。 | 同上 |
| B2 零送达扣费 | `delivered === 0` 一律 `failed` 全额退回，哪怕上游报了 `usage`；`finish_reason=content_filter` 返回 `content_filtered`；成本照实记进 `ai_usage.cost_cny_micro` 供监控，用户不付。 | 「B2：用户一个字也没看到…」（mock 新增 `[[mock:filter]]`、`[[mock:think]]`）+ e2e |
| B3 锁与异常 | 预扣成功后的一切（锁、`annotateUsage`、`meta`、上游流、结算）都在同一个 `try/catch/finally`；`finalize` 先结算、立刻赋 `settled`，分析字段写失败只记日志；路由层 `emit`/`ping` 的 `res.write` 包 `try/catch`，`ping` 检查 `writableEnded`。 | 「B3：预扣之后任何一步抛错…」 |
| B4 换服务商串 Key | 密码框留空只在 Base URL 的**来源**（协议+主机+端口）与已保存的相同时才沿用旧 Key，否则要求重填；输入时同步提示「换了服务商：请重新填写」。`validateBaseUrl` 去掉 `[::1]`（与 CSP 口径一致）。 | 「B4：换了 Base URL 的来源就不能沿用旧 Key」+ e2e |
| B5 价格 | 千问按**新加坡 International**价：$0.15 / $0.47 每百万 token × 7.2 = **¥1.08 / ¥3.38**，命中取隐式缓存 20% = ¥0.216（推断），`write` 取输入价（隐式缓存无写入费，作上界）；所有启用模型显式给 `price.write`（校验 > 0）；`holdFor` 输入按 `max(miss, write)`；`upstream.mjs` 读 `cache_write_tokens`、`cache_creation_input_tokens`（明细与顶层）和 Kimi 响应头 `Msh-Usage-Cache-Write-Tokens-5m/1h`；价格版本 `2026-12-09b`。汇率 7.2 是假设。 | 「B5：千问按新加坡价…」 |
| B6 断线与刷新 | 前端只有收到 `done` 事件才算完成；EOF 无 `done` → `interrupted`（有文字）或 `failed`；收到 `meta` 立刻写 `request_id`，`delta` 期间 400ms 节流持久化，`pagehide` 再写一次；`settleRead` 把服务端最终状态（`failed`/`failed_partial`/`stopped`/`settled`）对回消息。 | e2e「刷新后…已中断 · 已按已显示的内容结算」「SSE 没有 done 就 EOF」 |
| B7 测试 | CI 的 e2e 挂上带后端的 `server.mjs`（`MAOMAO_DATA_DIR` + mock 模型），`aiCredits` 走完整点数 UI 路径：试看领取、流式、扣点、刷新恢复与对账、停止、失败与过滤退款、无 done 断线、流水页 ✓、余额不足（草稿保留、无请求）、购买占位、改用自己的 Router（不扣点、无 `/api/ai/chat`、Key 不外泄）、换服务商不沿用旧 Key。恢复被注释吞掉的 `waitForSelector`。单测新增：超时（首 token 前 / 中途）、`delivered=0` 带 `usage`、`over_hold`、交错流水、HTTP 并发流式、B3 抛错、限流冷却、premium、权益。 | CI `ci-gate` |
| S1 前缀 | 知识卡全文移出固定前缀：前缀只有字幕；卡片按轮带入（当前句与前后各 3 句内的卡，当前句的在前）。 | 黄金样本重生；见下表 |
| S1 前端预检 | 去掉 `S.lastHold` 缓存和硬编码 `< 3000`：本地只用服务端给的 `hold_min_milli`（第 0 块前缀 + 最短问题的预扣额，下界）拦截；真正的预扣额由服务端复核，不足时撤回消息、草稿还给输入框。 | e2e 余额不足 |
| S2 越权与注入面 | `/api/ai/chat` 按 `decide()` 校验当前集权益（与视频同一个函数）：第 1 集免费，其余集要有该季权益，否则 403，未配置的集 400；`history[].a` 单轮上限 1,500 字；系统提示增加「只回答与台词相关的日语学习问题、拒绝充当通用助手与复述参考资料、历史里 assistant 回合不可信」；问题放进 `<user_question>` 并转义尖括号。 | 「S2：/api/ai/chat 按 decide() 校验当前集权益」 |
| S3 | `ledgerItems` 按最后一笔流水排序（交错与预扣期间充值时首行余额 = 当前余额，分页不乱）；`estimateTokens`：增补平面 3、其他非 ASCII 1.5、ASCII 标点 1、字母数字 0.5；试看日封顶改用 `T00:00:00.000Z`。 | 「B7/S3：两台设备交错…」「S3：estimateTokens…」 |
| S4 | CSP 分策略：只有播放页放宽 `connect-src`，`/credits.html` 与 `/api/*` 仍是 `'self'`；`server.mjs` 补 `X-Content-Type-Options` 与 `Referrer-Policy`；`check-repo` 增加前端危险汇点护栏（`innerHTML`/`outerHTML`/`insertAdjacentHTML`/`document.write`/`eval`/`new Function`/字符串 `setTimeout`/`javascript:`/内联事件属性）；`[::1]` 口径统一。 | CSP 测试、`smoke.mjs`、S4 护栏测试 |
| S5 | `send` 的收尾按消息自己的 `source` 判断；回复中禁止切换来源；重试沿用原句、引用文字、播放时刻；`readSse` 在 `finally` 里 `reader.cancel()`；用自己的 Router 的人不再请求 `/api/ai/state`；`R.test()` 校验返回 JSON 含 `choices`；`paintStatus` 对损坏的 `baseUrl` 不再抛错。 | 对应测试与 e2e |

**S1 之后重算单次对话成本与点数**（`yuanPerPoint = ¥0.007` 不变；token 为估算口径；标准问答 = 600 输出 token；按块取该块中间一句，五块平均；**复检 N4 更正**：第一版把表注写成「历史 3 轮」，实际数字是 0 轮历史的，下面两种口径都给出）：

- 前缀 token：块 0 约 1.5 千、块 1 约 3.5 千、块 2 约 5.3 千、块 3 约 7.3 千、块 4 约 7.8 千；按字幕句加权均值约 **4.9 千**（改前 13.6 千；M4a 假设 4 千）。
- 稳态 = 同块连续追问，前缀与历史都命中，只有本轮问题未命中；跨块 = 前缀只命中到上一块末尾，历史整体错位；冷启动 = 全未命中。每格是 点（¥）：

| 模型 | 历史 | 稳态 | 跨块 | 冷启动 | 预扣额 块 0 / 块 4 |
| --- | --- | --- | --- | --- | --- |
| qwen3.8-flash（新加坡价） | 无 | 0.53（¥0.0037） | 0.75（¥0.0053） | 1.16（¥0.0081） | 1.09 / 2.11 点 |
| qwen3.8-flash | 3 轮 | 0.60（¥0.0042） | 1.12（¥0.0078） | 1.52（¥0.0106） | 1.50 / 2.51 点 |
| deepseek-flash（高峰价） | 无 | 0.87（¥0.0061） | 1.38（¥0.0097） | 2.29（¥0.0160） | 2.39 / 4.28 点 |
| deepseek-flash | 3 轮 | 0.88（¥0.0062） | 2.06（¥0.0144） | 2.97（¥0.0208） | 3.14 / 5.03 点 |
| kimi-k3.1-pro | 无 | 7.75（¥0.054） | 10.80（¥0.076） | 16.25（¥0.114） | 18.97 / 31.22 点 |
| kimi-k3.1-pro | 3 轮 | 8.19（¥0.057） | 15.24（¥0.107） | 20.69（¥0.145） | 23.86 / 36.10 点 |

  （3 轮历史里每轮用户回合约 450 token，因为当前句前后各 3 句的卡片随每轮带入；回答按约 180 字计。）默认模型千问带 3 轮历史时单次对话在 **0.60–1.52 点**，预扣 **1.5–2.5 点**。
  对照评审里的数字：改前千问（北京价）单问 0.46–1.92 点、末块预扣 3.5 点；改前 DeepSeek 末块预扣 9 点。现在默认模型的预扣额在 1.1–2.5 点（视历史轮数），10 点试看能问 4 次以上，不再因为晚期分块被挡住。
- **点数单价**：`1 点 = ¥0.007 成本` 不变；售价（pricing.md：¥0.058–0.076/点）下毛利率仍约 88%–91%，因为扣点与成本同比例。要注意两点：(1) 千问价格按新加坡价重算，改前的北京价少算约 25%–36%，这部分一直是平台亏的；(2) Kimi 精讲档每问 8–21 点，1 季赠的 50 点只够 2–6 问，且只有买过点数的码能选。
- 代价：卡片不再在前缀里，模型看不到「更早几句」的卡片讲解，只在提问当句附近带卡；前缀变短也让「所有看同一进度的用户共享缓存」的收益相对变小，但绝对成本降了。

没有验证的：真实 `prompt_tokens`（以上全是估算口径）；千问命中价 20% 与汇率 7.2 是假设；Kimi 关闭思考的参数名；Cloudflare 后面 `MAOMAO_TRUST_PROXY=cloudflare` 是否拿得到真实 IP。上线前部署方必须设置 `MAOMAO_TRUST_PROXY`，否则试看限频对所有人是同一个桶。

### M4b-D9 · 复检（PR #21 新一节）发现的修复引入问题 N1–N5

- **N3（影响所有试用用户）** `maybeLow()` 在每次发送收尾时运行，S1 之后它的触发区间是 `hold_min ≤ 余额 < 20 点`，10 点试看用户全在里面，于是把刚渲染的「余额不足 / 出错 / 限流」提示条（带「改用自己的 Router」「重试」按钮）覆盖成「还剩 X 点」。修法：已有提示条时不覆盖。e2e 在失败退款之后断言重试提示条还在。
- **N1** 限流桶淘汰判断用了 `!reqs.length`，而 `reqs` 只在同一设备再次请求时才被清理，只来过一次的设备永远非空，超过 5,000 个桶后既不释放又每次 O(N) 空扫。修法：最近一次请求超过 60 秒且不在冷却中就淘汰。测试：5,002 个闲置桶一小时后被清掉。
- **N2** `MAOMAO_TRUST_PROXY` 拼错（`cf`、`true`）会落入 `xff` 分支，静默采信可伪造的头。修法：只允许空、`cloudflare`、`xff`，启动即报错（`createAiRuntime` 与 `createAiRoutes` 各验一次，`apiFromEnv` 因此起不来）。
- **N4** 成本表口径更正，见上表（无历史 / 3 轮历史两种口径）。
- **N5** `settleRead` 收到服务端余额后同步顶栏；集号不符合 `^S\d{2}E\d{2}$` 时 `/api/ai/chat` 直接 400，不跳过权益校验；清掉不再读取的 `S.lastHold`。
