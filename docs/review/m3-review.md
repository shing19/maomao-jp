# M3 独立代码与安全评审：付费墙、激活码、支付（PR #18，猫猫教室 #609）

- **评审对象**：PR #18（分支 `shing19/maomao-m3-paywall`，提交 `e93cd4e`，依赖 #17）
- **评审日期**：2026-12-09
- **评审方式**：只读代码审查 + 参照原 Python 实现（`stopmo-stickers/app/payments/`、`tests/test_xorpay.py`、`docs/xorpay.md`）+ 核对 XorPay 官方文档（`xorpay.com/doc/api.html`、`alipay.html`、`notify.html`、`query.html`、`refund.html`、`sign.html`）+ 本地只读脚本实测复现关键缺陷
- **总体结论**：**不建议直接合并**。整体架构清晰（零依赖、SQLite 事务串行、哈希存储、状态机基本完整），但存在 **8 项阻塞合并问题**（含权益误撤、换绑上限可无限绕过、重复退款风险、回调 UTF-8 签名 500 崩溃、一次性激活码丢失路径、休眠告警每分钟风暴与非法日期崩溃、CSRF / 建单无限频、多单找回绕过冷却）与 **5 项建议修复项**。

---

## 一、修复清单总览

### 必须修（阻塞合并 · 8 项）

| 编号 | 严重程度 | 维度 | 问题摘要 |
| --- | --- | --- | --- |
| **B1** | **P0 阻塞** | 支付/退款 | `fulfillTx` 覆盖 `entitlements.order_id`，退重复付款单或通票时会**误撤销另一笔已付订单的季权益** |
| **B2** | **P0 阻塞** | 激活码/防滥用 | 换绑频率限制（30 天 3 次）与「解绑前须出示码」可通过**切换到另一个激活码无限绕过** |
| **B3** | **P0 阻塞** | 支付移植/退款 | 退款丢失 Python 版 `payment_events` 持久化防重锁，网络超时后重跑 `admin.mjs refund` **可能重复退款**；非 2xx JSON 响应会误判为可重试失败 |
| **B4** | **P0 阻塞** | 支付回调 | `verifyNotify` 用字符串长度而非字节长度守卫 `timingSafeEqual`，恶意多字节 UTF-8 签名触发 `RangeError` 导致 **HTTP 500** |
| **B5** | **P0 阻塞** | 领取/状态机 | `HEAD /api/orders/:no` 触发 `claimOrder` 直接销毁一次性明文码；`GET` 首次领取丢包后前端误删 `jpl.order` 并谎称「权益已加到现有码」 |
| **B6** | **P1 阻塞** | 告警/休眠 | 休眠检查每 1 分钟跑一次且移除节流（满 25 天后每天轰炸 1,440 次）；非法 `XORPAY_LAST_TXN_DATE` 使定时任务每分钟崩溃；入账未解除休眠告警；生产无实际告警出口 |
| **B7** | **P1 阻塞** | 安全/限频 | `/api/*` 写接口缺失 `Origin` / `Content-Type` CSRF 校验；`POST /api/orders` 无限频可打爆 XorPay 下单接口；`POST /api/unbind` 无限频可写爆 `audit_log`；`server.mjs` 无安全响应头 |
| **B8** | **P1 阻塞** | 找回/审计 | 订单号找回 24 小时冷却按 `order_no` 而非 `code_id` 计数，同码多笔订单可交替绕过冷却；`audit_log.order_no` 记入未规范化输入导致漏查 |

### 建议修（非阻塞 / 上线前补齐 · 5 项）

| 编号 | 严重程度 | 维度 | 问题摘要 |
| --- | --- | --- | --- |
| **R1** | **P1 建议** | 测试质量 | 「双连接并发抢位」测试实际是同步顺序执行（删掉 `BEGIN IMMEDIATE` 仍全绿）；前端 `paywall.js` 零 CI 自动化测试；`admin.mjs refund` 异常路径、异步回调/补单交错、未授权 `hevc.mp4` 均漏测 |
| **R2** | **P2 建议** | 支付健壮性 | `orders` 缺 `currency` 列与币种核对；回调 `provider_ref` 不一致静默覆盖且冲突时会 500；查单返回 `expired` 未落库导致重复查 24 小时；`startSweeper` 缺重入锁与循环内陈旧快照 |
| **R3** | **P2 建议** | 部署防呆 | `MAOMAO_COOKIE_SECURE=1` 默认关且 `docs/payments.md` 漏写；`trustProxy` 退回可伪造 `X-Forwarded-For`；Unix socket 漏配 `MAOMAO_TRUST_PROXY=1` 会导致全站共享 `'local'` IP 引发全局 DoS |
| **R4** | **P2 建议** | 前端健壮性 | `paywall.js` 在断网/非 JSON 响应（`r.json === null`）时多处抛 `TypeError`；`qr` 链接未校验 `https:` 协议；订单 `reuse` 未校验 `abandoned_at` 和 `target_code_id` |
| **R5** | **P2 建议** | 细节加固 | `readBody` 字符拼接可能破坏跨包 UTF-8；`cookieNamed` 未锚定结尾；`xorpay.mjs` 的 `expires_in` / URL 编码 / `currency` 检查；M1 付费集字幕与知识卡 403 门控预留；文档与实现两处文案漂移 |

---

## 二、逐项详细评审

### 1. 支付回调（验签、常量时间、金额与币种、幂等与并发）

#### 已核实通过项
- **签名规则**：`server/payments/xorpay.mjs:30, 79, 99, 112, 120` 对照 XorPay 官方文档（`alipay.html`、`notify.html`、`query.html`、`refund.html`、`sign.html`），下单（`name+pay_type+price+order_id+notify_url+secret`）、回调（`aoid+order_id+pay_price+pay_time+secret`）、查单（`order_id+secret`）、退款（`price+secret`）的参数顺序、UTF-8 编码、纯 value 拼接与 MD5 小写 hex 均正确。
- **金额解析与核对**：`parsePrice`（`server/payments/xorpay.mjs:38-43`）基于正则与整数分运算，避免浮点误差；回调入账在 `settleOrder`（`server/store.mjs:120`）中严格比对 `o.amount_cents === amountCents`，不符时不发放、记审计、触发 `payment_anomaly` 告警并返回 `200 success` 防止通道无限重试。
- **单订单重复回调 / 乱序回调防重发**：`settleOrder` 与 `fulfillTx` 整体包在 `BEGIN IMMEDIATE` 事务内，仅在 `o.status === 'created'` 时迁移至 `'paid'`；已 `paid`、`claimed`、`refunded` 的订单再次收到回调一律返回 `duplicate`（不重复发码，且 `codes.created_by_order_id UNIQUE`、`points_ledger.idem_key UNIQUE` 构成数据库层双保险）。

#### 发现问题

##### [B4 · P0 阻塞] `verifyNotify` 用字符串长度而非字节长度校验 `timingSafeEqual`，多字节 UTF-8 签名引发 HTTP 500
- **证据**：`server/payments/xorpay.mjs:100-101`
  ```js
  const want = sign(f.aoid, f.order_id, f.pay_price, f.pay_time, this._secret);
  const got = f.sign.trim().toLowerCase();
  if (want.length !== got.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(got))) throw new InvalidNotification('sign_error');
  ```
  `want.length` 与 `got.length` 是 UTF-16 码元长度，而非 `Buffer` 字节长度。本地实测传入 `sign = '中'.repeat(32)`（`.length === 32`，UTF-8 字节长 `96`）时，`crypto.timingSafeEqual` 直接抛出 `RangeError [ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH]: Input buffers must have the same byte length`。该异常不是 `InvalidNotification`，穿过 `server/orders.mjs:61-65` 直达 `server/api.mjs:202`，向外部返回 **HTTP 500** 并触发 `api_error` 日志（攻击者可用极低成本制造大量 500 告警噪音）。
