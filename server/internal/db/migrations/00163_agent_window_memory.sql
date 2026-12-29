-- BW-40（docs/51 §4.40；docs/50 §5.3/§17）：AI 浏览器每窗口记忆表。
-- 一条记录 = 一个窗口的 Persona / SOP 操作手册 / Facts 已知事实 / Recent 最近任务；
-- 归属由 workspace_id + user_id 关系派生（服务端强制，不接受客户端指定 owner），
-- 窗口删除时随 agent_window 外键 ON DELETE CASCADE 清理。
-- 安全边界：只存人工编辑的非敏感记忆；密码 / Cookie / Token / 密钥等由应用层保存前拒绝
--           （见 internal/app/agent_window_memory.go 的 awMemValidate*），本表不做脱敏落库。
-- 迁移号固定 00163（编号早于 00164..00167，勿重号、勿改既有迁移）：全新库按版本顺序应用；
-- 已应用到 00167 的开发库由 goose 补应用本文件，本表仅依赖 00162 已建的
-- agent_window / workspace / app_user，可安全补建（out-of-order 不影响建表）。

-- +goose Up
CREATE TABLE agent_window_memory (
  window_id         uuid PRIMARY KEY REFERENCES agent_window(id) ON DELETE CASCADE,
  workspace_id      uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  user_id           uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  persona           text NOT NULL DEFAULT '' CHECK (char_length(persona) <= 800),
  sop_playbook      text NOT NULL DEFAULT '' CHECK (char_length(sop_playbook) <= 1200),
  sop_updated_at    timestamptz NOT NULL DEFAULT now(),
  sop_runs_since    int  NOT NULL DEFAULT 0 CHECK (sop_runs_since >= 0),
  facts             jsonb NOT NULL DEFAULT '[]',    -- [{ "key": "<=40", "value": "<=240" }] ≤25 条（应用层 + 本 CHECK）
  recent            jsonb NOT NULL DEFAULT '[]',    -- ["[MM-DD HH:MM] 文本<=160"] ≤12 条
  last_url          text NOT NULL DEFAULT '' CHECK (char_length(last_url) <= 2048),
  updated_by        uuid,                           -- 最近人工编辑者（不建 FK，避免与账号删除策略耦合）
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (jsonb_typeof(facts) = 'array' AND jsonb_array_length(facts) <= 25),
  CHECK (jsonb_typeof(recent) = 'array' AND jsonb_array_length(recent) <= 12)
);
-- docs/50 §5 开篇约定：工作区维度索引，支撑归属审计与列表查询。
CREATE INDEX agent_window_memory_ws ON agent_window_memory (workspace_id, updated_at DESC);

-- +goose Down
-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM agent_window_memory) THEN
    RAISE EXCEPTION 'agent_window_memory still has rows; refusing destructive downgrade';
  END IF;
END $$;
-- +goose StatementEnd
DROP TABLE agent_window_memory;
