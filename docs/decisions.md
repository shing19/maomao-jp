# 决策记录

每条：日期、决定、理由、证据或出处。状态为「提议」的条目是 worker 的推荐，**待 Shing 确认**后改成「已定」并写明确认日期。

## 2026-12-09 · M2 视觉：先出两个方向原型，等 Shing 选定后再写 `docs/visual-spec.md`

- **决定**：先交 A 朱墙（深色宫廷）和 B 药草手帖（浅色药铺）两个可点开的原型（`design/prototypes/`），不先写规范；Antigravity 另出第 3 个。选定后再定稿。
- **理由**：两个方向在骨架、色调、字体气质、控件语法上互不相同，便于比较；主观审美由 Shing 拍板（总计划第二批问题）。
- **证据**：`design/README.md`（风格提炼与编排方法）、`design/directions/*.md`（方向说明）、`design/prototypes/shots/`（桌面/手机截图，两个视口均无横向滚动）。

## 2026-12-09 · 动画截图只在本机，不进仓库、不上站

- **决定**：为提炼风格从第 1–3 集抽的 30 帧存在仓库外的本机私有目录；仓库只记色板、纹样、质感、字体气质、构图的文字结论；原型画面一律用 CSS 占位。
- **理由**：画面有版权，公开仓库与正式网站都不能使用；CI 的 `check-repo` 也禁止视频与超大文件。
- **证据**：`design/README.md`「版权与素材边界」。

## 2026-12-09 · 下拉等带图标控件：图标与文字上下居中

- **决定**：所有下拉/带箭头控件用 `inline-flex; align-items:center`，图标固定宽高、`display:block`、`flex-shrink:0`，验收时放大截图查。
- **理由**：Shing 的长期要求，不想每次返工。
- **证据**：本机 Orca 记忆 `dropdown-icon-alignment`（2026-12-03）。

## 2026-12-09 · M2 视觉定稿：选 B 药草手帖（扁平按钮版），A / C / D 删除

- **决定**：Shing 看完 A 朱墙、B 药草手帖、C 本草誌、D 推荐方案四个公网预览，选了 B（原话：「非常可爱，真的蛮 OK 的」），并要求按钮「朴素一点，不要很重的 Border，还要加阴影」。定稿为 B 的**扁平按钮版**，写成 `docs/visual-spec.md`；A、C、D 的原型、说明、截图从仓库删除（`design/prototypes/`、`design/previews/`、`design/directions/` 里的 a/c/d）。预览子域名 `maomao-preview.shing19.cc` 保留，用来放 B 的视觉展示页与完整功能原型。
- **理由**：B 的辨识度最高（药铺是第 1 集的场景）；原方向的两处对比度不达标、弹窗朱印重叠、手机导航丢失都已在预览里修掉；Shing 对按钮的反馈是明确的审美要求，直接写进规范（无阴影、无粗边框、只用底色深浅区分主次、聚焦只用 outline）。
- **证据**：`docs/visual-spec.md`；`design/critique.md`（三方评审，保留作为选择依据）；`design/previews/b/`（扁平按钮展示页）；`design/previews/audit.mjs`（按钮 computed `box-shadow` 全为 none、Tab 聚焦环、下拉居中的公网验收）。

## 2026-12-09 · 产品功能设计先于开发：整站设计稿与可点原型

- **决定**：视觉预览只是视觉，缺了原站的核心功能（带时间的字幕列表、点字幕跳转、字幕下挂知识卡）。先做整站产品设计（`docs/product-design/` 的功能清单、线框、状态图、对照表）和一个可点的高保真原型（`/design/`），Shing 确认后再开发；这一步不改 #17、#18、#19 的代码。
- **理由**：付费墙（#18）、AI 面板（#19）、级别筛选（#12/#14）各自都加了界面，没有整体设计就会互相抢位置；现有功能（Feature Map 的六个功能区）必须一项不漏地落到新界面里。
- **证据**：`docs/product-design/features.md`（现有 E01–E27、新增 N01–N18）、`mapping.md`（逐项对照，除 Shing 后来决定去掉的 H.264 回退外，没有去掉任何现有功能）。

## 2026-12-09 · 播放页布局：视频 ＞ 字幕列表 ＞ AI；右栏用标签面板

- **决定**：桌面两列——左主列放视频、控制条、当前句；右栏是**一个面板两个页签**（字幕 · 知识卡｜AI 对话），默认字幕列表。手机不整页滚动：视频固定在上，标签面板占满剩余高度、内部滚动，AI 输入框贴底。备选 A（≥1600 宽屏三栏）只作为以后的宽屏增强；备选 B（AI 抽屉 / 底部面板）不推荐。
- **理由**：核心动作是「看一句、点一句、读卡」，所以字幕列表是主界面；AI 按需出现（被点「问」才占位），同一位置只显示一个面板，不会三块互相挤；桌面和手机同构，只维护一套组件。
- **证据**：`docs/product-design/wireframes.md` §3（三种布局的对比表与线框）；原型在 1440 与 390 下无横向滚动，手机字幕列表高度 ≥ 220px。

## 2026-12-09 · 知识卡挂在所属字幕下面；「知识卡」筛选 = 只看有卡的句子

- **决定**：知识卡不再与字幕同级排列，而是缩进挂在它所属那句字幕的正下方（用数据里的 `cue`）。筛选「知识卡」改为只保留有卡的字幕行（卡跟着行）；「字幕」隐藏卡；级别筛选只隐藏卡，字幕行保留；默认折叠 N5。
- **理由**：卡的数据本来就属于某一句；挂在句下读起来是「这句 → 这句的卡」，也让 AI 引用、折叠、筛选都以「句」为单位。
- **证据**：`docs/product-design/mapping.md` E07–E15e；原型验收：369 行字幕、164 张卡、164 个进度轨标记，「知识卡」筛选后剩 164 行，级别 N2 后剩 21 张卡。