- **严重程度**：**P0（阻塞合并）**
- **改法**：先构造 UTF-8 Buffer 并比对字节长度（同时校验 32 位十六进制格式）：
  ```js
  const a = Buffer.from(want, 'utf8'), b = Buffer.from(got, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) throw new InvalidNotification('sign_error');
  ```
  并在 `scripts/ci/payments.test.mjs` 增加 `'中'.repeat(32)` 的回归测试。

##### [B1 · P0 阻塞] `fulfillTx` 的 `ON CONFLICT DO UPDATE` 覆盖 `entitlements.order_id`，退重复单或通票会误撤销另一笔有效订单的季权益
- **证据**：`server/store.mjs:93-96` 与 `server/store.mjs:166`
  ```sql
  -- store.mjs:94
  INSERT INTO entitlements (code_id, season, status, order_id) VALUES (?, ?, ?, ?)
  ON CONFLICT (code_id, season) DO UPDATE SET
    status = CASE WHEN entitlements.status = 'active' THEN 'active' ELSE excluded.status END,
    order_id = excluded.order_id,
    updated_at = ?
  -- store.mjs:166
  UPDATE entitlements SET status = 'refunded', updated_at = ? WHERE order_id = ? AND status IN ('active', 'prepaid')
  ```
  本地实测复现两条真实资金路径：
  1. **单季升级三季通票**：用户先买 S1（Order #1，¥18），`entitlements(S1).order_id = 1`；再买通票补差价（Order #2），`fulfillTx` 将 S1 的 `order_id` 覆盖为 `2`。若后续退 Order #2，`refundOrder` 把 S1 改为 `refunded`，用户**实付且未退的 Order #1 季权益被一并撤销**（实测 `remainingSeasons: [], o1Status: 'paid'`）。
  2. **同季双标签页重复付款**：按 `docs/payments.md:54`「同一季两个标签页同时付款，第二笔不会自动退款（会按已解锁处理，需要人工退）」，Order #2 到账时覆盖了 S1 的 `order_id = 2`；运维按文档对第二笔执行 `admin.mjs refund` 后，**用户直接失去 S1 权限**，即便 Order #1 仍为 `paid`。
- **严重程度**：**P0（阻塞合并）**
- **改法**：
  1. `ON CONFLICT` 中若原权益已是 `active`，**禁止覆盖 `order_id`**（`order_id = CASE WHEN entitlements.status = 'active' THEN entitlements.order_id ELSE excluded.order_id END`）；
  2. 在 `fulfillTx` 写入季权益前检查目标码是否已对同一 `season` 持有 `active` 权益，若是则记 `audit_log`（`duplicate_season_payment`）并触发 `ANOMALY_KIND` 告警，提示人工退该笔重复单（且由于未覆盖 `order_id`，退第二笔时不会误撤第一笔权益）；
  3. 对「已买单季再补差价买通票」场景，通票的 `grants.seasons` 仅包含尚未拥有的季（或在退款逻辑中检查该码是否仍有其他未退款订单覆盖同一季）。

##### [B5 · P0 阻塞] `HEAD /api/orders/:orderNo` 触发 `claimOrder` 销毁一次性明文码；首次领取丢包后前端丢失订单号并误报提示
- **证据**：
  - `server/api.mjs:210, 222`：`const get = req.method === 'GET' || req.method === 'HEAD';` 且 `if (!tail && get) run(pollRoute(req, res, orderNo), res, p);`。`pollOrder` 内部调用有不可逆写副作用的 `claimOrder`（生成明文码、写入哈希、将订单置为 `claimed`，此后永不再返回明文）。任何 `HEAD /api/orders/:no` 请求都会消费掉这一次领取机会，且 Node HTTP 层丢弃响应体，导致明文码永久消失。
  - `public/paywall.js:142, 170`：即便走正常 `GET`，若浏览器首次轮询触发 `claimOrder` 后在响应抵达前断网/关闭标签页（对应 `activation-and-devices.md:89`「刚发码时关页面」），再次打开页面轮询得到 `{ status: 'claimed', fresh: false, code: null }`，`paywall.js:142` 直接执行 `ls.del('order')` 并展示「权益已经加到你现有的激活码上」。此时浏览器既没有拿到 `Set-Cookie`（未激活），又没看到激活码，连 `localStorage` 里用于找回的订单号也被删掉了。
  - 同理，两个标签页并发轮询同一订单时，后到的标签页拿到 `code: null`，无法像 `activation-and-devices.md:103` 所期望那样展示提示或保留订单号。
- **严重程度**：**P0（阻塞合并）**
- **改法**：
  1. `server/api.mjs:222` 严格限制只允许 `GET`（更佳：将只读查询 `GET /api/orders/:no` 与有状态变更的领取 `POST /api/orders/:no/claim` 拆分）；
  2. `claimOrder` 返回中显式区分 `attached: true`（订单创建时已绑定 `target_code_id`，确实加购到已有码）与 `alreadyClaimed: true`（本单曾签发新码但此前已被领走）；
  3. 前端收到 `alreadyClaimed` 时：若 `ls.get('code')` 已有本地副本（另一标签页已存）可直接展示；若无副本且未激活，**不要静默删除 `orderNo`**，而是展示订单号并引导用户一键用订单号找回（换发新码）。

##### [R2 · P2 建议] 币种未入库核对、`provider_ref` 覆盖冲突、查单 `expired` 未标记、`sweepPending` 缺重入锁
- **证据**：
  - `server/migrations/001_init.sql:8-23` 与 `server/orders.mjs:68`：`orders` 表没有 `currency` 字段，`handleNotify` 未将 `n.currency` 传入 `settleOrder` 核对（当前虽只有 CNY，但未来加海外渠道会成隐患）。
  - `server/store.mjs:92`：`provider_ref = COALESCE(?, provider_ref)`，若回调的 `aoid` 与建单记录不同会静默覆盖且不审计 `provider_ref_mismatch`（原 Python `app/payments/__init__.py:245-246` 有审计）；若回调携带另一笔订单已占用的 `aoid`，会撞 `orders.provider_ref UNIQUE` 约束导致 HTTP 500 触发 XorPay 6 次重试。
  - `server/orders.mjs:88`：查单返回 `expired` 时不更新本地状态，`sweepPending` 会继续每分钟/每小时查该单直到满 24 小时。
  - `server/orders.mjs:97-103` 与 `server/index.mjs:35`：`sweepPending` 预先查出最多 50 笔订单后串行 `await queryNow`，若前面几笔网络超时（每笔 10 秒）总耗时超过 1 分钟，下一分钟的 `setInterval` 会并发重入；且循环中传给 `queryNow` 的 `o` 是陈旧快照（已被回调支付的订单仍会发出多余的 `query2` 请求）。
- **严重程度**：**P2（建议修）**
- **改法**：新迁移给 `orders` 补 `currency TEXT NOT NULL DEFAULT 'cny'` 并在 `settleOrder` 校验币种与 `provider_ref`（冲突走异常审计并返回 200）；查单返回 `expired` 时落库标记避免重复扫单；`startSweeper` 加 `running` 布尔锁并在 `queryNow` 内使用条件更新 `last_query_at`（参考 Python `_claim`）及重读订单状态。

---

### 2. 与原 Python 实现的移植对照（`fee_error` 降级、告警、30 天休眠提醒、退款路径）

对照 `stopmo-stickers/app/payments/{xorpay.py,alerts.py,__init__.py,channels/xorpay.py}`：

