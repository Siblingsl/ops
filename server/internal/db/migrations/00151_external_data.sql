-- A-02 / UA-02-1：第三方数据平台（千瓜 / 蝉妈妈 / 灰豚）用户自行导出报表的外部数据事实。
-- 合规口径见 D-236：仅导入用户自行导出的 CSV / Excel / 截图或链接文本；不做绕过登录、
-- 验证码、反爬的自动抓取；截图导入复用既有 metric_screenshot 手动核对流程，本迁移不另起 OCR 链路。
-- 数据模型：来源（source）→ 导入批次（import，含预览/提交/失败/废弃状态与列映射）→ 账号事实（account_fact）/ 作品事实（work_fact）。

-- +goose Up
CREATE TABLE external_data_source (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  provider    text NOT NULL CHECK (provider IN ('qiangua','chanmama','huitun','manual')),
  name        text NOT NULL,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  config      jsonb NOT NULL DEFAULT '{}',
  created_by  uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX external_data_source_ws
  ON external_data_source (workspace_id, provider);

CREATE TABLE external_data_import (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  source_id    uuid REFERENCES external_data_source(id) ON DELETE SET NULL,
  format       text NOT NULL CHECK (format IN ('csv','xlsx','image','link_text')),
  file_name    text NOT NULL DEFAULT '',
  file_sha256  text NOT NULL DEFAULT '',
  mapping      jsonb NOT NULL DEFAULT '{}',
  row_count    integer NOT NULL DEFAULT 0,
  status       text NOT NULL DEFAULT 'preview'
               CHECK (status IN ('preview','committed','failed','discarded')),
  preview      jsonb NOT NULL DEFAULT '{}',
  error        jsonb NOT NULL DEFAULT '{}',
  created_by   uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  committed_at timestamptz
);
CREATE INDEX external_data_import_ws_source
  ON external_data_import (workspace_id, source_id, created_at DESC);

CREATE TABLE external_account_fact (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  provider     text NOT NULL CHECK (provider IN ('qiangua','chanmama','huitun','manual')),
  platform     text NOT NULL DEFAULT '',
  external_key text NOT NULL,
  display_name text NOT NULL DEFAULT '',
  captured_at  timestamptz NOT NULL DEFAULT now(),
  metrics      jsonb NOT NULL DEFAULT '{}',
  import_id    uuid REFERENCES external_data_import(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, provider, external_key, captured_at)
);
CREATE INDEX external_account_fact_ws_key
  ON external_account_fact (workspace_id, provider, external_key);

CREATE TABLE external_work_fact (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  provider     text NOT NULL CHECK (provider IN ('qiangua','chanmama','huitun','manual')),
  platform     text NOT NULL DEFAULT '',
  external_key text NOT NULL,
  title        text NOT NULL DEFAULT '',
  publish_at   timestamptz,
  captured_at  timestamptz NOT NULL DEFAULT now(),
  metrics      jsonb NOT NULL DEFAULT '{}',
  import_id    uuid REFERENCES external_data_import(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, provider, external_key, captured_at)
);
CREATE INDEX external_work_fact_ws_key
  ON external_work_fact (workspace_id, provider, external_key);

-- +goose Down
-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM external_work_fact) THEN
    RAISE EXCEPTION 'external_work_fact 仍有数据，拒绝回滚；请保留表并前滚修复';
  END IF;
  IF EXISTS (SELECT 1 FROM external_account_fact) THEN
    RAISE EXCEPTION 'external_account_fact 仍有数据，拒绝回滚；请保留表并前滚修复';
  END IF;
  IF EXISTS (SELECT 1 FROM external_data_import) THEN
    RAISE EXCEPTION 'external_data_import 仍有数据，拒绝回滚；请保留表并前滚修复';
  END IF;
  IF EXISTS (SELECT 1 FROM external_data_source) THEN
    RAISE EXCEPTION 'external_data_source 仍有数据，拒绝回滚；请保留表并前滚修复';
  END IF;
END;
$$;
-- +goose StatementEnd
DROP TABLE external_work_fact;
DROP TABLE external_account_fact;
DROP TABLE external_data_import;
DROP TABLE external_data_source;
