-- D-01 / UD-01-1：视频媒体资产与时间码分镜底座（work_media_asset / work_video_beat）。
-- 设计依据 docs/44 §5.2；云端只存轻量结构化事实，大视频实体留在本机（storage_mode=desktop_local，
-- 仅登记哈希/规格/本机加密路径索引），不把大文件落服务端。

-- +goose Up
CREATE TABLE work_media_asset (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  work_id             uuid NOT NULL REFERENCES work(id) ON DELETE CASCADE,
  role                text NOT NULL CHECK (role IN
                        ('primary_video', 'cover_landscape', 'cover_portrait', 'cover_ab_variant', 'subtitle_track', 'audio_temp')),
  language_code       text NOT NULL DEFAULT '',
  storage_mode        text NOT NULL CHECK (storage_mode IN ('desktop_local', 'cloud_asset', 'inline_text')),
  cloud_asset_id      uuid,
  origin_device_id    text,
  local_path_hash     text,
  file_name           text NOT NULL DEFAULT '',
  mime                text NOT NULL DEFAULT '',
  container           text,
  video_codec         text,
  audio_codec         text,
  file_bytes          bigint CHECK (file_bytes IS NULL OR file_bytes >= 0),
  sha256              text,
  duration_ms         integer CHECK (duration_ms IS NULL OR duration_ms >= 0),
  width               integer CHECK (width IS NULL OR width >= 0),
  height              integer CHECK (height IS NULL OR height >= 0),
  fps                 numeric(6,2) CHECK (fps IS NULL OR fps >= 0),
  bitrate_kbps        integer CHECK (bitrate_kbps IS NULL OR bitrate_kbps >= 0),
  keyframe_asset_ids  uuid[] NOT NULL DEFAULT '{}',
  subtitle_content    text,
  spec_check          jsonb NOT NULL DEFAULT '{}'::jsonb,
  cover_safe_area     jsonb,
  revision            integer NOT NULL DEFAULT 1,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX work_media_asset_ws_work ON work_media_asset (workspace_id, work_id);
CREATE INDEX work_media_asset_work_role ON work_media_asset (work_id, role);

CREATE TABLE work_video_beat (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id       uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  work_id            uuid NOT NULL REFERENCES work(id) ON DELETE CASCADE,
  position           integer NOT NULL CHECK (position >= 1),
  beat_type          text NOT NULL CHECK (beat_type IN
                       ('hook', 'context', 'core_point', 'demo', 'climax', 'cta')),
  chapter_title      text NOT NULL DEFAULT '',
  start_sec          numeric(10,2) CHECK (start_sec IS NULL OR start_sec >= 0),
  target_duration_sec numeric(10,2) CHECK (target_duration_sec IS NULL OR target_duration_sec >= 0),
  spoken_script      text NOT NULL DEFAULT '',
  visual_cue         text NOT NULL DEFAULT '',
  on_screen_text     text NOT NULL DEFAULT '',
  interaction_cue    text NOT NULL DEFAULT '',
  origin             text NOT NULL DEFAULT 'human' CHECK (origin IN ('human', 'ai')),
  revision           integer NOT NULL DEFAULT 1,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (work_id, position)
);
CREATE INDEX work_video_beat_ws_work ON work_video_beat (workspace_id, work_id);

-- +goose Down
-- +goose StatementBegin
DO $$
DECLARE asset_rows int;
DECLARE beat_rows int;
BEGIN
  SELECT count(*) INTO asset_rows FROM work_media_asset;
  IF asset_rows > 0 THEN
    RAISE EXCEPTION 'work_media_asset 仍有 % 条数据，拒绝回滚；请保留表并前滚修复', asset_rows;
  END IF;
  SELECT count(*) INTO beat_rows FROM work_video_beat;
  IF beat_rows > 0 THEN
    RAISE EXCEPTION 'work_video_beat 仍有 % 条数据，拒绝回滚；请保留表并前滚修复', beat_rows;
  END IF;
END $$;
-- +goose StatementEnd
DROP TABLE work_video_beat;
DROP TABLE work_media_asset;