| 能力 | Python 原版 | Node 移植版（PR #18） | 差异与结论 |
| --- | --- | --- | --- |
| `fee_error` 下单降级与告警 | 返回友好文案提示换卡 + `audit(checkout_error)` + `ops_alerts` + 邮件（24h 节流）+ 下次下单成功自动解除 | 返回 `503 unavailable` + `log('checkout_failed')` + `ops_alerts` + 下次下单成功自动解除 | **缺审计记录**（`checkout_failed` / `query_fee_error` 未写 `audit_log`）；**缺实际告警通知与节流** |
| 30 天休眠提醒（25 天阈值） | worker 每小时跑 `periodic_check`，`emailed_at` 24h 节流；回调入账立即 `resolve(DORMANT)`；`strptime` 校验 `XORPAY_LAST_TXN_DATE` | `startSweeper` **每 1 分钟**跑 `checkDormancy`、**无节流**；入账未 `resolve(DORMANT)`；正则未校验合法日历日 | **严重回归（B6）**：每天刷 1,440 次告警；非法日期每分钟抛 `RangeError` |
| API 退款防重与人工退款 | `payment_events(refund:<oid>)` 事务占位：`requested` → 网络出错改 `unknown` 永久阻断重发（409），仅明确失败删占位可重试；附 `REFUND_HINTS` 中文排障提示 | `server/admin.mjs:18-33` 无任何占位锁，网络出错返回 `unknown` 且不落库不记审计，二次执行会重发退款 API；无 `REFUND_HINTS` | **严重回归（B3）**：存在重复退款风险 |
| `order_exist` 重试 | `MAX_NEW_ATTEMPTS = 3` 换后缀重试 | 不重试，直接作废订单返回 503 | 可接受（猫猫用 60 位随机 `order_no`，碰撞概率极低） |
| 重复付款处理 | 第二笔付款标红告警待人工退款，不覆盖首笔归属 | 未检测同季重复付款，且 `ON CONFLICT` 覆盖 `entitlements.order_id` | **严重缺陷（B1）** |

#### 发现问题

##### [B3 · P0 阻塞] 退款丢失持久化防重锁，网络超时后二次执行可能重复向 XorPay 退款
- **证据**：`server/admin.mjs:18-33` 对比 `stopmo-stickers/app/payments/xorpay.py:244-266` 与 `docs/payments.md:55`。
  - XorPay `POST /api/refund/{aoid}` 没有幂等键，且支持同一订单最多 50 次部分退款。
  - `server/admin.mjs:26-28` 捕获 `ChannelError` 时仅返回 `{ status: 'unknown', ... }`，**没有在数据库中留下任何占位或 `audit_log`**。运维若误判失败重跑 `admin.mjs refund --order <no>`（或两人同时执行），会再次发请求给 XorPay。
  - 同时 `server/payments/xorpay.mjs:66` 未检查 HTTP 响应状态码（`res.ok`），若 Cloudflare/网关返回 HTTP 500/502 JSON 响应（不含 `status: 'ok'`），`refund()` 会返回 `{ ok: false, status: 'failed' }`（被当作明确业务失败而非 `NETWORK` 未知结果），进一步放大误重试风险。
- **严重程度**：**P0（阻塞合并）**
- **改法**：
  1. 新增 `refund_attempts`（或通用 `payment_events`）表，主键 `order_no`，在调 `channel.refund()` 前用事务插入 `status = 'requested'`；
  2. 在 `xorpay.mjs:_call` 检查 `!res.ok` 时抛 `ChannelError(NETWORK, 'http_' + res.status)`；
  3. 捕获 `ChannelError` 时将占位更新为 `status = 'unknown'` 并写 `audit_log`，后续调用直接拒绝（提示人工核对后使用 `--manual`）；仅渠道返回明确业务错误（HTTP 200 且 `status !== 'ok'`）才删除占位并写 `audit_log`；
  4. 补充 `REFUND_HINTS`（尤其 `order_error` 说明：补单入账但 XorPay 侧非 `success` 状态时 API 不可退，须人工退）。

##### [B6 · P1 阻塞] 30 天休眠告警每分钟狂刷、非法日期导致定时任务崩溃、生产缺告警触达
- **证据**：
  - `server/index.mjs:34-40`：`startSweeper` 按 `sweepEveryMinutes: 1`（每分钟）执行 `checkDormancy`。`server/payments/alerts.mjs:13-19` 删除了 Python 版 `emailed_at` + `ALERT_EMAIL_HOURS` 节流逻辑，导致满 25 天后**每分钟**触发一次 `raiseAlert`、`count++`、stdout 日志和 `onAlert` 回调（每天 1,440 次）。
  - `server/payments/alerts.mjs:31`：`if (/^\d{4}-\d{2}-\d{2}$/.test(lastTxnDate)) cands.push(Date.parse(lastTxnDate + 'T00:00:00Z'));`。本地实测 `lastTxnDate = '2026-99-99'` 时正则通过、`Date.parse` 返回 `NaN`、`Math.max` 返回 `NaN`，第 41 行 `new Date(NaN).toISOString()` 直接抛 `RangeError: Invalid time value`，每分钟触发 `sweep_error`。
  - `server/orders.mjs:68-74, 90-92`：付款入账成功未调用 `resolveAlert(db, DORMANT_KIND, now)`（原 Python `xorpay.py:150-151` 在回调入账时立刻解除）。
  - `server/index.mjs:26`：`apiFromEnv` 未传 `onAlert`，`server/admin.mjs` 也没有查看未解除告警的子命令；一旦生产遇到 `fee_error` 或支付异常，告警只沉在 `ops_alerts` 表中无人察觉。
- **严重程度**：**P1（阻塞合并）**
- **改法**：
  1. `ops_alerts` 增加 `notified_at` 字段，在 `raiseAlert` 中实现默认 24 小时节流（同一未解除告警冷却期内只累加 `count`，不重复触发 `onAlert` / 刷屏日志）；
  2. `startSweeper` 中休眠检查改为每小时一次（而非每分钟）；
  3. 校验 `const ts = Date.parse(lastTxnDate + 'T00:00:00Z'); if (Number.isFinite(ts) && new Date(ts).toISOString().startsWith(lastTxnDate))` 过滤无效日期；
  4. `handleNotify` 与 `queryNow` 收到 `paid` 时立即 `resolveAlert(db, DORMANT_KIND, now)`；
  5. `server/admin.mjs` 增加 `alerts` 子命令输出活跃告警，并预留环境变量/Webhook 挂载 `onAlert`。

---

### 3. 激活码（只存哈希、熵与格式、暴力猜码、设备上限/换绑绕过、订单号找回）

#### 已核实通过项
- **只存哈希**：数据库 `codes.code_hash`、`devices.token_hash`、`orders.token_hash` 均只存 SHA-256 哈希；领取前用 `sha256('pending:' + uuid)` 占位；服务端日志、错误处理、`audit_log` 均未打印激活码明文或设备/订单令牌。
- **熵与格式**：`ALPHABET` 为 32 字符 Crockford Base32（去除 `I/L/O/U`），`b & 31` 无模偏差；激活码 16 位 = 80 bit 熵，订单号 12 位 = 60 bit 熵，设备/订单令牌 128 bit 熵；`normalizeCode` 容错 `O→0`、`I/L→1` 并严格校验字符集与长度。
- **清 Cookie 防绕过**：清掉 `maomao_device` cookie 后服务端绑定仍占名额，无法通过清 cookie 突破 3 台设备上限。
- **激活暴力猜码防护**：`POST /api/activate` 有同浏览器（`maomao_vid` 5 次/15 分钟）与同 IP（20 次/小时）双层滑动窗口限频；码不存在/已吊销/未领取/格式错统一返回 `400 { status: 'invalid' }`，超限期间继续提交不延长冷却。

