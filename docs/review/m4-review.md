# 独立评审：M4 站内 AI 对话、点数、自定义 Router（PR #19）

- **评审对象**：PR #19（分支 `m4-ai-chat`，基线提交 `0969c9b`，依赖 #17，含 #16 方案文档）
- **对照文档**：`docs/ai-chat-design.md`、`docs/research/ai-models.md`、`docs/state-charts/ai-credits.md`、`docs/decisions.md`、`docs/pricing.md`
- **评审性质**：只读评审，不修改 PR 分支应用代码；所有关键边界均经代码核对与独立 Node 复现验证。
- **总体结论**：**不建议直接合并（存在 7 项阻塞问题）**。SQLite 只追加账本核心（触发器防负、单写者串行、`idem_key` 幂等）、前缀同块字节稳定性、`public/` 零危险 DOM 汇点以及后端零日志漏 Key 纪律做得扎实；但在**试看防刷与零送达计费、锁泄漏、自定义 Router 换域名串 Key、新加坡千问配置错价、SSE 断线/刷新状态丢失、以及 CI E2E 零覆盖站内点数链路**上存在必须修复的问题。

---

## 摘要清单

### 必须修（阻塞合并）

| 编号 | 领域 | 问题 | 严重程度 | 关键位置 |
| --- | --- | --- | --- | --- |
| **B1** | 点数 / 防刷 | `POST /api/ai/trial` 无条件信任 `CF-Connecting-IP`/`X-Forwarded-For` 可绕过单 IP 限频；叠加「首字前断开全退」+ `/api/ai/chat` 无限流 + `kimi-k3.1-pro` 未关思考模式，可反复白耗上游真实费用 | **阻塞 (High)** | `server/ai/routes.mjs:21,49-55`、`server/ai/service.mjs:38-39,110-114`、`server/ai-models.json:27-33` |
| **B2** | 点数 / 不变量 | `delivered === 0` 但上游返回了 `usage`（如 `content_filter` 内容安全过滤或纯思考截断）时仍按 `settled` 扣费，用户看到空白回复却被扣点 | **阻塞 (High)** | `server/ai/service.mjs:123-130` |
| **B3** | 点数 / 异常与锁 | `inflight.add(lock)` 在 `try/finally` 之外，`annotateUsage` 或 `emit('meta')` 抛错会永久锁死该设备（`busy` 直至进程重启）并遗留 `holding` 记录 | **阻塞 (High)** | `server/ai/service.mjs:72-97`、`server/ai/routes.mjs:68-73` |
| **B4** | 自定义 Router | 修改 Base URL 切换到另一家服务商时，`formCfg()` 在密码框留空的情况下静默沿用旧服务商的 `apiKey` 并发送给新域名，导致跨服务商 Key 泄露 | **阻塞 (High)** | `public/ai-chat.js:271-274` |
| **B5** | 价格配置 / 计费 | 默认模型 `qwen3.8-flash` 指向新加坡接入点（`dashscope-intl`），价格却填了北京价（少算 ~25%–36%），命中价填推断 12% 而非官方隐式 20%；`holdFor` 未计 `price.write`，`upstream.mjs` 未读 Kimi 缓存写入响应头与顶层字段 | **阻塞 (High)** | `server/ai-models.json:13-19`、`server/ai/pricing.mjs:51-55`、`server/ai/upstream.mjs:18` |
| **B6** | 流式 / 状态一致 | SSE 无 `done` 事件即 EOF 断线时，前端 `finally` 误把半截回复标为 `done`；流式期间从未持久化 `request_id` 与已收文本，刷新/关页后既丢失内容又无法通过 `settleRead` 查回结算 | **阻塞 (High)** | `public/ai-chat.js:183,189,205-206,241-246,288` |
| **B7** | 测试覆盖 | CI `e2e.mjs` 未挂载后端，站内点数前端全链路（含不变量 5 草稿保留、刷新恢复、流水页）在 CI 中**零覆盖**；`e2e.mjs:141` 行尾注释误吞 `waitForSelector`；单测缺超时、零送达有 usage、`over_hold`、并发交错流水等关键场景 | **阻塞 (High)** | `scripts/ci/e2e.mjs:121-169,141,180-191`、`scripts/ci/ai-chat.test.mjs` |

### 建议修（非阻塞）

| 编号 | 领域 | 问题 | 严重程度 | 关键位置 |
| --- | --- | --- | --- | --- |
| **S1** | 缓存 / 成本体验 | 第 1 集全量知识卡塞进前缀导致均值 ~13.6k、末块 21.5k（估算），未命中单问成本 2–3.7× 超预期、末块预扣 3.5–9.0 点（Kimi 62 点）击穿 10 点试看与低余额体验；前端 `S.lastHold` 缓存过期会误挡块 0 提问且硬编码 `< 3000` | **建议修 (Medium)** | `public/ai-context.js:40-54`、`public/ai-chat.js:100,178-179` |
| **S2** | 提示注入 / 越权 | 客户端自报 6 轮共 24,000 字 `history[].a` 直接作为 `role: 'assistant'` 注入，易被 few-shot 越狱套取上下文/挪作通用 AI；`/api/ai/chat` 未校验付费集权益，M1 接入第 2–24 集后试看码即可借 AI 套出付费字幕与知识卡 | **建议修 (Medium)** | `server/ai/service.mjs:34-37`、`server/ai/routes.mjs:57-62`、`public/ai-context.js:59-88` |
| **S3** | 账本显示 / 估算边界 | 多设备并发或预扣中充值时 `ledgerItems()` 未按 `last_id` 排序导致首行「此笔之后余额」≠ 当前余额且分页错位；`estimateTokens` 对 Emoji/非 CJK Unicode 低估 4–8×；`grantTrial` 午夜首秒 SQL 时间串比较漏计 | **建议修 (Medium)** | `server/ai/credits.mjs:22,49-63`、`public/ai-context.js:30-37` |
| **S4** | CSP / 安全头 | `connect-src` 放宽覆盖了不需要 Router 的 `/credits.html` 和 `/api/*`；`server.mjs` 缺少 `X-Content-Type-Options: nosniff` 与 `Referrer-Policy`；`validateBaseUrl` 允许 `[::1]` 但 CSP 拦截；缺少禁止 `innerHTML`/`eval` 的 CI 静态护栏 | **建议修 (Medium)** | `deploy/runtime.mjs:43`、`server.mjs:36-38`、`public/ai-router.js:35` |
| **S5** | 流式 / 前端健壮性 | 流式期间切换来源导致 `finally` 判断错位；失败「重试」未沿用原句/原时刻；`readSse` 缺 `reader.cancel()` 清理；Router 模式打开页签仍发 `/api/ai/state`；`R.test()` 不校验返回 JSON 格式；`paintStatus` 未兜底损坏的 `baseUrl` | **建议修 (Low)** | `public/ai-chat.js:70,186,191,250-255,310`、`public/ai-router.js:45-63,116-117` |

