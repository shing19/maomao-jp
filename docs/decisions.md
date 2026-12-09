# 决策记录

每条：日期、决定、理由、证据或出处。状态为「提议」的条目是 worker 的推荐，**待 Shing 确认**后改成「已定」并写明确认日期。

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

### D6 · 支付手续费按 1.8% 估算（XorPay 部分已被 D16 取代）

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

### D11 · 发现：状态图里「找回显示明文激活码」与「库里只存哈希」矛盾（已定案，见 D12）

- 问题：activation-and-devices.md 一边说库里只存激活码哈希，一边说订单号找回成功要「显示该订单对应的激活码」。只存哈希就无法再显示明文。M0 的表按「只存哈希」建（`codes.code_hash`）。
- 选项：A）找回时作废旧码、重新发一个新码并迁移权益与设备绑定（库里仍只有哈希，但换码后其他设备要重新输入）；B）额外存用服务端密钥 AES-GCM 加密的码密文，找回时解密显示（需要一把长期密钥，泄露库加密钥才等于泄露码）。推荐 A：不增加需要保管的密钥，找回本来就是低频应急；若 Shing 更看重「找回后原码继续可用」再选 B。该选择会改 `codes` 表，M3 开始前定。

## 2026-12-09 · M3 付费墙、激活码、支付（状态：已实施；带「待确认」的数字在 server/config.json）

### D12 · D11 定案：服务端只存哈希，丢码找回 = 作废旧码并签发新码（10x PM，2026-12-09）

- 决定：激活码库里只存 SHA-256 哈希，**任何时候都不显示旧明文码**。丢码找回：用户输入支付订单号（支付宝账单里能查到）→ 校验订单已付款、未退款、不在冷却期 → 作废旧码、签发新码并绑定当前设备，旧码绑定的设备需要用新码重新激活。限频：每订单 24 小时成功 1 次，每 IP 每小时 10 次尝试；全程记审计日志（`audit_log`，只追加，不含码与令牌）。
- 实现上的取舍：
  - 「作废旧码、签发新码」是**就地换哈希**（`codes.code_hash` 改成新码的哈希），权益、点数、订单都挂在 `code_id` 上不用迁移；旧哈希不保留，旧码自然无法激活，回答与「码不存在」相同。旧码绑定的设备在同一事务里标记移除（原因 `recovery`，不计换绑次数）。
  - 付款到账时同样不生成明文：只放占位哈希（`codes.claimed_at` 为空），**领取**（持订单令牌的浏览器轮询到已付款）那一刻才生成真码、绑定设备、一次性返回明文。回调丢失靠 `query_order` 补单时也走同一条路。
  - 「解绑前保存码」「显示激活码」读本浏览器 localStorage 里发码时存的副本；没有副本时解绑要求粘贴保存的码，服务端用哈希比对。也就是**没出示过正确的码就解绑不了**——这比前端灰按钮更强，不依赖用户自觉。
  - 原提案「同订单号每天错 5 次锁 24 小时」改成「每订单成功冷却 24 小时」：不存在的订单号没有计数对象，错误次数只能算在 IP 上。
- 理由：不增加需要长期保管的加密密钥（备选 B：AES-GCM 密文可解出原码，库加密钥一起泄露才等于泄露码）；找回本来是低频应急，换码的代价（其他设备重新输入）可以接受。
- 风险（已知）：持有订单号的人可以作废别人的码并抢走权益，防线只有订单号的 60 位熵、IP 限速与 24 小时冷却，以及审计日志可事后追查。订单号会出现在付款页与支付宝账单里，用户应当像对待账单一样保管它。
- 证据：`scripts/ci/paywall.test.mjs`「找回 D12」四条（含旧码作废、旧设备失效、权益点数保留、库里无明文、冷却、IP 限速、未付款 / 不存在 / 已退款回答相同）。

### D13 · M3 实现的其余决定（其中关于 XorPay 的部分已被 D16 取代）