#### 发现问题

##### [B2 · P0 阻塞] 换绑频率限制（30 天 3 次）与「解绑前须出示码」可通过切换激活码无限绕过
- **证据**：`server/store.mjs:213`（`activate`）、`server/store.mjs:143`（`claimOrder`）、`server/store.mjs:253`（`recoverByOrder`）。
  ```js
  // server/store.mjs:212-213
  // 这台浏览器原来绑在别的码上：先把那条绑定移除（计入原来那个码的换绑），再用新令牌绑到这个码
  if (live) db.prepare("UPDATE devices SET removed_at = ?, removed_reason = 'self' WHERE id = ?").run(iso(now), live.id);
  ```
  此处移除 `live`（浏览器原绑定的 Code A）时，**既没有检查 Code A 的 30 天换绑配额 `rebindUsage(db, live.code_id, ...)`，也没有要求出示 Code A 明文**。
  本地实测复现完整绕过链：
  1. Code A 绑满 3 台（d1/d2/d3）且 30 天 3 次换绑已用尽（此时踢人或解绑均被拒 `status: 'limited'`）；
  2. d1 使用任意另一个有效激活码 Code B（如一张低价点数包码或小号废码）调用 `POST /api/activate` → `store.mjs:213` 无条件将 d1 从 Code A 移除，Code A 变为 `2/3`（空出 1 位）；
  3. 第 4 台新设备 d4 用 Code A 调用 `POST /api/activate` → 因 `active.length === 2 < 3`，不触发 `rebindUsage` 检查直接激活成功（实测 `{ blocked: 'limited', switchToB: 'ok', d4OnCodeA: 'ok' }`）；
  4. 重复步骤 2–3 可用 1 个额外码实现 **Code A 无限次换绑**，使 30 天 3 次换绑防共享机制完全形同虚设；且同样路径也存在于 `claimOrder`（第 143 行）与 `recoverByOrder`（第 253 行）。
- **严重程度**：**P0（阻塞合并）**
- **改法**：当浏览器带着已有 `deviceToken` 切换到另一个码（`activate` / `claimOrder` / `recoverByOrder`）时，**不要静默移除原码的设备绑定**（仅发放新码的新 `deviceToken` 覆盖浏览器 cookie，让原码的旧绑定保留占位，走正常的满额移除/60 天自动释放规则，与用户清 cookie 行为一致）；若业务执意在切码时自动释放原码绑定，则必须先校验 `rebindUsage(db, live.code_id, rebind, now).left > 0`，配额不足时不释放原码绑定（或拒绝切换）。

##### [B8 · P1 阻塞] 订单号找回 24 小时冷却按 `order_no` 计而非按 `code_id` 计（多单可绕过），且审计 `order_no` 未规范化
- **证据**：
  - `server/store.mjs:245, 255`：
    ```js
    const last = db.prepare("SELECT MAX(at) AS at FROM rate_events WHERE scope = 'recover_ok' AND key = ?").get(norm).at;
    ...
    db.prepare("INSERT INTO rate_events (scope, key, at) VALUES ('recover_ok', ?, ?)").run(norm, now);
    ```
    本地实测复现：同一激活码下有 2 笔已付订单（如单季 Order #1 + 点数包 Order #2），用 Order #1 找回后 Order #1 进入 24h 冷却（`limited`），但立即用 Order #2 找回返回 **`ok`**，成功重置全部设备并签发新码。此外 `rate_events.key` 存了明文订单号，与 `002_payments.sql:21`「key 一律是哈希」的注释不符。
  - `server/api.mjs:121-122`：
    ```js
    const orderNo = typeof j.order_no === 'string' ? j.order_no.toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 12) : null;
    audit(db, { action: 'recover', outcome: r.status, orderNo: r.status === 'not_found' ? null : orderNo, ... });
    ```
    用户若输入容错字符（如 `O`/`I`/`L`），`recoverByOrder` 内部经 `normalizeCode` 转成 `0`/`1` 并找到订单，但 `audit_log.order_no` 写入了**未规范化的原串**，后续按规范订单号查询审计会漏掉该记录。
  - 另外，IP 超限被拒（`server/api.mjs:117`）直接返回 429，未记入 `audit_log`（与 D19「全程记审计日志」略有偏差）。
- **严重程度**：**P1（阻塞合并）**
- **改法**：
  1. `recover_ok` 冷却同时按 `code_id` 键控（`limiter.keyOf('recover_code:' + c.id)`），杜绝同码多单交替绕过冷却，并保持 `rate_events.key` 全表哈希化；
  2. `recoverByOrder` 返回规范的 `orderNo: o.order_no`，`recoverRoute` 写入 `audit_log` 时使用 `r.orderNo`；
  3. 对 IP 超限触发点至少记一次审计（或记录 `outcome: 'ip_limited'`）。

---

### 4. 视频权限（路径穿越、Range、HEVC/H.264、Cookie 过期与缓存）

