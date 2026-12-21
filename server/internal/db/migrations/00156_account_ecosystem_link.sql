-- C-05（docs/44 §5.2）：公众号 ↔ 视频号生态绑定。
-- 一个工作区内，一个公众号账号可绑定一个视频号账号；同一对账号重复绑定被唯一约束拦截。
-- extension_link 为可选的公众号文章扩展链接（视频号图文可挂公众号文章）。

-- +goose Up
CREATE TABLE account_ecosystem_link (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id           uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  wechat_mp_account_id   uuid NOT NULL REFERENCES platform_account(id) ON DELETE CASCADE,
  channels_account_id    uuid NOT NULL REFERENCES platform_account(id) ON DELETE CASCADE,
  extension_link         text,
  created_by             uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  created_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT account_ecosystem_link_mp_channels_unique
    UNIQUE (workspace_id, wechat_mp_account_id, channels_account_id),
  CONSTRAINT account_ecosystem_link_extension_link_check
    CHECK (extension_link IS NULL OR length(extension_link) BETWEEN 1 AND 512)
);

CREATE INDEX account_ecosystem_link_workspace ON account_ecosystem_link (workspace_id);

-- +goose Down
-- 数据保护守卫：存在绑定记录时拒绝回滚，避免丢失公众号↔视频号绑定关系。
-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM account_ecosystem_link) THEN
    RAISE EXCEPTION 'cannot roll back 00156: account_ecosystem_link still has rows';
  END IF;
END $$;
-- +goose StatementEnd

DROP TABLE IF EXISTS account_ecosystem_link;
