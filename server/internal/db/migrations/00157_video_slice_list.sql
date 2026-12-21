-- D-05 / UD-05-3：视频切片清单（work_video_slice）。
-- 单篇作品的显式切片选择；预览不落库，保存由用户逐篇确认；不进入定时/自动发布。
-- 字段：position/start_sec/end_sec/title/hook_text/subtitle_suggestion/created_by/created_at。

-- +goose Up
CREATE TABLE work_video_slice (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id         uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  work_id              uuid NOT NULL REFERENCES work(id) ON DELETE CASCADE,
  position             integer NOT NULL CHECK (position >= 1),
  start_sec            numeric(10,2) NOT NULL CHECK (start_sec >= 0),
  end_sec              numeric(10,2) NOT NULL CHECK (end_sec > start_sec),
  title                text NOT NULL DEFAULT '',
  hook_text            text NOT NULL DEFAULT '',
  subtitle_suggestion  text NOT NULL DEFAULT '',
  created_by           uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (work_id, position)
);
CREATE INDEX work_video_slice_ws_work ON work_video_slice (workspace_id, work_id);

-- +goose Down
-- 表中有数据时拒绝回退（保护已确认切片清单）；空表才允许 DROP。
-- +goose StatementBegin
DO $$
DECLARE slice_rows int;
BEGIN
  SELECT count(*) INTO slice_rows FROM work_video_slice;
  IF slice_rows > 0 THEN
    RAISE EXCEPTION 'work_video_slice 仍有 % 条切片清单记录，拒绝回退；请先在应用内逐条清理', slice_rows;
  END IF;
END $$;
-- +goose StatementEnd
DROP TABLE work_video_slice;
