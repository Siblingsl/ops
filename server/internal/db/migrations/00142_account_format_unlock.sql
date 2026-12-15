-- +goose Up
ALTER TABLE platform_account DROP CONSTRAINT IF EXISTS platform_account_platform_format_check;
ALTER TABLE platform_account DROP CONSTRAINT IF EXISTS platform_account_content_format_check;
ALTER TABLE platform_account DROP CONSTRAINT IF EXISTS platform_account_platform_check;
ALTER TABLE platform_account ALTER COLUMN content_format DROP NOT NULL;
ALTER TABLE platform_account ADD COLUMN preferred_formats text[] NOT NULL DEFAULT '{}';

ALTER TABLE work ADD COLUMN format_family text NOT NULL DEFAULT '';
UPDATE work SET format_family = CASE content_format
  WHEN 'long_article' THEN 'article'
  WHEN 'qa_article'   THEN 'article'
  WHEN 'briefing'     THEN 'article'
  WHEN 'image_note'   THEN 'note'
  WHEN 'list_note'    THEN 'note'
  WHEN 'card_post'    THEN 'card'
  WHEN 'script'       THEN 'script'
  WHEN 'comic'        THEN 'comic'
  WHEN 'micro_post'   THEN 'dynamic'
  ELSE '' END
WHERE format_family = '';

UPDATE platform_account
   SET preferred_formats = ARRAY[content_format]
 WHERE content_format IS NOT NULL AND content_format <> ''
   AND cardinality(preferred_formats) = 0;

COMMENT ON COLUMN platform_account.content_format IS '默认形态（可空；平台内 format_key）；兼容窗口内服务端始终写非空默认值';
COMMENT ON COLUMN platform_account.preferred_formats IS '常用形态偏好（平台内 format_key，有序、去重、可空，≤8）';
COMMENT ON COLUMN work.format_family IS '创建时快照的全局形态族；历史数据按 00142 回填';

-- +goose Down
-- 守卫：任何新形态/新平台/空默认值都会让旧代码崩溃，拒绝回滚并列出原因。
-- +goose StatementBegin
DO $$
DECLARE bad int;
BEGIN
  SELECT count(*) INTO bad FROM platform_account
   WHERE content_format IS NULL
      OR content_format NOT IN ('long_article','image_note','comic','qa_article','briefing','list_note','card_post','script','micro_post');
  IF bad > 0 THEN RAISE EXCEPTION 'cannot roll back 00142: % platform_account rows have NULL or non-legacy content_format', bad; END IF;

  SELECT count(*) INTO bad FROM platform_account WHERE platform NOT IN ('wechat_mp','xhs','toutiao');
  IF bad > 0 THEN RAISE EXCEPTION 'cannot roll back 00142: % platform_account rows use non-legacy platform', bad; END IF;

  -- 平台与形态组合必须落在旧 CHECK 允许的组合内，否则下方 ADD CONSTRAINT 会以模糊的约束错误失败。
  SELECT count(*) INTO bad FROM platform_account
   WHERE platform IN ('wechat_mp','xhs','toutiao') AND content_format IS NOT NULL AND NOT (
     (platform = 'wechat_mp' AND content_format IN ('long_article','qa_article','briefing','card_post','script','comic')) OR
     (platform = 'xhs' AND content_format IN ('image_note','list_note','card_post','script','comic')) OR
     (platform = 'toutiao' AND content_format IN ('long_article','micro_post')));
  IF bad > 0 THEN RAISE EXCEPTION 'cannot roll back 00142: % accounts have platform/format pair rejected by legacy CHECK', bad; END IF;

  SELECT count(*) INTO bad FROM work
   WHERE content_format NOT IN ('long_article','image_note','comic','qa_article','briefing','list_note','card_post','script','micro_post');
  IF bad > 0 THEN RAISE EXCEPTION 'cannot roll back 00142: % work rows use non-legacy content_format', bad; END IF;

  -- 新增偏好数据保护：多选/与默认不同的偏好无法折回旧模型，拒绝回滚避免静默丢失。
  SELECT count(*) INTO bad FROM platform_account
   WHERE content_format IS NOT NULL
     AND preferred_formats IS DISTINCT FROM ARRAY[content_format];
  IF bad > 0 THEN RAISE EXCEPTION 'cannot roll back 00142: % accounts have preferred_formats beyond legacy default', bad; END IF;
END $$;
-- +goose StatementEnd
ALTER TABLE platform_account ALTER COLUMN content_format SET NOT NULL;
ALTER TABLE platform_account DROP COLUMN preferred_formats;
ALTER TABLE work DROP COLUMN format_family;
ALTER TABLE platform_account ADD CONSTRAINT platform_account_platform_check
  CHECK (platform IN ('wechat_mp', 'xhs', 'toutiao'));
ALTER TABLE platform_account ADD CONSTRAINT platform_account_content_format_check
  CHECK (content_format IN ('long_article','image_note','comic','qa_article','briefing','list_note','card_post','script','micro_post'));
ALTER TABLE platform_account ADD CONSTRAINT platform_account_platform_format_check CHECK (
  (platform = 'wechat_mp' AND content_format IN ('long_article','qa_article','briefing','card_post','script','comic')) OR
  (platform = 'xhs' AND content_format IN ('image_note','list_note','card_post','script','comic')) OR
  (platform = 'toutiao' AND content_format IN ('long_article','micro_post'))
);
