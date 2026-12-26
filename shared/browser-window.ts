/**
 * shared/browser-window.ts
 *
 * AI 浏览器三项能力（docs/50）窗口域共享类型契约（BW-02 冻结基线）。
 *
 * 约定：
 * - 本文件只含类型（type/interface），不得放运行时代码、不得有 Node 专属导入或副作用；
 * - 服务端 HTTP / DB 投影字段使用 snake_case（与 docs/50 §5、§6 一致）；
 * - 桌面 `bwin:*` IPC（docs/50 §8.5）与 WindowBackend（§8.2）使用 camelCase；
 * - 禁止 any 兜底；不确定的结构化载荷用 Record<string, unknown>。
 *
 * 后续任务如需增补字段，必须由主窗口另开契约增量任务（docs/51 §2.4）。
 */

// ============================================================================
// 1. 窗口档案、状态机与运行态（docs/50 §5.2、§8.2、§8.5）
// ============================================================================

/** 窗口内核引擎：worker_chromium=独立沙盒内核；electron_view=应用内会话级过渡后端。 */
export type WindowEngine = 'worker_chromium' | 'electron_view'

/** 沙盒进程状态机（agent_window.sandbox_status）。 */
export type SandboxStatus = 'stopped' | 'starting' | 'running' | 'hibernated' | 'error'

/** 控制权状态机（agent_window.control_state；真相源在桌面）。 */
export type ControlState =
  | 'idle'
  | 'agent_controlled'
  | 'awaiting_takeover'
  | 'user_controlled'

/** 窗口生命周期事件种类（agent_window_window_event.kind，docs/50 §5.2）。 */
export type WindowEventKind =
  | 'created'
  | 'updated'
  | 'launch'
  | 'stop'
  | 'crash'
  | 'hibernate'
  | 'takeover'
  | 'handback'
  | 'clear_data'
  | 'proxy_assigned'
  | 'fingerprint_reset'
  | 'deleted'
  | 'engine_fallback'

/** 窗口事件操作者。 */
export type WindowEventActor = 'user' | 'agent' | 'system'

/** run 与窗口的引用/触碰账本种类（agent_window_run_ref.ref_kind）。 */
export type WindowRunRefKind = 'pinned' | 'touched'

/** 窗口列表中的代理摘要（脱敏，不含账密；docs/50 §6.2）。 */
export interface WindowProxySummary {
  id: string
  label: string
  exit_country?: string | null
  ip_type?: ProxyIpType | null
  purity_score?: number | null
}

/** 窗口列表中的指纹摘要（seed 只回前 8 位；docs/50 §6.1 GET /windows/{id}/fingerprint）。 */
export interface WindowFingerprintSummary {
  fp_mode: FpMode
  os_family: OsFamily
  locale: string
  timezone: string
  canvas_seed_prefix?: string
  geo_consistent?: boolean
}

/** GET /agent/windows 列表项（docs/50 §6.1/§6.2）。 */
export interface WindowListItem {
  id: string
  ordinal: number
  name: string
  group_name: string
  tags: string[]
  engine: WindowEngine
  sandbox_status: SandboxStatus
  control_state: ControlState
  epoch: number
  partition_key: string
  proxy_id?: string | null
  fingerprint_id?: string | null
  startup_urls: string[]
  account_id?: string | null
  last_url: string
  last_title: string
  last_active_at?: string | null
  proxy?: WindowProxySummary | null
  fingerprint?: WindowFingerprintSummary | null
  has_memory: boolean
  tab_count?: number
  active_tab_title?: string
  created_at: string
  updated_at: string
}

/** POST /agent/windows 请求（docs/50 §6.1）。 */
export interface CreateWindowRequest {
  name: string
  group_name?: string
  tags?: string[]
  engine?: WindowEngine
  proxy_id?: string
  startup_urls?: string[]
  account_id?: string
  fp_template?: FingerprintTemplateInput
}

/** PATCH /agent/windows/{id} 请求（不能改 epoch/status）。 */
export interface UpdateWindowRequest {
  name?: string
  group_name?: string
  tags?: string[]
  startup_urls?: string[]
  account_id?: string | null
}

/** POST /agent/windows/{id}/reorder 请求。 */
export interface ReorderWindowRequest {
  ordinal: number
}

/** 窗口生命周期事件（GET /agent/windows/{id}/events）。 */
export interface WindowEventRecord {
  id: number
  window_id: string
  workspace_id: string
  user_id: string
  kind: WindowEventKind
  detail: Record<string, unknown>
  actor: WindowEventActor
  created_at: string
}

/** 桌面 bwin:list 本地运行态（§8.5，camelCase）。 */
export interface LocalWindowRuntime {
  id: string
  status: SandboxStatus
  controlState: ControlState
  epoch: number
  engine: WindowEngine
  activeTab?: string
  proxyLabel?: string
  translateEnabled: boolean
  hasCredential: boolean
  lastUrl?: string
  lastTitle?: string
}

