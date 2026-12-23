-- B-11 / UB-11-1（D-237 第二阶段，D-250 批准）：用户显式勾选清单 + 一次性授权 + 逐项审计。
-- 口径：首批仅只读动作（查询 / 汇总 / 建议生成）；不含批量草稿入库 / 写入；
-- 写入类未获 owner 二次批准前不放开；外部平台发布 / 外部写入永不允许无人值守或批量自动执行。
-- 硬约束：item_ids 不得为空或覆盖工作区全量；token 只存哈希（不落明文、不写日志、不回显）；
-- 过期 / 已撤销 / 已消费一律拒绝；每项独立校验、独立审计、独立重试，不得扩批。

-- +goose Up
CREATE TABLE agent_batch_grant (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  action_type   text NOT NULL CHECK (action_type IN ('readonly')),
  item_ids      uuid[] NOT NULL,
  item_hashes   text[] NOT NULL,
  manifest_hash text NOT NULL,
  token_hash    text NOT NULL,
  max_items     int NOT NULL CHECK (max_items BETWEEN 1 AND 20),
  ttl_minutes   int NOT NULL CHECK (ttl_minutes BETWEEN 1 AND 15),
  expires_at    timestamptz NOT NULL,
  consumed_at   timestamptz,
  revoked_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (array_length(item_ids, 1) BETWEEN 1 AND 20),
  CHECK (array_length(item_hashes, 1) BETWEEN 1 AND 20),
  CHECK (array_length(item_ids, 1) = array_length(item_hashes, 1)),
  CHECK (cardinality(item_ids) = array_length(item_ids, 1))
);
CREATE INDEX agent_batch_grant_ws ON agent_batch_grant(workspace_id, user_id, created_at DESC);

CREATE TABLE agent_batch_grant_item_audit (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grant_id      uuid NOT NULL REFERENCES agent_batch_grant(id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  item_id       uuid NOT NULL,
  item_hash     text NOT NULL,
  action_type   text NOT NULL,
  status        text NOT NULL CHECK (status IN ('succeeded','failed','skipped','denied')),
  error_code    text NOT NULL DEFAULT '' CHECK (char_length(error_code) <= 80),
  result_digest text NOT NULL DEFAULT '' CHECK (char_length(result_digest) <= 128),
  attempt       smallint NOT NULL DEFAULT 1 CHECK (attempt BETWEEN 1 AND 5),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_batch_grant_audit_grant ON agent_batch_grant_item_audit(grant_id, created_at DESC);
CREATE INDEX agent_batch_grant_audit_item ON agent_batch_grant_item_audit(grant_id, item_id);

-- +goose Down
-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM agent_batch_grant)
     OR EXISTS (SELECT 1 FROM agent_batch_grant_item_audit) THEN
    RAISE EXCEPTION '批量授权台账或逐项审计仍存在，拒绝破坏性回滚；请保留数据并前滚修复';
  END IF;
END;
$$;
-- +goose StatementEnd
DROP INDEX agent_batch_grant_audit_item;
DROP INDEX agent_batch_grant_audit_grant;
DROP TABLE agent_batch_grant_item_audit;
DROP INDEX agent_batch_grant_ws;
DROP TABLE agent_batch_grant;
