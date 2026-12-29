// AI-22（docs/53 §4.16 / §2.4 冻结契约；docs/52 §4.1②、§4.2、§4.3 流程 C、§4.9、§5.2 B03）：
// 用途角色卡：合并旧三槽位（default+agent_chat / tier_economy / metric_screenshot）并扩展
// tier_quality、image_gen、voice(asr/tts/realtime)、embedding，外加联网搜索只读卡。
//
// 硬约束：
// - 保存复用现有 PUT /model-routes（后端按 task_type 逐行 upsert，空 provider/model 删行），
//   本组件只提交角色绑定 key 的最小变更行，并带回该 key 原有 fallback，绝不覆盖其它任务行/备用模型。
// - 能力门沿用旧三槽位语义：主写作 tools_ok!==true、视觉 vision_ok!==true 时 toast 拦截（文案含“自检”）。
// - owner 可编辑；editor/viewer 禁用并展示沿用 roleReadOnlyHint 的原因；后端仍逐接口鉴权。
// - 联网搜索只读展示 overview.search 并跳转 /settings/hot-sources，不写任何搜索源配置。
// - applyRoleFromSelfTest 供 AI-26/AI-27 显式接线：仅目标槽位为空或用户明确确认时写入，绝不自动覆盖。
// - 本文件不被 AiAccessPage 直接装配（AI-27 负责页面装配），但可独立渲染与单测。

import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { Badge, Button, Card, CardHeader, Notice, Select, roleReadOnlyHint } from '@/components/ui'
import { errorMessage, get, put } from '@/lib/api'
import { useInvalidate } from '@/lib/session'
import { useSettingsDraft } from '@/lib/desktop-settings'
import { getAiOverview, type AiOverview, type AiRoleCard } from '@/lib/ai-access'
import type { ModelCapability, ModelRoute, Provider, WorkspaceRole } from '@/lib/types'
import { CapabilityTag } from './CapabilityTag'

// ----------------------------------------------------------------------------
// 角色定义（key 与 server/internal/app/ai_overview.go aiOverviewRoleDefs 对齐）
// ----------------------------------------------------------------------------

export type RoleCardKind =
  | 'writing'
  | 'economy'
  | 'quality'
  | 'vision'
  | 'image_gen'
  | 'voice'
  | 'embedding'

export interface RoleSubItemDef {
  key: string
  label: string
  hint: string
}

export interface RoleBindingDef {
  /** overview.roles[].key / 卡片 testid 后缀。 */
  key: RoleCardKind
  title: string
  desc: string
  /** PUT /model-routes 允许写入的真实路由键（最小变更集合）。 */
  bindingKeys: string[]
  /** 保存前能力门：writing=工具调用，vision=看图。 */
  need?: 'tools' | 'vision'
  /** 仅服务器执行（embedding 不可指向本机）。 */
  serverOnly?: boolean
  /** 别名说明（image_alt 跟随 metric_screenshot，不建行）。 */
  aliasNote?: string
  /** 语音卡的三个独立子项。 */
  subItems?: RoleSubItemDef[]
  /** 空供应商选项文案。 */
  emptyOption: string
}

export const ROLE_BINDING_DEFS: readonly RoleBindingDef[] = [
  {
    key: 'writing',
    title: '写作与对话',
    desc: '长文、快写、大纲、对话改写与智能体工具调用；同时绑定 default 与 agent_chat 两个路由键。',
    bindingKeys: ['default', 'agent_chat'],
    need: 'tools',
    emptyOption: '跟随默认模型',
  },
  {
    key: 'economy',
    title: '轻量辅助',
    desc: '标签、摘要、评论拟稿等短任务；可与主模型相同，未单独设置时继承主模型。',
    bindingKeys: ['tier_economy'],
    emptyOption: '跟随默认模型',
  },
  {
    key: 'quality',
    title: '质量档',
    desc: '高质量长文与复杂改写；可与主模型相同，未单独设置时继承主模型。',
    bindingKeys: ['tier_quality'],
    emptyOption: '跟随默认模型',
  },
  {
    key: 'vision',
    title: '视觉识图',
    desc: '数据截图与图片理解；必须支持图片输入。',
    bindingKeys: ['metric_screenshot'],
    need: 'vision',
    aliasNote: 'image_alt（配图替代文本）是本角色的别名，跟随视觉识图模型，不单独建立路由。',
    emptyOption: '跟随默认模型',
  },
  {
    key: 'image_gen',
    title: '图像生成',
    desc: '文生图等出图任务使用专属模型；不会回退到文本默认模型，未配置时使用会提示。',
    bindingKeys: ['image_gen'],
    emptyOption: '请选择出图供应商',
  },
  {
    key: 'voice',
    title: '语音',
    desc: '语音转写、语音合成与实时对话分别配置；三类语音任务均不回退文本默认模型。',
    bindingKeys: ['asr', 'tts', 'realtime'],
    subItems: [
      { key: 'asr', label: '语音转写（ASR）', hint: '录音、语音消息转文字' },
      { key: 'tts', label: '语音合成（TTS）', hint: '文案朗读与配音' },
      { key: 'realtime', label: '实时对话', hint: '实时语音会话' },
    ],
    emptyOption: '请选择语音供应商',
  },
  {
    key: 'embedding',
    title: '向量检索',
    desc: '知识库向量化与检索；仅在服务器执行，不可指向本机模型。',
    bindingKeys: ['embedding'],
    serverOnly: true,
    emptyOption: '请选择向量供应商',
  },
]