/** 窗口引用 @#N（docs/50 §7.4、BW-12；此处仅定义契约形状）。 */
export interface WindowReference {
  /** 展示序号（#1..#N，每用户内唯一且不复用）。 */
  ordinal: number
  /** 冻结显示标签，如「#1 美区主号」。 */
  label: string
  /** 解析到的窗口 ID；解析失败时为空。 */
  windowId?: string
  /** 原始引用串，如 @1 / @#1。 */
  raw: string
}

/** @ 引用解析失败原因（ref_invalid / observation_stale 共用）。 */
export type WindowRefInvalidReason =
  | 'malformed_ref'
  | 'snapshot_missing'
  | 'page_or_snapshot_changed'
  | 'node_detached'
  | 'node_changed'

// ============================================================================
// 2. 窗口记忆（docs/50 §5.3）
// ============================================================================

export interface WindowMemoryFact {
  key: string
  value: string
}

/** GET /agent/windows/{id}/memory 响应。 */
export interface WindowMemory {
  window_id: string
  persona: string
  sop_playbook: string
  sop_updated_at: string
  sop_runs_since: number
  facts: WindowMemoryFact[]
  recent: string[]
  last_url: string
  updated_by?: string | null
  updated_at: string
}

/** PUT /agent/windows/{id}/memory 请求（SOP 乐观锁；仅人工编辑 facts）。 */
export interface UpdateWindowMemoryRequest {
  persona?: string
  sop_playbook?: string
  facts?: WindowMemoryFact[]
  expected_sop_updated_at?: string
  expected_sop_playbook?: string
}

// ============================================================================
// 3. 代理档案、检测结果与指纹档案（docs/50 §5.4、§11.2、§11.3）
// ============================================================================

export type ProxyProtocol = 'http' | 'https' | 'socks5'
export type ProxyIpType = 'residential' | 'residential_isp' | 'mobile' | 'datacenter'

/** agent_window_proxy 档案（不含明文账密；账密只在桌面保险箱）。 */
export interface WindowProxyProfile {
  id: string
  workspace_id: string
  user_id: string
  label: string
  protocol: ProxyProtocol
  host: string
  port: number
  /** 脱敏用户名提示，如 us***01。 */
  username_hint: string
  has_credentials: boolean
  exit_ip?: string | null
  exit_country?: string | null
  exit_timezone?: string | null
  exit_isp?: string | null
  ip_type?: ProxyIpType | null
  purity_score?: number | null
  last_checked_at?: string | null
  last_check_ok?: boolean | null
  last_check_error: string
  check_requested_at?: string | null
  created_at: string
  updated_at: string
}

/** POST /agent/window-proxies 请求（服务端不落账密；建议走 IPC 直接进保险箱）。 */
export interface UpsertWindowProxyRequest {
  label?: string
  protocol: ProxyProtocol
  host: string
  port: number
  username?: string
  password?: string
}

/** 桌面 POST /desktop/browser-window/proxy-check-results 回写。 */
export interface ProxyCheckResultReport {
  proxy_id: string
  exit_ip?: string
  exit_country?: string
  exit_timezone?: string
  exit_isp?: string
  ip_type?: ProxyIpType
  purity_score?: number
  ok: boolean
  error?: string
}

/** 代理检测结果（窗口列表/代理面板投影）。 */
export interface ProxyCheckResult {
  ok: boolean
  exitIp?: string
  exitCountry?: string
  exitTimezone?: string
  exitIsp?: string
  ipType?: ProxyIpType
  purityScore?: number
  error?: string
  checkedAt: string
}

export type FpMode = 'pure_native' | 'isolated_persona'
export type OsFamily = 'windows' | 'macos' | 'linux'
export type Arch = 'x86_64' | 'arm64'
export type WebglProfile =
  | 'windows-intel'
  | 'windows-nvidia'
  | 'windows-amd'
  | 'macos-apple'
  | 'linux-mesa'
export type FontFilter = 'native' | 'target_family'
export type WebrtcPolicy = 'proxy' | 'block'
export type GeolocationPolicy = 'blocked' | 'auto' | 'custom'
export type MediaCapturePolicy = 'blocked' | 'default'
export type HardwareReportingPolicy = 'limited' | 'default'
export type FontPack = 'windows10' | 'windows11' | 'macos' | 'linux'
export type FingerprintGeneratedBy = 'auto' | 'template' | 'manual'