## 2026-12-09 · 跟随与暂停跟随的规则：只看用户输入，5 秒，点击立即恢复

- **决定**：手动滚动（滚轮、触摸、↑↓、拖滚动条）暂停跟随 5 秒，期间显示「已暂停跟随 · 回到当前句」；5 秒无操作自动解除，下一次换句才滚动；点任一字幕行 / 卡或点「回到当前句」立即恢复；程序自己的滚动不触发暂停；拖进度条不解除暂停（待 Shing 确认）。
- **理由**：沿用现网「5 秒」规则，把原来看不见的黑盒状态变成可见、可立即回的按钮。
- **证据**：`docs/product-design/state-charts.md` 图 2；`design/previews/audit-design.mjs` 对手动滚动、暂停期内换句、回到当前句、5 秒自动解除逐条验收。

## 2026-12-09 · AI 面板的引用：跟随 / 已固定 / 输入中冻结 / 不引用

- **决定**：引用条有四种状态，并用文字标出。默认跟随播放；点任一处「问」固定为被点那句（不暂停、不跳转视频）；输入框一有字就冻结在此刻那句（防止边打字边换句）；发送瞬间做快照，已发送消息的引用不再变化。
- **理由**：引用是界面上的标签 + 发送时附带的一句话，不是视频的控制；把「问的是哪一句」固定下来，才不会问偏。
- **证据**：`docs/product-design/state-charts.md` 图 3；「输入即冻结」是新增规则，待 Shing 确认是否保留。

## 2026-12-09 · 手机播放页不整页滚动，右栏变成视频下方的标签面板

- **决定**：< 980px 时播放页高度固定为视口，视频与控制在上，字幕 / AI 面板占满剩余高度并在内部滚动；顶栏下常驻「选集｜播放」切页条；手机精简掉静音 / 音量、进度轨 pin、当前句卡片和重复的全屏按钮。
- **理由**：评审里 A、B 手机端导航丢失，C 顶部三层条占高；整页滚动会让视频滚出屏幕、AI 输入框跑到页面最底。
- **证据**：原型 390×844 验收：视频完整可见、字幕列表高度 ≥ 220px、页面总高 ≤ 视口、AI 页签输入框在屏幕内。

## 2026-12-09 · 设计原型的素材与边界

- **决定**：可点原型放在 `https://maomao-preview.shing19.cc/design/`，用真实第 1 集字幕与知识卡（`data/subs.json`、main 上带 `level` 的 `data/cards.json`）；视频是 ffmpeg 生成的彩条占位（22:52，约 0.5MB，由 `design/previews/design/gen-testbars.sh` 在部署前生成，**不进仓库**）；支付、激活码、AI、Router 全是 mock，不联网、不扣款；每页 `noindex`，服务端带 `X-Robots-Tag`。预览站只更新这一个子域名，不碰其他站点。
- **理由**：Shing 要求「用真实第 1 集字幕和知识卡」「不用动画画面」；彩条能验证播放、跳转、倍速而没有版权风险。
- **证据**：`docs/deploy-preview.md`；`design/previews/audit-design.mjs`。

每条：日期、决定、理由、证据/出处。新决策加在最上面。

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

### D17 · 发现：状态图里「找回显示明文激活码」与「库里只存哈希」矛盾（已定案，见 D19）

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

- 决定：同时绑定设备上限 3；移除已绑设备每码滚动 30 天最多 3 次；60 天未使用的绑定自动释放；输入码同设备连续错 5 次冷却 15 分钟、同 IP 20 次/小时；订单号找回同 IP 10 次/小时，同订单号每天错 5 次锁 24 小时（M3 实现时改为每个激活码成功找回冷却 24 小时，见 D12、D14）。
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

### D6 · 支付手续费按 1.8% 估算（XorPay 部分已被 D23 取代）

- 决定：走 XorPay 支付宝，通道费 0.6%（线上，保守）加平台费 1.2%（体验版），无固定费。
- 理由：¥18 的小额单没有固定费，成本可控；通道费 0.38% 与 0.6% 两处说法冲突，待看账单。
- 证据：<https://xorpay.com/doc/faq.html>（2026-12-09）；stopmo-stickers 国内收款调研（2026-12-08）。

## 2026-12-09 · M3 付费墙、激活码、支付（状态：已实施；带「待确认」的数字在 server/config.json）

### D19 · D11 定案：服务端只存哈希，丢码找回 = 作废旧码并签发新码（10x PM，2026-12-09）

- 决定：激活码库里只存 SHA-256 哈希，**任何时候都不显示旧明文码**。丢码找回：用户输入支付订单号（支付宝账单里能查到）→ 校验订单已付款、未退款、不在冷却期 → 作废旧码、签发新码并绑定当前设备，旧码绑定的设备需要用新码重新激活。限频：每订单 24 小时成功 1 次，每 IP 每小时 10 次尝试；全程记审计日志（`audit_log`，只追加，不含码与令牌）。
- 实现上的取舍：
  - 「作废旧码、签发新码」是**就地换哈希**（`codes.code_hash` 改成新码的哈希），权益、点数、订单都挂在 `code_id` 上不用迁移；旧哈希不保留，旧码自然无法激活，回答与「码不存在」相同。旧码绑定的设备在同一事务里标记移除（原因 `recovery`，不计换绑次数）。
  - 付款到账时同样不生成明文：只放占位哈希（`codes.claimed_at` 为空），**领取**（持订单令牌的浏览器轮询到已付款）那一刻才生成真码、绑定设备、一次性返回明文。回调丢失靠 `query_order` 补单时也走同一条路。
  - 「解绑前保存码」「显示激活码」读本浏览器 localStorage 里发码时存的副本；没有副本时解绑要求粘贴保存的码，服务端用哈希比对。也就是**没出示过正确的码就解绑不了**——这比前端灰按钮更强，不依赖用户自觉。
  - 原提案「同订单号每天错 5 次锁 24 小时」改成「每订单成功冷却 24 小时」：不存在的订单号没有计数对象，错误次数只能算在 IP 上。
