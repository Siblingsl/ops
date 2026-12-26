-- BW-04（docs/50 §5.1/§5.2/§17）：AI 浏览器多窗口 W0 三表。
-- 1) agent_window：窗口档案（一条记录 = 一个 AI 浏览器窗口 = 一个独立沙盒 profile）；
--    归属全部由服务端关系派生（工作区 + 本人），不接受客户端任意 owner。
-- 2) agent_window_window_event：窗口生命周期事件审计流（创建/启动/停止/崩溃/接管/交还/清数据等）。
-- 3) agent_window_run_ref：run 与窗口引用/触碰账本（@窗口=pinned，本轮命令触达=touched），WB0-4 即需要。
-- 注意：agent_window.proxy_id / fingerprint_id 为逻辑引用（不建 FK），
--       避免与 00164 的 agent_window_proxy / agent_window_fingerprint 互相依赖；归属/存在性由服务端事务校验。
-- 回滚：Down 段三表任一有数据即 RAISE EXCEPTION 拒绝破坏性回滚（沿用 00158/00089 写法），空表才允许逆序 DROP。

-- +goose Up
CREATE TABLE agent_window (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id       uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  user_id            uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  desktop_device_id  uuid,                         -- 绑定的桌面设备（可为空：由首次登记的桌面回填）
  name               text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 48),
  group_name         text NOT NULL DEFAULT '' CHECK (char_length(group_name) <= 32),
  tags               text[] NOT NULL DEFAULT '{}',
  ordinal            int  NOT NULL DEFAULT 0 CHECK (ordinal BETWEEN 0 AND 999),  -- 展示序号 #1..#N（每用户内唯一，由服务端分配/重排）
  engine             text NOT NULL DEFAULT 'worker_chromium'
                     CHECK (engine IN ('worker_chromium','electron_view')),
  sandbox_status     text NOT NULL DEFAULT 'stopped'
                     CHECK (sandbox_status IN ('stopped','starting','running','hibernated','error')),
  control_state      text NOT NULL DEFAULT 'idle'
                     CHECK (control_state IN ('idle','agent_controlled','awaiting_takeover','user_controlled')),
  epoch              bigint NOT NULL DEFAULT 1,     -- 控制权纪元：接管/交还/重启 +1，用于拒绝旧动作
  partition_key      text NOT NULL DEFAULT '',      -- 桌面端本地目录 key（默认 = id::text）
  proxy_id           uuid,                          -- 引用 agent_window_proxy(id)；NULL=直连（界面需显式标注“未配置代理”）；逻辑引用，不建 FK
  fingerprint_id     uuid,                          -- 引用 agent_window_fingerprint(id)；逻辑引用，不建 FK
  startup_urls       text[] NOT NULL DEFAULT '{}' CHECK (cardinality(startup_urls) <= 8),
  account_id         uuid,                          -- 可选：弱绑定运营账号（仅展示/归属提示，不触碰平台连接契约）
  last_url           text NOT NULL DEFAULT '' CHECK (char_length(last_url) <= 2048),
  last_title         text NOT NULL DEFAULT '' CHECK (char_length(last_title) <= 256),
  last_active_at     timestamptz,
  deleted_at         timestamptz,                   -- 软删；清数据与关进程由桌面端执行
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_window_owner ON agent_window (workspace_id, user_id, deleted_at, ordinal);
CREATE UNIQUE INDEX agent_window_owner_ordinal ON agent_window (workspace_id, user_id, ordinal) WHERE deleted_at IS NULL;

CREATE TABLE agent_window_window_event (
  id            bigserial PRIMARY KEY,
  window_id     uuid NOT NULL REFERENCES agent_window(id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('created','updated','launch','stop','crash','hibernate','takeover','handback','clear_data','proxy_assigned','fingerprint_reset','deleted','engine_fallback')),
  detail        jsonb NOT NULL DEFAULT '{}',        -- 不含凭据/明文账号
  actor         text NOT NULL DEFAULT 'user' CHECK (actor IN ('user','agent','system')),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_window_event_window ON agent_window_window_event (window_id, created_at DESC);
-- docs/50 §5 开篇约定：每张表建 (workspace_id, ...) 索引，支撑工作区维度审计查询。
CREATE INDEX agent_window_event_workspace_idx ON agent_window_window_event (workspace_id, created_at DESC);

-- run 与窗口的引用/触碰账本（上下文注入依据；@ 窗口= pinned，本轮命令触达= touched）。
CREATE TABLE agent_window_run_ref (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id    uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  conversation_id uuid NOT NULL,
  run_id          uuid NOT NULL,
  window_id       uuid NOT NULL REFERENCES agent_window(id) ON DELETE CASCADE,
  ref_kind        text NOT NULL CHECK (ref_kind IN ('pinned','touched')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, window_id, ref_kind)
);
CREATE INDEX agent_window_run_ref_run ON agent_window_run_ref (run_id, created_at);
-- docs/50 §5 开篇约定：工作区维度查询索引。
CREATE INDEX agent_window_run_ref_workspace_idx ON agent_window_run_ref (workspace_id, created_at DESC);

-- +goose Down
-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM agent_window) OR EXISTS (SELECT 1 FROM agent_window_window_event)
     OR EXISTS (SELECT 1 FROM agent_window_run_ref) THEN
    RAISE EXCEPTION 'agent_window 台账仍存在，拒绝破坏性回滚；请保留数据并前滚修复';
  END IF;
END $$;
-- +goose StatementEnd
DROP TABLE agent_window_run_ref;
DROP TABLE agent_window_window_event;
DROP TABLE agent_window;
