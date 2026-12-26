-- +goose Up
-- docs/48 §4：放开 B站(bilibili)、视频号(wechat_channels)与头条(toutiao 连接态)的库层枚举与前缀限制。
-- 数据保护原则：只放宽 CHECK，不改列类型、不删数据、不重建外键。

-- 1) platform_connection：平台与外部键前缀
ALTER TABLE platform_connection DROP CONSTRAINT IF EXISTS platform_connection_platform_check;
ALTER TABLE platform_connection DROP CONSTRAINT IF EXISTS platform_connection_external_account_key_check;
ALTER TABLE platform_connection ADD CONSTRAINT platform_connection_platform_check
  CHECK (platform IN ('wechat_mp', 'xhs', 'toutiao', 'bilibili', 'wechat_channels'));
ALTER TABLE platform_connection ADD CONSTRAINT platform_connection_external_account_key_check
  CHECK (external_account_key ~ '^(wechat_biz|xhs_user_id|toutiao_user_id|toutiao_creator|bilibili_mid|wechat_channels_finder):.+');

-- 2) platform_sync_operation
ALTER TABLE platform_sync_operation DROP CONSTRAINT IF EXISTS platform_sync_operation_platform_check;
ALTER TABLE platform_sync_operation ADD CONSTRAINT platform_sync_operation_platform_check
  CHECK (platform IN ('wechat_mp', 'xhs', 'toutiao', 'bilibili', 'wechat_channels'));

-- 3) platform_account_snapshot
ALTER TABLE platform_account_snapshot DROP CONSTRAINT IF EXISTS platform_account_snapshot_platform_check;
ALTER TABLE platform_account_snapshot DROP CONSTRAINT IF EXISTS platform_account_snapshot_external_account_key_check;
ALTER TABLE platform_account_snapshot ADD CONSTRAINT platform_account_snapshot_platform_check
  CHECK (platform IN ('wechat_mp', 'xhs', 'toutiao', 'bilibili', 'wechat_channels'));
ALTER TABLE platform_account_snapshot ADD CONSTRAINT platform_account_snapshot_external_account_key_check
  CHECK (external_account_key ~ '^(wechat_biz|xhs_user_id|toutiao_user_id|toutiao_creator|bilibili_mid|wechat_channels_finder):.+');

-- 4) platform_work_mirror（含 remote_content_type 扩展）
ALTER TABLE platform_work_mirror DROP CONSTRAINT IF EXISTS platform_work_mirror_platform_check;
ALTER TABLE platform_work_mirror DROP CONSTRAINT IF EXISTS platform_work_mirror_external_account_key_check;
ALTER TABLE platform_work_mirror DROP CONSTRAINT IF EXISTS platform_work_mirror_remote_content_type_check;
ALTER TABLE platform_work_mirror ADD CONSTRAINT platform_work_mirror_platform_check
  CHECK (platform IN ('wechat_mp', 'xhs', 'toutiao', 'bilibili', 'wechat_channels'));
ALTER TABLE platform_work_mirror ADD CONSTRAINT platform_work_mirror_external_account_key_check
  CHECK (external_account_key ~ '^(wechat_biz|xhs_user_id|toutiao_user_id|toutiao_creator|bilibili_mid|wechat_channels_finder):.+');
ALTER TABLE platform_work_mirror ADD CONSTRAINT platform_work_mirror_remote_content_type_check
  CHECK (remote_content_type IN (
    'image_note', 'video_note', 'wechat_article', 'toutiao_article', 'toutiao_micro_post',
    'bilibili_video', 'bilibili_column', 'bilibili_dynamic',
    'wechat_channels_video', 'wechat_channels_image',
    'unknown'
  ));

-- 5) platform_metric_observation（无 platform 列，只改前缀正则与 source）
ALTER TABLE platform_metric_observation DROP CONSTRAINT IF EXISTS platform_metric_observation_external_account_key_check;
ALTER TABLE platform_metric_observation DROP CONSTRAINT IF EXISTS platform_metric_observation_source_check;
ALTER TABLE platform_metric_observation ADD CONSTRAINT platform_metric_observation_external_account_key_check
  CHECK (external_account_key ~ '^(wechat_biz|xhs_user_id|toutiao_user_id|toutiao_creator|bilibili_mid|wechat_channels_finder):.+');
ALTER TABLE platform_metric_observation ADD CONSTRAINT platform_metric_observation_source_check
  CHECK (source IN ('wechat_browser', 'xhs_browser', 'toutiao_browser', 'bilibili_browser', 'wechat_channels_browser', 'file', 'screenshot', 'paste', 'manual'));

-- 6) 发布引擎四表 + 熔断表
ALTER TABLE publish_manifest DROP CONSTRAINT IF EXISTS publish_manifest_platform_check;
ALTER TABLE publish_manifest ADD CONSTRAINT publish_manifest_platform_check
  CHECK (platform IN ('wechat_mp', 'xhs', 'toutiao', 'bilibili', 'wechat_channels'));

ALTER TABLE publish_task DROP CONSTRAINT IF EXISTS publish_task_platform_check;
ALTER TABLE publish_task ADD CONSTRAINT publish_task_platform_check
  CHECK (platform IN ('wechat_mp', 'xhs', 'toutiao', 'bilibili', 'wechat_channels'));

