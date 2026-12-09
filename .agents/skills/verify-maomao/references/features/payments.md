# 支付（支付宝当面付直连、Stripe Checkout、点数购买）

购买由用户在结账框里选**支付宝**（默认）或 **Stripe（银行卡）**；价目是人民币。通道是适配器注册表：支付宝当面付（`alipay.trade.precreate` 出二维码，异步通知 RSA2 验签，`query` 补单，`refund` 退款）与 Stripe Checkout（托管付款页，webhook 验签）。回调验签、金额与币种核对、幂等入账、回调丢失补单、点数套餐入账写 `points_ledger`。接入、密钥存放、上线清单见 `docs/payments.md`，决策 D23。**真实通道默认关，没有真实密钥，全部用 mock 测。**

## Sub-features

- 通道开关：`MAOMAO_PAYMENT=off`（默认）/ `mock` / `alipay_f2f,stripe_checkout`；`off` 时建单 503、回调路径不存在、没有模拟付款入口；真实通道缺密钥启动即报错；`xorpay` 报「已移除」
- 支付方式（结账框 `#pw-methods`，两个 `.opt[data-method][role=radio]` 按钮（`aria-checked`），默认 `alipay_f2f`，选择记在 `localStorage` 的 `jpl.method`）：`/api/catalog` 的 `payment.methods` 给出可选方式、各自扣款币种；`POST /api/orders` 带 `method`（缺省默认支付宝，未知 / 未启用 400 `bad_method`）；同一方案换方式会新建订单，同方式刷新复用
- 支付宝：PC 页面里自己画二维码 `#pw-qr`（`public/qrcode.js`，svg）；手机浏览器 `#pay-app`（跳转 `qr_code` 链接拉起 App）与 `alipays://` 备用链接；订单号 `#pw-orderno`；mock 下有 `#mock-pay`
- Stripe：建单返回 `redirectUrl`，页面跳转到托管付款页（mock 是本站 `/api/dev/stripe/<订单号>`，页面里 `#stripe-pay` / `#stripe-cancel`）；付完跳回 `/?pay=return`（取消 `/?pay=cancel`），页面按 `jpl.order` 继续轮询同一个订单；跳转前的结账框有「没有自动跳转？点这里」`#stripe-go`
- 回调：`POST /pay/alipay/notify`（RSA2 验签 → `app_id` / `seller_id` / 金额核对 → 纯文本 `success`）、`POST /pay/stripe/webhook`（`Stripe-Signature` 验原始字节、5 分钟时间窗 → 金额与币种核对 → 200）；验签失败 400；验签通过但金额 / 币种不符、未知订单、通道对不上、放弃超过 7 天：不发放，记审计、告警，仍回成功；重复回调只入账一次
- 补单：页面轮询（每 2 秒，服务端至少隔 5 秒查一次）与服务端定时扫描（30 分钟内每分钟、之后 24 小时内每小时）；查单带回金额与币种（支付宝 `total_amount`、Stripe `amount_total`）和订单核对
- 点数：`plan:'points'` → 入账 `points_ledger.kind='purchase'`（幂等键 `order:<id>:purchase`）；单季赠 50 点；`/api/me` 返回余额
- 退款：只有运维命令 `server/admin.mjs refund --order <订单号> [--manual]`，按订单通道走（支付宝用 `trade_no`、Stripe 用 PaymentIntent），带通道幂等键；本站占位锁照旧
- 告警：通道下单失败 `channel_error:<通道名>`（下一次成功自动解除）、`payment_anomaly`（金额 / 币种 / 平台单号 / 通道不符、同季重复付款、拒付）

## 入口（用户视角）

结账框里选支付方式后点「¥18 购买」或「我的权益」里的点数套餐；付款页；Stripe 付款页（外站）；付款成功页（发码）。

## 驱动与验证

