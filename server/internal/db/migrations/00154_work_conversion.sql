-- B-14 / UB-14-1（D-242，U00-09 已批 D-240 顺延）：多形态逐篇转换记录。
-- 红线：显式逐篇转换；预览不写作品；确认后生成新作品并保留原作品与来源关系；
-- 不批量、不定时、不入发布自动链路。记录表只存参数、关系与校验 hash，不复制正文。

-- +goose Up
CREATE TABLE work_conversion (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  source_work_id  uuid NOT NULL REFERENCES work(id) ON DELETE CASCADE,
  target_work_id  uuid REFERENCES work(id) ON DELETE SET NULL,
  target_platform text NOT NULL,
  target_format  text NOT NULL,
  matrix_version  text NOT NULL,
  prompt_version  text NOT NULL,
  input_hash      text NOT NULL,
  nonce           text,
  status          text NOT NULL DEFAULT 'previewed'
                  CHECK (status IN ('previewed','created','failed')),
  needs_review    boolean NOT NULL DEFAULT false,
  review_detail   jsonb NOT NULL DEFAULT '{}',
  error_code      text NOT NULL DEFAULT '',
  error_text      text NOT NULL DEFAULT '',
  created_by      uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX work_conversion_ws_source
  ON work_conversion (workspace_id, source_work_id);

-- nonce 幂等：同工作区、同来源作品、同 nonce 只允许一条记录；nonce 为空不参与唯一约束。
CREATE UNIQUE INDEX work_conversion_nonce_unique
  ON work_conversion (workspace_id, source_work_id, nonce)
  WHERE nonce IS NOT NULL;

-- +goose Down
-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM work_conversion) THEN
    RAISE EXCEPTION 'work_conversion 仍有数据，拒绝回滚；请保留表并前滚修复';
  END IF;
END;
$$;
-- +goose StatementEnd
DROP TABLE work_conversion;