ALTER TABLE publish_channel_state DROP CONSTRAINT IF EXISTS publish_channel_state_platform_check;
ALTER TABLE publish_channel_state ADD CONSTRAINT publish_channel_state_platform_check
  CHECK (platform IN ('wechat_mp', 'xhs', 'toutiao', 'bilibili', 'wechat_channels'));

ALTER TABLE publish_health_check DROP CONSTRAINT IF EXISTS publish_health_check_platform_check;
ALTER TABLE publish_health_check ADD CONSTRAINT publish_health_check_platform_check
  CHECK (platform IN ('wechat_mp', 'xhs', 'toutiao', 'bilibili', 'wechat_channels'));

ALTER TABLE platform_adapter_breaker DROP CONSTRAINT IF EXISTS platform_adapter_breaker_platform_check;
ALTER TABLE platform_adapter_breaker ADD CONSTRAINT platform_adapter_breaker_platform_check
  CHECK (platform IN ('wechat_mp', 'xhs', 'toutiao', 'bilibili', 'wechat_channels'));

-- 7) 对标目标表（B站开启对标；视频号 SupportsBenchmark=false 不放行）
ALTER TABLE benchmark_target DROP CONSTRAINT IF EXISTS benchmark_target_platform_check;
ALTER TABLE benchmark_target ADD CONSTRAINT benchmark_target_platform_check
  CHECK (platform IN ('wechat_mp', 'xhs', 'toutiao', 'bilibili'));

-- +goose Down
-- 数据保护守卫：存在任何新平台或新格式/新来源事实时拒绝回滚，绝不静默删数据。
-- +goose StatementBegin
DO $$
BEGIN
  -- 原则：逐表判断「是否存在不满足回滚后旧 CHECK 的行」，即新约束允许集合相对旧约束允许集合的补集。
  -- 用 NOT IN / !~ 精确取补集（而非只列 bilibili/wechat_channels），可 100% 防止意外写入的脏值在 Down 重建 CHECK 时才炸库或漏检；
  -- external_account_key 列虽为 NOT NULL，仍加 COALESCE 防三值逻辑漏判。
  IF EXISTS (SELECT 1 FROM platform_connection
             WHERE platform NOT IN ('wechat_mp', 'xhs')
                OR COALESCE(external_account_key, '') !~ '^(wechat_biz|xhs_user_id):') THEN
    RAISE EXCEPTION 'cannot roll back 00161: platform_connection has rows incompatible with legacy checks';
  END IF;
  IF EXISTS (SELECT 1 FROM platform_sync_operation
             WHERE platform NOT IN ('wechat_mp', 'xhs', 'toutiao')) THEN
    RAISE EXCEPTION 'cannot roll back 00161: platform_sync_operation has new platform rows';
  END IF;
  IF EXISTS (SELECT 1 FROM platform_account_snapshot
             WHERE platform NOT IN ('wechat_mp', 'xhs', 'toutiao')
                OR COALESCE(external_account_key, '') !~ '^(wechat_biz|xhs_user_id|toutiao_creator):') THEN
    RAISE EXCEPTION 'cannot roll back 00161: platform_account_snapshot has rows incompatible with legacy checks';
  END IF;
  IF EXISTS (SELECT 1 FROM platform_work_mirror
             WHERE platform NOT IN ('wechat_mp', 'xhs', 'toutiao')
                OR COALESCE(external_account_key, '') !~ '^(wechat_biz|xhs_user_id|toutiao_creator):'
                OR remote_content_type NOT IN ('image_note', 'video_note', 'wechat_article', 'toutiao_article', 'toutiao_micro_post', 'unknown')) THEN
    RAISE EXCEPTION 'cannot roll back 00161: platform_work_mirror has rows incompatible with legacy checks';
  END IF;
  IF EXISTS (SELECT 1 FROM platform_metric_observation
             WHERE source NOT IN ('wechat_browser', 'xhs_browser', 'toutiao_browser', 'file', 'screenshot', 'paste', 'manual')
                OR COALESCE(external_account_key, '') !~ '^(wechat_biz|xhs_user_id|toutiao_creator):') THEN
    RAISE EXCEPTION 'cannot roll back 00161: platform_metric_observation has rows incompatible with legacy checks';
  END IF;
  IF EXISTS (SELECT 1 FROM publish_manifest WHERE platform NOT IN ('wechat_mp', 'xhs', 'toutiao'))
     OR EXISTS (SELECT 1 FROM publish_task WHERE platform NOT IN ('wechat_mp', 'xhs', 'toutiao'))
     OR EXISTS (SELECT 1 FROM publish_channel_state WHERE platform NOT IN ('wechat_mp', 'xhs', 'toutiao'))
     OR EXISTS (SELECT 1 FROM publish_health_check WHERE platform NOT IN ('wechat_mp', 'xhs', 'toutiao')) THEN
    RAISE EXCEPTION 'cannot roll back 00161: publish tables have new platform rows';
  END IF;
END $$;
-- +goose StatementEnd