/** agent_window_fingerprint 完整档案（含 seed；完整 seed 仅桌面 HTTP 出口）。 */
export interface FingerprintProfile {
  id: string
  workspace_id: string
  user_id: string
  window_id: string
  fp_mode: FpMode
  os_family: OsFamily
  os_version: string
  arch: Arch
  ua: string
  brand: 'chromium'
  brand_version: string
  locale: string
  accept_lang: string
  timezone: string
  screen_w: number
  screen_h: number
  screen_avail_w: number
  screen_avail_h: number
  dpr: number
  window_w: number
  window_h: number
  hardware_concurrency?: number | null
  device_memory?: number | null
  webgl_profile: WebglProfile
  webgl_vendor: string
  webgl_renderer: string
  font_filter: FontFilter
  canvas_seed: string
  clientrects_seed: string
  audio_seed: string
  hardware_seed: string
  webrtc_policy: WebrtcPolicy
  canvas_readback: boolean
  webgl_debug_info: boolean
  geolocation_policy: GeolocationPolicy
  geolocation_lat?: number | null
  geolocation_lon?: number | null
  geolocation_acc_m?: number | null
  media_capture: MediaCapturePolicy
  hardware_reporting: HardwareReportingPolicy
  font_pack: FontPack
  speech_voices: string
  generated_by: FingerprintGeneratedBy
  created_at: string
  updated_at: string
}

/** 桌面拉取运行档案时的指纹配置（docs/50 §6.1 GET /desktop/.../windows）。 */
export interface DesktopFingerprintPayload {
  os_family: OsFamily
  locale: string
  timezone: string
  screen: { w: number; h: number }
  webgl_profile: WebglProfile
  font_pack: FontPack
  fp_mode: FpMode
  canvas_seed: string
  clientrects_seed: string
  audio_seed: string
  hardware_seed: string
}

/** 新建窗口时可提交的指纹模板覆盖项（POST /agent/windows 的 fp_template）。 */
export interface FingerprintTemplateInput {
  os_family?: OsFamily
  os_version?: string
  arch?: Arch
  locale?: string
  accept_lang?: string
  timezone?: string
  screen_w?: number
  screen_h?: number
  webgl_profile?: WebglProfile
  font_pack?: FontPack
  fp_mode?: FpMode
  [key: string]: unknown
}

/** PUT /agent/windows/{id}/fingerprint 请求（变更需窗口 stopped）。 */
export type UpdateFingerprintRequest = Partial<FingerprintTemplateInput> & {
  ua?: string
  brand_version?: string
  screen_avail_w?: number
  screen_avail_h?: number
  dpr?: number
  window_w?: number
  window_h?: number
  hardware_concurrency?: number
  device_memory?: number
  webgl_vendor?: string
  webgl_renderer?: string
  font_filter?: FontFilter
  webrtc_policy?: WebrtcPolicy
  canvas_readback?: boolean
  webgl_debug_info?: boolean
  geolocation_policy?: GeolocationPolicy
  geolocation_lat?: number
  geolocation_lon?: number
  geolocation_acc_m?: number
  media_capture?: MediaCapturePolicy
  hardware_reporting?: HardwareReportingPolicy
  speech_voices?: string
}

// ============================================================================
// 4. 治理：五开关、闸门、清单、会话信任、审计（docs/50 §5.6、§7.6、§14）
// ============================================================================

/** 五个工作区智能体开关（D-263 / docs/50 §14.1；全部默认关，flag 读取失败按关）。 */
export type WindowFeatureKey =
  | 'agent_window_browser_enabled'
  | 'agent_window_batch_approve'
  | 'agent_window_external_publish'
  | 'agent_browser_mcp_gateway'
  | 'agent_window_cdp_expose'

export type WindowFeatureMap = Record<WindowFeatureKey, boolean>

/** GET /agent/window-features 响应（普通成员只读投影）。 */
export interface WindowFeaturesResponse {
  features: WindowFeatureMap
  /** 环境变量白名单关闭时为 true（fail-closed 展示）。 */
  env_blocked?: boolean
}

/** PUT /agent/window-features/{feature} 请求（必须显式 confirm + acknowledge）。 */
export interface UpdateWindowFeatureRequest {
  enabled: boolean
  confirm: true
  /** 前端二次确认弹窗勾选「我了解影响范围与审计」。 */
  acknowledge: true
}

/**
 * 闸门级别（docs/50 §7.6）。
 * L0 只读观察；L1 可逆写入；L2 高风险本地；L2_CRED 凭据（不可会话信任）；
 * L3 外部发布（开关 B 关 → HUMAN_HANDOFF）；HUMAN_HANDOFF 人工交接。
 */
export type GateLevel = 'L0' | 'L1' | 'L2' | 'L2_CRED' | 'L3' | 'HUMAN_HANDOFF'

/** 审批清单种类（agent_window_approval_manifest.kind）。 */
export type ApprovalManifestKind = 'batch_approve'

/** POST /agent/window-approvals/manifests 请求（≤20 项，TTL 1–15 分钟）。 */
export interface CreateApprovalManifestRequest {
  conversation_id: string
  run_id: string
  action_ids: string[]
  ttl_minutes: number
}