- **设备上限 3、换绑每码滚动 30 天 3 次、60 天未用自动释放：做成配置，待 Shing 确认**（`config.json` 的 `deviceLimit` / `rebind` / `staleDays`）。换绑计次包含「设备已满时移除别的设备」和「本机解绑」两种（只限制前者，解绑一下再让别人进就能绕过）；60 天自动释放与找回造成的移除不计次；同一浏览器从一个码换到另一个码，等于解绑原来的码，计入原码的换绑。限制只拦「移除」，已绑设备照常使用。
- **价格从配置读，用 docs/pricing.md 的推荐值，待 Shing 确认**：单季 ¥18（赠 50 点）、点数 ¥38/68/128 → 500/1000/2200 点。订单创建时把发放内容存成快照（`orders.grants_json`），之后改价改配置不影响已建订单。三季通票 ¥128（1200 点）/ ¥168（2500 点）做成 `passEnabled` 开关，**默认关**：第二季有明确上线日期之前不上架；打开后已上线的季直接解锁、未上线的季记为预付，已买单季再买通票补差价。预收未上线内容的合规问题 Shing 或法务确认前不要打开。
- **支付通道默认关**：`MAOMAO_PAYMENT` 未设置 = 没有通道（建单与回调都是 503，也不存在「模拟付款」入口）；`mock` 用进程内的假 XorPay（同一套签名、验签、解析代码）加开发用的「模拟付款成功」接口，只给开发预览与测试；`xorpay` 需要 `XORPAY_AID`、`XORPAY_APP_SECRET`，缺了直接报错退出，不静默降级。真实密钥只放远端 `~/dev/maomao/.env.*`。
- **回调**：验签失败 400；验签通过但金额不符 / 未知订单 / 放弃超过 7 天：不发放，记审计并告警，仍回 200（否则通道会无限重试，异常交给人处理）；入账出错 500（事务已回滚，等通道重试）。幂等靠订单状态：只有 `created → paid` 这一次迁移会写权益与点数。
- **补单**：页面轮询（间隔至少 5 秒）与服务端定时扫描（创建后 30 分钟内每分钟、之后 24 小时内每小时）都会对未决订单调用 `query_order`；查单不带金额，以订单创建时记录的金额入账（XorPay 的下单参数不可改）。
- **点数**：套餐走同一条支付流程，入账写 `points_ledger`（`purchase`，幂等键 `order:<id>:purchase`），只追加。退款按「买入额与当前余额取小」扣回，已消耗的不追回。
- **前端**：先用现有样式，不做视觉改动。第 1 季第 1 集是页面原来的视频（`/video/01.mp4`），其余集走 `/video/s<季>/e<集>/h264.mp4`；只有第 1 集有字幕与知识卡，其余集时间轴提示「还在制作中」。HEVC 优先尚未接入分集（M1 批产数据到位后再做）。二维码：真实通道用 XorPay 的 `/qr?data=` 图（由访客浏览器加载，文档规定）；mock 通道画一个明确标「模拟」的示意图，不是可扫的二维码。
- **没做**：退款的前端入口与「同一季重复付款第二笔自动退款」（只有运维命令 `admin.mjs refund`）；微信通道；Cloudflare Access 对 `/pay/xorpay/notify` 的 Bypass 与出站放行（上线动作，见 docs/payments.md）。
- 证据：`npm test` 146 条（M0 的 104 条 + 通道 12 条 + 付费墙 30 条）远端通过；远端预览加无头 Chrome 走完整流程的结果见 PR 描述。

### D14 · M3 评审修复（docs/review/m3-review.md，PR #20 的 B1–B8 与 R1–R5）

