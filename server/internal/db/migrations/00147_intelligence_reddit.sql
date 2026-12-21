-- A-07 / UA-07-1：Reddit 海外情报引擎（intelligence_source / intelligence_signal）。
-- 设计依据 docs/44 §5.2；provider 仅 reddit；source 轮询间隔硬限 ≥15 分钟。
-- 只存结构化信号与受限长度摘录，不持久化原帖长文（HC-24 反洗稿约束，见 synthesis_json 契约）。

-- +goose Up
CREATE TABLE intelligence_source (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id  uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  provider      text NOT NULL DEFAULT 'reddit' CHECK (provider = 'reddit'),
  tier          text NOT NULL CHECK (tier IN ('oauth', 'rss', 'search')),
  subreddit     text NOT NULL,
  sort_mode     text NOT NULL CHECK (sort_mode IN ('rising', 'hot', 'top_day', 'top_week', 'controversial')),
  flair_filters jsonb NOT NULL DEFAULT '{}'::jsonb,
  min_score     integer NOT NULL DEFAULT 0 CHECK (min_score >= 0),
  min_comments  integer NOT NULL DEFAULT 0 CHECK (min_comments >= 0),
  interval_min  integer NOT NULL DEFAULT 15 CHECK (interval_min >= 15),
  enabled       boolean NOT NULL DEFAULT true,
  paused_until  timestamptz,
  fail_count    integer NOT NULL DEFAULT 0,
  last_ok_at    timestamptz,
  last_error    text NOT NULL DEFAULT '',
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, subreddit, sort_mode)
);
CREATE INDEX intelligence_source_ws_enabled
  ON intelligence_source (workspace_id, enabled);

CREATE TABLE intelligence_signal (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id       uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  source_id          uuid REFERENCES intelligence_source(id) ON DELETE SET NULL,
  provider           text NOT NULL DEFAULT 'reddit' CHECK (provider = 'reddit'),
  external_id        text NOT NULL,
  subreddit          text NOT NULL,
  canonical_url      text NOT NULL,
  title_orig         text NOT NULL,
  title_zh           text NOT NULL DEFAULT '',
  summary_zh         text NOT NULL DEFAULT '',
  signal_type        text NOT NULL DEFAULT 'trend_breakout'
    CHECK (signal_type IN ('trend_breakout', 'pain_point', 'debate', 'tool_showcase', 'case_study')),
  keywords_bilingual text[] NOT NULL DEFAULT '{}',
  metrics_json      jsonb NOT NULL DEFAULT '{}'::jsonb,
  velocity_score     numeric(6, 2),
  debate_ratio       numeric(6, 3),
  cross_border_gap   text NOT NULL DEFAULT 'unknown'
    CHECK (cross_border_gap IN ('high', 'medium', 'low', 'unknown')),
  risk_flags         text[] NOT NULL DEFAULT '{}',
  synthesis_json     jsonb NOT NULL DEFAULT '{}'::jsonb,
  ingest_tier        text NOT NULL CHECK (ingest_tier IN ('oauth', 'rss', 'desktop', 'search')),
  status             text NOT NULL DEFAULT 'new'
    CHECK (status IN ('new', 'adopted_topic', 'saved_material', 'dismissed')),
  adopted_topic_id   uuid REFERENCES topic(id) ON DELETE SET NULL,
  first_seen_at      timestamptz NOT NULL DEFAULT now(),
  last_seen_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, external_id)
);
CREATE INDEX intelligence_signal_ws_status_seen
  ON intelligence_signal (workspace_id, status, last_seen_at DESC);
CREATE INDEX intelligence_signal_ws_subreddit
  ON intelligence_signal (workspace_id, subreddit);

-- +goose Down
-- +goose StatementBegin
DO $$
DECLARE source_rows int;
DECLARE signal_rows int;
BEGIN
  SELECT count(*) INTO source_rows FROM intelligence_source;
  IF source_rows > 0 THEN
    RAISE EXCEPTION 'intelligence_source 仍有 % 条数据，拒绝回滚；请保留表并前滚修复', source_rows;
  END IF;
  SELECT count(*) INTO signal_rows FROM intelligence_signal;
  IF signal_rows > 0 THEN
    RAISE EXCEPTION 'intelligence_signal 仍有 % 条数据，拒绝回滚；请保留表并前滚修复', signal_rows;
  END IF;
END $$;
-- +goose StatementEnd
DROP TABLE intelligence_signal;
DROP TABLE intelligence_source;
