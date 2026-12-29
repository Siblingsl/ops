// AI-15（docs/53 §4.13 / §2.4 冻结契约；docs/52 §4.8、§4.9、§5.2 A02）：
// GET /ai/overview 只读聚合接口的前端类型与客户端。
//
// 契约来源（字段名唯一依据，不得发明第二套）：
// server/internal/app/ai_overview.go 的响应结构体 JSON tag（AI-09 已 DONE），
// 供应商能力元素复用 server/internal/app/model_settings.go 的 Capability JSON tag。
//
// 边界：
// - 纯类型 + 只读 GET 客户端，不含任何写操作 / 批量入口；写操作仍走原接口与鉴权。
// - 不读取后端密文密钥列或明文密钥，providers 仅含 key_mask 摘要。
// - 权限同 GET /ai/status（登录工作区成员可读）；overview 结果不用于权限判断或业务门禁。
// - issue.action_target 只允许内部路由 / 锚点标识，不拼接任意外部 URL。

import { get } from './api'

/** 后端 *time.Time 序列化为 RFC3339 字符串；nil 指针按 omitempty 缺省或序列化为 null。 */
export type AiTimestamp = string

/** issue 严重级别（ai_overview.go：error | warning | info；当前生成器产出 error/warning）。 */
export type AiIssueSeverity = 'error' | 'warning' | 'info'

/**
 * issue.action_target 允许的内部路由 / 锚点标识，
 * 与 ai_overview.go 的 aiOverviewTarget* 常量逐字一致；不是外部 URL。
 */
export type AiIssueActionTarget =
  | '/settings/models?focus=providers'
  | '/settings/models?focus=roles'
  | '/settings/models?focus=advanced'
  | '/settings/budget'
  | '/settings/desktop-ai'
  | '/settings/local/ai'
  | '/settings/hot-sources'

/** 内部 action_target 白名单（与后端常量集合一致，契约测试双向核对）。 */
export const AI_ACCESS_ISSUE_TARGETS: readonly AiIssueActionTarget[] = [
  '/settings/models?focus=providers',
  '/settings/models?focus=roles',
  '/settings/models?focus=advanced',
  '/settings/budget',
  '/settings/desktop-ai',
  '/settings/local/ai',
  '/settings/hot-sources',
]

/** 运行时收窄：仅接受后端约定的内部路由标识，未知值（含外部 URL）返回 false。 */
export function isAiIssueActionTarget(value: string): value is AiIssueActionTarget {
  return (AI_ACCESS_ISSUE_TARGETS as readonly string[]).includes(value)
}

/** 一条只读诊断问题（AIOverviewIssue）。 */
export interface AiIssue {
  code: string
  severity: AiIssueSeverity
  message: string
  action_label: string
  action_target: AiIssueActionTarget
  /** 后端附加诊断上下文（如 model / provider_id / missing_tasks），结构随 code 变化。 */
  detail?: Record<string, unknown>
}

/** 顶部状态条就绪摘要（AIOverviewReadiness）。 */
export interface AiReadiness {
  ready: boolean
  server_ready: boolean
  desktop_applied: boolean
  issues: AiIssue[]
}

/** 角色卡 / 角色能力摘要（AIOverviewCapability；无密钥字段）。 */
export interface AiCapability {
  tested: boolean
  tools_ok?: boolean | null
  vision_ok?: boolean | null
  audio_ok?: boolean | null
  tested_at?: AiTimestamp | null
}

/**
 * 角色卡有效值来源（AIOverviewRole.Source）。
 * 固定值：custom / external / external_configured / unconfigured；
 * 继承命中时为 inherit_<命中路由键>（如 inherit_default、inherit_tier_economy）。
 */
export type AiRoleSource =
  | 'custom'
  | 'external'
  | 'external_configured'
  | 'unconfigured'
  | `inherit_${string}`

/** 角色卡（AIOverviewRole，共 8 张：writing/economy/quality/vision/image_gen/voice/embedding/search）。 */
export interface AiRoleCard {
  key: string
  title: string
  task_types: string[]
  provider_id: string | null
  model: string
  fallback_provider_id: string | null
  fallback_model: string
  source: AiRoleSource
  affected_count: number
  override_count: number
  capability?: AiCapability | null
}