- **B1 权益按订单记录**：新表 `entitlement_grants(order_id, code_id, season, status)`，一个订单带来的每个季一行；`entitlements` 退成汇总（有未退款的 active grant 即 active，否则 prepaid，否则 refunded）。退一单只撤销这一单的 grant。同一季重复付款：两笔都入账，写 `duplicate_season_payment` 审计并告警，人工退其中一笔，退哪笔都不误撤另一笔。迁移 003 从旧的 `entitlements.order_id` 回填。
- **B2 切换激活码**：`activate` / `claimOrder` / `recoverByOrder` 三条路径统一走 `retireOnSwitch`：原码还有换绑额度才释放原绑定（计一次），额度用完保留。取舍：不选「永远不释放」，因为额度够时用户换码自助腾位是合理的、且受额度约束。
- **B3 退款防重**：`payment_events(order_no, kind='refund')` 持久化占位：requested / unknown / succeeded / manual。网络错误、网关非 2xx（`xorpay.mjs` 检查 `res.ok`，按 NETWORK 处理）→ unknown，锁住，再跑只会被拒，核对 XorPay 后台后用 `--manual` 收尾；HTTP 200 且 status 不是 ok 才算「明确失败」，删占位可重试；succeeded 但本站没写成：再跑只补本站状态；占位与检查在同一个 `BEGIN IMMEDIATE` 里，两个人同时跑只发一次请求。移植了 Python 版的 `REFUND_HINTS`（尤其 `order_error`）。
- **B4 回调验签**：先转 UTF-8 Buffer 比字节长度、校验 32 位十六进制，再 `timingSafeEqual`；畸形签名回 400 不是 500。
- **B5 领取**：(1) 只有 `GET` 会领取，HEAD 回 405；(2) **一次性明文码的可重取设计**：库里仍然没有明文也没有服务端密钥——码和首个设备令牌由订单令牌（浏览器独有，库里只有哈希）经 HMAC-SHA256 推出：`码 = HMAC(订单令牌, 订单号)`。首次领取后 `claimReplayMinutes`（默认 30，配置）内同一个订单令牌重试得到同一个码、同一个设备令牌，所以响应丢了、两个标签页并发都安全。**这 30 分钟只是服务端的拒绝策略，不是密码学边界**：窗口过后服务端不再给出，但任何持有订单令牌的人仍然可以离线算出同一个码，并用 `/api/activate` 激活（占一个新设备位）；码被找回换掉（`rotated_at`）之后推出的码才失效。所以前提与风险是：**订单令牌在找回换码之前等价于激活码**，泄露后果是静默的、不受限频（对比：持有订单号的人走 `/api/recover` 有 IP 限频与 24 小时冷却，且会让受害者的旧码失效、能被发现）；令牌是 128 位随机数，没法在线猜。缓解：前端领取成功后立即删 `jpl.order`（`alreadyClaimed` 且没有码副本时保留订单号到下次启动）、令牌只走 `X-Order-Token` 请求头（不进 URL 与日志）、CSP 挡注入脚本读 localStorage；设备令牌同样由订单令牌推出，所以 HttpOnly cookie 对「能读到 `jpl.order` 的 XSS」不再是屏障。**可选加固（留给 Shing 决定）**：在 HMAC 里掺服务端 pepper，窗口就成了真边界、令牌泄露在窗口外不再等于码泄露；代价是服务端要保管一个密钥，轮换会让窗口内的重取失效，与「服务端不保存任何密钥」的取舍相反。对 D12「任何时候都不显示旧明文码」而言，这是一处有边界（持有令牌、策略上 30 分钟）的例外；替代方案「服务端暂存明文或密文」会违背 D12 的出发点。(3) 领取结果区分 `attached`（权益加在已有码上）与 `alreadyClaimed`（码已被领走）；前端只在服务端明确 404 时才删 `jpl.order`，`alreadyClaimed` 时保留订单号并引导用订单号找回，断网 / 网关错误什么都不删。
- **B6 告警**：同一未解除告警 24 小时才通知一次（`ops_alerts.notified_at`），休眠检查每小时一次（`sweepTick`），坏日期忽略（并校验是合法日历日），回调与补单入账成功立即解除休眠告警。告警出口：默认写一行 stdout 日志 `ops_alert`（含正文），`node server/admin.mjs alerts` 查看未解除的告警；**占位**：设 `MAOMAO_ALERT_WEBHOOK`（https URL，收 JSON `{kind, message}`）会再 POST 过去——上线前要决定接 Orca / Telegram / 邮件网关，并让宿主维护人放行该域名 tcp 443 出站（服务账户默认不能出站），没放行时 POST 失败只记日志。
- **B7 写接口加固**：所有 `POST /api/*` 要求 `Content-Type: application/json`（否则 415）与同源 `Origin`（带 Origin 时必须与 `Host` 或 `MAOMAO_PUBLIC_URL` 同源，`Sec-Fetch-Site` 只能 same-origin / none，否则 403）；不带 Origin 的是非浏览器客户端，放行。`/pay/xorpay/notify` 豁免。`/api/orders` 每 IP 每小时 20 个新订单（复用与被拒不计），`/api/unbind` 每 IP 每小时 20 次失败。`server.mjs` 加 `X-Content-Type-Options`、`Referrer-Policy`、CSP（`img-src` 放行 `https://xorpay.com` 以加载二维码图）。**同步到 `deploy/server.mjs` 的 CSP 时要加同一条 `img-src`**。
- **B8 找回**：24 小时冷却按 `code_id` 计（`rate_events.key` 是哈希）；审计里存规范化订单号；IP 超限也记审计（`ip_limited`）。
- **R1 测试**：真并发测试改成 8 个独立进程同一时刻抢位（`scripts/ci/race.mjs`，去掉事务会红）；前端 `public/paywall.js` 有浏览器回归 `scripts/ci/e2e-paywall.mjs`（CI 已加步骤）；补了 `admin refund` 全部分支、回调与补单交错、未授权 `hevc`、B1–B8 各一条先红后绿的用例。
- **R2** `orders.currency` 与币种核对；回调 `provider_ref` 不一致 / 已被占用不再覆盖或 500（审计并告警，回 200）；查单 `expired` 落库（`orders.expired_at`）不再重复查；`sweepPending` 逐笔重读订单，定时器加 `running` 重入锁。**R3** `MAOMAO_PUBLIC_URL` 是 https 时 cookie 默认 `Secure`（显式 `MAOMAO_COOKIE_SECURE=0` 才关）；只信 `CF-Connecting-IP`，不信 `X-Forwarded-For`；`MAOMAO_PAYMENT=xorpay` 且监听 Unix socket 没设 `MAOMAO_TRUST_PROXY=1` 启动即报错。**R4** 前端 `api()` 的 `json` 永远是对象（断网 / 网关 HTML 不再 TypeError），付款链接只接受 `https:`（服务端 `createPayment` 也拒绝非 https 的 qr），订单复用要求未放弃、未过期、目标码一致，下载 URL 延迟释放。**R5** `readBody` 按字节累计、超限回 413；`cookieNamed` 锚定结尾；`xorpay.mjs` 校验 `expires_in`、路径参数编码、`queryOrder` / `refund` 检查通道启用与币种；**第 2 集起的字幕与知识卡走 `GET /api/data/s<季>/e<集>/{subs,cards,zh-top}.json`，权益校验与视频一致**（数据放 `$MAOMAO_DATA_DIR/data/s<季>/e<集>/`，不进仓库、不进 `deploy/site-files.json`）；两处文档漂移已修。
- **证据**：`npm test` 全过（见 PR #18 评论里的数字与每项对应的测试名）；远端预览加无头 Chrome 的 `e2e-paywall.mjs` 21/21。

