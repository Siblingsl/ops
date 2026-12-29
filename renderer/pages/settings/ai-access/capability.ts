import type { ModelCapability } from '@/lib/types'

// ============================================================================
// AI-26（docs/52 §4.4/§5.4、docs/53 §4.20；Q4=A / D-279）
// 能力 detail 统一解析、4 态徽标与自检弹窗视图模型。
// 只做前端兼容解析与展示：核心判定仍由后端决定（server chat&&tools&&vision、
// desktop text&&json），本文件不改变任何能力硬门，也不发起任何写路由请求。
// ============================================================================

export type CapabilityKind = 'server' | 'desktop' | 'unknown'

// 4 个展示状态：可用 / 不可用 / 未测 / 未通过。
export type CapabilityStatus = 'available' | 'unavailable' | 'untested' | 'failed'

export const CAPABILITY_STATUS_TEXT: Record<CapabilityStatus, string> = {
  available: '可用',
  unavailable: '不可用',
  untested: '未测',
  failed: '未通过',
}

// 自检弹窗「套用角色」回调使用的角色 key（AI-22 角色卡 / AI-27 装配时映射到保存入口）。
// 这里仅传递角色标识，绝不直接写路由。
export const APPLY_ROLE_WRITING = 'agent_chat'
export const APPLY_ROLE_VISION = 'metric_screenshot'

export const SERVER_CRITERIA = 'server-core-chat-tools-vision'
export const DESKTOP_CRITERIA = 'desktop-core-text-json'

export interface ProbeDef {
  key: string
  label: string
}

// 与 server/internal/app/selftest.go 中 run(...) 探针顺序/文案保持一致（7 项）。
export const SERVER_PROBE_DEFS: ProbeDef[] = [
  { key: 'chat', label: '对话连通' },
  { key: 'json', label: 'JSON 模式' },
  { key: 'stream', label: '流式输出' },
  { key: 'image', label: '文生图' },
  { key: 'search', label: '原生联网搜索' },
  { key: 'tools', label: '工具调用' },
  { key: 'vision', label: '看图' },
]

// 与 server/internal/app/desktop_model_check.go 中 probe(...) 顺序/文案保持一致（5 项）。
export const DESKTOP_PROBE_DEFS: ProbeDef[] = [
  { key: 'text', label: '文本与流式输出' },
  { key: 'json', label: 'JSON 输出' },
  { key: 'tools', label: '原生工具调用' },
  { key: 'vision', label: '图片识别' },
  { key: 'image_gen', label: '图片生成' },
]

export interface CapabilityProbeView {
  key: string
  label: string
  ok: boolean
  skipped: boolean
  latency_ms: number
  detail: string
}

export interface ParsedCapabilityDetail {
  kind: CapabilityKind
  criteria: string | null
  testedAt: string | null
  probes: CapabilityProbeView[]
  derived: Record<string, boolean>
  // 旧服务器 detail：{chat,tools,vision} 为字符串摘要。
  legacyStrings: { chat?: string; tools?: string; vision?: string }
  // 旧桌面 detail：顶层 5 个 *_ok 布尔（新桌面结构也保留同名顶层键）。
  legacyBools: Record<string, boolean>
  invalidJson: boolean
  raw: unknown
}

export type CapabilityFlagName =
  | 'chat' | 'text' | 'json' | 'stream' | 'tools'
  | 'vision' | 'image_gen' | 'search' | 'audio'

const ALL_FLAG_NAMES: CapabilityFlagName[] = [
  'chat', 'text', 'json', 'stream', 'tools', 'vision', 'image_gen', 'search', 'audio',
]

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined
}

function asBool(v: unknown): boolean | undefined {
  return typeof v === 'boolean' ? v : undefined
}

function asFiniteNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

function labelFor(kind: CapabilityKind, key: string): string | undefined {
  const defs = kind === 'desktop'
    ? DESKTOP_PROBE_DEFS
    : kind === 'server'
      ? SERVER_PROBE_DEFS
      : [...SERVER_PROBE_DEFS, ...DESKTOP_PROBE_DEFS]
  return defs.find((d) => d.key === key)?.label
}