- 理由：不增加需要长期保管的加密密钥（备选 B：AES-GCM 密文可解出原码，库加密钥一起泄露才等于泄露码）；找回本来是低频应急，换码的代价（其他设备重新输入）可以接受。
- 风险（已知）：持有订单号的人可以作废别人的码并抢走权益，防线只有订单号的 60 位熵、IP 限速与 24 小时冷却，以及审计日志可事后追查。订单号会出现在付款页与支付宝账单里，用户应当像对待账单一样保管它。
- 证据：`scripts/ci/paywall.test.mjs`「找回 D19」四条（含旧码作废、旧设备失效、权益点数保留、库里无明文、冷却、IP 限速、未付款 / 不存在 / 已退款回答相同）。

### D20 · M3 实现的其余决定（其中关于 XorPay 的部分已被 D23 取代）

- **设备上限 3、换绑每码滚动 30 天 3 次、60 天未用自动释放：做成配置，待 Shing 确认**（`config.json` 的 `deviceLimit` / `rebind` / `staleDays`）。换绑计次包含「设备已满时移除别的设备」和「本机解绑」两种（只限制前者，解绑一下再让别人进就能绕过）；60 天自动释放与找回造成的移除不计次；同一浏览器从一个码换到另一个码，等于解绑原来的码，计入原码的换绑。限制只拦「移除」，已绑设备照常使用。
- **价格从配置读，用 docs/pricing.md 的推荐值，待 Shing 确认**：单季 ¥18（赠 50 点）、点数 ¥38/68/128 → 500/1000/2200 点。订单创建时把发放内容存成快照（`orders.grants_json`），之后改价改配置不影响已建订单。三季通票 ¥128（1200 点）/ ¥168（2500 点）做成 `passEnabled` 开关，**默认关**：第二季有明确上线日期之前不上架；打开后已上线的季直接解锁、未上线的季记为预付，已买单季再买通票补差价。预收未上线内容的合规问题 Shing 或法务确认前不要打开。
- **支付通道默认关**：`MAOMAO_PAYMENT` 未设置 = 没有通道（建单与回调都是 503，也不存在「模拟付款」入口）；`mock` 用进程内的假 XorPay（同一套签名、验签、解析代码）加开发用的「模拟付款成功」接口，只给开发预览与测试；`xorpay` 需要 `XORPAY_AID`、`XORPAY_APP_SECRET`，缺了直接报错退出，不静默降级。真实密钥只放远端 `~/dev/maomao/.env.*`。
- **回调**：验签失败 400；验签通过但金额不符 / 未知订单 / 放弃超过 7 天：不发放，记审计并告警，仍回 200（否则通道会无限重试，异常交给人处理）；入账出错 500（事务已回滚，等通道重试）。幂等靠订单状态：只有 `created → paid` 这一次迁移会写权益与点数。
- **补单**：页面轮询（间隔至少 5 秒）与服务端定时扫描（创建后 30 分钟内每分钟、之后 24 小时内每小时）都会对未决订单调用 `query_order`；查单不带金额，以订单创建时记录的金额入账（XorPay 的下单参数不可改）。
- **点数**：套餐走同一条支付流程，入账写 `points_ledger`（`purchase`，幂等键 `order:<id>:purchase`），只追加。退款按「买入额与当前余额取小」扣回，已消耗的不追回。
- **前端**：先用现有样式，不做视觉改动。第 1 季第 1 集是页面原来的视频（`/video/01.mp4`），其余集走 `/video/s<季>/e<集>/h264.mp4`；只有第 1 集有字幕与知识卡，其余集时间轴提示「还在制作中」。HEVC 优先尚未接入分集（M1 批产数据到位后再做）。二维码：真实通道用 XorPay 的 `/qr?data=` 图（由访客浏览器加载，文档规定）；mock 通道画一个明确标「模拟」的示意图，不是可扫的二维码。
- **没做**：退款的前端入口与「同一季重复付款第二笔自动退款」（只有运维命令 `admin.mjs refund`）；微信通道；Cloudflare Access 对 `/pay/xorpay/notify` 的 Bypass 与出站放行（上线动作，见 docs/payments.md）。
- 证据：`npm test` 146 条（M0 的 104 条 + 通道 12 条 + 付费墙 30 条）远端通过；远端预览加无头 Chrome 走完整流程的结果见 PR 描述。

### D21 · M3 评审修复（docs/review/m3-review.md，PR #20 的 B1–B8 与 R1–R5）

