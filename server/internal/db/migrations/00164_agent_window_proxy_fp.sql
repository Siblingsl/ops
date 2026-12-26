-- BW-05（docs/50 §5.4、docs/51 §4.5）：AI 浏览器窗口代理引用与指纹档案两表。
-- 1) agent_window_proxy：服务端只存“路由元数据 + 最近一次检测结果 + 检测请求标记”；
--    代理账密只在桌面端本机保险箱（key = "proxy:<id>"），本表严禁明文密码/令牌字段，
--    仅保留 username_hint 脱敏提示与 has_credentials 布尔标记。
-- 2) agent_window_fingerprint：OS 模板 + 确定性 HMAC seed + 覆盖项 JSON + 档案结构版本；
--    window_id 对 agent_window 为单向 FK（00162 的 agent_window.proxy_id/fingerprint_id
--    仍是无 FK 的逻辑引用，避免两表互相依赖）。
-- 回滚：Down 段两表任一有数据即 RAISE EXCEPTION 拒绝破坏性回滚（沿用 00158/00089 写法），
--       空表才允许按依赖逆序 DROP（先 fingerprint 后 proxy）。
-- 增补说明：docs/50 §5.4 DDL 草案未列 overrides / schema_version 两列，但 §5.1 表清单、
--       §5.4 表注释（“覆盖项”）与 docs/51 §4.5 步骤 1 明确要求“覆盖项 JSON、版本”，
--       故在此落地；需由主窗口在 docs/06 数据架构登记（BW-05 子智能体不得改 docs/）。

