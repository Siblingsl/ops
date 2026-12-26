-- BW-41（docs/50 §5.6/§6.1/§14.1/§17）：AI 浏览器窗口治理四表。
-- 1) agent_window_feature：工作区级五开关（行不存在=关闭；env allowlist 与 DB 两层都为开才生效）。
-- 2) agent_window_approval_manifest：开关 A 显式清单批准（一次性、≤20 项、TTL ≤15 分钟、哈希绑定）。
-- 3) agent_window_trust：开关 A 会话信任（同窗口同类动作，TTL 上限 15 分钟，可撤销）。
-- 4) agent_window_audit：治理统一审计（20 类 kind，detail 必须脱敏；保留 180 天口径由清理 helper 执行）。
-- 回滚：Down 段任一表有数据即 RAISE EXCEPTION 拒绝破坏性回滚（沿用 00162/00164 写法），空表才允许逆序 DROP。

-- +goose Up
CREATE TABLE agent_window_feature (
  workspace_id  uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  feature       text NOT NULL CHECK (feature IN (
                  'agent_window_batch_approve',
                  'agent_window_external_publish',
                  'agent_window_browser_enabled',
                  'agent_browser_mcp_gateway',
                  'agent_window_cdp_expose'
                )),
  enabled       boolean NOT NULL DEFAULT false,
  updated_by    uuid REFERENCES app_user(id),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, feature)
);

CREATE TABLE agent_window_approval_manifest (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL,
  run_id          uuid NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('batch_approve')),
  action_ids      uuid[] NOT NULL,
  window_ids      uuid[] NOT NULL,
  item_hashes     text[] NOT NULL,
  manifest_hash   text NOT NULL,
  ttl_minutes     int NOT NULL CHECK (ttl_minutes BETWEEN 1 AND 15),
  expires_at      timestamptz NOT NULL,
  consumed_at     timestamptz,
  revoked_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK (array_length(action_ids, 1) BETWEEN 1 AND 20),
  CHECK (array_length(action_ids, 1) = array_length(item_hashes, 1)),
  CHECK (array_length(action_ids, 1) = array_length(window_ids, 1)),
  CHECK (cardinality(action_ids) = array_length(action_ids, 1))
);
CREATE INDEX agent_window_manifest_ws ON agent_window_approval_manifest (workspace_id, user_id, created_at DESC);

CREATE TABLE agent_window_trust (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL,
  window_id       uuid NOT NULL REFERENCES agent_window(id) ON DELETE CASCADE,
  action_scope    text NOT NULL CHECK (action_scope IN ('same_class_window_actions')),
  granted_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL,
  revoked_at      timestamptz,
  CHECK (expires_at <= granted_at + interval '15 minutes')
);
CREATE INDEX agent_window_trust_lookup ON agent_window_trust (conversation_id, window_id, expires_at)
  WHERE revoked_at IS NULL;

CREATE TABLE agent_window_audit (
  id            bigserial PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  user_id       uuid,
  window_id     uuid,
  action_id     uuid,
  manifest_id   uuid,
  kind          text NOT NULL CHECK (kind IN (
                  'feature_toggle','manifest_create','manifest_consume','manifest_revoke','manifest_reject',
                  'trust_grant','trust_revoke','batch_approve','publish_execute','publish_unknown',
                  'credential_autofill','totp_fill','takeover','handback','clear_data',
                  'mcp_session_open','mcp_tool_call','mcp_session_close','cdp_expose_on','cdp_expose_off'
                )),
  detail        jsonb NOT NULL DEFAULT '{}',
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_window_audit_ws ON agent_window_audit (workspace_id, created_at DESC);
CREATE INDEX agent_window_audit_window ON agent_window_audit (window_id, created_at DESC);
-- 180 天保留策略清理按 created_at 扫描（docs/50 §17）。
CREATE INDEX agent_window_audit_retention_idx ON agent_window_audit (created_at);
-- MCP 审计回写幂等：同工作区同 event_id 最多一条（仅 mcp_* 且携带 event_id 时生效）。
CREATE UNIQUE INDEX agent_window_audit_mcp_event_uid
  ON agent_window_audit (workspace_id, (detail->>'event_id'))
  WHERE kind IN ('mcp_session_open','mcp_tool_call','mcp_session_close')
    AND (detail->>'event_id') IS NOT NULL;

-- +goose Down
-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM agent_window_audit) OR EXISTS (SELECT 1 FROM agent_window_feature)
     OR EXISTS (SELECT 1 FROM agent_window_approval_manifest) OR EXISTS (SELECT 1 FROM agent_window_trust) THEN
    RAISE EXCEPTION 'agent_window governance tables still have rows; refusing destructive downgrade';
  END IF;
END $$;
-- +goose StatementEnd
DROP TABLE agent_window_audit;
DROP TABLE agent_window_trust;
DROP TABLE agent_window_approval_manifest;
DROP TABLE agent_window_feature;