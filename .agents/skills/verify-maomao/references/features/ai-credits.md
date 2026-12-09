# AI 点数

按 token 计费：预扣 → 流式 → 结算多退少补，中断按已送达结算，失败全退。余额显示、扣费流水页、点数不足提示和购买引导。状态图 `docs/state-charts/ai-credits.md`，设计 `docs/ai-chat-design.md` §3。

## Sub-features

- 余额：点数跟激活码走，账本是 `points_ledger`（只追加，余额 = 流水之和，触发器保证不为负）；界面一位小数（小于 0.1 点显示两位），内部整数毫点
- 换算（全在配置 `server/ai-models.json`）：成本 = Σ 各类 token × 单价（元/百万 token，记高峰价）；`毫点 = ceil(成本元 ÷ 0.007 × 1000)`；预扣额 = 估的输入（×1.1 边际）按未命中价 + 输出上限 1,500 按输出价
- 试看赠送：第一次**打开 AI 页签**时 `POST /api/ai/trial` 领 10 点（toast「试看赠送 10 点」；此前顶栏点数芯片显示「送 10」）（建内部激活码并绑定本设备、写 `maomao_device` cookie）；全站每天封顶 2,850 点、单 IP 每小时 3 次（内存计数，不写库）。**IP 默认只取 TCP 对端地址**（Unix socket 上所有人同桶）；部署方设 `MAOMAO_TRUST_PROXY=cloudflare|xff` 并且连接来自本机隧道才采信代理头，否则伪造头可绕过限频
- 状态与提示：顶栏点数芯片 `#pts`（`#pts-n`，「送 10」或余额，点击进 `#/credits`）、AI 面板 `#ai-balance`「余额 X 点」「预扣中」；余额低于 20 点且够一次提问时的细条（一天最多一次，可关）；余额不足提示 `#ai-notice`（按钮：购买点数 / 改用自己的 Router / 取消）。余额的页面镜像在 `public/points.js`（`/api/ai/state`），流式事件里服务端每次都带余额，页面随之更新
- 购买入口：点「购买点数」打开点数购买框（`pay.js` 的 `openPoints()`，档位来自 `/api/catalog`，同一个结账流程，付款成功只加点数）。旧的 `jpl:buy` 事件与占位框 `#buy-dialog` 已移除
- 扣费流水页 `#/credits`（`public/ledger.js`，`GET /api/credits`；顶栏点数芯片、AI 面板「扣费流水」、我的权益页都能进）：一次 AI 对话合并成一行（预扣、实扣、退回、token、命中缓存、状态）；买入、赠送、退款各一行；每行带「此笔之后余额」，页面把全部变动加起来和余额核对（`#cr-check`「流水合计 = 余额 ✓」）
- 用量表 `ai_usage`（迁移 002）：输入/输出/缓存命中/缓存写入 token、成本与无缓存成本（微元整数）、前缀哈希、首 token 与总时长、`over_hold`、`layout`；**不含问答正文、不含 IP**
- 度量脚本 `scripts/ai-usage-report.mjs`：`--db <库>` 按 `model|layout|episode|block|day` 出 token 命中率、前缀命中率、单次平均成本、缓存节省；`--demo` 用 mock 跑「设计顺序 vs 朴素顺序」对比（方法演示，数字不代表真实模型）
- 其他接口：`GET /api/ai/state`、`GET /api/ai/request?id=`（停止或刷新后补读结算）、`GET /api/credits`

## 入口（用户视角）

顶栏点数芯片、AI 面板顶栏的余额与「扣费流水」链接；我的权益页的「购买点数」；余额不足时输入框上方的提示条。

## 驱动与验证

- 自动：`ai-chat.test.mjs` 的点数不变量——余额 = 流水之和、不为负、守恒（160 步随机序列：提问、HTTP 500/429、流中途断开、停止、崩溃清扫、充值、退款扣回、两台设备）；首 token 前失败余额逐毫点不变；中断 settle ≤ hold；两台设备抢最后一次额度恰好一个成功；清扫幂等
- 手工（远端预览）：发 `admin.mjs issue --seasons 1 --points 1` 的码并 `/api/activate`，或用试看账号；把余额压低可在远端对开发库追加一笔 `refund` 流水（只在开发库）
- 看流水页：先做一次完成、一次停止、一次失败，页面应有三行并显示 ✓（`e2e-ai.mjs` 覆盖，另有「试看赠送」一行）

## Gotchas

- 上线必须设 `MAOMAO_TRUST_PROXY`（cloudflared 后面用 `cloudflare`），否则试看限频对所有人是同一个桶（宁严勿松）。测限频时要带 `MAOMAO_TRUST_PROXY` 才会看到不同 IP 头生效；不设时伪造头必须无效（有测试）。
- 零送达一律全退：内容过滤、纯思考被截断、空回复，哪怕上游报了 `usage`——成本记在 `ai_usage.cost_cny_micro`（`status=failed`）里供监控，`ai-usage-report` 的比率只统计计费行。
- 预扣额按 `max(未命中价, 写入价)` 计；千问价格是新加坡价（¥1.08 / ¥0.216 / ¥3.38 每百万，命中价与汇率 7.2 是假设）。
- `ledgerItems` 按每笔最后一条流水排序；多设备交错时页面的「此笔之后余额」才与当前余额一致。
- `ai_usage` 的 `status` 约束：`holding` 才没有 `charged_milli`；`failed` 的 `charged_milli` 是 0 而不是 NULL。
- 清扫用 `release`（失败全退），没有单独的 `sweep` 流水类型；5 分钟（`sweepAfterSeconds`）以上的 `holding` 才会被收回。
- 同一设备同一时刻只受理一条（内存锁）：第二条返回 `busy`，不预扣。进程重启锁自然清空，在途预扣靠清扫收回。
- 预扣额随上下文变长：晚期分块默认模型约 3.6 点，余额不够就是 `insufficient`，不是 bug。前端发送前用上次预扣额预检（没有则用 6,600 token 的典型值），服务端仍会复核；复核不足时消息撤回、草稿还给输入框。
- 精算超过预扣额时只扣预扣额，差额我们承担并记 `over_hold=1`。真实上线后用它校准 token 估算。
- 试看点数挂在内部激活码上；之后用户激活真实的码，设备改绑，试看点数不迁移（M3 要决定是否合并）。
- `ledgerItems` 把同一次对话的 hold 与 settle/release 合并，用 `net_milli`（带符号）求和核对；直接加 `delta_milli` 不能区分行类型。