- **B1 权益按订单记录**：新表 `entitlement_grants(order_id, code_id, season, status)`，一个订单带来的每个季一行；`entitlements` 退成汇总（有未退款的 active grant 即 active，否则 prepaid，否则 refunded）。退一单只撤销这一单的 grant。同一季重复付款：两笔都入账，写 `duplicate_season_payment` 审计并告警，人工退其中一笔，退哪笔都不误撤另一笔。迁移 003 从旧的 `entitlements.order_id` 回填。
- **B2 切换激活码**：`activate` / `claimOrder` / `recoverByOrder` 三条路径统一走 `retireOnSwitch`：原码还有换绑额度才释放原绑定（计一次），额度用完保留。取舍：不选「永远不释放」，因为额度够时用户换码自助腾位是合理的、且受额度约束。
- **B3 退款防重**：`payment_events(order_no, kind='refund')` 持久化占位：requested / unknown / succeeded / manual。网络错误、网关非 2xx（`xorpay.mjs` 检查 `res.ok`，按 NETWORK 处理）→ unknown，锁住，再跑只会被拒，核对 XorPay 后台后用 `--manual` 收尾；HTTP 200 且 status 不是 ok 才算「明确失败」，删占位可重试；succeeded 但本站没写成：再跑只补本站状态；占位与检查在同一个 `BEGIN IMMEDIATE` 里，两个人同时跑只发一次请求。移植了 Python 版的 `REFUND_HINTS`（尤其 `order_error`）。
- **B4 回调验签**：先转 UTF-8 Buffer 比字节长度、校验 32 位十六进制，再 `timingSafeEqual`；畸形签名回 400 不是 500。
- **B5 领取**：(1) 只有 `GET` 会领取，HEAD 回 405；(2) **一次性明文码的可重取设计**：库里仍然没有明文也没有服务端密钥——码和首个设备令牌由订单令牌（浏览器独有，库里只有哈希）经 HMAC-SHA256 推出：`码 = HMAC(订单令牌, 订单号)`。首次领取后 `claimReplayMinutes`（默认 30，配置）内同一个订单令牌重试得到同一个码、同一个设备令牌，所以响应丢了、两个标签页并发都安全。**这 30 分钟只是服务端的拒绝策略，不是密码学边界**：窗口过后服务端不再给出，但任何持有订单令牌的人仍然可以离线算出同一个码，并用 `/api/activate` 激活（占一个新设备位）；码被找回换掉（`rotated_at`）之后推出的码才失效。所以前提与风险是：**订单令牌在找回换码之前等价于激活码**，泄露后果是静默的、不受限频（对比：持有订单号的人走 `/api/recover` 有 IP 限频与 24 小时冷却，且会让受害者的旧码失效、能被发现）；令牌是 128 位随机数，没法在线猜。缓解：前端领取成功后立即删 `jpl.order`（`alreadyClaimed` 且没有码副本时保留订单号到下次启动）、令牌只走 `X-Order-Token` 请求头（不进 URL 与日志）、CSP 挡注入脚本读 localStorage；设备令牌同样由订单令牌推出，所以 HttpOnly cookie 对「能读到 `jpl.order` 的 XSS」不再是屏障。**可选加固（留给 Shing 决定）**：在 HMAC 里掺服务端 pepper，窗口就成了真边界、令牌泄露在窗口外不再等于码泄露；代价是服务端要保管一个密钥，轮换会让窗口内的重取失效，与「服务端不保存任何密钥」的取舍相反。对 D19「任何时候都不显示旧明文码」而言，这是一处有边界（持有令牌、策略上 30 分钟）的例外；替代方案「服务端暂存明文或密文」会违背 D19 的出发点。(3) 领取结果区分 `attached`（权益加在已有码上）与 `alreadyClaimed`（码已被领走）；前端只在服务端明确 404 时才删 `jpl.order`，`alreadyClaimed` 时保留订单号并引导用订单号找回，断网 / 网关错误什么都不删。
- **B6 告警**：同一未解除告警 24 小时才通知一次（`ops_alerts.notified_at`），休眠检查每小时一次（`sweepTick`），坏日期忽略（并校验是合法日历日），回调与补单入账成功立即解除休眠告警。告警出口：默认写一行 stdout 日志 `ops_alert`（含正文），`node server/admin.mjs alerts` 查看未解除的告警；**占位**：设 `MAOMAO_ALERT_WEBHOOK`（https URL，收 JSON `{kind, message}`）会再 POST 过去——上线前要决定接 Orca / Telegram / 邮件网关，并让宿主维护人放行该域名 tcp 443 出站（服务账户默认不能出站），没放行时 POST 失败只记日志。
- **B7 写接口加固**：所有 `POST /api/*` 要求 `Content-Type: application/json`（否则 415）与同源 `Origin`（带 Origin 时必须与 `Host` 或 `MAOMAO_PUBLIC_URL` 同源，`Sec-Fetch-Site` 只能 same-origin / none，否则 403）；不带 Origin 的是非浏览器客户端，放行。`/pay/xorpay/notify` 豁免。`/api/orders` 每 IP 每小时 20 个新订单（复用与被拒不计），`/api/unbind` 每 IP 每小时 20 次失败。`server.mjs` 加 `X-Content-Type-Options`、`Referrer-Policy`、CSP（`img-src` 放行 `https://xorpay.com` 以加载二维码图）。**同步到 `deploy/server.mjs` 的 CSP 时要加同一条 `img-src`**。
- **B8 找回**：24 小时冷却按 `code_id` 计（`rate_events.key` 是哈希）；审计里存规范化订单号；IP 超限也记审计（`ip_limited`）。
- **R1 测试**：真并发测试改成 8 个独立进程同一时刻抢位（`scripts/ci/race.mjs`，去掉事务会红）；前端 `public/paywall.js` 有浏览器回归 `scripts/ci/e2e-paywall.mjs`（CI 已加步骤）；补了 `admin refund` 全部分支、回调与补单交错、未授权 `hevc`、B1–B8 各一条先红后绿的用例。
- **R2** `orders.currency` 与币种核对；回调 `provider_ref` 不一致 / 已被占用不再覆盖或 500（审计并告警，回 200）；查单 `expired` 落库（`orders.expired_at`）不再重复查；`sweepPending` 逐笔重读订单，定时器加 `running` 重入锁。**R3** `MAOMAO_PUBLIC_URL` 是 https 时 cookie 默认 `Secure`（显式 `MAOMAO_COOKIE_SECURE=0` 才关）；只信 `CF-Connecting-IP`，不信 `X-Forwarded-For`；`MAOMAO_PAYMENT=xorpay` 且监听 Unix socket 没设 `MAOMAO_TRUST_PROXY=1` 启动即报错。**R4** 前端 `api()` 的 `json` 永远是对象（断网 / 网关 HTML 不再 TypeError），付款链接只接受 `https:`（服务端 `createPayment` 也拒绝非 https 的 qr），订单复用要求未放弃、未过期、目标码一致，下载 URL 延迟释放。**R5** `readBody` 按字节累计、超限回 413；`cookieNamed` 锚定结尾；`xorpay.mjs` 校验 `expires_in`、路径参数编码、`queryOrder` / `refund` 检查通道启用与币种；**第 2 集起的字幕与知识卡走 `GET /api/data/s<季>/e<集>/{subs,cards,zh-top}.json`，权益校验与视频一致**（数据放 `$MAOMAO_DATA_DIR/data/s<季>/e<集>/`，不进仓库、不进 `deploy/site-files.json`）；两处文档漂移已修。
- **证据**：`npm test` 全过（见 PR #18 评论里的数字与每项对应的测试名）；远端预览加无头 Chrome 的 `e2e-paywall.mjs` 21/21。