/** 任务目录项 kind（ai_task_registry.go 的 aiTaskKind* 常量）。 */
export type AiTaskKind = 'task' | 'default' | 'tier' | 'alias' | 'external'

/** 任务有效来源（AIOverviewTask.InferredSource）：custom / unconfigured / inherit_<命中键>。 */
export type AiTaskInferredSource = 'custom' | 'unconfigured' | `inherit_${string}`

/** 任务目录中的一个真实路由键（AIOverviewTask，注册表 68 项；别名 / 外部项不在此数组）。 */
export interface AiTaskDirectoryItem {
  task_type: string
  label: string
  group: string
  inherit_key: string
  requires: string
  desktop_supported: boolean
  agent_perm: boolean
  kind: AiTaskKind
  inferred_source: AiTaskInferredSource
  provider_id: string | null
  model: string
  fallback_provider_id: string | null
  fallback_model: string
}

/** 不建路由行的别名说明（AIOverviewAlias；image_alt → metric_screenshot）。 */
export interface AiTaskAlias {
  task_type: string
  label: string
  alias_of: string
}

/** 仅展示的外部配置项（AIOverviewExternalTask；hot_search → search_source）。 */
export interface AiExternalTask {
  task_type: string
  label: string
  external_config: string
}

/** 供应商能力明细（model_settings.go Capability；providers[].capabilities 元素）。 */
export interface AiProviderCapability {
  model: string
  tools_ok: boolean | null
  vision_ok: boolean | null
  tested_at: AiTimestamp | null
}

/** 供应商摘要（AIOverviewProvider；与 GET /model-providers 可见字段一致，仅 key_mask）。 */
export interface AiProviderSummary {
  id: string
  name: string
  base_url: string
  key_mask: string
  status: string
  models: string[]
  circuit_state: string
  retry_after_seconds: number
  last_test_at: AiTimestamp | null
  last_test_ok: boolean | null
  capabilities: AiProviderCapability[]
}

/** 设置摘要（AIOverviewSettings；只给状态，编辑仍走原设置接口）。 */
export interface AiSettingsSummary {
  ai_limit_enabled: boolean
  ai_limit_daily_tokens: number
  ai_sampling_configured: boolean
  review_weekly_draft_enabled: boolean
}

/** 联网搜索外部项状态（AIOverviewSearch；独立于模型路由）。 */
export type AiSearchStatus = 'unconfigured' | 'enabled' | 'disabled'

export interface AiSearchSummary {
  configured: boolean
  provider_kind: string
  status: AiSearchStatus
}

/** 桌面 AI 只读诊断投影（AIOverviewDesktop；admin_override 代访问时整个字段为 null）。 */
export interface AiDesktopOverview {
  available: boolean
  global_enabled: boolean
  policy_enabled: boolean
  allow_member_endpoints: boolean
  authorization_revision: number
  device_count: number
  online_connections: number
  route_revision: number
  stale_route_devices: number
  stale_auth_connections: number
  draft_pending: boolean
  applied: boolean
}

/** GET /ai/overview 完整响应（AIOverviewResponse）。 */
export interface AiOverview {
  readiness: AiReadiness
  issues: AiIssue[]
  roles: AiRoleCard[]
  tasks: AiTaskDirectoryItem[]
  task_aliases: AiTaskAlias[]
  external_tasks: AiExternalTask[]
  providers: AiProviderSummary[]
  settings: AiSettingsSummary
  search: AiSearchSummary
  desktop: AiDesktopOverview | null
}

/**
 * 读取 AI 接入页只读聚合（GET /ai/overview）。
 * 鉴权、CSRF、重试、超时与错误归一化全部沿用 shared/api 的 get helper；
 * 本函数不做任何写操作，也不把结果用于权限判断。
 */
export function getAiOverview(signal?: AbortSignal): Promise<AiOverview> {
  return get<AiOverview>('/ai/overview', signal ? { signal } : undefined)
}