/** 联网搜索只读卡跳转目标（旧路径保持可达，docs/53 §2.4）。 */
export const SEARCH_SOURCE_PATH = '/settings/hot-sources'

export const SEARCH_CARD_TESTID = 'role-card-search'
export const ROLE_CARDS_TESTID = 'ai-access-role-cards'

export function getRoleBindingDef(roleKey: string): RoleBindingDef | undefined {
  return ROLE_BINDING_DEFS.find((d) => d.key === roleKey || d.bindingKeys.includes(roleKey))
}

/**
 * 把 AI-26 自检弹窗传入的角色标识（可能是角色 key 或真实路由键，
 * 如 APPLY_ROLE_WRITING='agent_chat'、APPLY_ROLE_VISION='metric_screenshot'）
 * 解析为该角色保存时应写入的绑定 key 集合。
 */
/** 角色标识别名：写作卡的两个真实路由键都映射到整卡双写。 */
const BINDING_KEY_ALIASES: Record<string, string[]> = {
  default: ['default', 'agent_chat'],
  agent_chat: ['default', 'agent_chat'],
}

export function resolveBindingKeys(roleKey: string): string[] {
  if (BINDING_KEY_ALIASES[roleKey]) return [...BINDING_KEY_ALIASES[roleKey]]
  // 精确匹配角色 key（如 voice）→ 该卡全部绑定键。
  const defByKey = ROLE_BINDING_DEFS.find((d) => d.key === roleKey)
  if (defByKey) return [...defByKey.bindingKeys]
  // 裸真实路由键（如 asr / metric_screenshot）→ 仅该键，避免语音子项被连带写入。
  const known = new Set(ROLE_BINDING_DEFS.flatMap((d) => d.bindingKeys))
  return known.has(roleKey) ? [roleKey] : []
}

// ----------------------------------------------------------------------------
// 纯函数：权限、payload 最小变更、能力门、toast 文案、自检套用计划
// ----------------------------------------------------------------------------

export interface RolePick {
  provider_id: string
  model: string
}

export const EMPTY_ROLE_PICK: RolePick = { provider_id: '', model: '' }

export interface RoleEditState {
  canEdit: boolean
  /** 控件 disabled 时挂的 title（沿用 roleReadOnlyHint）。 */
  controlHint: string | null
  /** 卡片区顶部只读 Notice 文案。 */
  notice: string | null
}

/** owner 可写；editor 不可写路由（可看/可自检）；viewer 仅只读。 */
export function roleEditState(role: WorkspaceRole | string | null | undefined): RoleEditState {
  if (role === 'owner') return { canEdit: true, controlHint: null, notice: null }
  if (role === 'editor') {
    return {
      canEdit: false,
      controlHint: roleReadOnlyHint.owner,
      notice: '你是编辑者，可查看模型配置，但不能修改密钥或路由。',
    }
  }
  return {
    canEdit: false,
    controlHint: roleReadOnlyHint.writer,
    notice: '你是观察者，只能查看模型配置；密钥与路由由所有者或编辑者维护。',
  }
}

export interface RoleRouteWriteRow {
  task_type: string
  provider_id: string | null
  model: string
  fallback_provider_id: string | null
  fallback_model: string
}

export interface RolePayloadEntry {
  task_type: string
  pick: RolePick
}

function normalizePick(pick: RolePick | undefined): { providerId: string | null; model: string } {
  const providerId = pick?.provider_id?.trim() ? pick.provider_id.trim() : null
  const model = pick?.model?.trim() ?? ''
  return { providerId, model }
}

/**
 * 构造 PUT /model-routes 的最小变更数组：
 * - 仅包含 entries 指定的角色绑定 key，其它任务行不出现在请求体（后端逐行 upsert，不会被覆盖）；
 * - 非空选择：带回该 key 现有 fallback_provider_id/fallback_model，避免提交行把备用模型清空；
 * - 空选择（provider 为空或 model 为空）：发送 provider_id:null, model:""，后端删除该显式行（跟随默认/继承）。
 */
