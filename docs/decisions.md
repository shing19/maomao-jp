# 决策记录

每条：日期、决定、理由、证据或出处。状态为「提议」的条目是 worker 的推荐，**待 Shing 确认**后改成「已定」并写明确认日期。

## 2026-12-09 · M3-a 付费、激活码、点数（状态：提议，待 Shing 确认）

### D1 · 激活码是唯一账号，不收邮箱和手机

- 决定：激活码（16 位 Crockford Base32，约 80 位熵，库里只存哈希）同时承载季权益和点数余额；付款成功后发码并绑定创建订单的浏览器；换设备输入激活码；丢码用订单号找回。
- 理由：Shing 的约束（不做账号、不要邮箱手机）；码当作不记名凭证，所以要有设备上限与换绑限制防共享。
- 证据：[docs/state-charts/activation-and-devices.md](state-charts/activation-and-devices.md)。

### D2 · 设备与换绑数字（待确认）

- 决定：同时绑定设备上限 3；移除已绑设备每码滚动 30 天最多 3 次；60 天未使用的绑定自动释放；输入码同设备连续错 5 次冷却 15 分钟、同 IP 20 次/小时；订单号找回同 IP 10 次/小时，同订单号每天错 5 次锁 24 小时。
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

### D6 · 支付手续费按 1.8% 估算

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

### D11 · 发现：状态图里「找回显示明文激活码」与「库里只存哈希」矛盾（待 M3 决定）

- 问题：activation-and-devices.md 一边说库里只存激活码哈希，一边说订单号找回成功要「显示该订单对应的激活码」。只存哈希就无法再显示明文。M0 的表按「只存哈希」建（`codes.code_hash`）。
- 选项：A）找回时作废旧码、重新发一个新码并迁移权益与设备绑定（库里仍只有哈希，但换码后其他设备要重新输入）；B）额外存用服务端密钥 AES-GCM 加密的码密文，找回时解密显示（需要一把长期密钥，泄露库加密钥才等于泄露码）。推荐 A：不增加需要保管的密钥，找回本来就是低频应急；若 Shing 更看重「找回后原码继续可用」再选 B。该选择会改 `codes` 表，M3 开始前定。