### D22 · M3 复检（docs/review/m3-review.md 第四节）：N1 与 P3

- **N1 建单限频原子化**：`/api/orders` 的每 IP 限频原先是 check → `await` 通道 → record，通道有延迟时并发请求全部通过（实测 40 个并发下了 40 单）。改成 `limiter.reserve`：在 `await` 之前同步地「检查 + 预占一笔」（之间没有 await），最终没碰通道的请求（复用已有订单、被拒、通道抛异常）再 `release` 退回。并发 40 个只有 20 个能下单，通道只收到 20 次（`m3-recheck.test.mjs` 的【N1】已从 todo 转正式，另有 `paywall.test.mjs` 的并发用例覆盖被拒与出错退回）。复检测试文件 `scripts/ci/m3-recheck.test.mjs` 取自 m3-review 分支，已加进 `npm test`。
- **D21 措辞收紧（P3-1）**：30 分钟窗口只是服务端策略；持有订单令牌的人可以离线推出码，令牌在找回换码前等价于激活码——前提与风险已写进 D21 B5 和 `server/store.mjs` 的注释。
- **P3-2**：`unbind` 与 `activate` 的换绑额度用完（`limited`）也计入失败额度（`unbind_fail_ip`、`act_fail_dev/ip`），超限后直接 429，不再每次写审计。
- **P3-3**：领取回放时若请求已带别的码的有效设备 cookie，只返回码，不再下发首个设备的令牌（不会把刚换了码的浏览器悄悄切回原码）。
- **P3-4**：告警正文只放订单号后 4 位（告警会进日志和 webhook，订单号是找回凭据）；完整订单号用 `node server/admin.mjs audit --suffix XXXX` 从审计日志查。
- **P3-5**：退款只有 `order_error`、`price_error`、`sign_error` 视为明确失败（删占位可重试）；其他失败码（如 `alipay_api_error`）与网络错误一样锁住（`unknown`），人工核对后 `--manual`。
- **P3-6**：`deploy/server.mjs`（公网包）的 CSP `img-src` 已加 `https://xorpay.com`（公网包本身还没有付费 API，加上是为上线时不漏）。

### D23 · 国内收款改为支付宝当面付直连 + Stripe，结账页让用户选（Shing，2026-12-09；取代 D5/D6 里的 XorPay）

- **决定**：不做 ICP 备案，不走 XorPay；用 Shing 的中国大陆公司支付宝签「当面付」，直连支付宝开放平台。结账页让用户自己选**支付宝**或 **Stripe（银行卡）**，猫猫教室价目是人民币，**默认选中支付宝**。支付通道做成适配器注册表（`alipay_f2f`、`stripe_checkout`），XorPay 代码、测试、告警（余额不足、30 天休眠）、文档全部删除；保留通用的幂等入账、退款锁、限频、告警。
- **支付宝当面付（`alipay.trade.precreate`）**：
  - 当面付不要求 ICP 备案：签约材料是经营场所照片与经营地址，没有网站和备案（stopmo-stickers `docs/research/cn-payments.md` §2.5，引用 <https://opendocs.alipay.com/open/194/105072>）；企业账号的当面付额度是「无限制 / 长期有效」（<https://opendocs.alipay.com/b/039qjw>）。ICP 备案的网站一般要部署在境内，Hostinger 加备案本来就走不通。
  - 接口依据支付宝开放平台官方文档：RSA2 签名与公共参数 <https://opendocs.alipay.com/common/02kf5q>，`alipay.trade.precreate` / `query` / `refund` / `close`，异步通知与验签 <https://opendocs.alipay.com/open/203/105286>。实现要点：应用私钥签请求、支付宝公钥验响应（对响应原文子串签名）与通知（去掉 `sign`、`sign_type`，升序拼 `k=v&…`，不做 URL 编码，空值不参与）；通知还要核对 `app_id`、`seller_id`（签名对了也要核：别的商户的真实通知被转发过来时它们不是我们的）、`total_amount` 与订单金额；成功后回纯文本 `success`；`out_request_no` 是退款幂等键；`alipay.trade.query` 在预下单后没人扫码时返回 `ACQ.TRADE_NOT_EXIST`，按未付款处理。PC 页面自己把 `qr_code` 链接画成二维码（`public/qrcode.js`，不交给第三方二维码服务）；手机浏览器给「打开支付宝」按钮（跳转 `qr_code` 链接拉起 App）与 `alipays://` 备用链接。
  - **风险**：当面付官方定位是线下场所面对面收银，用来卖线上数字商品属于场景与签约信息不符，可能被风控降额或关停（同上 §2.5「风险」，XorPay 也一样，不会因换通道而变小）。关停时用户还能走 Stripe。
  - **待 Shing 确认**：当面付是否已在商家平台签约；接口加签方式能不能选「公钥」（本实现是公钥模式；若只能选「公钥证书」模式，要加证书序列号与根证书验证，是独立的小改动）；费率（stopmo 调研按自签约 0.6% 估算，¥99 到手 ¥98.4，以签约为准）。