export function buildBindingPayload(
  routes: readonly ModelRoute[],
  entries: readonly RolePayloadEntry[],
): RoleRouteWriteRow[] {
  return entries.map(({ task_type: taskType, pick }) => {
    const existing = routes.find((r) => r.task_type === taskType)
    const { providerId, model } = normalizePick(pick)
    if (!providerId || !model) {
      return {
        task_type: taskType,
        provider_id: null,
        model: '',
        fallback_provider_id: null,
        fallback_model: '',
      }
    }
    return {
      task_type: taskType,
      provider_id: providerId,
      model,
      fallback_provider_id: existing?.fallback_provider_id ?? null,
      fallback_model: existing?.fallback_model ?? '',
    }
  })
}

/** 单角色卡统一选择时的便捷封装（写作卡 default+agent_chat 共用一个 pick）。 */
export function buildRoleRoutePayload(
  routes: readonly ModelRoute[],
  bindingKeys: readonly string[],
  pick: RolePick,
): RoleRouteWriteRow[] {
  return buildBindingPayload(
    routes,
    bindingKeys.map((task_type) => ({ task_type, pick })),
  )
}

/**
 * 保存前能力门（沿用旧 ThreeSlotCard 文案与“自检”关键词，不改变硬门语义）。
 * 返回 null 表示通过；返回字符串为应展示的错误 toast。
 */
export function evaluateRoleCapabilityGate(
  roleKey: string,
  cap: Pick<ModelCapability, 'tools_ok' | 'vision_ok'> | null | undefined,
): string | null {
  const keys = resolveBindingKeys(roleKey)
  const isWriting = keys.includes('default') || keys.includes('agent_chat') || roleKey === 'writing'
  const isVision = keys.includes('metric_screenshot') || roleKey === 'vision'
  if (isWriting && cap?.tools_ok !== true) {
    return '主写作模型必须先通过「对话 + 工具调用」自检，请在供应商卡片点「自检」'
  }
  if (isVision && cap?.vision_ok !== true) {
    return '视觉识图模型必须先通过「看图」自检，否则截图识别会失败'
  }
  return null
}

/** 保存成功 toast：已更新 key + 继承生效数 + 自定义覆盖数（计数来自 GET /ai/overview 角色行）。 */
export function formatRoleSavedToast(input: {
  keys: readonly string[]
  affectedCount?: number | null
  overrideCount?: number | null
}): string {
  const keys = input.keys.join('、')
  const affected = input.affectedCount ?? 0
  const overrides = input.overrideCount ?? 0
  return `已更新：${keys}；${affected} 个继承任务生效；${overrides} 个任务有自定义覆盖不受影响`
}

/**
 * 「查看覆盖任务」入口：优先走 AI-27 传入的回调（展开高级区并过滤任务）；
 * 未接线时回退冻结深链 `/settings/models?focus=advanced&task=<首绑定 key>`，不报错。
 */
export function resolveOverridesNavigation(input: {
  roleKey: RoleCardKind
  bindingKeys: readonly string[]
  onViewOverrides?: (roleKey: RoleCardKind, bindingKeys: string[]) => void
  navigate?: (to: string) => void
}): 'callback' | 'deep-link' {
  if (input.onViewOverrides) {
    input.onViewOverrides(input.roleKey, [...input.bindingKeys])
    return 'callback'
  }
  const task = encodeURIComponent(input.bindingKeys[0] ?? '')
  input.navigate?.(`/settings/models?focus=advanced&task=${task}`)
  return 'deep-link'
}

/** 写作卡「套用主模型」：只复制本地表单选择到轻量/质量/识图，保存前不发任何请求。 */
export function applyMainToRolePicks(
  picks: Record<string, RolePick>,
  main: RolePick,
): Record<string, RolePick> {
  return {
    ...picks,
    tier_economy: { ...main },
    tier_quality: { ...main },
    metric_screenshot: { ...main },
  }
}

/** overview 角色来源 → 中文来源说明。 */
export function roleSourceText(source: string | null | undefined): string {
  if (!source) return '来源未知'
  if (source === 'custom') return '自定义路由'
  if (source === 'unconfigured') return '未配置（使用时会提示）'
  if (source === 'external') return '外部配置项'
  if (source === 'external_configured') return '外部已配置'
  if (source.startsWith('inherit_')) {
    const hit = source.slice('inherit_'.length)
    const label =
      hit === 'default' ? '默认模型'
      : hit === 'tier_economy' ? '轻量辅助档位'
      : hit === 'tier_quality' ? '质量档'
      : hit
    return `继承${label}`
  }
  return source
}