- 自动：`scripts/ci/payments.test.mjs`（RSA2 正反例、两个通道的报文与错误映射、webhook 验签、注册表、密钥文件权限）、`paywall.test.mjs`（两条路径端到端、方式选择、美元回退、回调重复 / 丢失、金额币种核对）、`qrcode.test.mjs`（二维码逐格对比）、`e2e-paywall.mjs`（真实 Chrome：两条路径、取消、返回、断网）
- 手工：远端预览（`.env.m3` 里 `MAOMAO_PAYMENT=mock`）：选支付宝 → 出二维码 → 刷新（订单不变）→「模拟支付成功」→ 发码；选银行卡 → 跳到假 Stripe 页 →「模拟支付成功」→ 回到本站自动发码；`curl` 对 `/pay/alipay/notify` 发错签名的表单应得 400
- 真实通道：没有密钥，没联调过；上线前各用真钱走一单（见 `docs/payments.md`「上线要做的事」）

## Gotchas

- 回调里的金额与币种必须等于**建单时记录的**，不要信回调里别的任何字段；签名对了也要核金额，支付宝还要核 `app_id`、`seller_id`（别的商户的真实通知会带着合法签名被转发过来）。
- 支付宝待签串：排除 `sign`（验通知时再排除 `sign_type`）、空值不参与、按参数名升序、值不做 URL 编码；响应验签对**响应原文子串**签名，不能 JSON.parse 再 stringify。
- 金额一律整数分：`parseYuan` 不经过浮点（`0.29` 元不能变成 28 分）。
- 回调幂等靠订单状态（只有 `created → paid` 写权益与点数）；不要再加第二套去重表。
- 给通道的应答：支付宝必须是纯文本 `success`（否则按退避重试约 24 小时），Stripe 是 2xx；重复、未知订单、金额不符都回成功；只有入账本身出错（事务回滚）才回 500；验签失败 400。
- Stripe webhook 要用**原始请求体字节**验签，路由读 raw body 再解析；任何 JSON 重排都会让签名对不上。
- Stripe 默认按人民币收卡款（presentment CNY，结算 USD）；账户不能收 CNY 时改 `config.payment.stripe` 为 usd——订单里记的是实际扣款币种，别在前端写死 `¥`，用 `money()`。
- 退款有持久化锁（评审 B3）：`payment_events`；结果未知（网络错误、网关非 2xx、通道没说「确定没退成功」的失败码）必须先去通道后台核对再 `--manual`，别删表里的行绕过去。
- 非 2xx 的应答（哪怕正文是 JSON）一律按「结果未知」处理，不能当成明确失败。
- 告警 24 小时才通知一次；`node server/admin.mjs alerts` 看未解除的；`MAOMAO_ALERT_WEBHOOK` 只是占位，没配出站放行前不会真发出去。
- 付款链接只接受 https（支付宝 `qr_code`、Stripe 跳转地址服务端各校验一次，前端再校验）；mock 的假 Stripe 页是唯一例外（同源相对路径，且只在 mock 模式）。
- 生产不要设 `MAOMAO_PAYMENT=mock`：它带「模拟付款成功」接口，任何人都能给自己发码。
- 通票（`passEnabled`）默认关；预收未上线内容的合规问题 Shing 或法务确认前不要打开。
- 当面付官方定位是线下场景，卖线上数字商品有被风控降额 / 关停的风险（docs/payments.md「已知限制」）；Stripe 是退路。
- 前端浏览器回归 `scripts/ci/e2e-paywall.mjs`（CI 已加步骤）；本机用 `BASE=http://127.0.0.1:14527 node scripts/ci/e2e-paywall.mjs` 对远端预览跑（需要 `npm i --no-save playwright-core`）。
- 密钥只放 `*_FILE`（600 权限）或 `.env.*`；日志、审计、告警、报文里都不能有私钥、secret（测试检查了 stdout、`toString`、`inspect`、JSON、发给对端的请求）。
