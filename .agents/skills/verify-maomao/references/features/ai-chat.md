# AI 对话面板

播放页右栏的第二个页签「AI 对话」：自动带上当前集、当前句（服务端再补前后文和本集已看到的字幕与知识卡），用户拿这句话提问；流式输出、可停止；快捷追问。方案见 `docs/ai-chat-design.md`，状态图见 `docs/state-charts/ai-credits.md`。点数见 [ai-credits](ai-credits.md)，自带 Router 见 [ai-router](ai-router.md)。

## Sub-features

- 页签：`#tab-sub`「字幕 · 知识卡」/ `#tab-ai`「AI 对话」（`role=tablist`，←/→ 切换）；AI 面板 `#pane-ai`，字幕面板 `#pane-sub` 切到 AI 时 `hidden`。代码 `public/ai.js`（`createAi`），三处「问」入口（字幕行右侧 `.ask-mini`、知识卡「问问猫猫」、桌面当前句卡片 `#cur-ask`）都调 `ask(cue)`：固定那一句、切到 AI 页签、光标进输入框，**不暂停、不跳转视频**
- 顶栏 `#ai-top`：`#ai-mode`（「演示模型（mock）· 按点数计费」/「使用自己的 Router · 不扣点（host · model）」/「站内点数暂不可用」）、`#ai-bal`（「余额 X 点 · 扣费流水」`#ai-balance`、`#ai-ledger`）、⚙ `#ai-settings` 打开设置
- **引用条 `#ai-quote` 的四种状态**（`docs/product-design/state-charts.md` 图 3；状态在 `window.__jplAi.Q`，标签 `#ai-quote-mode`）：「跟随播放」（引用 = 当前句，换句跟着换；间隙 / 音符句写「当前没有字幕句」，发送不带引用）、「已固定」（点「问」或「固定这句」；换句、暂停、拖进度都不变，「改回跟随播放」才变）、「输入中已冻结」（**Shing 已定，M5a-D3**：输入框出现第一个字起，跟随中的引用冻结；清空输入框或发送后恢复跟随；已固定与不引用不受影响）、「不引用」（「恢复引用」回到跟随）。发送瞬间对引用做快照：消息上方的小字 `.mq`（`#5「…」`）之后不随播放变化，重试沿用原快照
- 快捷追问 `#chips`：6 个 `.chip`（这句的语法点、动词形态、更礼貌怎么说、读音和词义、整句翻译、再举个例子），点一下直接发送；回复中禁用
- 输入 `#ai-input` + 发送键 `#ai-send`（`data-state=idle|busy`，`aria-label` 发送 / 停止回复）：Enter 发送、Shift+Enter 换行；回复中第二次发送被忽略、草稿可写；消息 `#msgs`：用户气泡 `.msg.me`、回答 `.msg.ai.am.<status>`（`.am-a` 正文、`.am-m` 消息尾），状态 `streaming / done / stopped / failed / interrupted`
- 消息尾 `.am-m`：站内「本次 X 点」「已停止 · 本次 X 点」「出错了，已退回 X 点」「已中断 · 已按已显示的内容结算 X 点」，Router 模式「自己的 Router · 不扣点」；失败与中断有「重试」`.am-retry`
- 对话记录存浏览器 `localStorage` 键 `jpl.chat.<集号>`（如 `jpl.chat.S01E01`，最近 40 条）；刷新时仍是 `streaming` 的消息标「已中断」并补读服务端结算；`#ai-clear`「清空对话」
- 懒初始化：第一次打开 AI 页签才初始化面板；有后端时顶栏点数芯片启动时读一次 `/api/ai/state`（`points.js`），公开站（`jpl-paywall=off`）**不发任何 `/api/` 请求**，AI 页签显示「站内点数暂不可用」，CI 的 e2e 靠这点保持零 console 错误
- 后端：`POST /api/ai/chat`（SSE：`meta`→`delta`…→`usage`→`done`，或 `error`；每 15 秒 `: ping`）。薄适配层 `server/ai/upstream.mjs` 调 OpenAI 兼容 `/chat/completions`；通道 `server/ai-models.json`：千问 qwen3.8-flash（百炼新加坡）、DeepSeek、Kimi，默认模型是配置
- **真实通道默认关**：`MAOMAO_AI_REAL=all|<模型键,…>` 且对应 Key 环境变量存在才走真实上游，缺 Key 的模型报「暂时不可用」，不会悄悄退回 mock。没有 Key 时全部走 `server/ai/mock-upstream.mjs`（流式、慢速、HTTP 失败、流中途断开、没有 usage、缓存命中字段），面板顶栏会标「演示模型（mock）」
- 上下文：`public/ai-context.js`（浏览器与服务端共用）。顺序 = 系统提示 → 本集**字幕**（5 分钟分块、只到当前块末尾、只追加；知识卡全文不进前缀）→ 会话历史（原文，单轮回答 ≤ 1,500 字）→ 当前句 + 前后各 3 句 + 当前句前后各 3 句内的知识卡 + `<user_question>` 问题（尖括号被转义）。播放状态、时间戳、请求 ID 不进前缀
- 防滥用：每设备每分钟 20 次；零送达的主动断开 60 秒内 3 次进冷却；只思考不出字超 6,000 字符中止；premium 模型要买过点数；按集校验权益（`decide()`，第 2 集起没有该季权益 403）

## 入口（用户视角）

播放页右栏点「AI 对话」，或点任一处「问」。窄屏（≤980px）是视频下方占满剩余高度的面板，输入框贴在面板底部，页面不整页滚动。

## 驱动与验证

