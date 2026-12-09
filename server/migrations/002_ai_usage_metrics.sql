-- M4：给 ai_usage 补上缓存与成本度量字段（docs/ai-chat-design.md §6.2）。一问一行，不含问答正文、不含 IP。
-- 只新增列，不动 001 的约束；老行这些列为 NULL / 0。成本用微元（1e-6 元）整数，避免浮点。
ALTER TABLE ai_usage ADD COLUMN request_id TEXT;
ALTER TABLE ai_usage ADD COLUMN episode TEXT;
ALTER TABLE ai_usage ADD COLUMN cue INTEGER;
ALTER TABLE ai_usage ADD COLUMN block INTEGER;                       -- 前缀分块序号
ALTER TABLE ai_usage ADD COLUMN turn_index INTEGER;                  -- 本集会话里第几问
ALTER TABLE ai_usage ADD COLUMN provider TEXT;
ALTER TABLE ai_usage ADD COLUMN channel TEXT;
ALTER TABLE ai_usage ADD COLUMN thinking INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_usage ADD COLUMN layout TEXT NOT NULL DEFAULT 'designed';   -- designed = 设计顺序；naive = 对照组（只用于缓存实验）
ALTER TABLE ai_usage ADD COLUMN prefix_hash TEXT;                    -- [1][2] 的短哈希，检查「同一块是否真的逐字相同」，不含内容
ALTER TABLE ai_usage ADD COLUMN prefix_tokens_est INTEGER;
ALTER TABLE ai_usage ADD COLUMN cache_write_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_usage ADD COLUMN reasoning_tokens INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ai_usage ADD COLUMN over_hold INTEGER NOT NULL DEFAULT 0;      -- 1 = 精算超出预扣额，差额由我们承担（校准信号）
ALTER TABLE ai_usage ADD COLUMN cost_cny_micro INTEGER;
ALTER TABLE ai_usage ADD COLUMN cost_cny_nocache_micro INTEGER;      -- 同一次请求假设全未命中的成本，两者之差 = 缓存节省额
ALTER TABLE ai_usage ADD COLUMN price_version TEXT;
ALTER TABLE ai_usage ADD COLUMN ttft_ms INTEGER;
ALTER TABLE ai_usage ADD COLUMN total_ms INTEGER;
ALTER TABLE ai_usage ADD COLUMN upstream_status INTEGER;
CREATE UNIQUE INDEX ai_usage_request_id ON ai_usage (request_id) WHERE request_id IS NOT NULL;
CREATE INDEX ai_usage_episode_block ON ai_usage (episode, block);