/** 清单内单项投影（docs/50 §6.2 响应示例）。 */
export interface ApprovalManifestItem {
  action_id: string
  window_id: string
  window_label: string
  tool_name: string
  kind: 'W' | 'H' | 'X'
  item_hash: string
}

/** POST /agent/window-approvals/manifests 响应。 */
export interface ApprovalManifest {
  id: string
  manifest_hash: string
  expires_at: string
  ttl_minutes: number
  items: ApprovalManifestItem[]
}

/** POST .../manifests/{id}/consume 请求。 */
export interface ConsumeApprovalManifestRequest {
  confirm: true
}

/** consume 逐项结果（每项独立状态，不整体回滚/假成功）。 */
export interface ApprovalManifestConsumeItem {
  action_id: string
  status: 'succeeded' | 'failed'
  result_digest?: string
  error_code?: string
}

export interface ConsumeApprovalManifestResponse {
  results: ApprovalManifestConsumeItem[]
}

/** 会话信任（agent_window_trust；仅 same_class_window_actions，TTL 上限 15 分钟）。 */
export interface WindowTrust {
  id: string
  workspace_id: string
  user_id: string
  conversation_id: string
  window_id: string
  action_scope: 'same_class_window_actions'
  granted_at: string
  expires_at: string
  revoked_at?: string | null
}

/** POST /agent/conversations/{id}/window-trust 请求。 */
export interface GrantWindowTrustRequest {
  window_id: string
  ttl_minutes: number
}

/** agent_window_audit.kind（docs/50 §5.6 CHECK 枚举原文）。 */
export type WindowAuditKind =
  | 'feature_toggle'
  | 'manifest_create'
  | 'manifest_consume'
  | 'manifest_revoke'
  | 'manifest_reject'
  | 'trust_grant'
  | 'trust_revoke'
  | 'batch_approve'
  | 'publish_execute'
  | 'publish_unknown'
  | 'credential_autofill'
  | 'totp_fill'
  | 'takeover'
  | 'handback'
  | 'clear_data'
  | 'mcp_session_open'
  | 'mcp_tool_call'
  | 'mcp_session_close'
  | 'cdp_expose_on'
  | 'cdp_expose_off'

/** agent_window_audit 记录（detail 必须脱敏，绝不含凭据/验证码/草稿全文）。 */
export interface WindowAuditEvent {
  id: number
  workspace_id: string
  user_id?: string | null
  window_id?: string | null
  action_id?: string | null
  manifest_id?: string | null
  kind: WindowAuditKind
  detail: Record<string, unknown>
  created_at: string
}

/** GET /agent/window-audit 响应。 */
export interface WindowAuditListResponse {
  items: WindowAuditEvent[]
  cursor?: string
}

// ============================================================================
// 5. 语义命令账本与桌面执行回执（docs/50 §5.5、§6.1、§8.2、§8.6）
// ============================================================================

export type WindowCommandState =
  | 'queued'
  | 'claimed'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'rejected'
  | 'cancelled'
  | 'expired'
  | 'unknown_outcome'

export type CommandResultState = 'succeeded' | 'failed' | 'rejected' | 'unknown_outcome'

export type CommandProgressKind = 'step' | 'progress' | 'need_takeover'

/** 观察头（bwin_snapshot 回执携带 observation_id/document_revision）。 */
export interface ObservationHeader {
  observation_id: string
  document_revision: number
  url?: string
  title?: string
}

/** 桌面后端语义命令（§8.2，camelCase 进程内形态）。 */
export interface SemanticCommand {
  tool: string
  params: Record<string, unknown>
  claimToken: string
  deadlineAt: number
  epoch: number
  commandId?: string
  windowId?: string
}

/** 桌面语义执行结果（§8.2）。 */
export interface SemanticResult {
  state: CommandResultState
  result?: unknown
  errorCode?: string
  errorMessage?: string
  observation?: ObservationHeader
}

/** 执行进度事件（§8.2 onProgress / §6.1 events 上报）。 */
export interface CommandProgressEvent {
  seq: number
  kind: CommandProgressKind
  detail?: Record<string, unknown>
}

/** claim 长轮询返回的命令（HTTP snake_case，docs/50 §6.1）。 */
export interface ClaimedWindowCommand {
  id: string
  window_id: string
  tool_name: string
  params: Record<string, unknown>
  epoch: number
  claim_token: string
  deadline_at: string
}

export interface ClaimCommandsRequest {
  wait_ms?: number
  running?: string[]
}

export interface ClaimCommandsResponse {
  commands: ClaimedWindowCommand[]
}

export interface AckCommandRequest {
  claim_token: string
}

export interface CommandEventReportRequest {
  claim_token: string
  seq: number
  kind: CommandProgressKind
  detail?: Record<string, unknown>
}

/** POST /desktop/browser-window/commands/{id}/result。 */
export interface CommandResultReportRequest {
  claim_token: string
  state: CommandResultState
  result?: unknown
  error_code?: string
  error_message?: string
  observation?: ObservationHeader
}