export function searchStatusText(search: AiOverview['search'] | null | undefined): string {
  if (!search || search.status === 'unconfigured') return '尚未配置联网搜索源'
  if (search.status === 'disabled') return '联网搜索源已停用'
  const kind = search.provider_kind ? `（${search.provider_kind}）` : ''
  return `联网搜索已启用${kind}`
}

// ----------------------------------------------------------------------------
// AI-26/AI-27 复用：自检一键套用显式保存契约（绝不自动覆盖已有路由）
// ----------------------------------------------------------------------------

export interface RoleApplyRequest {
  /** 角色 key 或真实路由键（见 resolveBindingKeys）。 */
  roleKey: string
  provider_id: string | null
  model: string
  /** 用户在确认弹窗明确点击确认后传 true；已有自定义路由时必须为 true 才会写。 */
  confirmed?: boolean
}

export type RoleApplyPlan =
  | { action: 'save'; keys: string[]; payload: RoleRouteWriteRow[]; reason: string }
  | {
      action: 'confirm'
      keys: string[]
      occupiedKeys: string[]
      payload: RoleRouteWriteRow[]
      reason: string
    }
  | { action: 'skip'; keys: string[]; reason: string }

function routeIsConfigured(r: ModelRoute | undefined): boolean {
  return !!r && !!r.provider_id && !!r.model?.trim()
}

/**
 * 计算自检套用计划（纯函数，不发请求）：
 * - 目标绑定槽位全部为空/继承默认（无有效显式行）→ save，可直接写入；
 * - 任一槽位已有自定义路由且未显式确认 → confirm，绝不静默覆盖；
 * - 未提供有效 provider/model → skip（套用入口不负责清空）。
 */
export function planRoleApply(input: {
  roleKey: string
  provider_id: string | null
  model: string
  routes: readonly ModelRoute[]
  confirmed?: boolean
}): RoleApplyPlan {
  const keys = resolveBindingKeys(input.roleKey)
  if (keys.length === 0) {
    return { action: 'skip', keys: [], reason: `未知角色或路由键：${input.roleKey}` }
  }
  const providerId = input.provider_id?.trim() ?? ''
  const model = input.model?.trim() ?? ''
  if (!providerId || !model) {
    return { action: 'skip', keys, reason: '缺少要套用的供应商或模型' }
  }
  const pick: RolePick = { provider_id: providerId, model }
  const payload = buildRoleRoutePayload(input.routes, keys, pick)
  const occupiedKeys = keys.filter((k) => routeIsConfigured(input.routes.find((r) => r.task_type === k)))
  if (occupiedKeys.length > 0 && input.confirmed !== true) {
    return {
      action: 'confirm',
      keys,
      occupiedKeys,
      payload,
      reason: `以下槽位已有自定义路由，套用将改写：${occupiedKeys.join('、')}；需要用户明确确认后才会保存。`,
    }
  }
  return {
    action: 'save',
    keys,
    payload,
    reason: occupiedKeys.length > 0 ? '用户已明确确认覆盖已有路由' : '目标槽位为空，可直接写入',
  }
}

export interface ApplyRoleDeps {
  routes: readonly ModelRoute[]
  /** 注入 PUT 实现（测试 mock）；默认走现有 /model-routes。 */
  putImpl?: (payload: RoleRouteWriteRow[]) => Promise<ModelRoute[]>
  /** 注入 toast（测试记录）；默认 sonner。 */
  toastImpl?: { success: (message: string, opts?: unknown) => void; error: (message: string) => void }
  invalidate?: () => Promise<unknown> | void
  /** 能力门所用模型能力（来自供应商 capabilities 或 overview.role.capability）。 */
  cap?: Pick<ModelCapability, 'tools_ok' | 'vision_ok'> | null
  affectedCount?: number | null
  overrideCount?: number | null
}

export type ApplyRoleResult =
  | { status: 'saved'; plan: Extract<RoleApplyPlan, { action: 'save' }>; response: ModelRoute[] }
  | { status: 'needs-confirm'; plan: Extract<RoleApplyPlan, { action: 'confirm' }> }
  | { status: 'skipped'; plan: RoleApplyPlan; error?: string }

/**
 * 自检弹窗「用于：写作与对话 / 视觉识图」的显式保存入口（供 AI-26/AI-27 接线）。
 * 仅在调用方显式触发时执行；内部先 plan，再跑能力门，最后只 PUT 绑定 key 最小行。
 * 本函数不会被组件 useEffect 自动调用。
 */
