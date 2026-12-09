# 支付（支付宝当面付直连 + Stripe Checkout）

2026-12-09 Shing 定：国内收款**不做 ICP 备案、不走 XorPay**，用他的中国大陆公司支付宝签「当面付」，我们直连支付宝开放平台；结账页让用户自己选**支付宝**或 **Stripe（银行卡）**，价目是人民币，默认选中支付宝。决策与证据见 `docs/decisions.md` D23。

通道在 `server/payments/`，是一个**适配器注册表**（`index.mjs` 按环境变量登记，业务层按订单里记的通道名取）：

| 通道名 | 文件 | 做什么 |
| --- | --- | --- |
| `alipay_f2f` | `alipay_f2f.mjs` | 当面付：`alipay.trade.precreate` 出二维码 → 异步通知 RSA2 验签 → `alipay.trade.query` 补单 → `alipay.trade.refund` 退款 → `alipay.trade.close` 关单 |
| `stripe_checkout` | `stripe_checkout.mjs` | Checkout Session（按人民币标价）→ `Stripe-Signature` webhook 验签 → `sessions.retrieve` 补单 → `refunds` 退款 → `sessions.expire` 关单 |

两个通道都**零依赖**（Node 内置 `crypto` 与 `fetch`），接口命名对齐 stopmo-stickers 的 `app/payments/channels/base.py` 的 `PaymentChannel`（JS 驼峰）：`createPayment` / `verifyNotify` / `queryOrder` / `refund` / `manualRefundSteps` / `cancel` / `notifyAck` / `capabilities`，另有 `name`、`label`、`notifyPath`。`channel.mjs`、`money.mjs`、`alipay_f2f.mjs`、`stripe_checkout.mjs` 只 import 同目录和 `node:*`，可整个拷走复用（测试里有一条检查）。

> 与贴纸铺的对照：贴纸铺的 Python 版当面付适配器与支付方式选择器在本实现写成时（2026-12-09）还没落地（它的工作区 `stopmo-stickers-alipay`、分支 `feat/alipay-f2f` 当时只有调研文档提交）。本实现按支付宝官方文档写，字段命名对齐它现有的 `base.py`；它落地后再对照差异。

## 流程

```
结账框：选支付方式（默认支付宝）
POST /api/orders {plan, season|pack, method}   建单：按配置算人民币价目 → 按方式算扣款币种与金额 → 快照发放内容 → channel.createPayment
        │  支付宝：返回 qr（https://qr.alipay.com/…）→ PC 页面里自己画二维码（public/qrcode.js）；手机浏览器给「打开支付宝」按钮（跳转 qr 链接拉起 App），再给 alipays:// 备用链接
        │  Stripe：返回托管付款页地址 redirectUrl → 页面跳转过去，付完 Stripe 跳回 /?pay=return，页面按 localStorage 里的订单继续轮询
        ▼
POST /pay/alipay/notify   支付宝异步通知：RSA2 验签 → app_id / seller_id 核对 → 金额与币种核对 → 按订单号幂等入账 → 回纯文本 success
POST /pay/stripe/webhook  Stripe webhook：Stripe-Signature 验签（原始字节，5 分钟时间窗）→ 同上核对与入账 → 回 200
GET  /api/orders/<订单号>  页面每 2 秒轮询（带订单令牌）：到点顺带 queryOrder 补单；已付款则领取并绑定本浏览器
服务端定时扫描            创建后 30 分钟内每分钟、之后 24 小时内每小时对未决订单 queryOrder（回调丢失、用户关了页面）
```

## 价目与币种

价目全是**人民币（分）**，在 `server/config.json`（待 Shing 确认，`status: proposed`）。订单里的 `amount_cents` / `currency` 是**实际扣款**的金额与币种，回调与查单都按它核对：

- 支付宝当面付只收人民币。
- Stripe 默认也按人民币标价（`config.payment.stripe.currency = "cny"`）。Stripe 的 presentment currency 含 CNY，美国账户收 CNY 后结算成 USD，换汇费约 1%（证据与风险见 D23）。如果 Shing 的 Stripe 账户**不能对卡收 CNY**，把配置改成 `{"currency": "usd", "cnyPerUsd": 7.2}`：按汇率折算成美分（至少 50），页面会按同一个公式显示美元价，订单记美元。**这一点还没在真实账户上验证过**，上线前在 Stripe 测试模式建一个 `currency=cny` 的卡 Checkout Session 确认。

## 环境变量与密钥存放

