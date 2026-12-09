# 支付（XorPay 支付宝、点数购买）

购买走 XorPay 支付宝：PC 出二维码，手机浏览器跳支付宝；回调验签、金额核对、幂等入账；回调丢失靠轮询与定时 `query_order` 补单；点数套餐走同一流程，入账写 `points_ledger`。接入说明见 `docs/payments.md`，决策 D13。真实通道默认关，没有真实密钥，全部用 mock 通道测。

## Sub-features

- 通道开关：`MAOMAO_PAYMENT=off`（默认）/ `mock` / `xorpay`；`off` 时建单与回调 503，没有模拟付款入口；`xorpay` 缺 `XORPAY_AID` / `XORPAY_APP_SECRET` 启动即报错
- 建单 `POST /api/orders {plan, season|pack}`：金额取配置，发放内容快照；同浏览器未完成的同方案订单复用（`reuse`）；已解锁的季 409、未上线的季与关闭的通票 409
- 付款页：PC `#pw-qr`（真实通道是 `xorpay.com/qr?data=` 图，mock 是明确标「模拟」的示意图）、手机 `#pay-app`（跳转 `info.qr`，另有 `alipays://` 备用链接）；订单号 `#pw-orderno`；mock 下有 `#mock-pay`
- 回调 `POST /pay/xorpay/notify`：验签失败 400；验签通过但金额不符 / 未知订单 / 放弃超过 7 天：不发放，记审计、告警，仍回 200；重复回调每次回 `success`，只入账一次
- 补单：页面轮询（每 2 秒，服务端至少隔 5 秒查一次）与服务端定时扫描（30 分钟内每分钟、之后 24 小时内每小时）
- 点数：`/api/orders {plan:'points', pack}` → 入账 `points_ledger.kind='purchase'`（幂等键 `order:<id>:purchase`）；单季赠 50 点；`/api/me` 返回余额
- 退款：只有运维命令 `server/admin.mjs refund --order <订单号> [--manual]`；权益回到已退款、点数按规则扣回
- 告警：余额不足（`fee_error`）、25 天无交易、支付异常，存 `ops_alerts`

## 入口（用户视角）

购买框里点「¥18 购买」或「我的权益」里的点数套餐；付款页；付款成功页（发码）。

## 驱动与验证

- 自动：`scripts/ci/payments.test.mjs`（通道：签名、验签、错误映射、查单、退款、密钥不外泄）、`paywall.test.mjs`（回调重复、回调丢失补单、定时扫描、金额不符、未知订单、点数、退款）
- 手工：远端预览（`.env.m3` 里 `MAOMAO_PAYMENT=mock`）点购买 → 付款页刷新（订单不变）→「模拟支付成功」→ 发码页；`curl` 对 `/pay/xorpay/notify` 发错签名的表单应得 400
- 真实通道：没有密钥，没联调过；上线前要用真钱走一单（见 `docs/payments.md`「上线要做的事」）

## Gotchas

- 回调里的金额必须等于**建单时记录的金额**，不要信回调里别的任何字段；验签通过也要核金额。
- 金额一律整数分：`parsePrice` 不经过浮点（`0.29` 元不能变成 28 分）。
- 回调幂等靠订单状态（只有 `created → paid` 写权益与点数）；不要再加第二套去重表，会出现「事件记了、入账没成」的丢单。
- 给通道的应答：重复、未知订单、金额不符都回 200，否则 XorPay 按 1/2/4/16/64/300 分钟重试 6 次；只有入账本身出错（事务回滚）才回 500。
- `app secret` 不进日志、`toString`、`inspect`、JSON、错误消息（测试覆盖）；支付异常告警正文含订单号，日志里只记告警类型。
- 远端不能出站，真实 XorPay 在远端联调不了；`mock` 通道是进程内假 XorPay，不是真的二维码，别把它的 `qr` 拿去扫。
- 生产不要设 `MAOMAO_PAYMENT=mock`：它带「模拟付款成功」接口，任何人都能给自己发码。
- 通票（`passEnabled`）默认关；预收未上线内容的合规问题 Shing 或法务确认前不要打开。
- 休眠告警只在 `MAOMAO_PAYMENT=xorpay` 时检查（mock 订单的 `provider` 是 `mock`，不算真实交易）。