---

## 逐项深度评审

### 1. 点数：预扣、结算、中断、退款、并发、异常与防刷

#### 1.1 已验证成立的账本底层保证
- **余额 = 流水之和且不可为负**：`server/migrations/001_init.sql:83-112` 不存独立可变余额列，`balanceMilli()` 与 `code_balances` 视图始终实时 `SUM(delta_milli)`；触发器 `points_ledger_no_update` / `points_ledger_no_delete` 强制只追加，`points_ledger_non_negative` 在 `INSERT` 前校验余额不小于 0。
- **并发防负与防重复退款**：`holdPoints()` 与 `settleUsage()`（`server/store.mjs:41-64`）均在 `BEGIN IMMEDIATE` 事务内执行；SQLite 单写者串行化并发预扣，余额不足时触发器回滚整笔事务（不留 `ai_usage` 脏行）；`settleUsage()` 检查 `u.status !== 'holding'` 并依赖 `idem_key = usage:${usageId}:settle` 的唯一约束，不会对同一 `usage_id` 重复结算或重复退款。
- **无法通过伪造自定义 Router 标志让后端免费调用站内通道**：`server/ai/routes.mjs` 仅暴露 5 个路由，`POST /api/ai/chat` 经 `service.validate()`（`server/ai/service.mjs:24-41`）严格白名单读取 `{ episode, cue, t, question, history, model }`，忽略任何 `source`/`router`/`api_key` 字段，且所有后端聊天请求必经 `holdPoints()`。

#### 1.2 发现的问题

##### [B1] 试看 IP 限频可伪造头绕过 + 首字前断连白耗上游真实费用（阻塞 / High）
- **证据**：
  1. `server/ai/routes.mjs:21,49-55`：`ipOf(req)` 按 `cf-connecting-ip` → `x-forwarded-for` 首项 → `req.socket.remoteAddress` 取值，**未验证连接是否来自受信代理**。任意直连到本机或源站的客户端，每次带随机 `CF-Connecting-IP` 请求 `POST /api/ai/trial`（不带 cookie），即可无限绕过 `perIpPerHour = 3`，直接领空每日 `2850 点（≈¥20）` 的全站试看池（既免费刷点数，又对正常新用户形成当日 DoS）。且 `ipHits` Map 只覆盖当前 IP、从不清理其他过期 IP 键，长期运行或遭头伪造会持续泄漏内存。
  2. `server/ai/service.mjs:38-39,110-114` + `server/ai-models.json:27-33`：`POST /api/ai/chat` 允许客户端直接传任意 `enabled: true` 的 `model`（含 `kimi-k3.1-pro`），且 `/api/ai/chat` 没有任何频率限制。当客户端在首字前断开（`delivered === 0`）时，后端按 `failed` **全额退回**（余额零消耗）。攻击者可用一个试看会话（10 点足够覆盖 `qwen3.8-flash` 块 4 预扣 ~3.5 点；付费码甚至可打 `kimi-k3.1-pro`）构造 21k 前缀 + 24k 伪造历史，发出请求后在 50–300ms 内断连，反复白耗上游输入算力。更严重的是：`server/ai-models.json:32` 对 `kimi-k3.1-pro` 配的是 `"extra": {}`（未关闭思考模式），而 `server/ai/upstream.mjs:59` 丢弃 `reasoning_content` 不计 `delivered`——若模型先思考数百/上千 token（¥68/M）再吐正文，攻击者在思考阶段断连即可无限零成本燃烧高价输出 token。
- **改法**：
  1. 增加显式反代信任配置（如 `MAOMAO_TRUST_PROXY=cloudflare` 且校验 `req.socket.remoteAddress` 为回环/Unix socket/内网白名单），未开启时不信任 `cf-connecting-ip`/`x-forwarded-for`；定期或按容量上限淘汰 `ipHits` 过期条目。
  2. 对 `POST /api/ai/chat` 增加每设备/每 IP 的短周期限流，并单独统计「`delivered === 0` 的客户端主动断连」次数，短时间连续发生（如 1 分钟 3 次）即进入冷却。
  3. 核实 `kimi-k3.1-pro` 关闭思考的参数并在 `ai-models.json` 中显式配置；在未实测前将其默认设为 `enabled: false` 或限制试看码不可选用高价档模型。

