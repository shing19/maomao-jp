-- M3：付款、领取、找回、限频与审计所需的结构（docs/state-charts/activation-and-devices.md，D11 定案见 docs/decisions.md D12）。
-- 001 已应用后不再修改，所以这里只追加列和新表。

-- 订单：购买方案的快照（grants_json 在建单时定下，之后价目或配置变了也按当时的内容发放）、二维码、查单时间
ALTER TABLE orders ADD COLUMN plan_ref TEXT;                                 -- season: 季号；points: 档位下标；pass: 空
ALTER TABLE orders ADD COLUMN grants_json TEXT;                              -- {"seasons":[{"season":1,"status":"active"}],"pointsMilli":50000}
ALTER TABLE orders ADD COLUMN target_code_id INTEGER REFERENCES codes (id);  -- 建单时浏览器已激活：权益加到这个码上，不再发新码
ALTER TABLE orders ADD COLUMN pay_qr TEXT;
ALTER TABLE orders ADD COLUMN expires_at TEXT;
ALTER TABLE orders ADD COLUMN last_query_at TEXT;

-- 激活码：claimed_at 为空 = 已付款但码还没领（code_hash 是无人知道原文的占位哈希，领取时换成真码的哈希）。
-- 库里永远没有明文；找回时就地换成新码的哈希（权益、点数、订单都挂在 code_id 上，不用迁移）。
ALTER TABLE codes ADD COLUMN claimed_at TEXT;
ALTER TABLE codes ADD COLUMN rotated_at TEXT;

-- 设备被移除的原因：self 本机解绑 / kicked 设备已满时被移除 → 计入换绑次数；stale 60 天未用自动释放、recovery 找回时旧设备全部移除 → 不计
ALTER TABLE devices ADD COLUMN removed_reason TEXT CHECK (removed_reason IS NULL OR removed_reason IN ('self', 'kicked', 'stale', 'recovery'));
CREATE INDEX devices_removed_rebind ON devices (code_id, removed_at) WHERE removed_reason IN ('self', 'kicked');

-- 限频事件：scope + key + 时间（毫秒）。key 一律是哈希，不存 IP、令牌原文。
CREATE TABLE rate_events (
  id    INTEGER PRIMARY KEY,
  scope TEXT NOT NULL,
  key   TEXT NOT NULL,
  at    INTEGER NOT NULL
);
CREATE INDEX rate_events_lookup ON rate_events (scope, key, at);

-- 审计日志：只追加。找回、激活失败、支付回调异常（验签通过但金额不符、未知订单）都记；不写激活码、令牌、签名原文。
CREATE TABLE audit_log (
  id       INTEGER PRIMARY KEY,
  at       TEXT NOT NULL,
  action   TEXT NOT NULL,
  outcome  TEXT NOT NULL,
  order_no TEXT,
  code_id  INTEGER,
  ip_hash  TEXT,
  detail   TEXT
);
CREATE INDEX audit_log_action ON audit_log (action, at);
CREATE TRIGGER audit_log_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;
CREATE TRIGGER audit_log_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log is append-only'); END;

-- 运维告警（移植自 stopmo-stickers 的 alerts.py）：同一种告警只有一行，未解除期间只累加次数
CREATE TABLE ops_alerts (
  kind        TEXT PRIMARY KEY,
  message     TEXT NOT NULL,
  first_at    TEXT NOT NULL,
  last_at     TEXT NOT NULL,
  count       INTEGER NOT NULL DEFAULT 1,
  resolved_at TEXT
);
CREATE TABLE ops_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