#### 已核实通过项
- **路径与编码门控**：`server/api.mjs:20, 172-200, 207` 使用 `new URL(req.url, 'http://x').pathname` 先规范化 `..`、`%2e%2e`、`\` 与 query string，再用严格正则 `/^\/video\/s([1-9]\d?)\/e(\d{2})\/(h264|hevc)\.mp4$/` 提取整数季、集和编码，`h264` 与 `hevc` 走完全一致的 `decide()` 鉴权，不能通过切换编码源或路径穿越绕过；静态白名单 `routes` 严格限定于 `deploy/site-files.json`，无法读取 `MAOMAO_DATA_DIR` 或数据库文件。
- **Range / HEAD / 撤销即时生效**：`decide()` 在 `fs.stat` 与 `parseRange` 之前执行，无权益的 `GET`、`HEAD`、合法/非法/越界 `Range` 均返回 `403` + `Cache-Control: private, no-store` + `Vary: Cookie`；退款、解绑、被踢、找回作废旧设备后，下一次 Range 请求立即得到 403。
- **Cookie 过期**：`Max-Age=31536000`，过期后浏览器停止发送 cookie，返回 403 需重新激活。

#### 发现问题 / 风险提醒
- **M1 付费集字幕与知识卡门控尚未建立（见 [R5]）**：`docs/state-charts/content-access.md` 不变量 1 要求「任一季第二集及以后的视频、**字幕片段和知识卡**都得到 403」。当前只有 S01E01 的 `data/subs.json`、`data/cards.json` 在 `deploy/site-files.json` 白名单里；后续 M1 批产合入第 2 集及以上字幕/卡片数据时，**严禁**放进 `deploy/site-files.json` 静态直出，必须走同款 `decide()` 鉴权接口。
- **付费视频响应 `Cache-Control: private, no-cache`（`server/api.mjs:191`）**：虽带 `Vary: Cookie` 且无 `ETag` 不会命中 304，但 `no-cache` 仍允许浏览器将加密前视频分片写入本地磁盘缓存；如对公用电脑解绑后残留缓存敏感，可收紧为 `private, no-store`（权衡重复拖动重拉带宽）。
- **未授权 `hevc.mp4` 缺少显式测试（见 [R1]）**：`scripts/ci/video-access.test.mjs:76-91` 仅对默认 `h264` 断言了 403，建议同时覆盖 `hevc`。

---

### 5. 状态图不变量与测试有效性审计

#### 5.1 三张状态图不变量逐条对照

| 状态图 | 不变量 | 覆盖情况 | 缺陷 / 缺口 |
| --- | --- | --- | --- |
| **内容 1** | 付费集视频、字幕片段、知识卡 403，仅第 1 集免费 | 视频已测（`video-access.test.mjs`、`paywall.test.mjs`） | 未显式测未授权 `hevc.mp4`；第 2+ 集字幕/知识卡门控未实现也无测试 |
| **内容 2** | 同一订单无论确认几次，只解锁一次、发码加点一次 | 已测重复回调与顺序补单（`paywall.test.mjs:100-152`） | 未测回调与 `queryNow` 真实**异步交错并发**；同季双订单重复付款后退款会误撤权益（**B1**） |
| **内容 3** | 即将推出季无购买按钮；通票预付季上线即看 | 后端已测（`paywall.test.mjs:234-270`） | **无前端 CI 自动化测试**验证「即将推出无购买按钮」 |
| **内容 4** | 付款确认中刷新/关闭重开不生成第二单、结果一致 | 后端已测 `reuse`（`paywall.test.mjs:185-202`） | **无前端刷新恢复测试**；首次领取响应丢包后刷新会丢码丢单号（**B5**） |
| **激活 1** | 已确认订单恰好一码一次权益 | 已测（`paywall.test.mjs:74-152`） | 同内容 2 |
| **激活 2** | 设备不超上限；并发抢最后一位恰好一个成功 | 已测（`paywall.test.mjs:333-382`、`backend.test.mjs:190-209`） | **跨连接并发测试为假并发（R1）**；切码可绕过换绑上限（**B2**） |
| **激活 3** | 复制/勾选前「确认解绑」灰；解绑后码可重用 | 后端已测必须带码解绑（`paywall.test.mjs:403-418`） | **前端按钮禁用规则无 CI 自动化测试**；切码绕过「出示原码才能解绑」（**B2**） |
| **激活 4** | 未付费浏览器在解锁页和页脚都能找到「输入激活码」 | 后端已测免下单激活（`paywall.test.mjs:321-331`） | **前端两处入口无 CI 自动化测试** |
| **激活 5** | 码/订单号错误文案一致；超限继续提交不延长冷却 | 已测设备冷却与找回 IP 冷却（`paywall.test.mjs:420-452, 539-553`） | 未测激活 IP 冷却期间提交不延长冷却 |
| **激活 6** | 找回后旧码与旧设备立即失效、权益点数保留、库无明文 | 已测（`paywall.test.mjs:476-502`） | 第 488 行只断言旧码 `400`，未逐字对比「码不存在」响应体 |
| **激活 7** | 每订单 24h 最多成功找回 1 次；拒不改码；超限不延长 | 已测单订单冷却（`paywall.test.mjs:516-537`） | **同码多笔订单可绕过 24h 冷却（B8）** |
| **点数 1–3** | 账本守恒非负、首 token 前失败全退、扣费不超预扣 | 已在 `backend.test.mjs:74-154` 测试 | 点数 4–5（自带 Router、草稿保留）属 M4 |

#### 5.2 「出错时不会失败」的假测试与关键漏测 [R1 · P1 建议]
- **证据**：
  1. **假并发测试**：`scripts/ci/paywall.test.mjs:347-357` 与 `scripts/ci/backend.test.mjs:201-208` 宣称测试「两个数据库连接（两个进程）同时抢最后一个位：BEGIN IMMEDIATE 保证恰好一个成功」，但代码写法是：
     ```js
     const r = [activate(d1, { code, deviceLimit: 2 }), activate(d2, { code, deviceLimit: 2 })].map((x) => x.status).sort();
     ```
     `activate()` 是完全同步的 JS 函数，数组求值先执行完 `d1`（含提交），再执行 `d2`——**即便删除 `server/store.mjs:25` 的 `BEGIN IMMEDIATE`，这两条测试依然 100% 通过！**
  2. **测试残留无效代码**：`scripts/ci/paywall.test.mjs:370` 写了 `const gone = [a, b, c].filter(async () => true);`（`filter` 收到 Promise 恒为真，属于无作用残留）。
  3. **前端零 CI 覆盖**：`scripts/ci/e2e.mjs` 仅启动未配 `MAOMAO_DATA_DIR` 的静态模式，M3 新增的 275 行 `public/paywall.js` 无任何自动化回归（PR 描述仅手工跑过一次无头 Chrome）。
  4. **高风险分支零测试**：`server/admin.mjs:refund` 的 `--manual` / 网络错误 `unknown` / 通道返回 `failed`；`server/orders.mjs:queryNow` 收到 `fee_error` 与 `expired`；`server/index.mjs:startSweeper`；多字节 UTF-8 签名；回调与 `queryNow` 异步并发交错。
- **严重程度**：**P1（建议修；修复 B1–B8 时强烈建议一并补齐回归测试）**
- **改法**：用 `node:worker_threads` 或双子进程真实竞争写入（或用显式 `BEGIN IMMEDIATE` 挂起写锁验证竞争方串行等待），删除第 370 行无效 `filter`，在 `e2e.mjs` 增加 `MAOMAO_PAYMENT=mock` 下的关键浏览器断言（即将推出无购买按钮、解绑前按钮禁用、刷新恢复订单、输入码入口），并为 B1–B8 各补一条会先红后绿的回归测试。

---

### 6. 其他安全问题（CSRF、Cookie 属性、SQL 注入、错误处理泄露、前端安全）

#### 已核实通过项
- **SQL 注入**：全部 SQL 均使用 `?` 参数化绑定，无字符串拼接 SQL，无 SQL 注入面。
- **密钥与错误处理防泄露**：`server/api.mjs:202` 异常只返回 `{ error: 'internal' }`，日志只记 `route` 与 `e.name`；`XorPayChannel` 将 `_secret` 设为不可枚举属性并覆写 `toString` / `inspect`，不泄密钥。

#### 发现问题

##### [B7 · P1 阻塞] 缺失 CSRF `Origin`/`Content-Type` 校验、`POST /api/orders` 与 `/api/unbind` 无 IP 限频、`server.mjs` 无安全响应头
- **证据**：
  1. **CSRF**：`server/api.mjs:38` 的 `readJson` 不验证 `Content-Type: application/json`，路由层也不校验 `Origin` / `Sec-Fetch-Site`（对比原 Python 版明确对非回调写接口校验 `Origin`，见 `stopmo-stickers/docs/xorpay.md:44`）。虽然 cookie 为 `SameSite=Lax`，但同一根域名下其他子站（如 `*.shing19.cc` 其他项目）属于 **same-site**，浏览器会携带 `SameSite=Lax` cookie 发送 `text/plain` 简单 `POST` 表单或 `no-cors` fetch，直接跨源命中 `POST /api/activate`（强行替换受害者会话并消耗原码换绑）、`POST /api/orders`、`POST /api/recover`。
  2. **接口无限频（资金与磁盘 DoS）**：`POST /api/orders`（`server/api.mjs:128-136`）无任何限频，未认证攻击者可高频建单，持续向 `https://xorpay.com/api/pay/{aid}` 发真实下单请求（易触发 XorPay/支付宝风控封禁）并撑爆 `orders` 表；`POST /api/unbind`（`server/api.mjs:100-109`）无限频且每次请求均写 `audit_log`，可写爆磁盘。
  3. **缺少安全响应头**：`deploy/server.mjs:24-26` 配了 `X-Content-Type-Options: nosniff`、`Referrer-Policy` 与 `Content-Security-Policy`（含 `frame-ancestors 'none'`），但实际挂载 M3 付费墙 API 的 `server.mjs` 一条安全头都没设——而 `public/paywall.js` 将明文激活码与 `orderToken` 存在 `localStorage` 中，缺失 CSP 和点击劫持防护会放大 XSS / iframe 风险。