后端在远端开发（`docs/remote-dev.md`），预览用 Unix socket + `ssh -L`；无头 Chrome 新上下文、`--no-proxy-server`。M4 验收脚本思路（每步截图）：

1. 点 `#list .card-h` 第一张（跳到第 5 句）→ 点 `#tab-ai`：第一次打开自动领试看赠送（toast「试看赠送 10 点」，顶栏芯片由「送 10」变 `10.0`），引用条是 `#5「緑青館に薬を届けてくれないか」`，标「演示模型（mock）」
2. 点第一个快捷追问：`.msg.ai.streaming` 出现并逐字增长，发送键变「停止」；结束后 `.done`，回答含当前句，消息尾「本次 X 点」，顶栏余额 = 10 − X
3. 输入 `[[mock:slow]] …` 发送，出字后点「停止」：已出现文字保留，「已停止 · 本次 X 点」，余额只少 X
4. 输入 `[[mock:fail]] …`：「出错了，已退回 X 点」，`/api/ai/state` 余额与发起前逐毫点相同
5. 把余额压到 1 点再发送：提示「余额不足：本次约需 X 点，你还有 1.0 点」，草稿原样留在输入框，没有 `/api/ai/chat` 请求，点「购买点数」弹出点数购买框
6. 引用：打字后让视频换句，引用条不变（「输入中已冻结」）；清空后跟随；点三处「问」都会固定对应句
7. 切到自己的 Router（见 ai-router）

`[[mock:…]]` 标记只在 mock 通道生效（`slow` 慢速长回复、`long`、`fail` 首 token 前 500、`429`、`error-mid` 流中途断开、`no-usage`）。

自动：`npm test` 的 `scripts/ci/ai-chat.test.mjs`（前缀字节级稳定、账务不变量、SSE、日志里没有 Key；其中几条按 `public/ai.js` 的函数体做静态检查，改函数名、顺序或缩进要同步）；`node scripts/ci/e2e-ai.mjs`（页签、零 `/api/` 请求、Router 直连、站内点数全链路、引用四种状态与冻结、三处「问」、设置与手机布局）。

## Gotchas

- `maybeLow()`（余额偏低细条）只在没有别的提示条时才显示；以前它会覆盖刚出现的「余额不足 / 出错 / 限流」条，带着按钮一起消失（复检 N3）。测「余额不足」「出错」提示后别立刻假设提示条还在之外的东西会盖掉它。
- 不打开 AI 页签就不发任何 `/api/` 请求。给面板加「页面一加载就取余额」会让公开站（没有后端）多一条 404 console 错误，e2e 的「无 console 错误」直接失败。
- 引用的「当前句」来自 `watch.js` 的 `lastCue`（与 `#jpl-now` 同一来源，间隙与音符句为 0，面板据此显示「没有字幕句」），换句时 `onCue` 回调重画引用条（只在跟随且未冻结时）。测「引用的是哪句」前先让视频暂停在句中，否则读到的是下一句。
- 冻结的触发是真实的 `input` 事件：Playwright 用 `locator.pressSequentially()`（或 `fill` 非空）才会触发；直接给 `textarea.value` 赋值不会。清空输入框同理（`fill('')` 会触发）。
- 「问」按钮 `.ask-mini` 平时透明（悬停 / 当前行才显示），测试里用 `click({force:true})`；手机（无悬停）常显。
- 输入框里 Enter 是发送，空格、`F`、`[` `]` 等播放快捷键在输入框里不触发（textarea 阻止了冒泡，`watch.js` 也排除了 `TEXTAREA`）。
- 试看赠送改在**第一次打开 AI 页签**时领（设计稿图 4），不是第一次提问；服务端有每日总量与单 IP 限频，拿不到（429）时提问再试并给提示条。
- 前缀变一个字节，线上所有缓存失效一次：改 `public/ai-context.js` 的系统提示、模板、分块秒数，`ai-prefix-golden.json` 会亮红灯；有意修改就 `UPDATE_GOLDEN=1` 重新生成并在 PR 里说明。
- 停止发生在首个 token 之前等于失败，全额退回（余额不变）；已出字才按已送达估算结算（1 字约 1.5 token，输入按全额未命中，不超过预扣额）。
- 字幕前缀随进度变长：块 0 约 1.5 千、块 2 约 5.3 千、块 4 约 7.8 千 token（估算口径，见 `scripts/ci/fixtures/ai-prefix-golden.json`；M4b-D8 把知识卡移出前缀后，改前末块是 2.1 万），均值约 4.9 千。预扣额随进度和历史轮数升高（默认模型：无历史时块 0 约 1.1 点、块 4 约 2.1 点；3 轮历史约 1.5 / 2.5 点），余额不足的阈值不是常数，前端只用服务端给的 `hold_min_milli` 做下界预检。
- `retry` 沿用原问题、原句号、原引用文字和原播放时刻（不读此刻的当前句）。
- 站内路径只有收到 `done` 事件才算完成：没有 `done` 就 EOF（隧道超时、服务重启）标「已中断」并去服务端对账；`request_id` 在收到 `meta` 时立刻写进 `localStorage`，流式期间 400ms 节流存已收到的文字，`pagehide` 再存一次——刷新后才找得回。测这条路径用 Playwright 的 `page.route` 返回一个没有 `done` 的 SSE，或在流式中 `page.reload()`。
- 回复中不能切换来源（`setSource` 直接提示）；收尾按消息自己的 `source` 判断，不看全局。
- 对话记录按集分开存（`jpl.chat.<集号>`），换集时面板重新读；引用状态随换集重置为跟随。