// ============================================================================
// 6. 桌面 presence / sync / 运行档案（docs/50 §6.1）
// ============================================================================

export interface KernelStatus {
  available: boolean
  version: string
  probesOk: number
  probesTotal: number
  probesRequired?: number
}

export interface EngineAvailability {
  worker_chromium: boolean
  electron_view: boolean
}

export interface DesktopCapabilityFlags {
  live_view: boolean
  translate: boolean
  mcp_gateway: boolean
  cdp_expose: boolean
}

export interface KernelGate {
  min_version: string
  allow_electron_view: boolean
}

export interface PendingProxyCheck {
  proxy_id: string
  protocol: ProxyProtocol
  host: string
  port: number
  username_hint: string
}

/** POST /desktop/browser-window/presence 请求。 */
export interface DesktopPresenceRequest {
  device_id: string
  launcher_version: string
  kernel: KernelStatus
  engines: EngineAvailability
  running_windows: string[]
  capability_flags: DesktopCapabilityFlags
}

/** presence 响应（features 为五开关投影；pending_proxy_checks 不含账密）。 */
export interface DesktopPresenceResponse {
  ok: boolean
  server_time: string
  features: WindowFeatureMap
  pending_commands: number
  pending_proxy_checks: PendingProxyCheck[]
  kernel_gate: KernelGate
}

/** GET /desktop/browser-window/windows 单项（完整 seed 的唯一 HTTP 出口）。 */
export interface DesktopWindowRuntimePayload {
  window_id: string
  name: string
  epoch: number
  desired_state: 'running' | 'stopped'
  engine: WindowEngine
  launch: {
    urls: string[]
    args_digest: string
  }
  fingerprint: DesktopFingerprintPayload
  proxy_ref?: {
    proxy_id: string
    protocol: ProxyProtocol
    host: string
    port: number
    username_hint: string
  } | null
  translate: {
    enabled: boolean
    targets: string[]
    engine_pref: TranslateEngine
  }
  memory_digest: string
}

export interface DesktopWindowsResponse {
  windows: DesktopWindowRuntimePayload[]
  features: WindowFeatureMap
  kernel_gate: KernelGate
}

export interface DesktopSyncState {
  window_id: string
  sandbox_status?: SandboxStatus
  control_state?: ControlState
  epoch: number
  last_url?: string
  last_title?: string
  engine?: WindowEngine
  error_code?: string
  health?: string
}

export interface DesktopSyncEvent {
  window_id: string
  kind: Extract<WindowEventKind, 'clear_data' | 'takeover' | 'handback' | 'crash' | 'engine_fallback'>
  detail?: Record<string, unknown>
  at?: string
}

/** POST /desktop/browser-window/sync 请求。 */
export interface DesktopSyncRequest {
  device_id: string
  states: DesktopSyncState[]
  events?: DesktopSyncEvent[]
}

export interface DesktopSyncResponse {
  ok: boolean
  server_time: string
  reject?: 'epoch_stale'
  epoch?: number
}

/** POST /desktop/browser-window/mcp/audit。 */
export interface McpAuditReportRequest {
  session_id: string
  event: McpSessionEvent
  tool?: string
  window_id?: string
  args_digest?: string
  result_code?: string
}

// ============================================================================
// 7. Live View 投屏协议（docs/50 §10.3）
// ============================================================================

export type LiveSurface = 'single' | 'matrix'

export interface LiveSubscribeRequest {
  windowId: string
  surface: LiveSurface
}

export interface LiveSubscribeResponse {
  wsUrl: string
  token: string
  ttlMs: number
}

export interface LiveTabInfo {
  tab_id: string
  title: string
  url: string
  active: boolean
}

export interface LiveViewport {
  w: number
  h: number
  dpr: number
  scrollX: number
  scrollY: number
}

/** server→client 文本帧：meta。 */
export interface LiveMetaFrame {
  type: 'meta'
  target_id: string
  window_id: string
  url: string
  title: string
  viewport: LiveViewport
  tabs: LiveTabInfo[]
  control_state: ControlState
  epoch: number
}

/** server→client 文本帧：cursor。 */
export interface LiveCursorFrame {
  type: 'cursor'
  x: number
  y: number
  activity: string
}

/** server→client 文本帧：state。 */
export interface LiveStateFrame {
  type: 'state'
  sandbox_status: SandboxStatus
  control_state: ControlState
  epoch: number
}

/** server→client 文本帧：error。 */
export interface LiveErrorFrame {
  type: 'error'
  code: string
  message: string
}

export type LiveServerFrame = LiveMetaFrame | LiveCursorFrame | LiveStateFrame | LiveErrorFrame