- **Stripe Checkout**：
  - **币种（先查清的问题）**：Stripe 的 presentment currency 含 CNY，对所有支持的账户国家可用（stopmo-stickers `docs/stripe.md` 第 27–28 行，依据 Stripe Supported currencies：<https://docs.stripe.com/currencies>；该文档针对支付宝 / 微信钱包核实过，**对「卡」按 CNY 标价没有单独核实**）。美国账户收 CNY 后结算成 USD，**CNY → USD 有约 1% 的换汇费**（stopmo `docs/research/merchant-entity.md` 第 213 行；`payment-fees.md` 第 180、204 行给出 CNY 计价需换汇时的总费率 3.9% + $0.30，美国卡 2.9% + $0.30）。所以默认**直接按人民币标价**，页面价与扣款完全一致，不做汇率折算。`adaptive_pricing` 请求参数里显式关闭，免得 Dashboard 开了 Adaptive Pricing 时 Stripe 把价格换算成访客本币并加 2–4%（参考 stopmo D22 与 `docs/stripe.md`）。
  - **回退（做成配置）**：如果 Shing 的账户不能对卡收 CNY，把 `config.payment.stripe` 改成 `{"currency": "usd", "cnyPerUsd": 7.2}`，按汇率折算成美分（至少 50），页面按同一公式显示美元价，订单里记实际扣款的币种与金额，webhook 与查单都按订单记录核对。汇率是配置里的固定值（不实时查），改了只影响新订单。
  - **Stripe 账户**：用哪个账户（stopmo D17 的美国个人账户，还是另开 / 公司主体）待 Shing 确认；2027 年 stopmo 注册 LLC 后迁移时这里同样要换密钥与 webhook secret。
  - 低价单的固定费占比高：¥18 ≈ US$2.5，2.9% + $0.30 约 15%——它是给没有支付宝的用户的第二选择，不是主力。
  - 实现：零依赖（Node `fetch` 调 REST、表单编码嵌套参数、自己验 `Stripe-Signature`：`HMAC-SHA256(secret, "<t>.<原始请求体>")`、5 分钟时间窗、支持轮换期的多个 `v1`）；建单用 `price_data` 显式币种与金额、`client_reference_id` 与 `metadata.order_id` 记我们的订单号、`payment_method_types: ['card']`（避免同一单出现第二个人民币入口；较新 API 版本可能不接受，见 docs/payments.md「已知限制」）；订单记下 `payment_intent` 供退款（`refunds` + `Idempotency-Key`）；`charge.refunded`、`charge.dispute.created` 只记审计与告警，不自动改订单。
- **没有任何真实密钥**：支付宝和 Stripe 都用进程内的 mock（假支付宝按官方接口格式用进程内现生成的 RSA 密钥对签名，假 Stripe 按官方格式签 webhook）与官方文档字段表测试；RSA2 另用 openssl 独立生成的签名样例证明待签串与签名格式和标准实现一致（支付宝文档里的样例签名用的是它自己的沙箱密钥，无法复现）。真实通道由 `MAOMAO_PAYMENT` 开关，默认关；密钥存放见 docs/payments.md。
- **对其他部分的影响**：回调路径变成 `/pay/alipay/notify` 与 `/pay/stripe/webhook`；`orders` 新增 `payment_ref`、`redirect_url`（迁移 004），`orders.provider` 记通道名；出站放行改为 `openapi.alipay.com:443` 与 `api.stripe.com:443`；公网包 CSP 不再需要放行 `xorpay.com`；`public/qrcode.js` 加进静态白名单；D20 里「回调 / 补单 / 点数」的规则不变，但改为按订单通道取适配器、查单带金额与币种核对。
- **与贴纸铺对照（待办）**：贴纸铺的 Python 版当面付适配器与支付方式选择器在本决定写成时还没落地（它的工作区分支 `feat/alipay-f2f` 目前只有调研文档提交）；本实现的接口命名对齐它现有的 `channels/base.py`，它落地后需要对照字段命名、`Notification` 的映射与退款幂等的差异。
- 证据：`scripts/ci/payments.test.mjs`、`paywall.test.mjs`、`qrcode.test.mjs`、`e2e-paywall.mjs`（两条路径的真实 Chrome 回归）。

## 2026-12-09 · M4-b 站内 AI 对话实现（状态：已实施，用 mock 验证；M4b-D5 是 L2，待 Shing 确认）

### M4b-D1 · 真实通道默认关，没有 Key 时全部走本地 mock，mock 与真实走同一条适配层代码

