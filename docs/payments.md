# 支付（XorPay 支付宝）接入说明

M3 把 stopmo-stickers 的 `app/payments/`（Python）移植成 Node 零依赖版。接口、签名、回调、查单、退款的**文档要点与原文位置**见 stopmo-stickers 的 `docs/xorpay.md`（2026-12-09 查阅 xorpay.com 官方文档整理的表格），这里不重抄，只写猫猫这边的差异、开关和上线要做的事。决策见 `docs/decisions.md` D12、D13。

## 文件对照

| stopmo-stickers（Python） | 猫猫（Node） | 说明 |
| --- | --- | --- |
| `payments/channels/base.py`（`PaymentChannel`、`ChannelError`、`InvalidNotification`、`Notification`…） | `server/payments/channel.mjs` | 接口原样保留；方法名按 JS 习惯：`create_payment`→`createPayment`、`verify_notify`→`verifyNotify`、`query_order`→`queryOrder`、`refund`、`manual_refund_steps`→`manualRefundSteps`、`notify_ack`→`notifyAck`。金额一律整数分，币种小写 |
| `payments/channels/xorpay.py`（`XorPayAlipay`） | `server/payments/xorpay.mjs` | 同样的签名顺序与错误映射。用 Node 内置 `fetch`（可注入，测试用）；`parsePrice` 不经浮点；secret 不进 `toString` / `inspect` / JSON |
| `payments/alerts.py` | `server/payments/alerts.mjs` | 余额不足、休眠 25 天、支付异常三类告警，存在 `ops_alerts` 表；原版的邮件换成 `onAlert` 回调 + 日志（没有邮件通道） |
| `tests/xorpay_fake.py`（httpx.MockTransport） | `server/payments/fake-xorpay.mjs` | 进程内假 XorPay；测试与开发预览共用 |
| `tests/test_xorpay.py` 的通道层用例 | `scripts/ci/payments.test.mjs`（12 条） | 业务层（订单、幂等入账、补单）的用例在 `scripts/ci/paywall.test.mjs` |
| `payments/xorpay.py`（stopmo 的订单业务） | `server/orders.mjs`、`server/store.mjs` | 猫猫没有账号与邮箱，业务模型不同（订单 → 激活码 → 设备），只借用了「验签 → 金额核对 → 幂等入账 → 回 success」的顺序与兜底查单思路 |

没有移植：微信通道（Shing 的 XorPay 微信渠道还没开通）、Stripe。`server/payments/channel.mjs` 与 `xorpay.mjs` 只 import 同目录和 `node:*`，可以整个拷走复用（测试里有一条检查）。

## 环境变量

| 变量 | 说明 |
| --- | --- |
| `MAOMAO_PAYMENT` | `off`（默认，没有通道：建单、回调都是 503，没有「模拟付款」入口）· `mock`（进程内假 XorPay，只给开发预览与测试）· `xorpay`（真实通道） |
| `XORPAY_AID`、`XORPAY_APP_SECRET` | `xorpay` 必填，缺了启动就报错。**只放远端 `~/dev/maomao/.env.*`，chmod 600，不进仓库、不进日志、不发到聊天里** |
| `XORPAY_API_BASE` | 可选，默认 `https://xorpay.com` |
| `MAOMAO_PUBLIC_URL` | 公网地址，用来拼每单的 `notify_url`（`<地址>/pay/xorpay/notify`） |
| `MAOMAO_TRUST_PROXY=1` | 在 Cloudflare 隧道后面时信任 `CF-Connecting-IP` 取客户端 IP（限频用；**只认这一个头**，`X-Forwarded-For` 可伪造）。Unix socket 上没有对端地址，不设就全站共用一个 IP——所以 `MAOMAO_PAYMENT=xorpay` 且监听 Unix socket 时不设会启动报错 |
| `MAOMAO_COOKIE_SECURE` | `MAOMAO_PUBLIC_URL` 是 `https://` 时默认开（cookie 带 `Secure`），显式设 `0` 才关；http 地址默认关 |
| `MAOMAO_ALERT_WEBHOOK` | **占位**：https URL，告警（24 小时节流后）会 POST `{kind, message}` 过去。没设就只有日志 `ops_alert` 和 `node server/admin.mjs alerts`。要用需先决定接哪里（Orca / Telegram / 邮件网关），并让宿主维护人放行该域名 tcp 443 出站 |
| `XORPAY_LAST_TXN_DATE` | 可选 `YYYY-MM-DD`，休眠告警的起点（之前已有交易时用） |