function normalizeProbe(raw: unknown, kind: CapabilityKind, index: number): CapabilityProbeView | null {
  if (!isRecord(raw)) return null
  const key = asString(raw.key) ?? ''
  const fallbackLabel = key ? labelFor(kind, key) : undefined
  const label = (asString(raw.label) ?? '').trim()
    || fallbackLabel
    || (key ? '能力探针' : `探针 ${index + 1}`)
  const latency = asFiniteNumber(raw.latency_ms)
  return {
    key: key || `probe-${index + 1}`,
    label,
    ok: raw.ok === true,
    skipped: raw.skipped === true,
    latency_ms: latency === undefined ? 0 : Math.max(0, Math.round(latency)),
    detail: asString(raw.detail) ?? '',
  }
}

function inferKindFromProbes(probes: CapabilityProbeView[]): CapabilityKind {
  const keys = new Set(probes.map((p) => p.key))
  if (keys.has('text') && !keys.has('chat')) return 'desktop'
  if (keys.has('chat')) return 'server'
  return 'unknown'
}

function inferKind(criteria: string | null, probes: CapabilityProbeView[], obj: Record<string, unknown>): CapabilityKind {
  if (criteria?.includes('desktop')) return 'desktop'
  if (criteria?.includes('server')) return 'server'
  const byProbes = inferKindFromProbes(probes)
  if (byProbes !== 'unknown') return byProbes
  // 旧桌面 5 布尔 map；旧服务器 {chat,tools,vision} 字符串。
  if (asBool(obj.text_ok) !== undefined || asBool(obj.json_ok) !== undefined) return 'desktop'
  if (asString(obj.chat) !== undefined || asString(obj.tools) !== undefined || asString(obj.vision) !== undefined) {
    return 'server'
  }
  return 'unknown'
}

/**
 * 宽容解析 model_capability.detail（也兼容直接传入自检响应对象）：
 * - 新统一结构：server {probes,derived,criteria,tested_at,chat,tools,vision}
 *   与 desktop {probes[5],derived,criteria,tested_at,顶层 5 布尔}；
 * - 旧服务器：{chat,tools,vision} 字符串摘要；
 * - 旧桌面：{text_ok,json_ok,tools_ok,vision_ok,image_gen_ok} 布尔 map；
 * - null/undefined/缺字段/非法 JSON 均不抛错，返回空结构（invalidJson 标记）。
 */
export function parseCapabilityDetail(input: unknown): ParsedCapabilityDetail {
  const empty = (over: Partial<ParsedCapabilityDetail> = {}): ParsedCapabilityDetail => ({
    kind: 'unknown',
    criteria: null,
    testedAt: null,
    probes: [],
    derived: {},
    legacyStrings: {},
    legacyBools: {},
    invalidJson: false,
    raw: input,
    ...over,
  })

  if (input === null || input === undefined) return empty()

  let value: unknown = input
  if (typeof input === 'string') {
    const text = input.trim()
    if (!text) return empty()
    try {
      value = JSON.parse(text)
    } catch {
      // 非法 JSON 不崩：保留原文供弹窗回退展示。
      return empty({ invalidJson: true, raw: input })
    }
  }

  // 容错：直接传 probes 数组。
  if (Array.isArray(value)) {
    const probes = value
      .map((p, i) => normalizeProbe(p, 'unknown', i))
      .filter((p): p is CapabilityProbeView => p !== null)
    return empty({ probes, kind: inferKindFromProbes(probes) })
  }

  if (!isRecord(value)) return empty({ invalidJson: true })
  const obj = value

  const criteria = asString(obj.criteria) ?? null
  const rawProbes = Array.isArray(obj.probes)
    ? obj.probes
    : Array.isArray(obj.results)
      ? obj.results
      : []
  const initialKind: CapabilityKind = criteria?.includes('desktop')
    ? 'desktop'
    : criteria?.includes('server')
      ? 'server'
      : 'unknown'
  const probes = rawProbes
    .map((p, i) => normalizeProbe(p, initialKind, i))
    .filter((p): p is CapabilityProbeView => p !== null)
  const kind = inferKind(criteria, probes, obj)

  const derived: Record<string, boolean> = {}
  if (isRecord(obj.derived)) {
    for (const [k, v] of Object.entries(obj.derived)) {
      const b = asBool(v)
      if (b !== undefined) derived[k] = b
    }
  }

  const legacyStrings: ParsedCapabilityDetail['legacyStrings'] = {}
  for (const k of ['chat', 'tools', 'vision'] as const) {
    const s = asString(obj[k])
    if (s !== undefined) legacyStrings[k] = s
  }

  const legacyBools: Record<string, boolean> = {}
  for (const [k, v] of Object.entries(obj)) {
    if (k.endsWith('_ok')) {
      const b = asBool(v)
      if (b !== undefined) legacyBools[k] = b
    }
  }

  let testedAt: string | null = asString(obj.tested_at) ?? null
  if (testedAt === null && typeof obj.tested_at === 'number' && Number.isFinite(obj.tested_at)) {
    testedAt = new Date(obj.tested_at).toISOString()
  }

  return {
    kind,
    criteria,
    testedAt,
    probes,
    derived,
    legacyStrings,
    legacyBools,
    invalidJson: false,
    raw: input,
  }
}