- **严重程度**：**P1（阻塞合并）**
- **改法**：
  1. 对所有 `/api/*` 的 `POST` 强制要求 `content-type` 以 `application/json` 开头，并校验请求头 `origin`（存在时必须与 `host` 或 `MAOMAO_PUBLIC_URL` 同源）及拒绝 `sec-fetch-site: cross-site`；仅对 `/pay/xorpay/notify` 豁免；
  2. 为 `POST /api/orders` 增加 IP 限频（如 20 次/小时，复用 `reuse` 命中可放宽或单独配额），为 `POST /api/unbind` 增加设备/IP 错误限频；
  3. 在 `server.mjs` 与 `server/api.mjs` 统一补齐安全响应头（注意后续同步到 `deploy/server.mjs` 时，`img-src` 需放行 `https://xorpay.com` 以加载 XorPay 二维码图）。

##### [R3 · P2 建议] `MAOMAO_COOKIE_SECURE` 与 `MAOMAO_TRUST_PROXY` 部署防呆不足
- **证据**：
  - `server/index.mjs:26`：`secureCookie: env.MAOMAO_COOKIE_SECURE === '1'`，默认关闭，但 `docs/payments.md` 环境变量表与「上线要做的事」清单完全漏写了 `MAOMAO_COOKIE_SECURE=1`，上线极易漏配导致 HTTPS 站点下 cookie 无 `Secure` 标志。
  - `server/api.mjs:45`：
    ```js
    const ipOf = (req) => (trustProxy ? String(req.headers['cf-connecting-ip'] ?? String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim()) : '') || req.socket?.remoteAddress || 'local';
    ```
    (a) `trustProxy=true` 时，若 `cf-connecting-ip` 缺失会回退到客户端可伪造的 `x-forwarded-for` 首个 IP；(b) 若走 Unix socket 部署且漏设 `MAOMAO_TRUST_PROXY=1`，`req.socket.remoteAddress` 为 `undefined`，全站访客共用 `'local'` IP，单人刷 10 次找回或 20 次错码即可让全站用户被限频 1 小时。
- **严重程度**：**P2（建议修）**
- **改法**：当 `MAOMAO_PUBLIC_URL` 以 `https://` 开头时默认启用 `secureCookie`（除非显式 `MAOMAO_COOKIE_SECURE=0`）；`trustProxy=true` 时仅信任 `cf-connecting-ip`；`MAOMAO_SOCKET` + `MAOMAO_PAYMENT=xorpay` 且未设 `MAOMAO_TRUST_PROXY=1` 时启动报错或告警；补全 `docs/payments.md`。

##### [R4 · P2 建议] 前端 `public/paywall.js` 空指针异常、`qr` 协议校验与订单复用条件
- **证据**：
  - `public/paywall.js:121, 142, 187, 203, 217, 252`：当 `api()` 因断网返回 `{ status: 0, json: null }` 或网关返回 502 HTML（`json: null`）时，直接访问 `r.json.status` / `r.json.error` / `r.json.retry_after` 抛出未捕获 `TypeError`。
  - `public/paywall.js:130` 与 `server/payments/xorpay.mjs:84-85`：未校验 `qr` 必须以 `https://` 开头（异常或被污染的 `localStorage['jpl.order']` 注入 `javascript:` 链接时点击将触发脚本执行）。
  - `server/orders.mjs:25`：订单 `reuse` 未检查 `o.abandoned_at === null` 且未检查 `o.target_code_id === (session?.codeId ?? null)`（用户先建单后激活旧码再点支付，会复用无 `target_code_id` 的旧单导致额外发一个新码而非累加到已有码上）。
  - `public/paywall.js:162`：`a.click()` 后同步立即调用 `URL.revokeObjectURL(a.href)`，在部分 Safari 版本上可能导致下载失败。
- **严重程度**：**P2（建议修）**
- **改法**：统一用 `r.json?.status` 等可选链并给出网络异常重试提示；在 `xorpay.mjs` 和 `paywall.js` 校验 `qr` 为合法 `https:` URL；`createCheckout` 的 `reuse` 条件增加 `o.abandoned_at === null && o.target_code_id === (session?.codeId ?? null)`；延迟 `setTimeout(() => URL.revokeObjectURL(...), 1000)` 释放下载 URL。

##### [R5 · P2 建议] 输入解析、通道参数与文档一致性加固
- **证据**：
  - `server/api.mjs:33-37`：`readBody` 用 `body += c` 直接字符串拼接 Buffer 分片（跨包多字节 UTF-8 会变乱码，且 `body.length` 按字符数而非字节数计）；超限时 `req.destroy()` 立即断连，外层 `notifyRoute` 无法送出 `413`。
  - `server/api.mjs:24`：`cookieNamed` 正则 `(?:^|;\s*)${name}=([A-Za-z0-9_-]{1,64})` 未锚定结尾 `(?=$|;)`。
  - `server/payments/xorpay.mjs:80, 87, 112, 118`：`expires_in` 未校验 `Number.isFinite(n) && n > 0`（非法值导致 `iso(NaN)` 抛异常）；`this.aid`、`providerRef` 拼入 URL 路径未用 `encodeURIComponent`；`queryOrder` 与 `refund` 未检查 `this.configured` 与 `currency === 'cny'`。
  - `docs/state-charts/content-access.md` 不变量 1 要求付费集字幕和知识卡同样返回 403，后续 M1 批产切勿将第 2+ 集数据加入 `deploy/site-files.json`。
  - 文档漂移：`docs/state-charts/activation-and-devices.md:11` 仍写设备令牌「写 HttpOnly cookie，同时镜像到 localStorage」（实际 HttpOnly cookie 无法镜像，仅激活码明文副本存 localStorage）；`docs/decisions.md:15` D2 仍写「同订单号每天错 5 次锁 24 小时」（D19 已改为每订单成功冷却 24 小时）。
- **严重程度**：**P2（建议修）**
- **改法**：`readBody` 改用 `Buffer[]` 按字节计数并在返回 413 前 `res.end()`；`cookieNamed` 加结尾锚定；补齐 `xorpay.mjs` 参数与有限数校验；同步修正两处文档表述。

---

## 三、复现验证记录（只读执行）

在本地分支 `shing19/maomao-m3-paywall`（`e93cd4e`）通过 `node --experimental-sqlite` 只读验证：
1. `verifyNotify` 传入 `sign = '中'.repeat(32)` → 复现 `RangeError [ERR_CRYPTO_TIMING_SAFE_EQUAL_LENGTH]`（**B4**）。
2. Code A 绑满 3 台且耗尽 3/3 换绑配额后，原设备激活 Code B → Code A 空出名额，第 4 台设备直接激活 Code A 成功（**B2**）。
3. 同码先买 S1（Order #1）再买通票（Order #2），退 Order #2 → `entitledSeasons` 变空，`Order #1` 仍为 `paid`（**B1**）。
4. `checkDormancy` 传入 `lastTxnDate: '2026-99-99'` → 复现 `RangeError: Invalid time value`（**B6**）。
5. 同码下 2 笔已付订单（Order #1、Order #2），用 Order #1 找回后立即用 Order #2 找回 → 返回 `ok`，绕过 24 小时冷却（**B8**）。
6. 现有自动化套件 `npm test`：147/147 通过（但在上述 B1–B8 场景下全部绿灯，未拦截上述缺陷）。

---

## 四、复检：PR #18 修复提交 `33dabc3`（B1–B8、R1–R5）