### D15 · M3 复检（docs/review/m3-review.md 第四节）：N1 与 P3

- **N1 建单限频原子化**：`/api/orders` 的每 IP 限频原先是 check → `await` 通道 → record，通道有延迟时并发请求全部通过（实测 40 个并发下了 40 单）。改成 `limiter.reserve`：在 `await` 之前同步地「检查 + 预占一笔」（之间没有 await），最终没碰通道的请求（复用已有订单、被拒、通道抛异常）再 `release` 退回。并发 40 个只有 20 个能下单，通道只收到 20 次（`m3-recheck.test.mjs` 的【N1】已从 todo 转正式，另有 `paywall.test.mjs` 的并发用例覆盖被拒与出错退回）。复检测试文件 `scripts/ci/m3-recheck.test.mjs` 取自 m3-review 分支，已加进 `npm test`。
- **D14 措辞收紧（P3-1）**：30 分钟窗口只是服务端策略；持有订单令牌的人可以离线推出码，令牌在找回换码前等价于激活码——前提与风险已写进 D14 B5 和 `server/store.mjs` 的注释。
- **P3-2**：`unbind` 与 `activate` 的换绑额度用完（`limited`）也计入失败额度（`unbind_fail_ip`、`act_fail_dev/ip`），超限后直接 429，不再每次写审计。
- **P3-3**：领取回放时若请求已带别的码的有效设备 cookie，只返回码，不再下发首个设备的令牌（不会把刚换了码的浏览器悄悄切回原码）。
- **P3-4**：告警正文只放订单号后 4 位（告警会进日志和 webhook，订单号是找回凭据）；完整订单号用 `node server/admin.mjs audit --suffix XXXX` 从审计日志查。
- **P3-5**：退款只有 `order_error`、`price_error`、`sign_error` 视为明确失败（删占位可重试）；其他失败码（如 `alipay_api_error`）与网络错误一样锁住（`unknown`），人工核对后 `--manual`。
- **P3-6**：`deploy/server.mjs`（公网包）的 CSP `img-src` 已加 `https://xorpay.com`（公网包本身还没有付费 API，加上是为上线时不漏）。

### D16 · 国内收款改为支付宝当面付直连 + Stripe，结账页让用户选（Shing，2026-12-09；取代 D5/D6 里的 XorPay）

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
- **对其他部分的影响**：回调路径变成 `/pay/alipay/notify` 与 `/pay/stripe/webhook`；`orders` 新增 `payment_ref`、`redirect_url`（迁移 004），`orders.provider` 记通道名；出站放行改为 `openapi.alipay.com:443` 与 `api.stripe.com:443`；公网包 CSP 不再需要放行 `xorpay.com`；`public/qrcode.js` 加进静态白名单；D13 里「回调 / 补单 / 点数」的规则不变，但改为按订单通道取适配器、查单带金额与币种核对。
- **与贴纸铺对照（待办）**：贴纸铺的 Python 版当面付适配器与支付方式选择器在本决定写成时还没落地（它的工作区分支 `feat/alipay-f2f` 目前只有调研文档提交）；本实现的接口命名对齐它现有的 `channels/base.py`，它落地后需要对照字段命名、`Notification` 的映射与退款幂等的差异。
- 证据：`scripts/ci/payments.test.mjs`、`paywall.test.mjs`、`qrcode.test.mjs`、`e2e-paywall.mjs`（两条路径的真实 Chrome 回归）。