/** client→server：鼠标帧。 */
export interface LiveMouseFrame {
  type: 'mouse'
  action: 'move' | 'down' | 'up' | 'click' | 'wheel'
  x: number
  y: number
  button?: string
  clickCount?: number
  deltaX?: number
  deltaY?: number
}

/** client→server：键盘帧。 */
export interface LiveKeyFrame {
  type: 'key'
  action: 'down' | 'up' | 'char'
  key: string
  code?: string
  modifiers?: string[]
  text?: string
}

export interface LiveImeFrame {
  type: 'ime'
  text: string
}

/** 仅用户手动粘贴放行；模型工具永不使用粘贴。 */
export interface LivePasteFrame {
  type: 'paste'
  text: string
}

export type LiveControlCommand =
  | 'navigate'
  | 'reload'
  | 'back'
  | 'forward'
  | 'switch_tab'
  | 'new_tab'
  | 'close_tab'
  | 'minimize_window'
  | 'restore_window'
  | 'fit_viewport'
  | 'snapshot_state'

export interface LiveControlFrame {
  type: 'control'
  cmd: LiveControlCommand
  payload?: Record<string, unknown>
}

export type LiveClientFrame =
  | LiveMouseFrame
  | LiveKeyFrame
  | LiveImeFrame
  | LivePasteFrame
  | LiveControlFrame

// ============================================================================
// 8. 代理桥 / 翻译 / 凭据 / TOTP 桌面契约（docs/50 §11.2–§11.6、§8.5）
// ============================================================================

export type ClearDataScope = 'cookies' | 'storage' | 'all'

export type TranslateEngine = 'auto' | 'bing' | 'google' | 'mymemory' | 'llm'
export type TranslateDisplayMode = 'replace' | 'bilingual'

/** 翻译网关批量请求（本机网关 /api/v1/native-translate/batch）。 */
export interface TranslateBatchRequest {
  texts: string[]
  target_lang: string
  source_lang?: string
  engine?: TranslateEngine
  window_id?: string
}

export interface TranslateBatchResponse {
  translations: string[]
  engine: TranslateEngine
  detected_lang: string
  target_lang: string
  cached: number
  translated: number
}

/** bwin:set-proxy 入参（账密直接进保险箱，不经服务端）。 */
export interface BwinSetProxyRequest {
  windowId?: string
  proxy: {
    protocol: ProxyProtocol
    host: string
    port: number
    username?: string
    password?: string
  }
  proxyId?: string
}

export interface BwinSetProxyResponse {
  ok: boolean
  bridgeReady: boolean
  check?: ProxyCheckResult
}

export interface BwinSetCredentialRequest {
  windowId: string
  username?: string
  password?: string
  totpSecret?: string
  save: boolean
}

export interface BwinSetCredentialResponse {
  ok: boolean
  hasUsername: boolean
  hasPassword: boolean
  hasTotp: boolean
}

export interface BwinCredentialStatusResponse {
  hasUsername: boolean
  hasPassword: boolean
  hasTotp: boolean
  boundProxyHasCred: boolean
}

export interface BwinAutofillResponse {
  ok: boolean
  filledUsername: boolean
  filledPassword: boolean
  filledTotp: boolean
  observationId?: string
}

export interface BwinTotpFillResponse {
  ok: boolean
  filled: boolean
  remainingSeconds: number
}

export interface BwinMatrixSnapshotItem {
  windowId: string
  jpegBase64: string
  width: number
  height: number
  busy: boolean
}

export interface BwinPickFileResponse {
  picked: boolean
  ticket?: string
}

// ============================================================================
// 9. MCP 网关令牌/审计 与受控 CDP 暴露（docs/50 §13.3–§13.8、§8.5 第 29/30 条）
// ============================================================================

export type McpToolset = 'readonly' | 'readwrite'
export type McpClientName = 'claude-code' | 'codex' | 'antigravity' | 'playwright'
export type McpSessionEvent = 'open' | 'call' | 'close'

/** bwin:mcp-token-create 请求（§8.5 第 29 条；显式窗口清单 1–20，禁通配）。 */
export interface BwinMcpTokenCreateRequest {
  windowIds: string[]
  toolset: McpToolset
  ttlHours: 1 | 2 | 8 | 24
  note?: string
  /** 仅 readwrite 有效，默认 false，需 UI 二次确认。 */
  allowEvaluateIsolated?: boolean
  confirm: true
}

/** bwin:mcp-token-create 响应；token 明文仅本次返回，不落日志/审计/DB/明文文件。 */
export interface BwinMcpTokenCreateResponse {
  tokenId: string
  token: string
  prefix: string
  createdAt: string
  expiresAt: string
  windowIds: string[]
  toolset: McpToolset
  allowEvaluateIsolated: boolean
}

/** bwin:mcp-status 中的令牌元数据（只含前缀/时间，无明文/哈希）。 */
export interface McpTokenMeta {
  prefix: string
  createdAt: string
  expiresAt: string
  revoked: boolean
}

