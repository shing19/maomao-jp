-- 付费、激活码、点数的存储层。表与不变量对应 docs/state-charts/ 三张图：
--   content-access（entitlements）· activation-and-devices（orders / codes / devices）· ai-credits（points_ledger / ai_usage）
-- 时间一律 UTC ISO 8601 文本；金额用整数分，点数用整数毫点（1 点 = 1000 毫点），不出现浮点。

-- 订单：一次付款。order_no 是我们生成的 12 位随机串（不是自增 id），付款成功恰好产生一次权益变动。
-- status：created → paid（已发码·待领取）→ claimed（原浏览器已领取）→ refunded。
-- 「放弃订单」只是前端状态，记 abandoned_at，迟到的付款照常入账（图二 Late）。
CREATE TABLE orders (
  id           INTEGER PRIMARY KEY,
  order_no     TEXT NOT NULL UNIQUE CHECK (length(order_no) = 12),
  plan         TEXT NOT NULL CHECK (plan IN ('season', 'pass', 'pass_points', 'points', 'dev')),
  amount_cents INTEGER NOT NULL CHECK (typeof(amount_cents) = 'integer' AND amount_cents >= 0),
  provider     TEXT NOT NULL DEFAULT 'mock',
  provider_ref TEXT UNIQUE,                       -- 支付方流水号，回调幂等的第二把锁
  status       TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'paid', 'claimed', 'refunded')),
  token_hash   TEXT,                              -- 订单令牌哈希：只有创建订单的浏览器能领取
  code_id      INTEGER REFERENCES codes (id),     -- 这单的权益挂在哪个激活码上（付款确认时写入）
  abandoned_at TEXT,
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  paid_at      TEXT,
  claimed_at   TEXT,
  refunded_at  TEXT
);

-- 激活码：唯一的「账号」。库里只存 SHA-256 哈希，明文只在发码、解绑前、找回三个时刻出现在页面上。
CREATE TABLE codes (
  id                  INTEGER PRIMARY KEY,
  code_hash           TEXT NOT NULL UNIQUE,
  status              TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_by_order_id INTEGER UNIQUE REFERENCES orders (id),   -- 一个订单至多发一个码
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

-- 设备绑定：一个浏览器 = 一个服务端发的随机令牌（只存哈希）。removed_at 非空 = 已解绑/被移除（保留记录用于换绑限频）。
-- 「同时绑定不超过上限」依赖应用层在同一事务里检查并插入（上限是配置，SQL 里不写死），见 server/store.mjs。
CREATE TABLE devices (
  id           INTEGER PRIMARY KEY,
  code_id      INTEGER NOT NULL REFERENCES codes (id),
  token_hash   TEXT NOT NULL UNIQUE,
  name         TEXT NOT NULL DEFAULT '',
  bound_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_used_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  removed_at   TEXT
);
CREATE INDEX devices_code_active ON devices (code_id) WHERE removed_at IS NULL;

-- 季权益：active = 已解锁；prepaid = 通票已预付、季上线后自动解锁；refunded = 已退款。每码每季一行。
CREATE TABLE entitlements (
  id         INTEGER PRIMARY KEY,
  code_id    INTEGER NOT NULL REFERENCES codes (id),
  season     INTEGER NOT NULL CHECK (season >= 1),
  status     TEXT NOT NULL CHECK (status IN ('active', 'prepaid', 'refunded')),
  order_id   INTEGER REFERENCES orders (id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (code_id, season)
);

-- AI 对话用量：每次对话一行，记 token 与缓存命中，供 M4 结算与对账。
-- status 对应图三：holding 预扣中 / settled 已结算 / stopped 已中断 / failed 首个 token 前失败全额退回 / failed_partial 中途出错按已送达结算。
CREATE TABLE ai_usage (
  id                INTEGER PRIMARY KEY,
  code_id           INTEGER NOT NULL REFERENCES codes (id),
  device_id         INTEGER REFERENCES devices (id),
  model             TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'holding' CHECK (status IN ('holding', 'settled', 'stopped', 'failed', 'failed_partial')),
  hold_milli        INTEGER NOT NULL CHECK (typeof(hold_milli) = 'integer' AND hold_milli > 0),
  charged_milli     INTEGER CHECK (charged_milli IS NULL OR (typeof(charged_milli) = 'integer' AND charged_milli >= 0)),
  input_miss_tokens INTEGER CHECK (input_miss_tokens >= 0),      -- 缓存未命中的输入
  input_hit_tokens  INTEGER CHECK (input_hit_tokens >= 0),       -- 缓存命中的输入
  output_tokens     INTEGER CHECK (output_tokens >= 0),
  estimated         INTEGER NOT NULL DEFAULT 0 CHECK (estimated IN (0, 1)),   -- 1 = 上游没给 usage，按已送达字符估算
  created_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  finished_at       TEXT,
  CHECK (charged_milli IS NULL OR charged_milli <= hold_milli),  -- 图三不变量 3：单次扣费不超过预扣额
  CHECK ((status = 'holding') = (charged_milli IS NULL))         -- 结算完成才有扣费额
);
CREATE INDEX ai_usage_code ON ai_usage (code_id, created_at);

-- 点数流水：只追加。余额 = 该码所有 delta_milli 之和，没有单独存的余额列，也就不会和流水不一致。
-- kind：purchase 买入（+） grant 赠送（+） hold 预扣（−） settle 结算时退回多预扣的部分（+，可为 0） release 失败全额退回预扣（+） refund 订单退款扣回（−）
-- idem_key 唯一：同一笔入账/预扣/结算重试多少次都只写一行（如 order:42:purchase、usage:7:settle）。
CREATE TABLE points_ledger (
  id          INTEGER PRIMARY KEY,
  code_id     INTEGER NOT NULL REFERENCES codes (id),
  kind        TEXT NOT NULL CHECK (kind IN ('purchase', 'grant', 'hold', 'settle', 'release', 'refund')),
  delta_milli INTEGER NOT NULL CHECK (typeof(delta_milli) = 'integer'),
  order_id    INTEGER REFERENCES orders (id),
  usage_id    INTEGER REFERENCES ai_usage (id),
  idem_key    TEXT NOT NULL UNIQUE,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  CHECK (
    (kind IN ('purchase', 'grant', 'release') AND delta_milli > 0) OR
    (kind = 'settle' AND delta_milli >= 0) OR
    (kind IN ('hold', 'refund') AND delta_milli <= 0)
  )
);
CREATE INDEX points_ledger_code ON points_ledger (code_id, id);

CREATE TRIGGER points_ledger_no_update BEFORE UPDATE ON points_ledger
BEGIN SELECT RAISE(ABORT, 'points_ledger is append-only'); END;
CREATE TRIGGER points_ledger_no_delete BEFORE DELETE ON points_ledger
BEGIN SELECT RAISE(ABORT, 'points_ledger is append-only'); END;
-- 图三不变量 1：余额不为负。多设备同时预扣时，SQLite 单写者把两次插入串行化，后一笔在这里被拒。
CREATE TRIGGER points_ledger_non_negative BEFORE INSERT ON points_ledger
WHEN (SELECT COALESCE(SUM(delta_milli), 0) FROM points_ledger WHERE code_id = NEW.code_id) + NEW.delta_milli < 0
BEGIN SELECT RAISE(ABORT, 'insufficient points'); END;

CREATE VIEW code_balances AS
SELECT c.id AS code_id, COALESCE(SUM(l.delta_milli), 0) AS balance_milli
FROM codes c LEFT JOIN points_ledger l ON l.code_id = c.id
GROUP BY c.id;
