# /api/health 与后端存储

`GET /api/health` 回答「服务活着、数据库已迁移到最新、视频文件在不在」。后端存储是 `node:sqlite`（决策 D13），表结构按 `docs/state-charts/` 设计。

## Sub-features

- `/api/health`：库可读且 `schema_migrations` 的版本等于代码里最新迁移 → 200 `{ok:true, db:"ok", schema_version, schema_latest, video:{hevc:N}}`；否则 503 `{ok:false}`。`Cache-Control: no-store`；响应里没有任何路径
- 启动：配了 `MAOMAO_DATA_DIR` 才挂载 API，并自动迁移；数据库路径 `MAOMAO_DB`，缺省 `$MAOMAO_DATA_DIR/maomao.sqlite`；不配则 `server.mjs` 与以前完全一样，不加载 `node:sqlite`
- 迁移：`server/migrations/NNN_name.sql`，编号连续；已应用的文件被改会报错；失败整体回滚。命令 `npm run migrate`
- 表：`orders`、`codes`（只存哈希）、`devices`（只存令牌哈希）、`entitlements`、`points_ledger`（只追加，触发器拒绝 UPDATE/DELETE，余额不为负）、`ai_usage`（每次对话的 token 与缓存命中）；M3 增加 `rate_events`（限频）、`audit_log`（只追加）、`ops_alerts`、`ops_state`；视图 `code_balances`
- M4 起另有 `/api/ai/*` 与 `/api/credits`（见 [ai-chat](ai-chat.md)、[ai-credits](ai-credits.md)）；迁移 `005_ai_usage_metrics.sql` 给 `ai_usage` 补了缓存与成本字段，健康检查的 `schema_version` 应为 5
- 运维命令：`server/admin.mjs issue --seasons 1 [--points N]` 发 mock 订单的测试码（明文只打印一次）

## 入口（用户视角）

没有页面入口；运维与监控用。远端预览里 `curl --unix-socket /run/user/59915/maomao-m0.sock http://x/api/health`，或经 `ssh -L` 转到 Mac 后 `curl http://127.0.0.1:14517/api/health`。

## 驱动与验证

- 自动：`npm test` 里的 `scripts/ci/backend.test.mjs`：迁移（重复、篡改、回滚）、表结构、流水只追加、余额 = 流水之和（400 步随机序列，每步视图 / SUM / 回放一致且守恒）、订单幂等、设备上限与并发抢位；`video-access.test.mjs` 里的 health 200 / 503
- 手工：预览启动后 `/api/health` 应为 `ok:true`；把数据目录里某集视频改名再请求 health，对应编码计数下降

## Gotchas

- 多个远端克隆共用同一个数据库文件时，老代码遇到新迁移会报「库里有迁移 N，代码里没有」。每个里程碑用自己的数据目录（M4 用 `~/dev/maomao/data-m4`，视频软链到共用目录）。
- 余额没有单独的列，只有流水求和；不要加「余额缓存列」，否则又多一个会与流水不一致的地方。
- 点数一律整数毫点（1 点 = 1000 毫点）；`delta_milli` 带 `typeof = 'integer'` 约束，浮点会被拒。
- `charged_milli IS NULL OR ...`：SQLite 里 `CHECK` 的结果是 NULL 才算通过，`typeof(NULL)` 是 `'null'`，不加 `IS NULL` 会让 `holding` 行插不进去（M0 踩过）。
- 迁移文件一旦应用到任何库就不要再改，新增更大编号的文件。
- 激活码库里只有哈希，任何时候都没有明文；丢码找回是作废旧码、签发新码（D19），见 [activation-codes](activation-codes.md)。
- Node 22.12 需要 `--experimental-sqlite`；`npm test`、`npm run migrate`、`scripts/dev-preview.sh` 已带，自己写 `node …` 命令别忘了。