export async function applyRoleFromSelfTest(
  req: RoleApplyRequest,
  deps: ApplyRoleDeps,
): Promise<ApplyRoleResult> {
  const plan = planRoleApply({ ...req, routes: deps.routes })
  const toastImpl = deps.toastImpl ?? toast
  if (plan.action === 'skip') {
    return { status: 'skipped', plan }
  }
  if (plan.action === 'confirm') {
    // 不写：把确认计划交回调用方弹确认框，用户确认后以 confirmed:true 再次调用。
    return { status: 'needs-confirm', plan }
  }
  const gate = evaluateRoleCapabilityGate(req.roleKey, deps.cap)
  if (gate) {
    toastImpl.error(gate)
    return { status: 'skipped', plan, error: gate }
  }
  const putImpl =
    deps.putImpl ??
    ((payload: RoleRouteWriteRow[]) => put<ModelRoute[]>('/model-routes', payload))
  const response = await putImpl(plan.payload)
  await deps.invalidate?.()
  toastImpl.success(
    formatRoleSavedToast({
      keys: plan.keys,
      affectedCount: deps.affectedCount,
      overrideCount: deps.overrideCount,
    }),
    { action: { label: '查看覆盖任务', onClick: () => undefined } },
  )
  return { status: 'saved', plan, response }
}

// ----------------------------------------------------------------------------
// 组件
// ----------------------------------------------------------------------------

export interface RoleCardsProps {
  providers: Provider[]
  /** 可选：AI-27 装配时传入 overview；不传则组件自行 GET /ai/overview。 */
  overview?: AiOverview | null
  /** 可选：AI-27 装配时传入最新路由；不传则组件自行 GET /model-routes。 */
  routes?: ModelRoute[]
  /** 当前用户角色；缺省按最保守的 viewer 只读处理（后端仍独立鉴权）。 */
  role?: WorkspaceRole | string | null
  /** 显式只读覆盖（如 admin_override 代访问）。 */
  readOnly?: boolean
  /** 「查看覆盖任务」回调：AI-27 用于展开高级区并过滤 ?focus=advanced&task=。 */
  onViewOverrides?: (roleKey: RoleCardKind, bindingKeys: string[]) => void
  /** 保存成功后回调（AI-27 可刷新页面级查询）。 */
  onSaved?: (info: { keys: string[]; payload: RoleRouteWriteRow[] }) => void
}

function RoleSourceLine({ role }: { role?: AiRoleCard }) {
  if (!role) return null
  const counts: string[] = []
  if (role.affected_count > 0) counts.push(`影响 ${role.affected_count} 个继承任务`)
  if (role.override_count > 0) counts.push(`${role.override_count} 个自定义覆盖不受影响`)
  return (
    <p className="text-xs leading-snug text-mist-500" data-testid={`role-source-${role.key}`}>
      来源：{roleSourceText(role.source)}
      {counts.length > 0 ? `；${counts.join('；')}` : ''}
    </p>
  )
}

