-- M3 评审修复（docs/review/m3-review.md B1/B3/B6、R2）：
-- B1 权益按订单记录：一个订单带来的每个季一行 entitlement_grants，退一单只撤销这一单的 grant，再按剩余 grant 重算 entitlements（汇总表）
CREATE TABLE entitlement_grants (
  id         INTEGER PRIMARY KEY,
  order_id   INTEGER NOT NULL REFERENCES orders (id),
  code_id    INTEGER NOT NULL REFERENCES codes (id),
  season     INTEGER NOT NULL CHECK (season >= 1),
  status     TEXT NOT NULL CHECK (status IN ('active', 'prepaid', 'refunded')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  UNIQUE (order_id, season)
);
CREATE INDEX entitlement_grants_code ON entitlement_grants (code_id, season);
INSERT INTO entitlement_grants (order_id, code_id, season, status, created_at, updated_at)
SELECT order_id, code_id, season, status, created_at, updated_at FROM entitlements WHERE order_id IS NOT NULL;

-- B3 支付事件：退款请求的持久化防重锁（XorPay 退款没有幂等键）。requested 请求中 / unknown 结果未知（锁住，要人工核对）/ succeeded 通道已退 / manual 人工已退
CREATE TABLE payment_events (
  id         INTEGER PRIMARY KEY,
  order_no   TEXT NOT NULL,
  kind       TEXT NOT NULL,
  status     TEXT NOT NULL CHECK (status IN ('requested', 'unknown', 'succeeded', 'manual')),
  detail     TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (order_no, kind)
);

-- R2 币种与查单过期标记
ALTER TABLE orders ADD COLUMN currency TEXT NOT NULL DEFAULT 'cny';
ALTER TABLE orders ADD COLUMN expired_at TEXT;

-- B6 告警节流：notified_at 是上一次真正对外通知（日志 / 回调）的时间
ALTER TABLE ops_alerts ADD COLUMN notified_at TEXT;