export interface McpClientConnection {
  client: McpClientName | string
  connectedAt: string
}

export interface BwinMcpStatusResponse {
  enabled: boolean
  tokenMeta: McpTokenMeta[]
  clients: McpClientConnection[]
}

export interface BwinMcpSetEnabledRequest {
  enabled: boolean
  confirm: true
}

export interface BwinMcpConfigRequest {
  client: McpClientName
}

export interface BwinMcpConfigResponse {
  snippet: string
}

export interface BwinMcpRevokeRequest {
  tokenId: string
}

/** bwin:cdp-set-exposed 请求（默认关；TTL 30 分钟，到期自动关闭）。 */
export interface BwinCdpSetExposedRequest {
  windowId?: string
  exposed: boolean
  confirm: true
}

export interface BwinCdpSetExposedResponse {
  ok: boolean
  endpoint?: string
}

/** 窗口 CDP 暴露状态投影。 */
export interface CdpExposeState {
  window_id: string
  exposed: boolean
  endpoint?: string
  expires_at?: string
}

/**
 * bwin:set-widevine-path 请求（§8.5 第 30 条 / CL-02）。
 * path=null 表示清除；仅绝对路径 + 文件名白名单 + 存在的本地普通文件。
 */
export interface BwinSetWidevinePathRequest {
  path: string | null
  confirm: true
}

/** 响应/日志/diag 不回显完整路径，只回 configured 与 fileName。 */
export interface BwinSetWidevinePathResponse {
  ok: boolean
  configured: boolean
  fileName?: string
}

// ============================================================================
// 10. bwin:* IPC 30 通道联合类型（docs/50 §8.5；通道名冻结，不得增删改名）
// ============================================================================

export interface BwinStatusResponse {
  kernel: KernelStatus
  engines: EngineAvailability
  mcp: {
    enabled: boolean
    port?: number
  }
}

export interface BwinLaunchResponse {
  ok: boolean
  epoch: number
  engine: WindowEngine
}

export interface BwinEpochResponse {
  ok: boolean
  epoch: number
}

export interface BwinOkResponse {
  ok: boolean
}

export interface BwinTakeoverResponse {
  ok: boolean
  epoch: number
  controlState: Extract<ControlState, 'user_controlled'>
}

export interface BwinHandbackResponse {
  ok: boolean
  epoch: number
  controlState: Extract<ControlState, 'agent_controlled'>
}

export interface BwinLiveUnsubscribeResponse {
  ok: boolean
}

export interface BwinClearDataResponse {
  ok: boolean
}

export interface BwinTranslateToggleResponse {
  ok: boolean
  enabled: boolean
}

export interface BwinDiagResponse {
  kernel: Record<string, unknown>
  argsRedacted: string[]
  proxyState: Record<string, unknown>
  translateState: Record<string, unknown>
  lastError: string
}

/**
 * 30 条 bwin:* 通道请求/响应映射（顺序与 docs/50 §8.5 表格一致；
 * 第 29 条 bwin:mcp-token-create、第 30 条 bwin:set-widevine-path 为 CL-01/CL-02 增补）。
 */
export interface BwinIpcChannelMap {
  'bwin:status': { request: undefined; response: BwinStatusResponse }
  'bwin:list': { request: undefined; response: LocalWindowRuntime[] }
  'bwin:refresh': { request: { since?: string }; response: LocalWindowRuntime[] }
  'bwin:launch': { request: { windowId: string; background?: boolean }; response: BwinLaunchResponse }
  'bwin:stop': { request: { windowId: string }; response: BwinEpochResponse }
  'bwin:set-active': { request: { windowId: string }; response: BwinOkResponse }
  'bwin:set-bounds': {
    request: { windowId: string; x: number; y: number; width: number; height: number }
    response: BwinOkResponse
  }
  'bwin:live-subscribe': { request: LiveSubscribeRequest; response: LiveSubscribeResponse }
  'bwin:live-unsubscribe': { request: { windowId: string }; response: BwinLiveUnsubscribeResponse }
  'bwin:takeover': { request: { windowId: string }; response: BwinTakeoverResponse }
  'bwin:handback': { request: { windowId: string }; response: BwinHandbackResponse }
  'bwin:set-proxy': { request: BwinSetProxyRequest; response: BwinSetProxyResponse }
  'bwin:clear-data': { request: { windowId: string; scope: ClearDataScope }; response: BwinClearDataResponse }
  'bwin:set-credential': { request: BwinSetCredentialRequest; response: BwinSetCredentialResponse }
  'bwin:credential-status': { request: { windowId: string }; response: BwinCredentialStatusResponse }
  'bwin:delete-credential': { request: { windowId: string }; response: BwinOkResponse }
  'bwin:autofill': { request: { windowId: string }; response: BwinAutofillResponse }
  'bwin:totp-fill': { request: { windowId: string }; response: BwinTotpFillResponse }
  'bwin:translate-toggle': { request: { windowId: string; enable: boolean }; response: BwinTranslateToggleResponse }
  'bwin:translate-clear-cache': { request: { windowId: string }; response: BwinOkResponse }
  'bwin:matrix-snapshot': { request: { windowIds: string[] }; response: BwinMatrixSnapshotItem[] }
  'bwin:pick-file': { request: { windowId: string }; response: BwinPickFileResponse }
  'bwin:set-widevine-path': { request: BwinSetWidevinePathRequest; response: BwinSetWidevinePathResponse }
  'bwin:mcp-status': { request: undefined; response: BwinMcpStatusResponse }
  'bwin:mcp-set-enabled': { request: BwinMcpSetEnabledRequest; response: BwinOkResponse }
  'bwin:mcp-config': { request: BwinMcpConfigRequest; response: BwinMcpConfigResponse }
  'bwin:mcp-token-create': { request: BwinMcpTokenCreateRequest; response: BwinMcpTokenCreateResponse }
  'bwin:mcp-revoke': { request: BwinMcpRevokeRequest; response: BwinOkResponse }
  'bwin:cdp-set-exposed': { request: BwinCdpSetExposedRequest; response: BwinCdpSetExposedResponse }
  'bwin:diag': { request: { windowId: string }; response: BwinDiagResponse }
}