/** 按 derived → 顶层旧布尔 → 探针结果顺序取能力布尔；无可靠值返回 null（未测）。 */
export function capabilityFlag(parsed: ParsedCapabilityDetail, name: CapabilityFlagName): boolean | null {
  const derivedKey = `${name}_ok`
  if (Object.prototype.hasOwnProperty.call(parsed.derived, derivedKey)) {
    return parsed.derived[derivedKey]
  }
  if (Object.prototype.hasOwnProperty.call(parsed.legacyBools, derivedKey)) {
    return parsed.legacyBools[derivedKey]
  }
  const probeKey = name === 'image_gen' ? 'image_gen' : name
  const probe = parsed.probes.find((p) => p.key === probeKey || (name === 'image_gen' && p.key === 'image'))
  if (probe && !probe.skipped) return probe.ok
  if (name === 'chat') {
    const chat = parsed.probes.find((p) => p.key === 'chat')
    if (chat && !chat.skipped) return chat.ok
  }
  return null
}

// ----------------------------------------------------------------------------
// 4 态能力徽标 + 中文概括
// ----------------------------------------------------------------------------

export interface CapabilityBadge {
  key: CapabilityFlagName
  label: string
  status: CapabilityStatus
  statusText: string
  reason: string | null
}

export interface CapabilityBadgeResult {
  kind: CapabilityKind
  overall: CapabilityStatus
  badges: CapabilityBadge[]
  summary: string
  warn: boolean
  canWrite: boolean | null
  canVision: boolean | null
}

const DIMENSION_LABELS: Record<CapabilityFlagName, string> = {
  chat: '对话连通',
  text: '文本输出',
  json: 'JSON 输出',
  stream: '流式输出',
  tools: '工具调用',
  vision: '看图',
  image_gen: '图片生成',
  search: '联网搜索',
  audio: '语音',
}

const FAIL_REASONS: Partial<Record<CapabilityFlagName, string>> = {
  chat: '对话连通自检未通过，暂不能用于写作与对话',
  text: '文本输出自检未通过，本机核心判定未通过',
  json: 'JSON 输出自检未通过，本机核心判定未通过',
  tools: '此模型缺工具调用，不能用于写作与对话（智能体）',
  vision: '此模型缺看图能力，不能用于视觉识图',
  image_gen: '图片生成自检未通过，不能用于图像生成角色',
}

const SERVER_CORE: CapabilityFlagName[] = ['chat', 'tools', 'vision']
const DESKTOP_CORE: CapabilityFlagName[] = ['text', 'json']

function resolveCapInput(
  cap: ModelCapability | ParsedCapabilityDetail | null | undefined,
): { parsed: ParsedCapabilityDetail; top: Record<string, unknown> | null } {
  if (cap === null || cap === undefined) {
    return { parsed: parseCapabilityDetail(null), top: null }
  }
  if (isRecord(cap) && ('probes' in cap || 'derived' in cap || 'criteria' in cap)) {
    return { parsed: parseCapabilityDetail(cap), top: cap }
  }
  const top = isRecord(cap) ? cap : null
  const detail = top && 'detail' in top ? top.detail : undefined
  return { parsed: parseCapabilityDetail(detail), top }
}