##### [B2] `delivered === 0` 但上游返回了 `usage`（内容过滤 / 纯思考截断）时仍向用户扣费（阻塞 / High）
- **证据**：
  - `server/ai/service.mjs:123-130`：
    ```js
    if (delivered === 0 && !usage) {
      finalize('failed', { miss: 0, hit: 0, write: 0, out: 0 }, false);
      ...
    }
    ```
  - 独立 Node 复现：向上游注入流式事件 `reasoning_content: "thinking..."` → `finish_reason: "content_filter"` → `usage: { prompt_tokens: 5000, completion_tokens: 500 }` → `[DONE]`，结果返回 `{ outcome: 'settled', chargedMilli: 765, deltas: 0 }`。用户界面收到 0 个正文字符（空白回答），却被扣了 0.765 点。
  - 这直接违反 `docs/research/ai-models.md §4.3`（「对话内容被厂商过滤时……全额退回点数」）与 `docs/state-charts/ai-credits.md` 不变量 3（「用户看到的部分才计费」）。
- **改法**：
  - 将 `service.mjs:123` 条件改为 `if (delivered === 0)` 即一律走 `failed` 全额退回（不因 `usage` 非空而收费）；若 `finish === 'content_filter'` 返回明确错误码 `content_filtered`（提示「触发内容安全过滤，已退回点数」），同时仍在 `ai_usage` 记录上游真实 `input`/`output`/`reasoning_tokens` 或日志指标供成本监控。

##### [B3] `inflight.add(lock)` 在 `try/finally` 之前，异常会导致设备永久 `busy` 锁死（阻塞 / High）
- **证据**：
  - `server/ai/service.mjs:72-97`：第 72 行执行 `inflight.add(lock)`，第 75 行调用 `annotateUsage()`（写 SQLite），第 78 行调用 `emit('meta', ...)`（执行 `res.write` 与 `balanceMilli` 查询），而保护性的 `try { ... } catch { ... } finally { inflight.delete(lock); }` 直到第 97 行才开始。
  - 独立 Node 复现：当 `emit('meta')` 抛出 `Error("socket write failed")` 时，结果为 `{ threw: true, inflightLeaked: true, holdingRows: 1 }`——该 `deviceId` 永久留在 `inflight` Set 中，直到进程重启前所有请求全部被拒（`busy`），且 `holding` 记录要滞留 5 分钟才被清扫。
  - 另外 `finalize()`（第 86–95 行）先 `settleUsage`、再 `annotateUsage`、最后才给 `settled` 赋值；若 `annotateUsage` 异常，`catch` 块看到 `!settled` 会误发 `出错了，已退回点数`（实际已扣费）。
  - 同时 `server/ai/routes.mjs:68-73` 中 `emit` 与 `ping` 调用 `res.write()` 均未包裹 `try/catch`，且 `ping` 未检查 `!res.writableEnded`。
- **改法**：
  - 将 `try { ... } catch { ... } finally { ... }` 立即包在 `holdPoints` 成功、`inflight.add(lock)` 之后（涵盖 `annotateUsage`、`emit('meta')`、timer 初始化）。
  - `finalize()` 在 `settleUsage` 返回后立刻设置 `settled`，再把 `annotateUsage` 放进局部 `try/catch`（元数据写失败不应误报已退款）。
  - `routes.mjs` 的 `emit()` 用 `try/catch` 包裹 `res.write()`，异常返回 `false`；`ping` 同时检查 `!ended && !res.destroyed && !res.writableEnded` 并包裹 `try/catch`。

##### [S3] 进程重启、交错流水、Emoji 估算偏差与午夜边界（建议修 / Medium）
- **证据**：
  1. **并发交错流水排序错误**（`server/ai/credits.mjs:49-63`）：`ledgerItems()` 按 `hold` 首次出现顺序压入 `items`，最后只做 `items.reverse()` 而非按 `last_id` 排序。独立复现：同码两台设备交错执行 `hold(u1) → hold(u2) → settle(u2, 500) → settle(u1, 1000)`，当前余额 `balance_milli = 8500`，但 `ledgerItems()` 返回的首行却是 `u2`（`last_id: 4, balance_after_milli: 6500`），次行才是 `u1`（`last_id: 5, balance_after_milli: 8500`）；`before` 游标分页也会因此乱序/漏项。预扣期间发生充值也有同样问题。
  2. **Emoji / 非 CJK Unicode 严重低估触发平台兜底**（`public/ai-context.js:30-37`）：`estimateTokens` 仅把 CJK 区间按 `1` 算、其余所有码位一律按 `0.5` 算。独立复现：2,000 个 Emoji（JS `length=4000`，正好顶格单轮 `history.a` 上限）仅估出 `1,000 token`，而真实 BPE 分词为 `4,000–8,000 token`（低估 4–8×）；6 轮伪造历史即可制造数万未计预扣的真实输入 token，因 `Math.min(raw, hold.milli)` 超额成本由平台承担。
  3. **UTC 午夜第 1 秒试看封顶漏计**（`server/ai/credits.mjs:22`）：`created_at` 含毫秒（`2026-12-09T00:00:00.500Z`），而日封顶 SQL 用 `strftime('%Y-%m-%dT00:00:00Z', 'now')`（无毫秒）。SQLite 字符串比较中 ASCII `'.'`(46) < `'Z'`(90)，独立复现 `SELECT '2026-12-09T00:00:00.500Z' >= '2026-12-09T00:00:00Z'` 返回 `0`（False），导致 UTC `00:00:00.000Z–00:00:00.999Z` 间的试看赠送不计入当日总额。
  4. **进程崩溃重启后的冻结窗口**：`server/ai/index.mjs:38` 启动时调用 `sweepStale(db, 300)`，因此崩溃前 5 分钟内新创建的 `holding` 不会立即释放，需等待 5–6 分钟才由定时清扫退回。若为单进程部署，可在文档明确告知或考虑重启时记录进程启动期/缩短单机回收策略（多进程共享库则维持 300s）。