- **复检对象**：PR #18（分支 `shing19/maomao-m3-paywall`，提交 `33dabc3`，已 rebase 到它之上）
- **复检日期**：2026-12-09
- **方式**：重读修复相关的全部代码（`server/store.mjs`、`orders.mjs`、`api.mjs`、`admin.mjs`、`payments/*`、迁移 003、`public/paywall.js`、`public/app.js`）；跑 `npm test`（修复后 169 条全绿）；新写 8 条反例 / 变体测试（`scripts/ci/m3-recheck.test.mjs`，已加进 `npm test`）；对 R1 做了变异验证（把 `store.tx()` 改成不开事务，8 进程并发抢位测试变红）
- **结论**：**13 项里 12 项已修、1 项部分修（B7：CSRF 已修，建单限频有并发绕过，即 N1）。没有发现修复引入的 P0 或回归。建议 N1 修掉再合并**——N1 修法很小（几行），不涉及设计变更。其余新发现都是 P3，可合并后跟进。

### 4.1 逐项结论

| 编号 | 结论 | 证据 |
| --- | --- | --- |
| **B1** 退一单撤销另一单的季 | **已修** | `entitlement_grants` 按订单一行，`recomputeEntitlement` 只看未退款的 grant，`refundOrder` 只置本单 grant 为 refunded 再重算（`store.mjs:121-130、186-200`）。反例测试【B1 全排列】：单季 A、同季重复单 B、通票 C 三单，**6 种退款顺序 × 每步** 检查第 1 季（有任何一单在就可看，`/api/me` 与视频一致）、第 2 季（只来自通票 C，随 C 退而撤销）；全退才 403。迁移 003 把旧 `entitlements.order_id` 回填成 grant。 |
| **B2** 三条切换码路径受换绑配额约束 | **已修** | `activate`、`claimOrder`、`recoverByOrder` 三处都调 `retireOnSwitch`（`store.mjs:70-73`）：原码 `rebindUsage.left > 0` 才释放（记一次 `self`），额度用完则保留原绑定占着位。我追了每条路径：`activate` 的 full / limited 提前返回发生在 retire 之前，失败不扣额度；找回时同码设备已被先全部移除，`liveDevice` 为空，是空操作；领取回放分支不换绑也不腾位。唯一「不计额度」的释放是 `recovery` / `stale`，是设计（D19、60 天）。开发者的测试【B2】三条路径各有断言（我读过，不是空断言）。 |
| **B3** 退款不会重复 | **已修** | `payment_events(order_no, kind)` 唯一占位，与「是否已有占位」在同一个 `BEGIN IMMEDIATE` 里；`xorpay.mjs` 检查 `res.ok`（网关非 2xx → NETWORK → `unknown` 锁住）；通道返回非 ok 才删占位可重试；`succeeded` 但本站没写成时再跑只补站内状态。反例测试【B3 并发】：同一进程 `Promise.all` 两个 `refund`，通道只收到 **1** 次退款请求，另一个得到 `locked`。残留见 N4（P3）。 |
| **B4** 畸形签名 400 | **已修** | 先转 Buffer 比字节长度并要求 32 位十六进制（`xorpay.mjs`）。反例测试【B4 变体】：`'😀'×16`、`'中'×32`、尾部零宽字符、`z×32`、`\0×32`、`%×32`、**重复 `sign` 字段**（后者生效）全部 400；大写合法十六进制仍 200（宽容）。超长（>8 KiB）请求体回 413，不是 500。 |
| **B5** 领取 | **已修（设计可接受，有边界说明，见 4.2）** | HEAD 回 405、只有 GET 领取（`api.mjs`）；码与设备令牌由订单令牌 HMAC 推出；窗口 `now - claimed_at <= 30 分钟`，边界测试：恰好 30:00 内含，30:00.001 起不给；找回后（`rotated_at`）、设备已移除后不再推出；区分 `attached` / `alreadyClaimed`；前端只在 404 才删订单、断网什么都不删。 |
| **B6** 告警 | **已修** | 休眠检查改为每小时一次（`sweepTick` + `state.running` 防重入），同一告警 24 小时只通知一次（`notified_at`），坏日期校验为合法日历日且不崩，入账立即解除休眠告警；告警出口：日志 `ops_alert` + `admin.mjs alerts` + `MAOMAO_ALERT_WEBHOOK` 占位。注意：生产**仍然没有真实告警出口**，要上线前决定（开发者已在 D21 与 docs 里写明，不是遗漏）。 |
| **B7** CSRF / 限频 / 响应头 | **部分修 → 见 N1** | CSRF 部分**已修**：所有 `POST /api/*` 要求 `application/json`（415）与同源 `Origin`（403）；变体测试【B7 变体】：`Origin` 为 `https://maomao.example.evil.com`、`null`、子域、`Sec-Fetch-Site: same-site`、`text/plain`、`application/json-patch+json`、`/abandon`、`/api/dev/mock-pay` 全部被拒，同源通过。`server.mjs` 的安全头已加。**限频部分有缺陷**：`/api/unbind` 的失败限频有效；`/api/orders` 的每 IP 限频先 `check`、`await` 通道下单、**再 `record`**，并发请求全部通过检查（N1）。 |
| **B8** 找回冷却按 code_id | **已修** | `coolKey = keyOf('recover_code:' + c.id)`，事务内先查后写；审计 `order_no` 取规范化值；IP 超限也记审计。开发者测试覆盖同码两单交替找回。 |
| **R1** 测试质量 | **已修** | 真并发 8 进程（变异验证：`tx()` 去掉事务会变红）；`e2e-paywall.mjs` 已进 CI（CI 结果见 4.5）；`admin refund` 各分支、B1–B8 各有测试。 |
| **R2** 币种 / `provider_ref` / expired / 重入锁 | **已修** | `currency` 列与核对、`provider_ref_mismatch` / `provider_ref_conflict` 不发放不 500、`expired_at` 落库、`running` 重入锁。 |
| **R3** 部署防呆 | **已修** | https 公网地址 cookie 默认 `Secure`；只认 `CF-Connecting-IP`；xorpay + Unix socket 缺 `MAOMAO_TRUST_PROXY=1` 启动即报错；`docs/payments.md` 已补。 |
| **R4** 前端健壮性 | **已修** | `api()` 的 `json` 永远是对象；付款链接 `httpsUrl`、服务端 `createPayment` 也拒绝非 https；订单复用要求未放弃 / 未过期 / 目标码一致。 |
| **R5** 解析与文案、第 2–24 集字幕与知识卡 | **已修** | 反例测试【数据 变体】（季 1 有权益、季 2 无）：自己买的季 `e24` 200；别季（有文件 / 没文件）**都是 403**，不泄露文件是否存在；`e25`、`e00`、未上线季 404；`%00` 后缀、路径规范化后落到同一个已授权路径（无穿越）；匿名第 1 集放行（文件没做回 404）、第 2 集 403；HEAD 受同样校验；静态白名单 `deploy/site-files.json` 只含第 1 集的 `data/*.json`，第 2 集起的数据不在白名单里。 |

### 4.2 重点问题回答

**Q1 退一单不撤销另一单的季？** 是。见 B1 的 6 种排列测试；同时核对了点数：退款扣回额取「本单买入与当前余额取小」，同码多单时余额是共享的，退一单会占用另一单买的点数余额，这是 `docs/payments.md` 已写明的规则，不是缺陷。

**Q2 三条切换码路径都受换绑配额约束？** 是（见 B2）。我另外试了几种绕法都没成功：用领取回放把 cookie 换到别的设备行（原设备行仍占位，没腾出位置）；失败的激活（full / limited）不扣额度。

**Q3 退款不会重复？** 在 XorPay 无幂等键的前提下，已做到：请求前持久占位、未知结果锁住、两个并发执行者只发一次请求、通道明确拒绝才允许重试。

