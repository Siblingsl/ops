-- D-02 / UD-02-1：视频指标复盘最小列增量（metric_snapshot 三列 + work_metric_d7 视图 + 修订触发器）。
-- 设计依据 docs/44 §5.1：通用视频可空列，旧数据回填 NULL 兼容；平台特有指标仍进既有 metric_meta JSONB，不膨胀表列。

-- +goose Up
ALTER TABLE metric_snapshot
  ADD COLUMN avg_view_duration_sec integer CHECK (avg_view_duration_sec IS NULL OR avg_view_duration_sec >= 0),
  ADD COLUMN completion_rate_bp integer CHECK (completion_rate_bp IS NULL OR completion_rate_bp BETWEEN 0 AND 10000),
  ADD COLUMN watch_time_sec bigint CHECK (watch_time_sec IS NULL OR watch_time_sec >= 0);

-- 沿用 00050 的选点口径（质量过滤、来源排序、节点兜底），仅暴露三列视频留存指标。
CREATE OR REPLACE VIEW work_metric_d7 AS
SELECT DISTINCT ON (m.work_id)
  m.work_id, m.id AS metric_id, m.day_offset, m.source, m.captured_at,
  m.reads, m.likes, m.wows, m.favorites, m.comments, m.shares, m.follows_gained,
  CASE WHEN m.likes IS NULL AND m.wows IS NULL AND m.favorites IS NULL AND m.comments IS NULL AND m.shares IS NULL THEN NULL
    ELSE coalesce(m.likes,0)+coalesce(m.wows,0)+coalesce(m.favorites,0)+coalesce(m.comments,0)+coalesce(m.shares,0) END AS interactions,
  m.impressions,
  m.read_unit, m.share_unit, m.quality_state,
  (m.day_offset = 7) AS node_exact,
  m.as_of_at, m.observed_at,
  m.avg_view_duration_sec, m.completion_rate_bp, m.watch_time_sec
FROM metric_snapshot m
WHERE m.quality_state = 'approved' AND metric_source_supported(m.source)
ORDER BY m.work_id,
  CASE WHEN m.day_offset <= 7 THEN 0 WHEN m.day_offset IS NULL THEN 1 ELSE 2 END,
  CASE WHEN m.day_offset <= 7 THEN -m.day_offset ELSE m.day_offset END,
  metric_source_rank(m.source),
  m.captured_at DESC;

-- 修订：新增三列变更同样推进 revision（§8.5 口径扩展），其余列与 00050 保持一致。
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION metric_snapshot_bump_revision() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.work_id, NEW.captured_at, NEW.reads, NEW.impressions, NEW.likes, NEW.wows, NEW.favorites,
      NEW.comments, NEW.shares, NEW.follows_gained, NEW.note, NEW.source, NEW.day_offset, NEW.external_id,
      NEW.read_unit, NEW.share_unit, NEW.quality_state, NEW.observation_id, NEW.corrects_observation_id,
      NEW.observed_at, NEW.as_of_at, NEW.metric_meta,
      NEW.avg_view_duration_sec, NEW.completion_rate_bp, NEW.watch_time_sec)
     IS DISTINCT FROM
     (OLD.work_id, OLD.captured_at, OLD.reads, OLD.impressions, OLD.likes, OLD.wows, OLD.favorites,
      OLD.comments, OLD.shares, OLD.follows_gained, OLD.note, OLD.source, OLD.day_offset, OLD.external_id,
      OLD.read_unit, OLD.share_unit, OLD.quality_state, OLD.observation_id, OLD.corrects_observation_id,
      OLD.observed_at, OLD.as_of_at, OLD.metric_meta,
      OLD.avg_view_duration_sec, OLD.completion_rate_bp, OLD.watch_time_sec) THEN
    NEW.revision := OLD.revision + 1;
  ELSE
    NEW.revision := OLD.revision;
  END IF;
  RETURN NEW;
END
$$;
-- +goose StatementEnd

-- +goose Down
-- 存在任一非空视频指标值时拒绝回滚（数据保护）；空库才可退到 00149 的视图/触发器口径。
-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM metric_snapshot
             WHERE avg_view_duration_sec IS NOT NULL
                OR completion_rate_bp IS NOT NULL
                OR watch_time_sec IS NOT NULL) THEN
    RAISE EXCEPTION 'cannot roll back video metrics while non-null completion/watch values exist; preserve data and roll back the application first';
  END IF;
END
$$;
-- +goose StatementEnd

DROP VIEW work_metric_d7;
CREATE VIEW work_metric_d7 AS
SELECT DISTINCT ON (m.work_id)
  m.work_id, m.id AS metric_id, m.day_offset, m.source, m.captured_at,
  m.reads, m.likes, m.wows, m.favorites, m.comments, m.shares, m.follows_gained,
  CASE WHEN m.likes IS NULL AND m.wows IS NULL AND m.favorites IS NULL AND m.comments IS NULL AND m.shares IS NULL THEN NULL
    ELSE coalesce(m.likes,0)+coalesce(m.wows,0)+coalesce(m.favorites,0)+coalesce(m.comments,0)+coalesce(m.shares,0) END AS interactions,
  m.impressions,
  m.read_unit, m.share_unit, m.quality_state,
  (m.day_offset = 7) AS node_exact,
  m.as_of_at, m.observed_at
FROM metric_snapshot m
WHERE m.quality_state = 'approved' AND metric_source_supported(m.source)
ORDER BY m.work_id,
  CASE WHEN m.day_offset <= 7 THEN 0 WHEN m.day_offset IS NULL THEN 1 ELSE 2 END,
  CASE WHEN m.day_offset <= 7 THEN -m.day_offset ELSE m.day_offset END,
  metric_source_rank(m.source),
  m.captured_at DESC;

-- 先还原触发器函数，再删列：否则函数体里对新列的引用会阻止 DROP COLUMN。
-- +goose StatementBegin
CREATE OR REPLACE FUNCTION metric_snapshot_bump_revision() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.work_id, NEW.captured_at, NEW.reads, NEW.impressions, NEW.likes, NEW.wows, NEW.favorites,
      NEW.comments, NEW.shares, NEW.follows_gained, NEW.note, NEW.source, NEW.day_offset, NEW.external_id,
      NEW.read_unit, NEW.share_unit, NEW.quality_state, NEW.observation_id, NEW.corrects_observation_id,
      NEW.observed_at, NEW.as_of_at, NEW.metric_meta)
     IS DISTINCT FROM
     (OLD.work_id, OLD.captured_at, OLD.reads, OLD.impressions, OLD.likes, OLD.wows, OLD.favorites,
      OLD.comments, OLD.shares, OLD.follows_gained, OLD.note, OLD.source, OLD.day_offset, OLD.external_id,
      OLD.read_unit, OLD.share_unit, OLD.quality_state, OLD.observation_id, OLD.corrects_observation_id,
      OLD.observed_at, OLD.as_of_at, OLD.metric_meta) THEN
    NEW.revision := OLD.revision + 1;
  ELSE
    NEW.revision := OLD.revision;
  END IF;
  RETURN NEW;
END
$$;
-- +goose StatementEnd

ALTER TABLE metric_snapshot
  DROP COLUMN avg_view_duration_sec,
  DROP COLUMN completion_rate_bp,
  DROP COLUMN watch_time_sec;
