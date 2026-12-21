-- B-08 / UB-08-2：候选集 A/B 排除原因旁路记录（只读建议，不自动切换技能）。
-- 只存公共技能 ID、任务、桶位与排除原因；不存个人技能正文；失败不阻断主生成链路。
-- 与 skill_outcome 互补：skill_outcome 记录“已装入并使用”的采用/发布，
-- 本表记录“被候选集过滤掉”的技能及原因，供后续采用率对照统计（docs/23 §16.6）。

-- +goose Up
CREATE TABLE skill_exclusion_log (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id     uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  account_id       uuid REFERENCES platform_account(id) ON DELETE SET NULL,
  skill_id         uuid NOT NULL,
  task_type        text NOT NULL DEFAULT '',
  bucket           text NOT NULL DEFAULT '',
  exclusion_reason text NOT NULL DEFAULT '',
  ai_call_id       uuid REFERENCES ai_call(id) ON DELETE SET NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX skill_exclusion_log_ws_skill
  ON skill_exclusion_log (workspace_id, skill_id);
CREATE INDEX skill_exclusion_log_ws_created
  ON skill_exclusion_log (workspace_id, created_at);

-- +goose Down
-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM skill_exclusion_log) THEN
    RAISE EXCEPTION 'skill_exclusion_log 仍有数据，拒绝回滚；请保留表并前滚修复';
  END IF;
END;
$$;
-- +goose StatementEnd
DROP TABLE skill_exclusion_log;