function flagWithTop(
  parsed: ParsedCapabilityDetail,
  top: Record<string, unknown> | null,
  name: CapabilityFlagName,
): boolean | null {
  const fromDetail = capabilityFlag(parsed, name)
  if (fromDetail !== null) return fromDetail
  // 顶层 *_ok 兜底：ModelCapability 旧列 tools_ok/vision_ok，以及旧桌面 5 布尔 map
  //（detail 可能尚未下发或仅存旧形状）；新结构已在 parsed.derived/legacyBools 优先取值。
  if (top) {
    const b = asBool(top[`${name}_ok`])
    if (b !== undefined) return b
  }
  return null
}

function statusFor(flag: boolean | null, providerOK: boolean | null | undefined): CapabilityStatus {
  if (providerOK === false) return 'unavailable'
  if (flag === true) return 'available'
  if (flag === false) return 'failed'
  return 'untested'
}

function detectKind(parsed: ParsedCapabilityDetail, top: Record<string, unknown> | null): CapabilityKind {
  if (parsed.kind !== 'unknown') return parsed.kind
  if (parsed.legacyBools.text_ok !== undefined || parsed.probes.some((p) => p.key === 'text')) {
    return 'desktop'
  }
  if (top && (asBool(top.text_ok) !== undefined || asBool(top.json_ok) !== undefined)) return 'desktop'
  return 'server'
}

/**
 * 生成能力徽标数组（4 态）与中文概括。
 * providerOK 为供应商连通测试 last_test_ok；false 时整体不可用。
 * 不改变 usableSummary 的既有返回形状（ProviderCard 仍使用它）。
 */
export function capabilityBadges(
  cap: ModelCapability | ParsedCapabilityDetail | null | undefined,
  providerOK?: boolean | null,
  options?: { kind?: CapabilityKind },
): CapabilityBadgeResult {
  const { parsed, top } = resolveCapInput(cap)
  const kind = options?.kind ?? detectKind(parsed, top)
  // 有统一 detail（probes/derived/criteria/旧字符串或旧布尔）时展示完整核心维度；
  // 仅 ModelCapability 旧列（tools_ok/vision_ok）时不展示无数据源的 chat 维度。
  const hasDetailEvidence = parsed.probes.length > 0
    || parsed.criteria !== null
    || Object.keys(parsed.derived).length > 0
    || Object.keys(parsed.legacyStrings).length > 0
    || Object.keys(parsed.legacyBools).length > 0
  const dimensions: CapabilityFlagName[] = kind === 'desktop'
    ? ['text', 'json', 'tools', 'vision', 'image_gen']
    : hasDetailEvidence
      ? ['chat', 'tools', 'vision']
      : ['tools', 'vision']

  const flags = new Map<CapabilityFlagName, boolean | null>()
  for (const name of dimensions) flags.set(name, flagWithTop(parsed, top, name))

  const badges: CapabilityBadge[] = dimensions.map((name) => {
    const flag = flags.get(name) ?? null
    const status = statusFor(flag, providerOK)
    let reason: string | null = null
    if (status === 'unavailable') {
      reason = '供应商连通测试未通过，该模型当前不可用于相关用途'
    } else if (status === 'available') {
      reason = '自检通过'
    } else if (status === 'failed') {
      reason = FAIL_REASONS[name] ?? '该项自检未通过'
    } else {
      reason = '尚未完成该项自检'
    }
    return { key: name, label: DIMENSION_LABELS[name], status, statusText: CAPABILITY_STATUS_TEXT[status], reason }
  })

  const core: CapabilityFlagName[] = kind === 'desktop'
    ? DESKTOP_CORE
    : hasDetailEvidence ? SERVER_CORE : ['tools', 'vision']
  const coreFlags = core.map((name) => flags.get(name) ?? null)
  const hasAnyRecord = top !== null || hasDetailEvidence || parsed.testedAt !== null

  let overall: CapabilityStatus
  let summary: string
  if (providerOK === false) {
    overall = 'unavailable'
    summary = '还不能用于：写作、智能体、看图（供应商测试未通过）'
  } else if (!hasAnyRecord) {
    overall = 'untested'
    summary = '还没有自检结果，先点「自检」确认能不能用'
  } else if (coreFlags.some((f) => f === null)) {
    overall = 'untested'
    const pending = core.filter((name) => flags.get(name) === null).map((n) => DIMENSION_LABELS[n])
    summary = `核心能力尚未全部自检（待检：${pending.join('、')}），完成自检后再用于对应角色`
  } else if (coreFlags.every((f) => f === true)) {
    overall = 'available'
    summary = kind === 'desktop'
      ? '本机核心能力可用：文本与 JSON 自检均通过'
      : '核心能力可用：对话、工具调用、看图均通过自检'
  } else {
    overall = 'failed'
    const reasons = core
      .filter((name) => flags.get(name) === false)
      .map((name) => FAIL_REASONS[name] ?? `${DIMENSION_LABELS[name]}自检未通过`)
    summary = reasons.join('；')
  }

  return {
    kind,
    overall,
    badges,
    summary,
    warn: overall !== 'available',
    canWrite: flags.get('tools') === true,
    canVision: flags.get('vision') === true,
  }
}

