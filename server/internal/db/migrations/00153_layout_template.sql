-- B-12 / UB-12-1（D-235）：工作区级组件化排版模板库。
-- layout_template：区块序列（blocks jsonb）+ 主题 Token（theme jsonb）+ schema 版本号；
-- layout_theme：可复用的命名主题 Token 集合（模板可直接内嵌 theme，也可引用主题）。
-- 红线：不做第三方模板市场；不提供批量/全部执行类接口；写入仅经本工单后续接口逐份保存。

-- +goose Up
CREATE TABLE layout_template (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  name            text NOT NULL,
  platform        text NOT NULL CHECK (platform IN ('wechat_mp','xiaohongshu')),
  blocks          jsonb NOT NULL DEFAULT '[]',
  theme           jsonb NOT NULL DEFAULT '{}',
  schema_version  integer NOT NULL,
  created_by      uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  revision        integer NOT NULL DEFAULT 1,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX layout_template_ws_created
  ON layout_template (workspace_id, created_at DESC);

CREATE TABLE layout_theme (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  name         text NOT NULL,
  tokens       jsonb NOT NULL DEFAULT '{}',
  created_by   uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX layout_theme_ws_created
  ON layout_theme (workspace_id, created_at DESC);

-- +goose Down
-- 数据保护：任一表存在记录时拒绝回滚；空库才可退到 00152 口径。
-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM layout_theme) THEN
    RAISE EXCEPTION 'layout_theme 仍有数据，拒绝回滚；请保留表并前滚修复';
  END IF;
  IF EXISTS (SELECT 1 FROM layout_template) THEN
    RAISE EXCEPTION 'layout_template 仍有数据，拒绝回滚；请保留表并前滚修复';
  END IF;
END;
$$;
-- +goose StatementEnd
DROP TABLE layout_theme;
DROP TABLE layout_template;
