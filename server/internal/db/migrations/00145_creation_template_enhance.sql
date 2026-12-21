-- B-07 / UB-07-1：创作模板增强（标签、元数据、修订号与版本快照表）。
-- expand-only：只加列与新表，不改 00058/00143 的既有列；旧模板按默认值回填，无需手工数据迁移。
-- 内置模板仍是代码派生，不在表中；版本快照只针对工作区模板。

-- +goose Up
ALTER TABLE creation_template ADD COLUMN tags text[] NOT NULL DEFAULT '{}';
ALTER TABLE creation_template ADD COLUMN meta jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE creation_template ADD COLUMN revision int NOT NULL DEFAULT 1;
COMMENT ON COLUMN creation_template.tags IS '模板标签，用于列表筛选与画像推荐';
COMMENT ON COLUMN creation_template.meta IS '模板扩展元数据（只读建议等），键值对 JSONB';
COMMENT ON COLUMN creation_template.revision IS '当前修订号；每次保存快照后递增，从 1 起';

CREATE TABLE creation_template_version (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  template_id uuid NOT NULL REFERENCES creation_template(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  revision    int NOT NULL,
  snapshot    jsonb NOT NULL DEFAULT '{}'::jsonb,
  note        text NOT NULL DEFAULT '',
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (template_id, revision)
);
CREATE INDEX creation_template_version_template_idx
  ON creation_template_version (workspace_id, template_id, created_at DESC);

-- +goose Down
-- +goose StatementBegin
DO $$
DECLARE version_rows int;
DECLARE enhanced_rows int;
BEGIN
  SELECT count(*) INTO version_rows FROM creation_template_version;
  IF version_rows > 0 THEN
    RAISE EXCEPTION 'cannot roll back 00145: % template version snapshots exist; delete or export them first', version_rows;
  END IF;
  SELECT count(*) INTO enhanced_rows FROM creation_template
    WHERE revision <> 1 OR tags <> '{}' OR meta <> '{}'::jsonb;
  IF enhanced_rows > 0 THEN
    RAISE EXCEPTION 'cannot roll back 00145: % templates carry tags/meta/revision data; export or clear them first', enhanced_rows;
  END IF;
END $$;
-- +goose StatementEnd
DROP TABLE creation_template_version;
ALTER TABLE creation_template DROP COLUMN revision;
ALTER TABLE creation_template DROP COLUMN meta;
ALTER TABLE creation_template DROP COLUMN tags;
