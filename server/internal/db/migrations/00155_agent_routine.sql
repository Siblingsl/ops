-- B-10 / UB-10-1（D-237 第一阶段）：受限例行任务台账。
-- 口径：仅只读 / 生成建议 / 待确认动作卡片；不做定时外部写入，不做无人值守发布。
-- 说明：00070 已占用 agent_routine / agent_routine_occurrence / agent_routine_event
-- （历史 MVP 例行任务），本迁移新表使用 agent_routine_task / agent_routine_task_run，
-- 避免与既有表与既有代码冲突；旧表与既有链路保持不动。

-- +goose Up
CREATE TABLE agent_routine_task (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  owner_user_id    uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  name             text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 100),
  instruction      text NOT NULL CHECK (char_length(btrim(instruction)) BETWEEN 1 AND 4000),
  allowed_tools    text[] NOT NULL DEFAULT '{}'::text[],
  interval_minutes int NOT NULL CHECK (interval_minutes >= 15),
  timezone         text NOT NULL DEFAULT 'Asia/Shanghai' CHECK (char_length(btrim(timezone)) BETWEEN 1 AND 64),
  enabled          boolean NOT NULL DEFAULT false,
  budget           jsonb NOT NULL DEFAULT '{}'::jsonb,
  max_duration_sec int CHECK (max_duration_sec IS NULL OR max_duration_sec BETWEEN 1 AND 3600),
  failure_count    smallint NOT NULL DEFAULT 0 CHECK (failure_count BETWEEN 0 AND 3),
  last_run_at      timestamptz,
  next_due_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_routine_task_ws ON agent_routine_task(workspace_id, owner_user_id, updated_at DESC);
CREATE INDEX agent_routine_task_due ON agent_routine_task(next_due_at, id)
  WHERE enabled AND next_due_at IS NOT NULL;

CREATE TABLE agent_routine_task_run (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  routine_id     uuid NOT NULL REFERENCES agent_routine_task(id) ON DELETE CASCADE,
  workspace_id   uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  trigger        text NOT NULL CHECK (trigger IN ('periodic','manual','retry')),
  status         text NOT NULL DEFAULT 'queued'
                 CHECK (status IN ('queued','running','succeeded','failed','skipped')),
  run_id         uuid NOT NULL,
  attempt        smallint NOT NULL DEFAULT 1 CHECK (attempt BETWEEN 1 AND 5),
  duration_ms    int CHECK (duration_ms IS NULL OR duration_ms >= 0),
  tokens_used    int CHECK (tokens_used IS NULL OR tokens_used >= 0),
  error_code     text NOT NULL DEFAULT '' CHECK (char_length(error_code) <= 80),
  error_message  text NOT NULL DEFAULT '' CHECK (char_length(error_message) <= 1000),
  summary        jsonb NOT NULL DEFAULT '{}'::jsonb,
  audit          jsonb NOT NULL DEFAULT '{}'::jsonb,
  started_at     timestamptz,
  finished_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_routine_task_run_routine ON agent_routine_task_run(routine_id, created_at DESC);

-- +goose Down
-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM agent_routine_task)
     OR EXISTS (SELECT 1 FROM agent_routine_task_run) THEN
    RAISE EXCEPTION '受限例行任务台账或运行记录仍存在，拒绝破坏性回滚；请保留数据并前滚修复';
  END IF;
END;
$$;
-- +goose StatementEnd
DROP INDEX agent_routine_task_run_routine;
DROP TABLE agent_routine_task_run;
DROP INDEX agent_routine_task_due;
DROP INDEX agent_routine_task_ws;
DROP TABLE agent_routine_task;