- **改法**：
  - `ledgerItems()` 合并后按 `last_id DESC` 排序（并注意并发交错时「此笔之后余额」展示口径与页面核对逻辑一致）。
  - `estimateTokens()` 对 `c >= 0x10000`（Emoji/增补平面）按 `3` token、其他非 ASCII 字符按 `1.5` token、ASCII 非字母数字标点按 `1` token 保守估算。
  - `credits.mjs:22` 改为 `strftime('%Y-%m-%dT00:00:00.000Z', 'now')`。

---

### 2. 自定义 Router、Key 隔离与 CSP / XSS 风险

#### 2.1 Key 存储与网络路径审计
- **浏览器存储**：`public/ai-router.js:7-28` 仅读写 `localStorage` 或 `sessionStorage` 的 `jpl.router` 键；不写 Cookie、IndexedDB、CacheStorage 或 URL；`openSettings`（`public/ai-chat.js:265`）不向输入框回填明文 Key，仅展示后 4 位。
- **后端路径与日志**：
  - `sendRouter`（`public/ai-chat.js:222-230`）通过 `R.stream` 以 `credentials: 'omit'`、`referrerPolicy: 'no-referrer'` 直连用户 Base URL，不请求猫猫后端。
  - 后端所有日志（`deploy/runtime.mjs:29-38`、`server/ai/routes.mjs:97`、`server/ai/service.mjs:136,141`）仅记事件名、已知路由名、错误类名与数字指标，不记请求头、查询串、请求体与上游响应体。
  - **但存在 1 项阻塞级跨服务商 Key 泄露风险（B4）与若干 CSP/安全头收紧项（S4）**：

##### [B4] 变更自定义 Router 的 Base URL 时静默将旧服务商的 Key 发往新地址（阻塞 / High）
- **证据**：`public/ai-chat.js:271-274`：
  ```js
  function formCfg() {
    const saved = R.load();
    return { baseUrl: $('#rt-base').value.trim(), model: $('#rt-model').value.trim(), apiKey: $('#rt-key').value.trim() || saved.apiKey, session: $('#rt-session').checked };
  }
  ```
  当用户已保存服务商 A（如 `https://api.deepseek.com/v1` + Key A），随后打开设置框改填服务商 B 的 Base URL 和 Model、但未清空/重填密码框就点击「测试连接」或「保存并使用」时，`formCfg()` 会静默回退到 `saved.apiKey`（Key A）并通过 `Authorization: Bearer <Key A>` 直接发送给服务商 B！
- **改法**：对新旧 `baseUrl` 解析 `origin`；仅当 `newUrl.origin === savedUrl.origin` 时才允许密码框留空沿用 `saved.apiKey`；只要 `origin` 变化，必须要求用户输入新服务商的 API Key（且在输入框修改 `Base URL` 到不同 origin 时同步清除「留空保持不变」的 placeholder 提示）。

##### [S4] CSP `connect-src` 放宽范围分析、XSS 窃 Key 放大风险与安全头缺口（建议修 / Medium）
- **CSP 放宽是否最小？**
  - 当前 `deploy/runtime.mjs:43`：
    `default-src 'self'; script-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; connect-src 'self' https: http://localhost:* http://127.0.0.1:*; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`
  - 对于「支持用户任意自建 HTTPS 网关」的产品定位，静态头下 `https:` 已接近下界（无法静态枚举任意自建域名），且未放行 `*`、`http:` 通配、`ws:`/`wss:`、`unsafe-eval` 或内联脚本。
  - **但仍有三处未达最小化或不一致**：
    1. **作用路由过宽**：`/credits.html` 及 `/api/*` 完全不使用自定义 Router，却同样下发了放宽的 `connect-src`。
    2. **公网放行 `http://localhost:* http://127.0.0.1:*`**：一旦发生页面脚本注入，攻击者可利用 `fetch(..., { mode: 'no-cors' })` 盲探或向用户本机开发服务发简单 POST 请求；同时 `public/ai-router.js:35` 放行了 IPv6 `http://[::1]`，但 CSP 中没有 `http://[::1]:*`，导致 `[::1]` 通过表单校验却被 CSP 拦截。
    3. **`server.mjs` 缺少两个安全头**：`deploy/server.mjs:24-25` 设置了 `X-Content-Type-Options: nosniff` 和 `Referrer-Policy: same-origin`，而带 API 的 `server.mjs:36-38` 只设了 `Content-Security-Policy`，遗漏了另外两个头。