**Q4 畸形签名 400？** 是（B4 变体测试）。

**Q5 B5 新设计安全吗？窗口内订单令牌泄露的后果？** 总体**可接受**，但 D21 的描述需要更精确（P3-1）。分析：
- 持有 `订单号 + 订单令牌` 的人，窗口内（首次领取后 30 分钟）可以拿到**明文码 + 和受害者同一个设备令牌**（测试【B5 泄露】：窃取方浏览器拿到的 cookie 与受害者相同，共用同一个设备行，不占新位，能看付费集）。受害者不会察觉（码没变）。
- 窗口只是**服务端的拒绝策略，不是密码学边界**：码 = HMAC(订单令牌, 订单号)，任何持有令牌的人在窗口外照样能离线算出同一个码，并用 `/api/activate` 激活（占一个新设备位）。测试同样断言了这一点。所以「窗口过后只能走订单号找回」只对**没有令牌的人**成立；对令牌持有者，令牌等价于激活码，直到找回换码（`rotated_at` 之后推出的码不再匹配库里的哈希）。
- 这不比既有的 D19 更糟：持有订单号的人本来就能 `POST /api/recover`，拿到新码、踢掉所有设备。差别是：找回有 IP / 冷却限频且会让受害者的旧码失效（受害者能发现），而令牌推导是**静默的、无限频的**。令牌是 128 位随机数，没法在线猜。
- 令牌的暴露面：`jpl.order`（localStorage）在领取成功后立即删除；`alreadyClaimed` 无码副本时保留到下次启动（`done: true`，下次 `boot` 删除）；令牌走请求头 `X-Order-Token`，不进 URL、不进日志（`reqFields` 不含头）。CSP `script-src 'self'` 挡住注入脚本读 localStorage。
- 另一个副作用：设备令牌也由订单令牌推出，所以 `HttpOnly` cookie 对「能读到 `jpl.order` 的 XSS」不再是屏障（和明文码 `jpl.code` 镜像本来就在 localStorage 里是同一等级）。
- **建议（可选，非阻塞）**：HMAC 的密钥里掺一个服务端 pepper（`HMAC(pepper‖token)`），窗口就成了真边界、令牌泄露在窗口外不再等于码泄露；代价是服务端要保管一个密钥且轮换会让窗口内的重取失效，与 D21「服务端不保存任何密钥」的取舍相反，所以留给 Shing 决定。不做的话，把 D21 的「窗口过后不再推出」改成「窗口过后服务端不再给出；令牌持有者可离线推出，令牌等同于激活码，领取成功后前端即删」即可。

**Q6 CSRF 与限流？** CSRF 已修（B7 变体测试）；限流：激活失败、解绑失败、找回有效；**建单限频有并发绕过（N1）**。

**Q7 找回冷却按 code_id？** 已修（B8）。

**Q8 第 2–24 集字幕与知识卡按权益校验？** 是（R5 数据测试，含 24 集边界与跨季）。

### 4.3 复检新发现

#### N1 · P1（建议合并前修）`/api/orders` 每 IP 限频先查后 `await`，并发请求全部绕过
- **证据**：`api.mjs` `createOrderRoute`：`limiter.check(...)` → `await createCheckout(...)`（向 XorPay 下单，真实网络往返数百毫秒）→ 之后才 `limiter.record(...)`。同一 IP 的并发请求都在第一个 `record` 之前通过了 `check`。
- **复现**：反例测试【N1】（`scripts/ci/m3-recheck.test.mjs`，标了 `todo`，不影响 CI）：把假通道的 `createPayment` 加 200 ms 延迟，同一 IP 并发 40 个 `POST /api/orders`，上限是 20 —— 实测 **40 个全部 200，向 XorPay 发了 40 次下单**，0 个 429。这正是 B7 要防的「打爆 XorPay 下单接口 / 撑大 orders 表」，现在用并发就能绕过（顺序请求有效，所以开发者的测试没发现）。
- **改法**：预占额度：在 `await` 之前就 `limiter.record`（同步，和 `check` 之间没有 `await`），复用已有订单、被拒（`rejected` / `unavailable` 之外未碰通道的情况）时再 `limiter.reset` 回一笔或把 `record` 挪到 `createCheckout` 内部真正发请求之前。修好后把测试里的 `todo` 去掉。
- **严重程度**：P1（单 IP 一分钟内能造出任意多笔 XorPay 订单与 orders 行，XorPay 侧还会产生订单与可能的限流 / 风控）。修法很小，建议合并前修。

#### P3 级观察（可合并后跟进）
- **P3-1** D21 / `store.mjs` 注释对「窗口」的描述过强，见 Q5。
- **P3-2** `unbind` 的 `limited`（换绑额度用完）与 `activate` 的 `rebind_limited` 每次请求都写一行 `audit_log` 且不计入任何限频；已持有有效设备 cookie 与码的用户（或其 cookie 被盗者）可以无限制地刷这两个接口把审计表写大。B7 里「只记失败」只对 `invalid` 成立。建议这两种结果也计入 `unbind_fail_ip` / `act_fail_ip`，或审计合并去重。
- **P3-3** 回放会重设 cookie：窗口内某个旧标签页的轮询重取，会把浏览器的 `maomao_device` 改回首个设备的令牌（设备仍在线时）——用户若刚用别的码激活并且原绑定因额度用完被保留，会被悄悄切回原码。窗口只有 30 分钟，影响小。可在回放时若请求已带有效的、属于别的码的 cookie 就不再下发设备令牌。
- **P3-4** 告警正文含订单号（`payment_anomaly`、`duplicate_season_payment`），会进 stdout 日志 `ops_alert` 并经 `MAOMAO_ALERT_WEBHOOK` 发往第三方；订单号是 D19 的找回凭据。建议告警里只放订单号的后 4 位，完整号用 `admin.mjs alerts` 查。
- **P3-5** 退款：通道返回 HTTP 200 但 `status` 非 ok（例如 `alipay_api_error`）被当作「明确失败，删占位可重试」。XorPay 文档对该码是否可能已部分处理没有明说；保守做法是只把 `order_error`、`price_error`、`sign_error` 视为明确失败，其余与网络错误同样锁住。
- **P3-6** `deploy/server.mjs`（公网包）的 CSP 还没加 `img-src https://xorpay.com`，开发者已在 D21 / `docs/payments.md` 写明「上线时同步」，上线检查单别漏。

### 4.4 复检执行记录
1. `npm test`（修复提交）：169/169 通过；加入复检测试后 177 条：176 通过、0 失败、1 todo（N1）。
2. 反例 / 变体测试：【B1 全排列】【B3 并发】【B4 变体】【B5 泄露】【B5 边界】【B7 变体】【数据 变体】7 条通过（即这些点没有找到缺陷）；【N1】复现缺陷。
3. R1 变异验证：把 `store.tx()` 改成不开事务，【激活2 真并发】变红（改动已还原，未提交）。
4. `node scripts/ci/check-repo.mjs` OK。
5. 前端 `e2e-paywall.mjs` 需要 Google Chrome，本机没跑，以 CI 结果为准（见 4.5）。

### 4.5 能否合并
- **PR #18：建议先修 N1 再合并**（B1–B8、R1–R5 本身都已修好，没有发现修复引入的 P0 / 回归）。N1 修好、去掉 `todo` 后可直接合并；P3 项可作为合并后的待办。
- **CI 结果**：PR #20（含 #18 的修复提交 + 本复检）`ci-gate` 通过，其中「付费墙浏览器回归」（`e2e-paywall.mjs`，Google Chrome + 真实 `server.mjs`）一步成功，即前端部分以 CI 为准已验证。
