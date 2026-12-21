-- A-08 / UA-08-2：行业竞品大数据分析（工作区级竞品账号库 + 订阅观测 + 每日快照）。
-- 合规口径：数据只来自已导入 / 已授权来源（external_account_fact / external_work_fact，见 00151）；
-- 本迁移不接入任何自动抓取链路。选题机会仅为只读规则建议，不直接入库、不批量执行。

-- +goose Up
CREATE TABLE competitor_account (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  name         text NOT NULL,
  provider     text NOT NULL CHECK (provider IN ('qiangua','chanmama','huitun','manual')),
  platform     text NOT NULL DEFAULT '',
  external_key text NOT NULL,
  note         text NOT NULL DEFAULT '',
  created_by   uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, provider, platform, external_key)
);
CREATE INDEX competitor_account_ws
  ON competitor_account (workspace_id, provider, platform);

CREATE TABLE competitor_watch (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id       uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  competitor_account_id uuid NOT NULL REFERENCES competitor_account(id) ON DELETE CASCADE,
  metric_keys        jsonb NOT NULL DEFAULT '[]',
  enabled            boolean NOT NULL DEFAULT false,
  -- 观测节奏：NULL 表示每日（daily）；非空时必须 ≥15 分钟。本工单不做定时调度，
  -- 节奏配置仅落库，实际快照由手动刷新接口单次触发。
  interval_minutes   integer CHECK (interval_minutes IS NULL OR interval_minutes >= 15),
  created_by         uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, competitor_account_id)
);
CREATE INDEX competitor_watch_ws
  ON competitor_watch (workspace_id, enabled);

CREATE TABLE competitor_snapshot (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id       uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  competitor_account_id uuid NOT NULL REFERENCES competitor_account(id) ON DELETE CASCADE,
  snapshot_date      date NOT NULL,
  platform           text NOT NULL DEFAULT '',
  metrics            jsonb NOT NULL DEFAULT '{}',
  work_count         integer NOT NULL DEFAULT 0,
  source_fact_count  integer NOT NULL DEFAULT 0,
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, competitor_account_id, snapshot_date)
);
CREATE INDEX competitor_snapshot_ws_date
  ON competitor_snapshot (workspace_id, snapshot_date);

-- +goose Down
-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM competitor_snapshot) THEN
    RAISE EXCEPTION 'competitor_snapshot 仍有数据，拒绝回滚；请保留表并前滚修复';
  END IF;
  IF EXISTS (SELECT 1 FROM competitor_watch) THEN
    RAISE EXCEPTION 'competitor_watch 仍有数据，拒绝回滚；请保留表并前滚修复';
  END IF;
  IF EXISTS (SELECT 1 FROM competitor_account) THEN
    RAISE EXCEPTION 'competitor_account 仍有数据，拒绝回滚；请保留表并前滚修复';
  END IF;
END;
$$;
-- +goose StatementEnd
DROP TABLE competitor_snapshot;
DROP TABLE competitor_watch;
DROP TABLE competitor_account;