- 决定：`server/ai/mock-upstream.mjs` 是一个和真实上游同协议的 `fetch` 实现（OpenAI 兼容 `/chat/completions` + SSE，模拟流式、慢速、HTTP 失败、流中途断开、没有 usage、DeepSeek 与千问/Kimi 两种缓存字段、按最长公共前缀的缓存命中）。真实通道由环境变量开关：`MAOMAO_AI_REAL=all|<模型键,…>` 且对应 Key 环境变量存在才走真实上游；缺 Key 的模型报「暂时不可用」，**不悄悄退回 mock**。默认模型是配置 `server/ai-models.json` 的 `defaultModel`（按 D11 为 qwen3.8-flash，`MAOMAO_AI_MODEL` 可覆盖）。
- 理由：没有真实 Key，也不能出站；mock 若是另一套代码，测过的就不是上线的那一套。让 mock 只是 `fetch` 的替身，`streamChat` 的请求构造、SSE 解析、usage 归一化在每次测试里都是真代码。
- 证据：`scripts/ci/ai-chat.test.mjs`（适配层、两种 usage 格式、错误映射、「真实通道开关」测试用 stub `globalThis.fetch` 断言 URL、`Authorization`、`max_tokens`、`stream_options`，缺 Key 时不会请求上游）。**没有验证的**：真实上游的字段细节（`extra` 里关闭思考的参数、`deepseek-flash`/`kimi-k3.1-pro` 的上游模型名、qwen3.8-flash 的命中价 0.096 是推断）要等有 Key 时核对。

### M4b-D2 · 上下文构造浏览器与服务端共用一份；前缀按 5 分钟分块只追加；历史的用户回合由服务端重建

- 决定：`public/ai-context.js`（纯函数，浏览器与服务端同一份）。顺序：系统提示 + 本集字幕与知识卡（合成同一条 `system` 消息，分块、只到当前块末尾、只追加）→ 历史（assistant 回合原文；user 回合由「句号 + 问题」确定性重建）→ 当前句 + 前后各 3 句 + 当前句的知识卡 + 问题。前缀里没有播放状态、时间戳、请求 ID、块号（块号会让前后块的前缀不再是前缀关系）。服务端不信客户端：只认 `{episode, cue, t, question, history[{cue,q,a}], model}`，历史最多 6 轮、限长。
- 理由：站内点数与自带 Router 两条路给模型的字节必须一致，缓存实验与回归才只需测一处；用户回合由服务端从数据重建，客户端无法把脏内容塞进「固定前缀」，也不必存发送时的原文。
- 证据：测试覆盖同一块内不同当前句、问题、历史、播放时刻下前缀逐字节相同；前一块前缀是后一块前缀的开头；黄金样本（每块的 sha256、字符数、token 估算）冻结在 `scripts/ci/fixtures/ai-prefix-golden.json`。
- **（已被 M4b-D8 修订：知识卡移出前缀后，末块前缀约 7.8 千 token，均值约 4.9 千。）发现（与 D10 假设有出入）**：第 1 集前缀按「估算口径」（中日文 1 token/字）块 0 约 3.9 千、块 1 约 9.6 千、块 2 约 1.5 万、块 3 约 2 万、块 4 约 2.1 万 token。D10 假设「平均前缀约 4,000」，实际**平均约 1.3 万**（估算口径，真实分词器约 0.6–0.8 token/字时约 0.8–1 万）。原因是知识卡（15,526 字）比字幕（4,361 字）多得多，且前缀从开头累积。后果：晚期分块的预扣额约 3.6 点（qwen3.8-flash，按估算口径），余额不足阈值不是常数；缓存命中后成本仍低（命中价约未命中的 1/10–1/50）。可调旋钮：块缩短不会让前缀变短（累积），只有「只给当前句附近的知识卡」或「不给知识卡全文」才会，这会改变上下文策略，留给 Shing 决定。**需要用真实 `prompt_tokens` 校准。**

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
- 理由：自定义 Router 由浏览器直连用户填的地址（D9），不放宽就被浏览器拦。只放 https（不放 `http:` 通配、`*`、`ws:`），本机回环的 http 单独列出供 Ollama 等使用。`script-src` 仍只有 `'self'`，这是 Key 留在浏览器的前提：任何内联或第三方脚本都能读 `localStorage` 里的 Key。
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

## 2026-12-09 · 视频只留 HEVC（CRF 28）一份，不再有 H.264 回退；不支持的浏览器显示提示卡

- **决定**：第一季每集只存一份 HEVC（H.265，CRF 28）视频，网站不再提供 H.264 回退。播放页进入时先检测（`video.canPlayType` 与 `MediaSource.isTypeSupported` 对 `hvc1`、`hev1`），不支持时视频区直接显示提示卡：说明原因，建议换 Safari（Mac、iPhone、iPad）或新版 Chrome、Edge（Windows 需系统支持 HEVC），给「仍然尝试播放」按钮；播放中途 `video.error` 落到同一张卡（按钮「重新尝试」）。字幕列表、知识卡、AI 面板在不支持时照常可用，可以先看字幕学。
- **理由**：Shing 的取舍——只存一份编码，省存储和带宽（24 集 × 两种编码要翻倍），少维护一套打包与回退验证；现代 Safari、新版 Chrome 与 Edge 基本都能解 HEVC，剩下的少数浏览器用「提示卡 + 字幕照常」兜底，不让学习中断，也不让用户对着黑屏猜原因。
- **证据**：`docs/product-design/state-charts.md` 图 5；`wireframes.md` §3.7；`features.md` E26、N19；`mapping.md` E26a / E26c；原型 `/design/` 的「演示状态 → 浏览器不支持 HEVC」，验收脚本 `audit-design.mjs` 第 8 节（用桩把检测置为不支持，验证提示卡、字幕与 AI 照常、仍然尝试 → 解码出错 → 重新尝试）。注意：原型里的占位彩条视频本身是 H.264，所以演示开关是模拟；真实 HEVC 播放只能在正式站验证。**实现时**要改 `deploy/build.py`、`deploy/server.mjs` 的路由与 Feature Map public-deploy.md。

