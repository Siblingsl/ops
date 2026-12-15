-- D-232 / 0-4：创作模板新增所属平台列与查询索引。
-- 不回填旧用户模板：platform='' 表示「通用（旧）」（R-03/R-07）。内置模板是代码派生，不在表中。

-- +goose Up
ALTER TABLE creation_template ADD COLUMN platform text NOT NULL DEFAULT '';
CREATE INDEX creation_template_workspace_platform
  ON creation_template (workspace_id, platform, content_format) WHERE deleted_at IS NULL;
COMMENT ON COLUMN creation_template.platform IS '所属平台；空串=通用（旧），仅对 legacy 三平台同 key 生效';
-- 不回填旧用户模板：platform='' 表示「通用（旧）」（R-03/R-07）。内置模板是代码派生，不在表中。

-- +goose Down
-- +goose StatementBegin
DO $$
DECLARE bad int;
BEGIN
  SELECT count(*) INTO bad FROM creation_template WHERE platform <> '';
  IF bad > 0 THEN RAISE EXCEPTION 'cannot roll back 00143: % templates have explicit platform; export or clear them first', bad; END IF;
END $$;
-- +goose StatementEnd
DROP INDEX creation_template_workspace_platform;
ALTER TABLE creation_template DROP COLUMN platform;