开发预览：`~/dev/maomao/.env.m3` 里 `MAOMAO_PAYMENT=mock`；页面付款框里会多一个「模拟支付成功（开发预览）」按钮，走的是和真实回调完全相同的验签与入账代码。

## 流程

```
POST /api/orders {plan, season|pack}   建单：按配置算金额，快照发放内容，调 createPayment，返回 qr / h5 链接 / 订单令牌
        │  PC：显示二维码图（真实通道是 xorpay.com/qr?data=…，由访客浏览器加载）；手机：按钮直接跳转 qr 拉起支付宝，再给 alipays:// 备用链接
        ▼
POST /pay/xorpay/notify                 验签 → 金额核对 → 按订单号幂等入账 → 回 200 success（异常记审计并告警，仍回 200）
GET  /api/orders/<订单号>               页面每 2 秒轮询（带订单令牌）：到点顺带 queryOrder 补单；已付款则领取并绑定本浏览器
服务端定时扫描                           创建后 30 分钟内每分钟、之后 24 小时内每小时对未决订单 queryOrder（回调丢失、用户关了页面）
```

## 上线要做的事（都不在 M3 范围，等 Shing 确认）

1. 把 XorPay 后台「应用配置」里的 aid 与 app secret 放进生产机 EnvironmentFile（`MAOMAO_PAYMENT=xorpay`、`MAOMAO_PUBLIC_URL`、`MAOMAO_TRUST_PROXY=1`）。
2. `POST /pay/xorpay/notify` 要能被 XorPay 从公网访问：如果站点前面有 Cloudflare Access，要为这一条路径单独建 Bypass（访问控制变更，需 Shing 确认）。不放行时回调进不来，只能靠补单查询兜底。
3. 出站放行 `xorpay.com:443`（建单、查单、退款），见 `docs/remote-dev.md` 末节的清单。
4. XorPay 余额先充值（平台费从余额扣，余额不足下单返回 `fee_error`，会触发告警）；确认支付宝走「当面付授权」还是「聚合A」（聚合A 的二维码要套 `alipays://` 前缀，`h5.scheme` 已经套好）。
5. 上线前用自己的支付宝付一单真钱，验证回调、查单、退款和 30 天休眠计时；用 `server/admin.mjs refund --order <订单号>` 退款。
6. 个人账户 30 天没有交易会被回收支付权限（休眠告警 25 天时提醒）。

## 已知限制

- 没有真实密钥，真实通道从未联调过；`xorpay.mjs` 的行为只对照官方文档与 stopmo 的实测经验，由假 XorPay 的测试保证。第一单真钱要留意：`info.qr` 的形态、`expires_in`/`expire_in` 字段名、回调 `pay_price` 的小数位。
- 退款只有运维命令，没有用户入口；同一季两个标签页同时付款，第二笔不会自动退款（两笔都入账、记审计并告警，人工退其中一笔，退哪笔都不会误撤另一笔的权益）。
- 退款有持久化防重锁：`node server/admin.mjs refund --order <订单号>`；结果未知（网络错误 / 网关非 2xx / 除 `order_error`、`price_error`、`sign_error` 外的失败码）会锁住，核对 XorPay 后台后用 `--manual` 收尾；`node server/admin.mjs alerts` 看未解除的告警（订单号只显示后 4 位），`node server/admin.mjs audit --suffix XXXX` 按后 4 位查完整订单号。
- XorPay 没有幂等键，`refund` 网络错误或网关非 2xx 视为结果未知，锁住，不自动重发。
- 付款二维码图由访客浏览器从 `https://xorpay.com` 加载：本机 `server.mjs` 与公网包 `deploy/server.mjs` 的 CSP `img-src` 都已放行。