-- +goose Up
CREATE TABLE agent_window_proxy (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id       uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  user_id            uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  label              text NOT NULL DEFAULT '' CHECK (char_length(label) <= 48),
  protocol           text NOT NULL CHECK (protocol IN ('http','https','socks5')),
  host               text NOT NULL CHECK (char_length(host) BETWEEN 1 AND 255),
  port               int  NOT NULL CHECK (port BETWEEN 1 AND 65535),
  username_hint      text NOT NULL DEFAULT '' CHECK (char_length(username_hint) <= 64),  -- 仅脱敏提示，如 "us***01"；严禁明文用户名/密码
  has_credentials    boolean NOT NULL DEFAULT false,       -- 账密在桌面保险箱（key = "proxy:<id>"），服务端不存
  exit_ip            text,
  exit_country       text,                                  -- ISO-3166-1 alpha-2
  exit_timezone      text,
  exit_isp           text,
  ip_type            text CHECK (ip_type IS NULL OR ip_type IN ('residential','residential_isp','mobile','datacenter')),
  purity_score       int CHECK (purity_score IS NULL OR purity_score BETWEEN 0 AND 100),
  last_checked_at    timestamptz,
  last_check_ok      boolean,
  last_check_error   text NOT NULL DEFAULT '' CHECK (char_length(last_check_error) <= 160),
  check_requested_at timestamptz,                           -- 非空=桌面下次 presence 领取检测任务；完成后清空
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX agent_window_proxy_user ON agent_window_proxy (workspace_id, user_id, created_at DESC);
-- docs/50 §5 开篇约定：工作区维度查询索引。
CREATE INDEX agent_window_proxy_workspace_idx ON agent_window_proxy (workspace_id, created_at DESC);

-- 指纹档案：OS 模板 + 确定性 seed + 覆盖项；序列化后不含任何密钥。
CREATE TABLE agent_window_fingerprint (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id       uuid NOT NULL REFERENCES workspace(id) ON DELETE CASCADE,
  user_id            uuid NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  window_id          uuid NOT NULL UNIQUE REFERENCES agent_window(id) ON DELETE CASCADE,
  fp_mode            text NOT NULL DEFAULT 'pure_native' CHECK (fp_mode IN ('pure_native','isolated_persona')),
  os_family          text NOT NULL DEFAULT 'windows' CHECK (os_family IN ('windows','macos','linux')),
  os_version         text NOT NULL DEFAULT '10.0.0' CHECK (char_length(os_version) <= 24),  -- 传给 --moltskin-platform=windows:10.0.0:x86_64
  arch               text NOT NULL DEFAULT 'x86_64' CHECK (arch IN ('x86_64','arm64')),
  ua                 text NOT NULL DEFAULT '' CHECK (char_length(ua) <= 512),             -- 空=由内核按平台/版本推导
  brand              text NOT NULL DEFAULT 'chromium' CHECK (brand IN ('chromium')),        -- 不冒充 Chrome
  brand_version      text NOT NULL DEFAULT '',
  locale             text NOT NULL DEFAULT 'en-US' CHECK (char_length(locale) <= 16),
  accept_lang        text NOT NULL DEFAULT 'en-US,en' CHECK (char_length(accept_lang) <= 64),
  timezone           text NOT NULL DEFAULT 'UTC' CHECK (char_length(timezone) <= 48),
  screen_w           int  NOT NULL DEFAULT 1920 CHECK (screen_w BETWEEN 800 AND 7680),
  screen_h           int  NOT NULL DEFAULT 1080 CHECK (screen_h BETWEEN 600 AND 4320),
  screen_avail_w     int  NOT NULL DEFAULT 1920,
  screen_avail_h     int  NOT NULL DEFAULT 1040,
  dpr                numeric(4,2) NOT NULL DEFAULT 1.00 CHECK (dpr BETWEEN 0.5 AND 4.0),
  window_w           int  NOT NULL DEFAULT 1280,
  window_h           int  NOT NULL DEFAULT 800,
  hardware_concurrency int CHECK (hardware_concurrency IS NULL OR hardware_concurrency BETWEEN 1 AND 64),
  device_memory      int CHECK (device_memory IS NULL OR device_memory IN (1,2,4,8,16,32)),
  webgl_profile      text NOT NULL DEFAULT 'windows-intel' CHECK (webgl_profile IN ('windows-intel','windows-nvidia','windows-amd','macos-apple','linux-mesa')),
  webgl_vendor       text NOT NULL DEFAULT '',
  webgl_renderer     text NOT NULL DEFAULT '',
  font_filter        text NOT NULL DEFAULT 'target_family' CHECK (font_filter IN ('native','target_family')),
  canvas_seed        text NOT NULL CHECK (char_length(canvas_seed) = 64),      -- 64 hex：HMAC-SHA256(workspace_salt, 'canvas\0'||window_id)
  clientrects_seed   text NOT NULL CHECK (char_length(clientrects_seed) = 64),  -- 同法，域分隔 'rects\0'
  audio_seed         text NOT NULL CHECK (char_length(audio_seed) = 64),        -- 'audio\0'
  hardware_seed      text NOT NULL CHECK (char_length(hardware_seed) = 64),     -- 'hardware\0'
  webrtc_policy      text NOT NULL DEFAULT 'proxy' CHECK (webrtc_policy IN ('proxy','block')),
  canvas_readback    boolean NOT NULL DEFAULT false,     -- true=blocked 开关
  webgl_debug_info   boolean NOT NULL DEFAULT false,
  geolocation_policy text NOT NULL DEFAULT 'auto' CHECK (geolocation_policy IN ('blocked','auto','custom')),
  geolocation_lat    numeric(9,6), geolocation_lon numeric(9,6), geolocation_acc_m int,
  media_capture      text NOT NULL DEFAULT 'blocked' CHECK (media_capture IN ('blocked','default')),
  hardware_reporting text NOT NULL DEFAULT 'limited' CHECK (hardware_reporting IN ('limited','default')),
  font_pack          text NOT NULL DEFAULT 'windows10' CHECK (font_pack IN ('windows10','windows11','macos','linux')),
  speech_voices      text NOT NULL DEFAULT '',           -- 传给 --moltskin-speech-voices=<lang>
  overrides          jsonb NOT NULL DEFAULT '{}'::jsonb,  -- 白名单覆盖项（应用层 ValidateFingerprintOverrides 校验键）；不含密钥
  schema_version     int  NOT NULL DEFAULT 1 CHECK (schema_version BETWEEN 1 AND 99),  -- 指纹档案结构版本（CompareFingerprintFile 兼容用）
  generated_by       text NOT NULL DEFAULT 'auto' CHECK (generated_by IN ('auto','template','manual')),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (jsonb_typeof(overrides) = 'object')
);
CREATE INDEX agent_window_fingerprint_ws ON agent_window_fingerprint (workspace_id, updated_at DESC);
-- window_id 的 UNIQUE 约束已自动创建唯一索引，不再重复建索引。

-- +goose Down
-- +goose StatementBegin
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM agent_window_proxy) OR EXISTS (SELECT 1 FROM agent_window_fingerprint) THEN
    RAISE EXCEPTION 'agent_window_proxy / agent_window_fingerprint still has rows; refusing destructive downgrade';
  END IF;
END $$;
-- +goose StatementEnd
DROP TABLE agent_window_fingerprint;
DROP TABLE agent_window_proxy;
