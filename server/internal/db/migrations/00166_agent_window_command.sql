-- BW-29（docs/51 §4.29；规格 docs/50 §5.5 命令账本、§6.1 桌面 commands 端点、§6.4 错误码、§17 保留口径）：
-- 1) agent_window_command：服务端 → 桌面的语义命令账本（状态机/租约/幂等/结果）。
--    一条命令 = 一次桌面语义执行（观察/导航/点击/输入/按键/滚动/截图/页签/启动/停止/抓取等）。
--    只读命令可自动创建；写/高风险命令必须由已批准的 agent_action 派生（action_id 非空，由上层保证）。
-- 2) agent_window_command_event：命令执行进度事件（§6.1 events 端点；seq 有序、event_id 幂等）。
--    docs/50 §5.5 只给了命令主表 DDL，AppendCommandEvents 的持久化由本迁移附带的事件表承担。
-- 注意：命令参数/结果严禁凭据（应用层脱敏 + 测试守卫）；claim_token 只存 sha256，明文仅 claim 响应一次。
-- 回滚：Down 段任一表有数据即 RAISE EXCEPTION 拒绝破坏性回滚（沿用 00162/00164/00165 写法），空表才允许逆序 DROP。

-- +goose Up
CREATE TABLE agent_window_command (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  user_id          uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  window_id        uuid NOT NULL REFERENCES agent_window(id) ON DELETE CASCADE,
  run_id           uuid,
  conversation_id  uuid,
  action_id        uuid,                         -- 写/高风险命令必须指向 agent_action(id)；只读为 NULL
  tool_call_id     text NOT NULL DEFAULT '',
  tool_name        text NOT NULL,                -- 语义工具名：bwin_snapshot / bwin_click / window_launch ...
  params           jsonb NOT NULL DEFAULT '{}',  -- 语义参数（严禁凭据/任意 JS/任意 CDP 方法）
  params_hash      text NOT NULL,                -- sha256(canonical json(params))
  epoch            bigint NOT NULL CHECK (epoch >= 1),
  state            text NOT NULL DEFAULT 'queued'
                   CHECK (state IN ('queued','claimed','running','succeeded','failed','rejected','cancelled','expired','unknown_outcome')),
  claim_token      text,                         -- 桌面 claim 时发放的一次性租约令牌（只存 sha256）
  desktop_device_id uuid,                        -- 租约归属设备（逻辑引用 desktop_device，不建 FK，与 §5.5 DDL 一致）
  lease_expires_at timestamptz,
  dispatch_attempts smallint NOT NULL DEFAULT 0 CHECK (dispatch_attempts >= 0 AND dispatch_attempts <= 3),
  deadline_at      timestamptz NOT NULL,         -- 观察类 30s，导航类 60s，截图 30s，启动 90s（实现常量表，§5.5）
  result           jsonb,                        -- 结构化回执（§7.3 返回结构；大结果只落 artifact_id/摘要）
  result_hash      text,
  error_code       text NOT NULL DEFAULT '' CHECK (char_length(error_code) <= 64),
  error_message    text NOT NULL DEFAULT '' CHECK (char_length(error_message) <= 400),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  claimed_at       timestamptz,
  started_at       timestamptz,
  finished_at      timestamptz
);

-- 桌面 claim 候选（§5.5 原文索引，保留名称与谓词）。
CREATE INDEX agent_window_cmd_claim ON agent_window_command (desktop_device_id, state, created_at)
  WHERE state IN ('queued');
CREATE INDEX agent_window_cmd_run ON agent_window_command (run_id, created_at);
CREATE INDEX agent_window_cmd_window ON agent_window_command (window_id, created_at DESC);
-- 同窗口 FIFO/串行领取与清扫扫描补充索引。
CREATE INDEX agent_window_cmd_window_fifo ON agent_window_command (window_id, state, created_at);
CREATE INDEX agent_window_cmd_lease ON agent_window_command (lease_expires_at)
  WHERE state IN ('claimed','running');
CREATE INDEX agent_window_cmd_retention ON agent_window_command (finished_at)
  WHERE state IN ('succeeded','failed','rejected','cancelled','expired','unknown_outcome');
-- 幂等键：同一模型 call 重复到达返回已存在命令（tool_call_id 为空的用户侧命令不参与去重）。
CREATE UNIQUE INDEX agent_window_cmd_idem ON agent_window_command (tool_call_id, params_hash, window_id)
  WHERE tool_call_id <> '';

-- 命令执行进度事件（§6.1 POST commands/{id}/events）。
CREATE TABLE agent_window_command_event (
  id            bigserial PRIMARY KEY,
  command_id    uuid NOT NULL REFERENCES agent_window_command(id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  window_id     uuid NOT NULL REFERENCES agent_window(id) ON DELETE CASCADE,
  event_id      text NOT NULL CHECK (char_length(event_id) BETWEEN 1 AND 128),  -- 桌面生成的幂等事件 ID
  seq           bigint NOT NULL CHECK (seq >= 0),                              -- 命令内单调递增序号
  kind          text NOT NULL CHECK (kind IN ('step','progress','need_takeover')),
  detail        jsonb NOT NULL DEFAULT '{}',                                   -- 只透传白名单字段，不含凭据/页面原文
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (command_id, event_id),
  UNIQUE (command_id, seq)
);
CREATE INDEX agent_window_cmd_event_seq ON agent_window_command_event (command_id, seq);
CREATE INDEX agent_window_cmd_event_window ON agent_window_command_event (window_id, created_at DESC);

-- +goose Down
-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM agent_window_command) OR EXISTS (SELECT 1 FROM agent_window_command_event) THEN
    RAISE EXCEPTION 'agent_window_command ledger is append-only; refusing destructive downgrade';
  END IF;
END $$;
-- +goose StatementEnd
DROP TABLE agent_window_command_event;
DROP TABLE agent_window_command;