// ----------------------------------------------------------------------------
// 自检弹窗视图模型（新统一 detail / 旧 detail / 实时 results 三源归一）
// ----------------------------------------------------------------------------

export interface SelfTestViewModel {
  kind: CapabilityKind
  criteria: string | null
  criteriaText: string
  probes: CapabilityProbeView[]
  core: { key: string; label: string; ok: boolean | null }[]
  flags: Record<string, boolean | null>
  legacyStrings: ParsedCapabilityDetail['legacyStrings']
  legacyBools: Record<string, boolean>
  hasProbes: boolean
  legacyText: string | null
  summary: string
}

const CRITERIA_TEXT: Record<CapabilityKind, string> = {
  server: '核心判定口径：对话连通 + 工具调用 + 看图（服务器现状，Q4=A 保持不变；JSON、流式、出图、联网搜索仅作展示探针，不新增硬门）',
  desktop: '核心判定口径：文本 + JSON（本机现状；工具、看图、出图仅作能力徽标展示，不改变本机自检通过判定）',
  unknown: '逐项展示自检探针结果；是否通过以服务端核心判定为准。',
}

export function buildSelfTestViewModel(input: { result?: unknown; detail?: unknown } = {}): SelfTestViewModel {
  const { result, detail } = input
  const detailProvided = detail !== undefined
  const parsed = parseCapabilityDetail(detailProvided ? detail : null)
  const resultRecord = isRecord(result) ? result : null

  // 显式传入 detail 时以 detail 为唯一来源（旧 detail 无 probes 就走回退视图）；
  // 未传 detail（当前 AiAccessPage 实时自检响应）时才回退 result.results / *_ok。
  const liveProbes = !detailProvided && Array.isArray(resultRecord?.results)
    ? resultRecord.results
      .map((p, i) => normalizeProbe(p, 'unknown', i))
      .filter((p): p is CapabilityProbeView => p !== null)
    : []
  const probes = parsed.probes.length > 0 ? parsed.probes : liveProbes

  let kind = parsed.kind
  if (kind === 'unknown' && !detailProvided) kind = inferKindFromProbes(probes)
  if (kind === 'unknown' && !detailProvided && resultRecord) {
    if (asBool(resultRecord.text_ok) !== undefined || probes.some((p) => p.key === 'text')) kind = 'desktop'
    else if (asBool(resultRecord.chat_ok) !== undefined || probes.some((p) => p.key === 'chat')) kind = 'server'
  }
  // 当前自检弹窗主用服务器 /model-providers 自检响应；无法识别时按服务器口径展示。
  if (kind === 'unknown') kind = 'server'

  const flags: Record<string, boolean | null> = {}
  for (const name of ALL_FLAG_NAMES) {
    let value = capabilityFlag(parsed, name)
    if (value === null && !detailProvided && resultRecord) {
      const live = asBool(resultRecord[`${name}_ok`])
      if (live !== undefined) value = live
      else if (name === 'chat') value = asBool(resultRecord.chat_ok) ?? null
    }
    flags[name] = value
  }

  const criteria = parsed.criteria ?? (kind === 'desktop' ? DESKTOP_CRITERIA : SERVER_CRITERIA)
  const core = kind === 'desktop'
    ? [
      { key: 'text', label: '文本', ok: flags.text },
      { key: 'json', label: 'JSON', ok: flags.json },
    ]
    : [
      { key: 'chat', label: '对话', ok: flags.chat },
      { key: 'tools', label: '工具调用', ok: flags.tools },
      { key: 'vision', label: '看图', ok: flags.vision },
    ]

  const summary = (isRecord(result) ? asString(result.summary) : undefined)
    ?? (typeof result === 'string' ? result : '')
    ?? ''
  const legacyText = !probes.length && parsed.invalidJson && typeof detail === 'string' ? detail : null

  return {
    kind,
    criteria,
    criteriaText: CRITERIA_TEXT[kind],
    probes,
    core,
    flags,
    legacyStrings: parsed.legacyStrings,
    legacyBools: parsed.legacyBools,
    hasProbes: probes.length > 0,
    legacyText,
    summary,
  }
}