export type BwinIpcChannel = keyof BwinIpcChannelMap

export type BwinIpcRequest<C extends BwinIpcChannel> = BwinIpcChannelMap[C]['request']
export type BwinIpcResponse<C extends BwinIpcChannel> = BwinIpcChannelMap[C]['response']

/** 全部通道返回值的联合类型（供 preload/controller 收口）。 */
export type BwinIpcResult = BwinIpcChannelMap[BwinIpcChannel]['response']

// ============================================================================
// 11. 错误码机器枚举（docs/50 §6.4 与 §6.4.1；文案映射见 browser-window-copy.ts）
// ============================================================================

export type WindowErrorCode =
  // §6.4 HTTP/API 错误码
  | 'window_ref_invalid'
  | 'window_engine_unsupported'
  | 'window_params_invalid'
  | 'fingerprint_geo_mismatch'
  | 'window_feature_disabled'
  | 'window_role_forbidden'
  | 'window_memory_conflict'
  | 'window_not_stopped'
  | 'window_busy_in_run'
  | 'window_epoch_stale'
  | 'window_manifest_mismatch'
  | 'window_manifest_expired'
  | 'window_manifest_consumed'
  | 'window_manifest_revoked'
  | 'window_trust_revoked'
  | 'observation_stale'
  | 'window_limit_reached'
  | 'window_manifest_too_large'
  | 'window_awaiting_takeover'
  | 'window_worker_unavailable'
  // §6.4.1 命令/工具结果错误码
  | 'window_not_found'
  | 'window_run_cancelled'
  | 'backend_unsupported'
  | 'gate_downgrade_rejected'
  | 'external_publish_scheduled_forbidden'
  | 'external_publish_disabled'
  | 'needs_user_approval'
  | 'approval_expired'
  | 'approval_revoked'
  | 'approval_consumed'
  | 'window_manifest_hash_mismatch'
  | 'ref_invalid'
  | 'element_not_found'
  | 'element_obscured'
  | 'element_disabled'
  | 'selector_timeout'
  | 'wait_timeout'
  | 'target_outside_viewport'
  | 'navigation_timeout'
  | 'url_scheme_blocked'
  | 'page_crashed'
  | 'launch_timeout'
  | 'launch_failed'
  | 'profile_in_use'
  | 'kernel_unavailable'
  | 'kernel_integrity_failed'
  | 'kernel_version_mismatch'
  | 'proxy_unreachable'
  | 'proxy_auth_failed'
  | 'proxy_protocol_unsupported'
  | 'proxy_exit_unknown'
  | 'proxy_check_failed'
  | 'proxy_exit_geo_warn'
  | 'fingerprint_platform_mismatch'
  | 'credential_missing'
  | 'credential_origin_mismatch'
  | 'totp_unavailable'
  | 'totp_invalid'
  | 'need_human_takeover'
  | 'takeover_denied'
  | 'handback_required'
  | 'last_tab_cannot_close'
  | 'tab_limit_reached'
  | 'file_chooser_blocked'
  | 'upload_ticket_expired'
  | 'download_blocked'
  | 'download_too_large'
  | 'policy_denied'
  | 'translate_token_mismatch'
  | 'translate_proxy_failed'
  | 'translate_all_engines_failed'
  | 'translate_not_configured'
  | 'mcp_unauthorized'
  | 'mcp_tool_not_allowed'
  | 'mcp_window_not_allowed'
  | 'cdp_not_exposed'
  | 'mcp_rate_limited'
  | 'clear_data_failed'
  | 'internal_error'