`MAOMAO_PAYMENT`：`off`（默认；没有任何通道，建单 503，回调路径不存在，没有「模拟付款」入口）· `mock`（进程内假支付宝 + 假 Stripe，加开发用的「模拟付款成功」，只给开发预览与测试，**生产不要设**）· `alipay_f2f` / `stripe_checkout`（真实通道，逗号分隔可只开一个，别名 `alipay` / `stripe`）。真实通道缺密钥启动就报错并点名缺哪个；`xorpay` 会报「已移除」。

| 变量 | 说明 |
| --- | --- |
| `ALIPAY_APP_ID` | 支付宝开放平台应用的 APPID |
| `ALIPAY_SELLER_ID` | 收款账号 PID（`2088…`）。**必填**：precreate 带 `seller_id`，通知里的 `seller_id` 要和它核对，防止别的商户的真实通知被转发过来 |
| `ALIPAY_PRIVATE_KEY` / `ALIPAY_PRIVATE_KEY_FILE` | **应用私钥**（PKCS8 或 PKCS1，PEM 或开放平台工具导出的裸 base64） |
| `ALIPAY_PUBLIC_KEY` / `ALIPAY_PUBLIC_KEY_FILE` | **支付宝公钥**（开放平台「接口加签方式」里上传应用公钥后拿到的那把；不是应用公钥） |
| `ALIPAY_GATEWAY` | 可选。默认 `https://openapi.alipay.com/gateway.do`；沙箱 `https://openapi-sandbox.dl.alipaydev.com/gateway.do` |
| `STRIPE_SECRET_KEY` / `STRIPE_SECRET_KEY_FILE` | Stripe secret key（`sk_live_…` / `sk_test_…`） |
| `STRIPE_WEBHOOK_SECRET` / `STRIPE_WEBHOOK_SECRET_FILE` | webhook 签名密钥（`whsec_…`，Dashboard 里为 `/pay/stripe/webhook` 建 endpoint 后拿到；至少订阅 `checkout.session.completed`、`checkout.session.async_payment_succeeded`、`checkout.session.expired`、`charge.refunded`、`charge.dispute.created`） |
| `STRIPE_API_BASE` | 可选，默认 `https://api.stripe.com` |
| `MAOMAO_PUBLIC_URL` | 公网地址：拼每单的 `notify_url` 与 Stripe 的成功 / 取消地址；`https://` 开头时 cookie 默认带 `Secure` |
| `MAOMAO_TRUST_PROXY=1` | 在 Cloudflare 隧道后面时信任 `CF-Connecting-IP`（限频用，只认这一个头）；真实通道 + Unix socket 不设会启动报错 |
| `MAOMAO_COOKIE_SECURE` | 显式 `0` / `1` 覆盖 `Secure` 的默认值 |
| `MAOMAO_ALERT_WEBHOOK` | **占位**：告警（24 小时节流后）POST `{kind, message}` 的 https 地址；没设就只有日志与 `admin.mjs alerts`。要用先决定接哪里并让宿主放行出站 |

**密钥怎么存**（私钥、支付宝公钥、Stripe secret、webhook secret 一律不进仓库、不进日志、不发到聊天、不放命令行参数）：

1. 优先用 `*_FILE`：把密钥各放一个文件（例如生产机 `/etc/maomao/secrets/alipay-app-private.pem`，开发机 `~/dev/maomao/secrets/`），属主是运行服务的账户，**权限 `chmod 600`**；`*_FILE` 指向的文件如果组或其他人可读，服务拒绝启动。env 文件里只写 `ALIPAY_PRIVATE_KEY_FILE=/路径`。
2. 其次用 `EnvironmentFile`（systemd）或开发机的 `~/dev/maomao/.env.*`（`chmod 600`）直接写 `ALIPAY_PRIVATE_KEY=…`（多行 PEM 要把换行写成字面的 `\n`）。两种都设时文件优先。
3. 私钥丢了 / 泄露：在开放平台重新生成应用密钥对并上传新公钥，换文件重启；Stripe 在 Dashboard 里 roll key。
4. 测试用的密钥对是 `fake-alipay.mjs` 进程内现生成的，仓库里没有任何 PEM 私钥（`check-repo` 会拦）；`scripts/ci/fixtures/alipay-rsa2-vector.json` 只含 openssl 生成的**公钥**和签名样例。

## 测试与验证