// ----------------------------------------------------------------------------
// 「用于角色」按钮闸门：只计算状态，点击后仅调用 onApplyRole 回调。
// ----------------------------------------------------------------------------

export interface RoleApplyState {
  enabled: boolean
  reason: string | null
}

export interface RoleApplyActions {
  hasCallback: boolean
  readOnly: boolean
  writing: RoleApplyState
  vision: RoleApplyState
}

export function resolveRoleApply(input: {
  flags?: Record<string, boolean | null>
  hasCallback?: boolean
  readOnly?: boolean
  canApplyRole?: boolean
  readOnlyHint?: string
  roleDeniedHint?: string
} = {}): RoleApplyActions {
  const hasCallback = input.hasCallback === true
  const readOnly = input.readOnly === true
  const roleDenied = input.canApplyRole === false
  const viewerHint = input.readOnlyHint ?? '你是观察者（viewer），只能查看自检结果，不能套用角色。'
  const deniedHint = input.roleDeniedHint ?? '当前角色不能套用路由，角色绑定由所有者或编辑者维护。'

  const gate = (name: 'tools' | 'vision', label: string): RoleApplyState => {
    if (!hasCallback) return { enabled: false, reason: null }
    if (readOnly) return { enabled: false, reason: viewerHint }
    if (roleDenied) return { enabled: false, reason: deniedHint }
    const value = input.flags?.[name] ?? null
    if (value === true) return { enabled: true, reason: null }
    if (value === false) return { enabled: false, reason: `${label}自检未通过，不能套用该角色` }
    return { enabled: false, reason: `尚未完成${label}自检，暂不能套用该角色` }
  }

  return {
    hasCallback,
    readOnly,
    writing: gate('tools', '工具调用'),
    vision: gate('vision', '看图'),
  }
}

// ST-04：把能力标签翻译成「这个模型能干什么」的结论行。
// 用户不必自己解读「工具调用·未测试」，直接看到智能体不可用的原因。
// AI-26：保持原行为与返回形状不变（AI-22/ProviderCard 仍在使用）。
export function usableSummary(cap: ModelCapability | undefined, providerOK: boolean | null) {
  if (!providerOK) return { text: '还不能用于：写作、智能体、看图（供应商测试未通过）', warn: true }
  if (!cap) return { text: '还没有自检结果，先点「自检」确认能不能用', warn: true }
  const writing = cap.tools_ok !== null || cap.vision_ok !== null
  const parts: string[] = []
  if (writing) parts.push('写作')
  if (cap.tools_ok === true) parts.push('智能体')
  if (cap.vision_ok === true) parts.push('看图')
  if (parts.length === 0) return { text: '还不能用：自检未通过任何一项', warn: true }
  const missing: string[] = []
  if (cap.tools_ok !== true) missing.push('智能体')
  if (cap.vision_ok === false) missing.push('看图')
  return {
    text: `可用于：${parts.join(' / ')}${missing.length ? `；不可用于：${missing.join(' / ')}` : ''}`,
    warn: cap.tools_ok !== true,
  }
}