ALTER TABLE benchmark_target DROP CONSTRAINT IF EXISTS benchmark_target_platform_check;
ALTER TABLE benchmark_target ADD CONSTRAINT benchmark_target_platform_check
  CHECK (platform IN ('wechat_mp', 'xhs', 'toutiao'));

ALTER TABLE platform_adapter_breaker DROP CONSTRAINT IF EXISTS platform_adapter_breaker_platform_check;
ALTER TABLE platform_adapter_breaker ADD CONSTRAINT platform_adapter_breaker_platform_check
  CHECK (platform IN ('xhs', 'wechat_mp', 'toutiao'));

ALTER TABLE publish_health_check DROP CONSTRAINT IF EXISTS publish_health_check_platform_check;
ALTER TABLE publish_health_check ADD CONSTRAINT publish_health_check_platform_check
  CHECK (platform IN ('wechat_mp', 'xhs', 'toutiao'));
ALTER TABLE publish_channel_state DROP CONSTRAINT IF EXISTS publish_channel_state_platform_check;
ALTER TABLE publish_channel_state ADD CONSTRAINT publish_channel_state_platform_check
  CHECK (platform IN ('wechat_mp', 'xhs', 'toutiao'));
ALTER TABLE publish_task DROP CONSTRAINT IF EXISTS publish_task_platform_check;
ALTER TABLE publish_task ADD CONSTRAINT publish_task_platform_check
  CHECK (platform IN ('wechat_mp', 'xhs', 'toutiao'));
ALTER TABLE publish_manifest DROP CONSTRAINT IF EXISTS publish_manifest_platform_check;
ALTER TABLE publish_manifest ADD CONSTRAINT publish_manifest_platform_check
  CHECK (platform IN ('wechat_mp', 'xhs', 'toutiao'));

ALTER TABLE platform_metric_observation DROP CONSTRAINT IF EXISTS platform_metric_observation_source_check;
ALTER TABLE platform_metric_observation ADD CONSTRAINT platform_metric_observation_source_check
  CHECK (source IN ('wechat_browser', 'xhs_browser', 'toutiao_browser', 'file', 'screenshot', 'paste', 'manual'));
ALTER TABLE platform_metric_observation DROP CONSTRAINT IF EXISTS platform_metric_observation_external_account_key_check;
ALTER TABLE platform_metric_observation ADD CONSTRAINT platform_metric_observation_external_account_key_check
  CHECK (external_account_key ~ '^(wechat_biz|xhs_user_id|toutiao_creator):.+');

ALTER TABLE platform_work_mirror DROP CONSTRAINT IF EXISTS platform_work_mirror_remote_content_type_check;
ALTER TABLE platform_work_mirror ADD CONSTRAINT platform_work_mirror_remote_content_type_check
  CHECK (remote_content_type IN ('image_note', 'video_note', 'wechat_article', 'toutiao_article', 'toutiao_micro_post', 'unknown'));
ALTER TABLE platform_work_mirror DROP CONSTRAINT IF EXISTS platform_work_mirror_external_account_key_check;
ALTER TABLE platform_work_mirror ADD CONSTRAINT platform_work_mirror_external_account_key_check
  CHECK (external_account_key ~ '^(wechat_biz|xhs_user_id|toutiao_creator):.+');
ALTER TABLE platform_work_mirror DROP CONSTRAINT IF EXISTS platform_work_mirror_platform_check;
ALTER TABLE platform_work_mirror ADD CONSTRAINT platform_work_mirror_platform_check
  CHECK (platform IN ('wechat_mp', 'xhs', 'toutiao'));

ALTER TABLE platform_account_snapshot DROP CONSTRAINT IF EXISTS platform_account_snapshot_external_account_key_check;
ALTER TABLE platform_account_snapshot ADD CONSTRAINT platform_account_snapshot_external_account_key_check
  CHECK (external_account_key ~ '^(wechat_biz|xhs_user_id|toutiao_creator):.+');
ALTER TABLE platform_account_snapshot DROP CONSTRAINT IF EXISTS platform_account_snapshot_platform_check;
ALTER TABLE platform_account_snapshot ADD CONSTRAINT platform_account_snapshot_platform_check
  CHECK (platform IN ('wechat_mp', 'xhs', 'toutiao'));

ALTER TABLE platform_sync_operation DROP CONSTRAINT IF EXISTS platform_sync_operation_platform_check;
ALTER TABLE platform_sync_operation ADD CONSTRAINT platform_sync_operation_platform_check
  CHECK (platform IN ('wechat_mp', 'xhs', 'toutiao'));

ALTER TABLE platform_connection DROP CONSTRAINT IF EXISTS platform_connection_external_account_key_check;
ALTER TABLE platform_connection ADD CONSTRAINT platform_connection_external_account_key_check
  CHECK (external_account_key ~ '^(wechat_biz|xhs_user_id):.+');
ALTER TABLE platform_connection DROP CONSTRAINT IF EXISTS platform_connection_platform_check;
ALTER TABLE platform_connection ADD CONSTRAINT platform_connection_platform_check
  CHECK (platform IN ('wechat_mp', 'xhs'));