- `scripts/ci/payments.test.mjs`：RSA2 签名与验签（含 openssl 独立生成的样例、改金额 / 改订单号 / 改状态 / 多参数 / 别人的密钥 / SHA1 / 缺字段 / 畸形 base64 / app_id、seller_id 不符的反例）、precreate / query / refund / close 的报文与错误映射、响应验签、Stripe 表单编码、webhook 验签（时间窗、轮换密钥、改 body、重排空白）、事件翻译、退款幂等、注册表与 `*_FILE` 权限检查、密钥不外泄。
- `scripts/ci/paywall.test.mjs`：两条路径的端到端（建单 → 回调 / 补单 → 领取 → 退款）、方式选择、美元回退、回调重复与丢失、金额币种核对。
- `scripts/ci/qrcode.test.mjs`：`public/qrcode.js` 与 Python `qrcode` 库逐格对比（248 个参考矩阵）。
- `scripts/ci/e2e-paywall.mjs`：真实 Chrome 里支付宝（二维码）与 Stripe（跳转、取消、返回）两条路径。
- **没有任何真实密钥**：真实通道从未联调。报文结构取自支付宝开放平台与 Stripe 官方文档的字段表；支付宝文档里的样例签名用的是文档自己的沙箱密钥，拿不到私钥无法复现，所以用 openssl 独立生成的 RSA2 样例证明待签串与签名格式一致。

## 上线要做的事（都不在 M3 范围，等 Shing 确认）

1. **支付宝**：确认商家平台（b.alipay.com）「产品中心」里**当面付已签约**；创建应用、上传应用公钥、拿到支付宝公钥；**接口加签方式用「公钥」模式**（本通道实现的是公钥模式；开放平台对部分新应用只允许「公钥证书」模式，若如此要另外加证书序列号 `app_cert_sn` / `alipay_root_cert_sn` 与根证书验证，是一个独立的小改动）。把 APPID、PID、两把密钥按上面的方式放到生产机。
2. **Stripe**：确认用哪个 Stripe 账户（贴纸铺 D17 的美国账户，还是另开）；在 Dashboard 为 `https://<公网地址>/pay/stripe/webhook` 建 endpoint、订阅上面列的事件；测试模式确认 CNY 卡收款与结算；Dashboard 里建议关闭「Adaptive Pricing」（我们按请求参数显式关了，账户级也关最稳）。
3. 入站：`POST /pay/alipay/notify` 与 `POST /pay/stripe/webhook` 要能被支付宝 / Stripe 从公网访问；站点前面有 Cloudflare Access 的话，为这两条路径单独建 Bypass（访问控制变更，需 Shing 确认）。不放行时回调进不来，只能靠补单查询兜底。
4. 出站：放行 `openapi.alipay.com:443` 与 `api.stripe.com:443`（建单、查单、退款），见 `docs/remote-dev.md` 末节的清单。
5. 上线前各用真钱走一单（支付宝一单、Stripe 一单），验证回调、查单、退款；用 `node server/admin.mjs refund --order <订单号>` 退款。
6. 告警出口（`MAOMAO_ALERT_WEBHOOK`）接到哪里要定。

## 已知限制与风险

- **当面付的定位**是线下场景收款；用来卖线上数字商品属于场景与签约信息不符，**可能被风控降额或关停**（stopmo-stickers 的 `docs/research/cn-payments.md` §2.5 同样提醒，不会因为换通道而变小）。企业账号的当面付额度是「无限制 / 长期有效」，不受个人账号单笔 1000 的限制。关停时用户还能走 Stripe。
- 支付宝 `trade_no` 只在付款后才有：订单的 `provider_ref` 由回调或查单补上，退款用它；回调与查单都没拿到之前（不可能已付款）为空。
- 预下单后没人扫码时 `alipay.trade.query` 返回「交易不存在」，按未付款处理，不是错误。
- Stripe 的 `payment_method_types: ['card']` 在较新的 API 版本里可能被拒（stopmo 的适配器注释提到 2026-11 起固定版本不再接受它）。若建单报错，把 `restrictToCard` 关掉（`StripeCheckout` 构造参数），改在 Dashboard 里只开卡。
- Stripe 对低价单固定费占比高：¥18 ≈ US$2.5，2.9% + $0.30 就是约 15%（数字来自 stopmo `docs/research/payment-fees.md`，以 Stripe 账单为准）。它是给没有支付宝的用户的第二选择。
- 退款只有运维命令，没有用户入口；同一季两个标签页同时付款，第二笔不会自动退款（两笔都入账、记审计并告警，人工退其中一笔，退哪笔都不会误撤另一笔的权益）。
- 退款有持久化防重锁：`node server/admin.mjs refund --order <订单号>`；通道自己也有幂等键（支付宝 `out_request_no`、Stripe `Idempotency-Key`）；结果未知（网络错误 / 网关非 2xx / 通道没说「确定没退成功」的失败码）会锁住，核对通道后台后用 `--manual` 收尾；`node server/admin.mjs alerts` 看未解除的告警（订单号只显示后 4 位），`node server/admin.mjs audit --suffix XXXX` 按后 4 位查完整订单号。