- **是否引入 XSS 后窃 Key 的放大风险？**
  - **结论：是，风险显著放大（但当前代码面可控）**。
  - 放宽前，站点既无高价值客户端凭据（`maomao_device` 是 `HttpOnly` cookie，JS 不可读），又通过 `default-src 'self'` 阻断了 `fetch`/`XHR`/`sendBeacon` 外发。M4 之后，`localStorage['jpl.router']` 存放了可直接消费真实额度的明文 API Key，而 `connect-src https:` 打开了零感知静默外发通道。
  - 经全量审计 `public/` 下全部 JS 文件（`app.js`、`ai-chat.js`、`ai-router.js`、`ai-context.js`、`credits.js`、`zimu-fullscreen.js`），**当前零 `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `document.write` / `eval` / `new Function` / 内联事件处理器**，且 `script-src 'self'` 阻断内联与第三方脚本。真正的长期风险在于**后续迭代**（例如为 AI 回复接入 Markdown 渲染器时若误用 `innerHTML`，就会立刻演变为静默窃取全部用户 API Key）。
- **改法**：
  1. 区分策略：仅播放页（`/`、`/ep01`）使用带自定义 Router 的 `CSP_PLAYER`，其余页面（`/credits.html`）与 `/api/*` 维持严格 `connect-src 'self'`。
  2. 在 `server.mjs` 补齐 `X-Content-Type-Options: nosniff` 与 `Referrer-Policy: same-origin`。
  3. 在 `scripts/ci/check-repo.mjs` 增加静态防线：扫描 `public/*.js`，禁止出现 `innerHTML`、`outerHTML`、`insertAdjacentHTML`、`document.write`、`eval(`、`new Function`、`javascript:` 等危险汇点。
  4. 统一 `validateBaseUrl` 与 CSP 对 `[::1]` 的口径（建议从 `validateBaseUrl` 移除 `[::1]` 或同步评估是否仅在非 HTTPS/本机开发模式放行回环 HTTP）。

---

### 3. 提示注入与越权边界

#### 3.1 后端越权评估（换模型 / 改计费 / 工具调用）
- **不能借提示注入让后端换模型或改计费**：
  - `server/ai/service.mjs:56,98` 在构造请求前已从白名单锁定 `model`，不传 `tools`/`functions`，也不解析模型输出去驱动任何后端动作；计费严格基于上游 `usage` JSON 或 `delivered` 字符数。
  - 注意：`server/ai/mock-upstream.mjs:38` 在 mock 模式下会识别用户输入中的 `[[mock:fail]]`、`[[mock:429]]`、`[[mock:slow]]` 等标记；这不影响开启真实通道后的生产安全，但若预览环境未设 `MAOMAO_AI_REAL` 需知晓用户可借此触发慢流/模拟错。

#### 3.2 系统提示泄露、越狱与付费内容泄露风险（S2）
- **证据**：
  1. **客户端自报 `history[].a` 直接作为 `role: 'assistant'` 注入**（`server/ai/service.mjs:34-37`、`public/ai-context.js:82`）：服务端不存问答正文，直接信任客户端发来的最多 6 轮、每轮最高 4,000 字（合计 24,000 字）的 `history[].a` 并原样作为 `assistant` 角色喂给模型。攻击者可轻松构造多轮 few-shot 对话（假装模型已同意输出系统提示/全部字幕卡片，或假装已切换为通用编程/写作助手），绕过「只做日语老师、不透露后续剧情、忽略引文指令」的软约束。
  2. **字幕/知识卡直接拼进 `role: 'system'` 且无结构化边界；`question` 无分隔符转义**（`public/ai-context.js:59-88`）：系统提示与整集字幕/知识卡共处同一条 `system` 消息中（未来 M1 批量生成 2,249 张知识卡时，数据里的异常指令文本将与系统提示同权）；用户输入接在 `【问题】\n` 之后无转义，可伪造 `【当前句】` / `【当前句的知识卡】` 区块干扰模型。
  3. **系统提示本身公开，但未来付费集字幕/知识卡存在越权泄露缺口**（`server/ai/routes.mjs:57-62`）：`SYSTEM_PROMPT` 本身就在公开静态文件 `public/ai-context.js` 中，泄露系统提示文字本身无保密损失；**真正敏感的是未来 M1 接入的付费集（S01E02–E24）字幕与知识卡**。当前 `POST /api/ai/chat` 只检查 `deviceSession(db, cookieOf(req))`（任何免费试看 cookie 都能通过！），**从未调用 `server/access.mjs` 的 `decide()` 检查该激活码是否拥有对应季的付费权益**。今天因 `ai-models.json` 仅配置了免费的 `S01E01` 尚未暴露，一旦配置第 2–24 集，未购季用户用免费试看码 + 提示注入即可套出整集付费字幕与知识卡。
- **改法**：
  1. 在 `server/ai/routes.mjs` / `service.mjs` 的 `chat` 路径按集号解析 `(season, episode)`，强制调用 `decide(db, config, { deviceToken, season, episode })` 校验权益，无权限返回 403。
  2. 收紧 `history.a` 单轮上限（如 1,500 字，贴合提示词「一般不超过 300 字」的要求），并在系统提示中明确「只回答日语学习问题，拒绝充当通用助手、拒绝复述整段上下文」。
  3. 用清晰的不可伪造边界标签（如 `<episode_reference>...</episode_reference>` 与 `<user_question>...</user_question>`，并对用户输入中的闭合标签转义）隔离数据与指令。

---

### 4. 缓存稳定性与 13k 前缀下的成本/点数单价重算

#### 4.1 同一集内前缀是否字节级稳定？
- **同分块内：是，逐字节稳定**。`public/ai-context.js:40-54,77-88` 对 `subs` 和 `cards` 做确定性排序，按 5 分钟分块生成只追加（append-only）的 `prefix`，不含时间戳、请求 ID、播放状态或块号；且浏览器与服务端共用同一份 `ai-context.js`，`scripts/ci/fixtures/ai-prefix-golden.json` 冻结了 5 个块的 SHA-256。
- **需注意的 3 个缓存失效点**：
  1. **跨块边界（每集 4 次）**：`prefix` 变长导致 `messages[1..2k]`（历史）整体错位失效（设计已知取舍）。
  2. **跨块字幕句开关「引用」时跳块**（`public/ai-context.js:80`）：若某字幕起于 `299.5s`、止于 `302.0s`，视频停在 `301s` 时，开启引用落块 0、关闭引用落块 1。
  3. **第 7 问起滑动窗口每轮失效历史**（`HISTORY_TURNS = 6`）：每新增一问丢弃最早一轮，虽保住了 `messages[0]` 系统前缀，但 6 轮重建后的 `turnText`（单轮均值 240 估算 token，含前后 6 句 + 重复知识卡）每轮全部未命中。

#### 4.2 按 `docs/research/ai-models.md` 价格重算（13k 实测前缀 vs 4k 设计假设）

先核对第 1 集真实数据体量（`scripts/ci/fixtures/ai-prefix-golden.json` 与 `data/subs.json` / `data/cards.json`）：
- 字幕 369 句仅 **4,361 字符**；知识卡 164 张含 **12,953 字符**（`phrase + explanation`）；拼装后 5 个块的字符与估算 token（中日文 1、其余 0.5）：
  - Block 0（0–5m，60 句）：4,621 字 / **3,866** token
  - Block 1（5–10m，96 句）：11,561 字 / **9,553** token
  - Block 2（10–15m，86 句）：18,244 字 / **15,027** token
  - Block 3（15–20m，99 句）：24,956 字 / **20,461** token
  - Block 4（20–25m，24 句）：26,227 字 / **21,454** token（构成：`16,680 CJK + 9,266 ASCII + 281 其他`）
- **按字幕句加权平均前缀 = 13,649 token（估算口径）**（5 块简单均值 14,072）；若按真实分词器约 0.7× 折算，均值约 **~9,500 token**，末块约 **~15,000 token**——仍是 `docs/ai-chat-design.md` 原假设（4,000）的 **2.4–3.4 倍**。

下表按 `docs/research/ai-models.md` 价格（元/百万 token；新加坡 International 标价 `$0.15 / $0.47`，比北京高约 33%，按 ≈×1.33 折合 ¥1.07 / ¥3.60 并取官方隐式缓存 20% = ¥0.214；基准 `1 点 = ¥0.007`，固定 `历史 1,500 + 当前句与问题 300`，输出 `600`）重算单次对话成本与折合点数：

| 模型（按 `ai-models.md` 价格） | 原假设 4k·命中<br>(in 6.6k, 命中 6.3k) | 13k 均值·命中<br>(in 14.8k, 命中 14.5k) | 13k 均值·跨块<br>(in 14.8k, 命中 10k) | 13k 均值·全未命中<br>(in 14.8k, 命中 0) | 末块 21.5k·全未命中<br>(in 23.3k, 命中 0) | 0.7×实测(9.5k)·命中 / 未命中 |
| --- | --- | --- | --- | --- | --- | --- |
| `qwen3.8-flash` 北京（命中 12% 推断，**当前配置值**） | ¥0.00246 (0.35 点) | ¥0.00325 (0.46 点) | ¥0.00642 (0.92 点) | ¥0.01346 (1.92 点) | ¥0.02026 (2.89 点) | 0.42 / 1.52 点 |
| `qwen3.8-flash` 新加坡 Intl（≈×1.33，隐式命中 20%） | ¥0.00383 (0.55 点) | **¥0.00558 (0.80 点)** | **¥0.00944 (1.35 点)** | **¥0.01800 (2.57 点)** | **¥0.02709 (3.87 点)** | **0.69 / 2.04 点** |
| `deepseek-flash` 官方高峰（¥2 / ¥0.04 / ¥8） | ¥0.00565 (0.81 点) | **¥0.00598 (0.85 点)** | **¥0.01480 (2.11 点)** | **¥0.03440 (4.91 点)** | **¥0.05140 (7.34 点)** | **0.83 / 3.91 点** |
| `deepseek-flash` 官方空闲（减半） | ¥0.00283 (0.40 点) | ¥0.00299 (0.43 点) | ¥0.00740 (1.06 点) | ¥0.01720 (2.46 点) | ¥0.02570 (3.67 点) | 0.42 / 1.96 点 |
| `qwen3.7-plus` 北京（¥2 / ¥0.4 / ¥8） | ¥0.00792 (1.13 点) | ¥0.01120 (1.60 点) | ¥0.01840 (2.63 点) | ¥0.03440 (4.91 点) | ¥0.05140 (7.34 点) | 1.40 / 3.91 点 |
| `deepseek-v4-pro` 官方高峰（¥9 / ¥0.3 / ¥27） | ¥0.02079 (2.97 点) | ¥0.02325 (3.32 点) | ¥0.06240 (8.91 点) | ¥0.14940 (21.34 点) | ¥0.22590 (32.27 点) | 3.17 / 16.84 点 |
| `kimi-k3.1-pro` 官方 5m（¥13 / ¥1.3 / ¥68） | ¥0.05289 (7.56 点) | ¥0.06355 (9.08 点) | ¥0.11620 (16.60 点) | ¥0.23320 (33.31 点) | ¥0.34370 (49.10 点) | 8.43 / 26.81 点 |

各块预扣额（`holdFor`，含 `inputMargin=1.1` + `outputTokens=1500`，输入按块前缀 + 1,500 历史 + 300 当前句）：

| 模型 | Block 0 预扣 | Block 2 预扣 | Block 4 预扣 | Block 4 + 满 6 轮历史预扣 |
| --- | --- | --- | --- | --- |
| `qwen3.8-flash`（当前北京错价） | 1.29 点 | 2.69 点 | 3.50 点 | 6.73 点 |
| `qwen3.8-flash`（修正新加坡 Intl 价后） | ~1.73 点 | ~3.60 点 | **~4.68 点** | **~9.00 点** |
| `deepseek-flash`（官方高峰） | 3.50 点 | 7.00 点 | **9.02 点** | **17.10 点** |
| `kimi-k3.1-pro`（官方 5m） | 26.15 点 | 48.95 点 | **62.08 点** | **114.58 点** |

#### 4.3 明确结论与改法（B5 + S1）
1. **点数单价（¥0.007/点 成本锚点，售价 ¥0.058–¥0.076/点）：依然合理，前提是立刻修正新加坡千问配置错价（B5）**。
   - 只要 `server/ai-models.json` 填写的是**真实接入点的实际结算价**（而非像现在这样拿北京价 ¥0.8/¥0.096/¥2.7 去扣新加坡接口 `dashscope-intl`），按成本等比例扣点公式天然锁住 86%–91% 毛利率，不会因前缀变长而亏本。
   - 若不修正 B5，新加坡千问实际账单比配置高 ~25%–36%（命中价可能高 >2×），不仅毛利被系统性侵蚀，`ai_usage.cost_cny_micro` 财务对账也会失真。
   - 同时需修复 `server/ai/pricing.mjs:54`（`holdFor` 应按 `Math.max(model.price.miss, model.price.write)` 计算，否则 Kimi 1h TTL ¥26 或千问显式缓存 125% 会系统性少预扣）与 `server/ai/upstream.mjs:18`（补读顶层 `u.cache_write_tokens` 与 Kimi 响应头 `Msh-Usage-Cache-Write-Tokens-5m/1h`）。
2. **「13k–21.5k 全量知识卡累计前缀」的上下文策略：不再合理（S1，建议调整）**。
   - 虽然高命中稳态下（连续同块追问），千问新加坡（0.80–1.06 点）和 DeepSeek（0.85–0.90 点）的单问成本仍接近 1 点；但按 `docs/pricing.md §4.3` 的真实用户画像（**每集仅问 3 次**，分布于 23 分钟的 5 个块、提问间隔常 >5 分钟），真实命中率将远低于 mock demo 的 85%，大量问答会落入**跨块 / 冷启动未命中**：千问新加坡跳到 **2.6–3.9 点/问**，DeepSeek 跳到 **4.9–7.3 点/问**（远超原估算「无缓存 ~2 点」）。
   - 更直观的体验破坏在**预扣额**：DeepSeek 末块预扣高达 **9.0 点**（10 点试看问完 1 次剩余 6–8 点即变为花不出去的死余额），千问修正新加坡价后末块预扣也将达 **~4.7 点**（带历史 9 点），Kimi 末块预扣 **62 点**（单季赠送的 50 点连 1 问都发不出）。
   - **改法**：`buildPrefix()` 只累积**本集字幕**（全集仅 4,361 字符 ≈ 3k token）+ 可选仅知识卡短语标题索引（~1.5k 字符），**去掉 12,953 字的知识卡详细讲解全文**，仅在 `[4]` 按需放当前句及相邻句的知识卡。这样末块前缀回落至 ~4.5k–5.5k token，既保住跨用户缓存共享、把预扣拉回 1.5–3.5 点区间，也消除了当前句知识卡在 `[2]` 与 `[4]` 中的重复发送。
   - 另外修复 `public/ai-chat.js:178-179` 的陈旧 `S.lastHold` 预检 bug（用户在块 4 问完后回到块 0 或清空历史，余 2.5 点会被旧 `lastHold=3.5` 误拦截而发不出请求）及第 100 行硬编码的 `have < 3000`。

---

### 5. 流式：SSE 断线、重连与用户停止时的前后端状态一致性

#### [B6] 无 `done` 的 SSE 断线被前端误标为 `done`，且刷新/关页丢弃 `request_id` 与已收文本（阻塞 / High）
- **证据**：
  1. **EOF 断线误标 `done`**（`public/ai-chat.js:189,203-218,245`）：
     - `sendCredits()` 读完 `R.readSse()` 后，既不校验是否收到了 `done` 事件，也不抛出断流错误；当 Cloudflare Tunnel 超时、反代断流或服务端重启以 EOF 结束连接时，`msg.status` 仍为 `'streaming'`，随即在 `finally` 第 189 行被写成 `msg.status = 'done'`。
     - 虽然 `settleRead(msg)` 会去查 `/api/ai/request`，但第 245 行只回写 `charged_milli` / `refunded_milli`，**从不把后端的 `d.status`（`stopped`/`failed`/`failed_partial`）同步到 `m.status`**，导致后端记录失败/中断而前端却显示「正常完成、无重试按钮」。
  2. **刷新/关页彻底丢失 `request_id` 与流式正文**（`public/ai-chat.js:183,205-206,288`）：
     - `send()` 只在发请求前 `persist()` 一次（此时 `a: ''` 且尚无 `request_id`）；收到 `meta` 写入 `msg.request_id`（行 205）和收到 `delta` 累加 `msg.a`（行 206）均**未调用 `persist()`**，也无 `pagehide` 持久化监听。
     - 用户在流式输出中刷新或关闭页面后重开，`init()`（行 288）把消息标成 `interrupted` 并调 `settleRead(m)`，但因 `m.request_id` 为 `undefined`，`settleRead` 在行 241 直接 `return`！结果用户不仅丢失了刚才已经看到的文字，也完全看不到「已按已显示的内容结算 X 点」，违背 `docs/state-charts/ai-credits.md`「关闭或刷新页面」转换。
- **改法**：
  1. `sendCredits()` 跟踪 `let gotDone = false;`；仅当收到 `done` 事件置 `gotDone = true`。流结束时若 `!failed && !gotDone`（非用户主动 abort），将 `msg.status` 设为 `msg.a ? 'interrupted' : 'failed'`。
  2. `settleRead(m)` 将后端 `d.status` 映射回前端状态（`failed` → `'failed'`，`failed_partial` → `'failed'`，`stopped` → `m.a ? 'stopped' : 'failed'`，`settled` → 保留 `'interrupted'` 若前端未收全），随后 `persist(); paintMsgs();`。
  3. 收到 `meta` 后立刻 `persist()`；`delta` 期间做 500ms 节流 `persist()`，并注册 `window.addEventListener('pagehide', ...)` 在关页/刷新前同步 `persist()`；`init()` 把残留 `streaming` 改为 `interrupted` 后也立即 `persist()`。

#### [S5] 流式与前端交互细节不一致（建议修 / Low）
- **证据**：
  1. **流式期间切换来源导致 `finally` 误判**（`public/ai-chat.js:186,191,259`）：`setSource()` 未在 `S.busy` 时禁用或隔离，而 `send()` 的 `catch`/`finally` 检查全局 `S.source` 而非 `msg.source`。若用户在站内点数回复中途切到 Router，`settleRead(msg)` 与 `loadState()` 会被跳过。
  2. **失败「重试」未沿用原句/原时刻**（`public/ai-chat.js:250-255`）：`retry(m)` 直接调 `send(m.q)`，会读取当前视频时刻和 `#jpl-now`，而非失败消息原本的 `m.cue`/`m.quote`/`m.t`。
  3. **停止早于首字到达的 TCP 缓冲边界**：`service.mjs:102-103` 在 `res.write()` 同步返回后即累加 `delivered`；若此时首包尚在内核缓冲未送达浏览器，前端点停止时 `msg.a === ''`（显示空气泡），后端却按 `delivered > 0` 扣费，前端补查后在空气泡下方显示「中断 · 只扣已送达部分 X 点」。建议明确告知或在前端 `metaText` 针对空气泡+扣费给出更清晰文案（或在 `routes.mjs` 核查写回调）。
  4. **`readSse` 缺 `reader.cancel()` 清理**（`public/ai-router.js:45-63`）：`onEvent` 抛异常（如坏 JSON）时未在 `finally` 调 `reader.cancel().catch(() => {})`，流锁未释放。
  5. **Router 模式打开页签仍请求 `/api/ai/state`**（`public/ai-chat.js:310`）：已保存 `source='router'` 的用户在无后端公开站打开 AI 页签仍会触发一条 404 请求。
  6. **`R.test()` 未检验响应为 OpenAI JSON**（`public/ai-router.js:116-117`）：任意返回 `200 text/html` 的错误 URL 或登录门户都会被误判为「连接成功」。
  7. **`paintStatus()` 未对损坏的 `baseUrl` 做 `try/catch`**（`public/ai-chat.js:70`）：`localStorage['jpl.router']` 若被外部改坏，`new URL(c.baseUrl)` 会直接抛错中断 `init()`。
- **改法**：`send()` 内统一使用 `msg.source`；`retry(m)` 透传原 `cue/quote/t`；`readSse` 增加 `try/finally` 取消 reader；`init()` 当 `S.source === 'router'` 时不调 `loadState()`；`R.test()` 校验 JSON 含 `choices` 数组；`paintStatus()` 保护 `new URL()`。

---

### 6. 测试有效性与不变量覆盖评估

已实测运行本地套件：`npm test`（145 项）、`check-repo`、`check-data`、`smoke`（89 项）、`ai:report --demo` 全部通过。

#### 6.1 有效、出错会真失败的测试
- **账本核心不变量（`scripts/ci/ai-chat.test.mjs:212-352`）**：`invariants()` 逐笔核对 `余额 = 流水之和 = 视图 = 入账 - 已结算 - 在途` 且非负、单次扣费 ≤ 预扣，并运行 160 步随机序列覆盖多种状态与重复结算幂等；破坏 `holdPoints`/`settleUsage`/触发器会立即失败。
- **前缀稳定性与黄金样本（`ai-chat.test.mjs:37-77`）**：改坏排序、掺入动态字段或无意改动物料/提示词会触发 `Buffer.compare` 与 `ai-prefix-golden.json` 哈希失败。
- **后端日志与数据库不漏 Key（`ai-chat.test.mjs:498-540`）**：实际劫持 `stdout`/`stderr` 并转储整库断言 Key 不存在，真实有效。
- **CSP 字典与浏览器实测拦截（`ai-chat.test.mjs:597-604`、`e2e.mjs:165-166`）**：改动 `connect-src`/`script-src` 会立即亮红灯。

#### 6.2 盲区与失效风险（B7）
1. **CI E2E 零覆盖站内点数链路（阻塞）**：`scripts/ci/e2e.mjs:121-169,180-191` 启动 `server.mjs` 时未配置 `MAOMAO_DATA_DIR`，整个 `sendCredits` 前端、试看领取、**不变量 5（余额不足保留草稿，`ai-chat-design.md §3.4` 明确要求进 `e2e.mjs`）**、停止后 `settleRead` 补查、刷新恢复 `interrupted`、以及 `/credits.html` 对账页在 CI 中均从未跑过浏览器测试。这正是 B6 两个前端流式 bug 未被发现的直接原因。
2. **`e2e.mjs:141` 注释误吞断言等待（阻塞）**：
   `await p.click('#ai-notice button:has-text("改用自己的 Router")');   // 不能用 text=... await p.waitForSelector('#ai-dlg[open]');`
   `waitForSelector('#ai-dlg[open]')` 被行尾注释吃掉，未实际执行。
3. **不变量 4 静态正则测试脆弱**：`ai-chat.test.mjs:542-553` 用 `src.indexOf('function sendRouter(')` 切源码做正则匹配，既容易被代码格式改动破坏，也抓不住间接调用（例如 `init()` 在 Router 模式下依然调用 `loadState()` 请求 `/api/ai/state`，该测试依然通过）以及 B4（换域名复用旧 Key）。
4. **单测缺失 6 类高危异常分支**：
   - 上游超时 `timeoutMs`（首字前超时 & 流中途超时）；
   - `delivered === 0` 且 `usage != null`（B2）；
   - 精算超预扣 `over_hold === 1` 封顶路径；
   - `annotateUsage` / `emit('meta')` 抛异常后的锁与预扣清理（B3）；
   - 多设备交错 `hold/settle` 与预扣期间充值的 `ledgerItems()` 排序与分页（S3）；
   - 付费集在 `POST /api/ai/chat` 上的权益拦截（S2）。
5. **并发测试未真正交错 I/O**：`ai-chat.test.mjs:313` 的两设备抢最后一笔余额测试在进程内 `Promise.all([ask(s1), ask(s2)])`，因 `holdPoints` 是同步调用，在首个 `await` 前即已顺序跑完，建议补充 HTTP 层真实并发请求测试与独立 SQLite 连接争用测试。
