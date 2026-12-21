-- B-06 / UB-06-1：智能体对话工作区内显式共享与导出审计（D-238）。
-- 默认不共享；未共享对话对管理员及其他成员不可见；共享仅面向工作区内显式选择的成员。
-- 权限：readonly（只读）/ comment（可评论，评论功能 v1 后置只读，权限位先保留）。

-- +goose Up
CREATE TABLE agent_conversation_share (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id         uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  conversation_id      uuid NOT NULL REFERENCES agent_conversation(id) ON DELETE CASCADE,
  shared_with_user_id  uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  permission           text NOT NULL DEFAULT 'readonly'
                       CHECK (permission IN ('readonly','comment')),
  created_by           uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  expires_at           timestamptz,
  revoked_at           timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (conversation_id, shared_with_user_id)
);
CREATE INDEX agent_conversation_share_ws_conv
  ON agent_conversation_share (workspace_id, conversation_id);
CREATE INDEX agent_conversation_share_recipient
  ON agent_conversation_share (shared_with_user_id, revoked_at);

CREATE TABLE agent_conversation_share_audit (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  share_id        uuid REFERENCES agent_conversation_share(id) ON DELETE SET NULL,
  conversation_id uuid NOT NULL REFERENCES agent_conversation(id) ON DELETE CASCADE,
  actor_id        uuid REFERENCES app_user(id) ON DELETE SET NULL,
  action          text NOT NULL,
  target_type     text NOT NULL DEFAULT '',
  detail          jsonb NOT NULL DEFAULT '{}',
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_conversation_share_audit_ws
  ON agent_conversation_share_audit (workspace_id, created_at DESC);

-- +goose Down
-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM agent_conversation_share_audit) THEN
    RAISE EXCEPTION 'agent_conversation_share_audit 仍有数据，拒绝回滚；请保留表并前滚修复';
  END IF;
  IF EXISTS (SELECT 1 FROM agent_conversation_share) THEN
    RAISE EXCEPTION 'agent_conversation_share 仍有数据，拒绝回滚；请保留表并前滚修复';
  END IF;
END;
$$;
-- +goose StatementEnd
DROP TABLE agent_conversation_share_audit;
DROP TABLE agent_conversation_share;
