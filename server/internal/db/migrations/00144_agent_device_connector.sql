-- +goose Up
-- DEV-DC03-S1（docs/45 §4.1–§4.6，D-233+）：安卓 / iOS 设备连接器环境。
-- expand-only，回滚 = 关 device_connector flag + 回退 N-1 代码；Down 段有数据守卫。
-- 租户冗余列（workspace_id/user_id/conversation_id）对齐 D-036：所有查询必须带租户条件。

CREATE TABLE IF NOT EXISTS agent_device (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id      uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  user_id           uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  desktop_device_id uuid NOT NULL REFERENCES desktop_device(id) ON DELETE CASCADE,
  platform          text NOT NULL CHECK (platform IN ('android','ios')),
  external_id       text NOT NULL,                 -- adb serial 或 iOS UDID；不上送模型/UI，仅服务端与本机使用
  name              text NOT NULL DEFAULT '',
  os_version        text NOT NULL DEFAULT '',
  connection        text NOT NULL DEFAULT 'usb' CHECK (connection IN ('usb','wireless','unknown')),
  capabilities      jsonb NOT NULL DEFAULT '{}'::jsonb,
  online            boolean NOT NULL DEFAULT false,
  last_seen_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, user_id, desktop_device_id, platform, external_id)
);
CREATE INDEX IF NOT EXISTS agent_device_owner_idx ON agent_device (workspace_id, user_id, online);

CREATE TABLE IF NOT EXISTS agent_device_grant (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id       uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  user_id            uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  conversation_id    uuid NOT NULL REFERENCES agent_conversation(id) ON DELETE CASCADE,
  run_id             uuid,
  device_id          uuid NOT NULL REFERENCES agent_device(id) ON DELETE CASCADE,
  scope              text NOT NULL CHECK (scope IN ('observe','act')),
  state              text NOT NULL CHECK (state IN ('pending','active','revoking','revoked','expired')),
  generation         bigint NOT NULL DEFAULT 1,
  request_id         uuid NOT NULL,
  device_ack_pending boolean NOT NULL DEFAULT false,
  expires_at         timestamptz NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (conversation_id, request_id)
);
-- 同一用户同时只允许 1 个活动（pending/active）的「可操作」租约
CREATE UNIQUE INDEX IF NOT EXISTS agent_device_grant_one_act
  ON agent_device_grant (user_id) WHERE state IN ('pending','active') AND scope = 'act';
CREATE INDEX IF NOT EXISTS agent_device_grant_conv_idx
  ON agent_device_grant (conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS agent_device_grant_device_idx
  ON agent_device_grant (device_id, state);

CREATE TABLE IF NOT EXISTS agent_device_command (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grant_id             uuid NOT NULL REFERENCES agent_device_grant(id) ON DELETE CASCADE,
  workspace_id         uuid NOT NULL,
  user_id              uuid NOT NULL,
  conversation_id      uuid NOT NULL,
  run_id               uuid,
  request_id           uuid NOT NULL,
  card_id              uuid,
  approval_hash        text NOT NULL DEFAULT '',
  action_kind          text NOT NULL CHECK (action_kind IN ('observe','tap','swipe','scroll','text','key')),
  payload              jsonb NOT NULL,
  input_hash           text NOT NULL,
  state                text NOT NULL CHECK (state IN ('queued','dispatched','succeeded','failed','expired','cancelled')),
  requires_confirmation boolean NOT NULL DEFAULT false,
  generation           bigint NOT NULL DEFAULT 1,
  deadline_at          timestamptz NOT NULL,
  dispatched_at        timestamptz,
  result               jsonb,
  error_code           text NOT NULL DEFAULT '',
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (grant_id, request_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_device_command_card_once
  ON agent_device_command (card_id) WHERE card_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS agent_device_command_pending_idx
  ON agent_device_command (state, created_at) WHERE state IN ('queued','dispatched');
CREATE INDEX IF NOT EXISTS agent_device_command_run_idx ON agent_device_command (run_id, created_at);

CREATE TABLE IF NOT EXISTS agent_device_snapshot (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL,
  user_id         uuid NOT NULL,
  conversation_id uuid NOT NULL,
  run_id          uuid,
  device_id       uuid NOT NULL,
  command_id      uuid,
  asset_id        uuid NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  width           integer NOT NULL,
  height          integer NOT NULL,
  sha256          text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL DEFAULT now() + interval '7 days'
);
CREATE INDEX IF NOT EXISTS agent_device_snapshot_expiry_idx ON agent_device_snapshot (expires_at);

CREATE TABLE IF NOT EXISTS agent_device_target_request (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL,
  user_id         uuid NOT NULL,
  conversation_id uuid NOT NULL REFERENCES agent_conversation(id) ON DELETE CASCADE,
  run_id          uuid,
  request_id      uuid NOT NULL,
  state           text NOT NULL CHECK (state IN ('pending','fulfilled','cancelled','expired')),
  fulfilled_grant_id uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL DEFAULT now() + interval '5 minutes',
  UNIQUE (conversation_id, request_id)
);
-- 同一会话同一时刻最多 1 条 pending 目标请求（新请求先把旧的置 expired）
CREATE UNIQUE INDEX IF NOT EXISTS agent_device_target_one_pending
  ON agent_device_target_request (conversation_id) WHERE state = 'pending';
CREATE INDEX IF NOT EXISTS agent_device_target_expiry_idx ON agent_device_target_request (expires_at) WHERE state = 'pending';

-- +goose Down
-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM agent_device)
     OR EXISTS (SELECT 1 FROM agent_device_grant)
     OR EXISTS (SELECT 1 FROM agent_device_command)
     OR EXISTS (SELECT 1 FROM agent_device_snapshot)
     OR EXISTS (SELECT 1 FROM agent_device_target_request) THEN
    RAISE EXCEPTION '设备连接器数据仍存在，拒绝回滚；请先关闭 device_connector flag 并前滚修复';
  END IF;
END;
$$;
-- +goose StatementEnd
DROP TABLE IF EXISTS agent_device_target_request;
DROP TABLE IF EXISTS agent_device_snapshot;
DROP TABLE IF EXISTS agent_device_command;
DROP TABLE IF EXISTS agent_device_grant;
DROP TABLE IF EXISTS agent_device;