## 2026-12-09 · 产品名定为「猫猫教室」

- **决定**：产品名用「猫猫教室」，取代现网的「猫猫陪你学日语」。设计稿（原型与 `/b/` 的界面文案、页面标题、品牌位）、`docs/visual-spec.md`、`docs/product-design/` 全部统一；原型里产品名是一个常量（`design/previews/design/app.js` 的 `PRODUCT`），改名只改一处。
- **理由**：Shing 拍板；与项目名（#609「猫猫教室」）一致，也更短，适合顶栏品牌位和手机上的窄屏。
- **证据**：`docs/product-design/mapping.md` E22；实现正式站时要同步改 `public/index.html` 的标题、`<h1>` 与副标题。

## 2026-12-09 · M5-a 前端按定稿设计重做（猫猫教室 #609；状态：已实施，待合并）

产品设计（PR #22）通过后，`public/` 的前端整体按 `docs/visual-spec.md`、`docs/product-design/` 和可点原型重做，接上 main 上已有的后端接口。

- **M5a-D1 · 产品名一个配置项（Shing 定名「猫猫教室」）**：前端读 `public/config.js` 的 `window.MAOMAO.productName`（品牌位、`<title>`、对话框文案、激活码下载文件都读它）；服务端读 `server/config.json` 的 `productName`（订单商品名，`loadConfig` 缺了就启动报错）。两处各一个出处，`scripts/ci/frontend.test.mjs` 校验值相同、`index.html` 的静态 `<title>` 也相同、仓库里除历史记录与测试向量外没有旧名「猫猫陪你学日语」。README、`docs/product-plan.md`、`server.mjs` 与出题提示词里的旧名已一并改掉；`docs/decisions.md` 里的历史记录和 `scripts/ci/fixtures/` 的签名测试向量保持原样（改了会让向量失效）。
- **M5a-D2 · 拖进度条后字幕列表恢复跟随（Shing 定，2026-12-09）**：拖进度条、点进度轨（含标记）、上一句 / 下一句 / 重听，和点字幕行一样算「用户选了新位置」：立即恢复跟随并定位到当前句（离得近才平滑，远的直接定位，免得动画拖一两秒）。手动滚动（滚轮 / 触摸 / 方向键 / 翻页键 / 拖滚动条）才暂停 5 秒，程序自己的滚动不算。写进 `state-charts.md` 图 2。
- **M5a-D3 · AI 输入框打字时引用冻结（Shing 定，2026-12-09）**：输入框出现第一个字起，「跟随播放」的引用句冻结不变；发送或清空输入框后恢复跟随。已固定、不引用不受影响。写进 `state-charts.md` 图 3。
- **M5a-D4 · 价格、点数换算全读配置**：页面里不写死任何价格或点数。季价、赠送点数、点数档位来自 `/api/catalog`（即 `server/config.json`，Shing 还没定价，仍是 `status: proposed` 的试行价，购买框里标「试行价」）；余额与「送 N 点」来自 `/api/ai/state`。没有后端的公开站不显示价格、不显示购买入口。`e2e-paywall.mjs` 断言页面价格等于 `/api/catalog` 的值。
- **M5a-D5 · 视频只有 hevc.mp4，检测在脚本里**：`<video>` 初始没有 `src`、`preload=none`；进入播放页先检测 HEVC（`canPlayType` 与 `MediaSource.isTypeSupported` 任一认 `hvc1` / `hev1`），不支持就显示提示卡、对视频文件没有任何请求，支持才设置 `src`。第 1 话地址仍是 `/video/01.mp4`（本机指向 `VIDEO`，公网包是 `hevc.mp4` 的别名），第 2 话起 `/video/s1/e02/hevc.mp4`。因此 `deploy/build.py` 不再改写 `index.html`、不再追加脚本（旧的 `<source>` 改写与 `hevc-gate.js` 随之失效）。
- **M5a-D6 · 前端实现约束**：ES 模块（`type=module`），无构建步骤；一律用 DOM 构造（`ui.js` 的 `h()`）与 `textContent`，不用 `innerHTML`（`check-repo` 禁止，Router 的 Key 在 localStorage）；页面 CSP 不允许内联脚本，所以主题初始化在独立的 `theme-init.js`；存储键仍是 `jpl.*`（沿用旧键：`jpl.ruby`、`jpl.follow`、`jpl.filter`、`jpl.level`、`jpl.fold`、`jpl.rate`、`jpl.order`、`jpl.code`、`jpl.method`、`jpl.router`、`jpl.chat.*`），新增 `jpl.theme`；`jpl.fold` 旧值 `none/n4/n3` 自动迁到 `off/n5n4/n5n4n3`。
- **后端小改动及理由**：只有 `server/config.json` 加 `productName`、`loadConfig` 校验、`server/plans.mjs` 订单商品名读它（见 M5a-D1）。接口（`/api/catalog`、`/api/me`、激活、订单、支付方式、AI SSE、点数流水）全部沿用，没有另造。
- **与设计稿有出入的地方**：①画面字幕沿用现网的描边样式（不用原型的深色底板）并保留 `placeOverlay` 贴着烧录中文上方，原型的占位彩条没有烧录中文所以不复现；②全屏时控制条在画面下方 68px 黑边、3 秒自动隐藏，非全屏时控制条常显；③知识卡与字幕行同在列表里，「知识卡」筛选 = 只保留有卡的字幕行（mapping.md 第八节第 1 点，按设计稿的建议实现，待 Shing 最终确认）；④手机不显示进度轨标记（第八节第 2 点，同上）。