export function RoleCards({
  providers,
  overview: overviewProp,
  routes: routesProp,
  role,
  readOnly: readOnlyProp,
  onViewOverrides,
  onSaved,
}: RoleCardsProps) {
  const navigate = useNavigate()
  const inv = useInvalidate()
  const forcedReadOnly = readOnlyProp === true
  const editState = roleEditState(role ?? 'viewer')
  const canEdit = !forcedReadOnly && editState.canEdit
  // 显式 readOnly（如管理员代访问）时，owner 身份也展示只读原因。
  const controlHint = forcedReadOnly
    ? (editState.controlHint ?? roleReadOnlyHint.owner)
    : editState.controlHint
  const readOnlyNotice = forcedReadOnly
    ? (editState.notice ?? '当前为只读模式，不能修改路由；如需变更请由工作区所有者操作。')
    : editState.notice

  const routesQuery = useQuery({
    queryKey: ['routes'],
    queryFn: () => get<ModelRoute[]>('/model-routes'),
    enabled: routesProp === undefined,
  })
  const overviewQuery = useQuery({
    queryKey: ['ai-overview'],
    queryFn: () => getAiOverview(),
    enabled: overviewProp === undefined,
  })

  const [localRoutes, setLocalRoutes] = useState<ModelRoute[]>(routesProp ?? [])
  const [picks, setPicks] = useState<Record<string, RolePick>>(() => {
    const initial: Record<string, RolePick> = {}
    for (const def of ROLE_BINDING_DEFS) {
      for (const key of def.bindingKeys) {
        const r = routesProp?.find((x) => x.task_type === key)
        initial[key] = { provider_id: r?.provider_id ?? '', model: r?.model ?? '' }
      }
    }
    return initial
  })
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)

  const routes = routesProp ?? routesQuery.data ?? localRoutes
  const overview = overviewProp ?? overviewQuery.data ?? null

  useEffect(() => {
    setLocalRoutes(routesProp ?? routesQuery.data ?? [])
  }, [routesProp, routesQuery.data])

  useEffect(() => {
    const next: Record<string, RolePick> = {}
    for (const def of ROLE_BINDING_DEFS) {
      for (const key of def.bindingKeys) {
        const r = (routesProp ?? routesQuery.data ?? []).find((x) => x.task_type === key)
        next[key] = { provider_id: r?.provider_id ?? '', model: r?.model ?? '' }
      }
    }
    setPicks(next)
    setDirty(false)
    // 仅在路由数据首次/刷新到达时同步表单，避免输入中被轮询覆盖。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routesQuery.data, routesProp])

  useSettingsDraft(dirty, busyKey !== null)

  const activeProviders = providers.filter((p) => p.status === 'active')

  const pickOf = (key: string): RolePick => picks[key] ?? EMPTY_ROLE_PICK

  const capOf = (pick: RolePick): ModelCapability | null =>
    providers.find((p) => p.id === pick.provider_id)?.capabilities?.find((c) => c.model === pick.model) ?? null

  const setPick = (key: string, patch: Partial<RolePick>) => {
    setPicks((prev) => ({ ...prev, [key]: { ...(prev[key] ?? EMPTY_ROLE_PICK), ...patch } }))
    setDirty(true)
  }

  const changeProvider = (key: string, providerId: string, need?: 'tools' | 'vision') => {
    const p = providers.find((x) => x.id === providerId)
    let model = p?.models[0] ?? ''
    if (need === 'vision' && p) {
      const visionModel = p.models.find((m) => p.capabilities?.find((c) => c.model === m)?.vision_ok === true)
      if (visionModel) model = visionModel
    }
    setPick(key, { provider_id: providerId, model })
  }

  const overviewRole = (key: RoleCardKind): AiRoleCard | undefined =>
    overview?.roles.find((r) => r.key === key)

  const handleViewOverrides = (def: RoleBindingDef) => {
    resolveOverridesNavigation({
      roleKey: def.key,
      bindingKeys: def.bindingKeys,
      onViewOverrides,
      navigate,
    })
  }

  const persist = async (
    def: RoleBindingDef,
    entries: RolePayloadEntry[],
    options: { clear?: boolean } = {},
  ) => {
    if (!canEdit) {
      toast.error(controlHint ?? '当前角色为只读，不能修改路由')
      return
    }
    if (routesProp === undefined && !routesQuery.data) {
      toast.error('路由尚未加载，请稍候再试')
      return
    }
    const firstPick = entries[0]?.pick
    if (!options.clear && def.need === 'tools') {
      if (!firstPick?.provider_id || !firstPick.model) {
        toast.error('主写作模型必填')
        return
      }
      const gate = evaluateRoleCapabilityGate('writing', capOf(firstPick))
      if (gate) {
        toast.error(gate)
        return
      }
    }
    if (!options.clear && def.need === 'vision' && firstPick?.provider_id) {
      const gate = evaluateRoleCapabilityGate('vision', capOf(firstPick))
      if (gate) {
        toast.error(gate)
        return
      }
    }
    setBusyKey(def.key)
    try {
      const payload = buildBindingPayload(routes, entries)
      const updated = await put<ModelRoute[]>('/model-routes', payload)
      if (Array.isArray(updated)) setLocalRoutes(updated)
      await routesQuery.refetch().catch(() => undefined)
      await overviewQuery.refetch().catch(() => undefined)
      inv(['routes'], ['ai-overview'], ['providers'])
      setDirty(false)
      const role = overviewRole(def.key)
      const message = formatRoleSavedToast({
        keys: entries.map((e) => e.task_type),
        affectedCount: role?.affected_count,
        overrideCount: role?.override_count,
      })
      toast.success(message, {
        action: { label: '查看覆盖任务', onClick: () => handleViewOverrides(def) },
      })
      onSaved?.({ keys: entries.map((e) => e.task_type), payload })
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusyKey(null)
    }
  }

  const saveCard = (def: RoleBindingDef) => {
    if (def.key === 'voice' && def.subItems) {
      void persist(
        def,
        def.subItems.map((s) => ({ task_type: s.key, pick: pickOf(s.key) })),
      )
      return
    }
    // 写作卡 default + agent_chat 共用主选择；其它单键卡取自身选择。
    const sharedKey = def.key === 'writing' ? 'default' : def.bindingKeys[0]
    const pick = pickOf(sharedKey)
    void persist(
      def,
      def.bindingKeys.map((task_type) => ({ task_type, pick })),
    )
  }

  const clearCard = (def: RoleBindingDef) => {
    const keys = def.key === 'voice' && def.subItems ? def.subItems.map((s) => s.key) : def.bindingKeys
    void persist(
      def,
      keys.map((task_type) => ({ task_type, pick: { provider_id: '', model: '' } })),
      { clear: true },
    )
  }

  const clearKey = (def: RoleBindingDef, taskType: string) => {
    void persist(def, [{ task_type: taskType, pick: { provider_id: '', model: '' } }], { clear: true })
  }

  const applyMainToOthers = () => {
    const main = pickOf('default')
    if (!main.provider_id || !main.model) {
      toast.error('先选择主写作模型，再套用')
      return
    }
    setPicks((prev) => applyMainToRolePicks(prev, main))
    setDirty(true)
    toast.success('已把主写作模型套用到轻量辅助、质量档与视觉识图，保存对应卡片后生效')
  }

  const writingMixed = (() => {
    const d = routes.find((r) => r.task_type === 'default')
    const a = routes.find((r) => r.task_type === 'agent_chat')
    if (!d || !a) return false
    return d.provider_id !== a.provider_id || d.model !== a.model
  })()

  const renderProviderSelect = (key: string, ariaLabel: string, need?: 'tools' | 'vision') => (
    <Select
      aria-label={`${ariaLabel} 供应商`}
      data-testid={`role-provider-${key}`}
      value={pickOf(key).provider_id}
      disabled={!canEdit}
      title={canEdit ? undefined : controlHint ?? undefined}
      onChange={(e) => changeProvider(key, e.target.value, need)}
    >
      <option value="">{getRoleBindingDef(key)?.emptyOption ?? '请选择供应商'}</option>
      {activeProviders.map((p) => (
        <option key={p.id} value={p.id}>{p.name}</option>
      ))}
    </Select>
  )

  const renderModelSelect = (key: string, ariaLabel: string) => {
    const pick = pickOf(key)
    const provider = providers.find((p) => p.id === pick.provider_id)
    return (
      <Select
        aria-label={`${ariaLabel} 模型`}
        data-testid={`role-model-${key}`}
        value={pick.model}
        disabled={!canEdit || !pick.provider_id}
        title={canEdit ? undefined : controlHint ?? undefined}
        onChange={(e) => setPick(key, { model: e.target.value })}
      >
        {!pick.provider_id && <option value="">—</option>}
        {provider?.models.map((m) => <option key={m} value={m}>{m}</option>)}
      </Select>
    )
  }

  const renderCapabilityHint = (key: string, need: 'tools' | 'vision') => {
    const cap = capOf(pickOf(key))
    const ok = need === 'tools' ? cap?.tools_ok : cap?.vision_ok
    if (ok === true) return <CapabilityTag label={need === 'tools' ? '工具调用' : '看图'} ok={true} />
    if (ok === false) {
      return (
        <p className="text-xs leading-snug text-danger" data-testid={`role-cap-bad-${key}`}>
          {need === 'tools' ? '该模型未通过工具调用自检' : '该模型未通过看图自检'}
        </p>
      )
    }
    return (
      <p className="text-xs leading-snug text-mist-500" data-testid={`role-cap-untested-${key}`}>
        该模型还没有核心能力自检结果，请先点供应商卡片的「自检」
      </p>
    )
  }

  const renderCardFooter = (def: RoleBindingDef) => {
    const role = overviewRole(def.key)
    const hasPick = def.bindingKeys.some((k) => {
      const p = pickOf(k)
      return !!p.provider_id && !!p.model
    })
    return (
      <div className="space-y-2 border-t border-mist-100 pt-3">
        <RoleSourceLine role={role} />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            variant="ghost"
            data-testid={`role-view-overrides-${def.key}`}
            onClick={() => handleViewOverrides(def)}
          >
            查看覆盖任务
          </Button>
          {canEdit && hasPick && (
            <Button
              size="sm"
              variant="ghost"
              data-testid={`role-clear-${def.key}`}
              onClick={() => clearCard(def)}
            >
              跟随默认（清空绑定）
            </Button>
          )}
        </div>
      </div>
    )
  }

  const renderSimpleCard = (def: RoleBindingDef) => {
    const primaryKey = def.key === 'writing' ? 'default' : def.bindingKeys[0]
    return (
      <Card key={def.key} data-testid={`role-card-${def.key}`} aria-label={def.title}>
        <CardHeader
          title={<span className="flex flex-wrap items-center gap-2">{def.title}
            {def.serverOnly && <Badge tone="ink">仅服务器</Badge>}
          </span>}
          desc={def.desc}
          action={canEdit ? (
            <Button size="sm" variant="primary" loading={busyKey === def.key} data-testid={`role-save-${def.key}`} onClick={() => saveCard(def)}>
              保存
            </Button>
          ) : undefined}
        />
        <div className="space-y-3 p-5 pt-4">
          {def.key === 'writing' && writingMixed && (
            <div className="rounded-lg border border-orange-100 bg-orange-50 px-3 py-2 text-xs text-orange-800" data-testid="role-writing-mixed">
              当前「默认模型」与「智能体对话」指向不同模型；保存后会统一为主写作模型。
            </div>
          )}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {renderProviderSelect(primaryKey, def.title, def.need)}
            {renderModelSelect(primaryKey, def.title)}
          </div>
          {def.key === 'writing' && (
            <div className="flex flex-wrap items-center gap-2">
              {renderCapabilityHint('default', 'tools')}
              {canEdit && (
                <Button size="sm" variant="ghost" data-testid="role-apply-main" onClick={applyMainToOthers}>
                  套用主模型到轻量/质量/识图
                </Button>
              )}
            </div>
          )}
          {def.key === 'vision' && (
            <div className="space-y-2">
              {renderCapabilityHint('metric_screenshot', 'vision')}
              {def.aliasNote && <p className="text-xs leading-snug text-mist-500" data-testid="role-image-alt-note">{def.aliasNote}</p>}
            </div>
          )}
          {def.serverOnly && (
            <p className="text-xs leading-snug text-mist-500">向量检索只在服务器端执行，本机模型不可用于该角色。</p>
          )}
          {renderCardFooter(def)}
        </div>
      </Card>
    )
  }

  const renderVoiceCard = (def: RoleBindingDef) => (
    <Card key={def.key} data-testid={`role-card-${def.key}`} aria-label={def.title}>
      <CardHeader
        title={def.title}
        desc={def.desc}
        action={canEdit ? (
          <Button size="sm" variant="primary" loading={busyKey === def.key} data-testid={`role-save-${def.key}`} onClick={() => saveCard(def)}>
            保存语音设置
          </Button>
        ) : undefined}
      />
      <div className="space-y-3 p-5 pt-4">
        {def.subItems?.map((sub) => (
          <div key={sub.key} className="space-y-2 rounded-lg border border-mist-100 p-3" data-testid={`role-voice-row-${sub.key}`}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-semibold text-mist-900">{sub.label}</span>
              <code className="rounded bg-mist-100 px-1 text-xs text-mist-500">{sub.key}</code>
              <span className="text-xs text-mist-400">{sub.hint}</span>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {renderProviderSelect(sub.key, sub.label)}
              {renderModelSelect(sub.key, sub.label)}
            </div>
            {canEdit && pickOf(sub.key).provider_id && (
              <Button size="sm" variant="ghost" data-testid={`role-clear-${sub.key}`} onClick={() => clearKey(def, sub.key)}>
                跟随默认（清空该子项）
              </Button>
            )}
          </div>
        ))}
        {renderCardFooter(def)}
      </div>
    </Card>
  )

  const search = overview?.search ?? null

  return (
    <section data-testid={ROLE_CARDS_TESTID} aria-label="用途角色与模型" className="space-y-4">
      {!canEdit && readOnlyNotice && (
        <Notice tone="ink" data-testid="role-readonly-notice">
          {readOnlyNotice}
        </Notice>
      )}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {ROLE_BINDING_DEFS.map((def) => (def.key === 'voice' ? renderVoiceCard(def) : renderSimpleCard(def)))}
      </div>
      <Card data-testid={SEARCH_CARD_TESTID} aria-label="联网搜索（只读）">
        <CardHeader
          title="联网搜索"
          desc="联网搜索源与热点来源在「热点来源」设置中统一维护；本卡仅展示状态并提供跳转，不修改搜索源配置。"
          action={(
            <a
              href={SEARCH_SOURCE_PATH}
              data-testid="role-search-link"
              className="inline-flex h-8 items-center rounded-lg border border-mist-200 bg-white px-3 text-sm font-medium text-ink-700 transition-colors hover:border-ink-400 hover:bg-ink-50"
            >
              配置搜索源 →
            </a>
          )}
        />
        <div className="flex flex-wrap items-center gap-3 p-5 pt-4">
          <span className="text-sm text-mist-800" data-testid="role-search-status">
            {searchStatusText(search)}
          </span>
          {search?.provider_kind && (
            <Badge tone="ink" data-testid="role-search-kind">{search.provider_kind}</Badge>
          )}
          <a
            href={SEARCH_SOURCE_PATH}
            data-testid="role-search-link-bottom"
            className="text-sm font-medium text-ink-700 underline-offset-2 hover:underline"
          >
            前往热点来源设置（{SEARCH_SOURCE_PATH}）
          </a>
        </div>
      </Card>
    </section>
  )
}

export default RoleCards
