// AI-24（docs/53 §4.18；docs/52 §4.9、§4.3 流程 C、§5.2 B05a、§5.4；Q2=A / D-279）
// 高级折叠「按任务覆盖」表：
// - 任务清单唯一来源是 GET /ai/overview 的 tasks（后端 aiTaskRegistry 68 个真实路由键），
//   不在前端硬编码第二份任务清单；image_alt 别名与 hot_search 外部项不建路由行，仅作说明。
// - 按 Group 分组（中文标题）、按 label/task_type/分组名搜索、显示有效来源徽标与主/备模型。
// - 单行保存：PUT /model-routes 仅提交该行的单元素数组（后端逐行 upsert/delete，省略行不动），
//   草稿以 GET /model-routes 自有行（缺省回退 overview 有效解析值）初始化，保留该行 fallback 原值；
//   「改回继承」提交 provider_id:null、model:""（后端 DELETE 该任务行）。
// - 默认折叠，首次展开前不挂载表格、不请求 overview/routes/providers 重型数据；
//   defaultOpen / focusTask（兼容 initialTask）供 AI-27 深链装配。
// - 仅 owner 可写；editor/viewer 只读并展示 roleReadOnlyHint；服务端仍逐接口鉴权（本组件不做权限判断依据）。

import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { toast } from 'sonner'
import { Badge, Button, Card, CardHeader, Notice, Select, roleReadOnlyHint } from '@/components/ui'
import { errorMessage, get, put } from '@/lib/api'
import { getAiOverview } from '@/lib/ai-access'
import type { AiOverview, AiTaskDirectoryItem } from '@/lib/ai-access'
import { useInvalidate, useMe } from '@/lib/session'
import type { ModelRoute, Provider, WorkspaceRole } from '@/lib/types'

// ---------------------------------------------------------------------------
// 纯视图模型 / 载荷构造（单测直接运行，不依赖 React）
// ---------------------------------------------------------------------------

/** 注册表 group 键（ai_task_registry.go 注释：writing|planning|quality|cx|media|agent|voice|utility|ops）。 */
export const TASK_GROUP_ORDER = [
  'writing',
  'planning',
  'quality',
  'cx',
  'media',
  'agent',
  'voice',
  'utility',
  'ops',
] as const

export const TASK_GROUP_TITLES: Record<string, string> = {
  writing: '写作与改写',
  planning: '选题与策划',
  quality: '质量与复盘',
  cx: '内容诊断与运营',
  media: '漫画、配图与出图',
  agent: '智能体',
  voice: '语音',
  utility: '实用工具',
  ops: '默认、档位与系统',
}

export function taskGroupTitle(group: string): string {
  return TASK_GROUP_TITLES[group] ?? group
}

/** requires 标记（aiTaskRegistry.go aiRequires*）的中文说明。 */
export const TASK_REQUIRES_TEXT: Record<string, string> = {
  tools: '需支持工具调用',
  vision: '需支持视觉识图',
  image_gen: '需支持图片生成',
  audio: '需支持语音能力',
  embedding: '仅服务器向量检索',
}

export function taskRequiresText(requires: string): string {
  if (!requires) return ''
  return TASK_REQUIRES_TEXT[requires] ?? requires
}

export interface SourceBadgeView {
  label: string
  tone: 'ink' | 'gray' | 'gamboge' | 'green' | 'blue'
}

/** overview.tasks[].inferred_source → 中文来源徽标（custom | inherit_<hitKey> | unconfigured）。 */
export function taskSourceBadge(source: string | null | undefined, inheritKey?: string | null): SourceBadgeView {
  const src = source ?? ''
  if (src === 'custom') return { label: '自定义覆盖', tone: 'ink' }
  if (src === 'unconfigured') return { label: '未配置', tone: 'gamboge' }
  if (src.startsWith('inherit_')) {
    const hit = src.slice('inherit_'.length)
    const known: Record<string, string> = {
      default: '继承默认模型',
      tier_economy: '继承经济档',
      tier_quality: '继承质量档',
    }
    return { label: known[hit] ?? `继承自 ${hit}`, tone: 'gray' }
  }
  // 兜底：后端若新增来源值，不展示空白徽标。
  return { label: inheritKey ? `跟随 ${inheritKey}` : '继承', tone: 'gray' }
}

/** 搜索过滤：匹配中文 label、任务键、分组中文标题与继承键；不修改原数组。 */
export function filterTaskItems(tasks: readonly AiTaskDirectoryItem[], query: string): AiTaskDirectoryItem[] {
  const q = query.trim().toLowerCase()
  if (!q) return [...tasks]
  return tasks.filter((t) => {
    const haystack = [
      t.label,
      t.task_type,
      t.group,
      taskGroupTitle(t.group),
      t.inherit_key ?? '',
      t.requires ?? '',
    ].join(' ').toLowerCase()
    return haystack.includes(q)
  })
}

export interface TaskGroupView {
  group: string
  title: string
  items: AiTaskDirectoryItem[]
}

/** 按 TASK_GROUP_ORDER 分组（保持注册表顺序）；未知分组按首次出现顺序追加在末尾。 */
export function groupTaskItems(tasks: readonly AiTaskDirectoryItem[], query = ''): TaskGroupView[] {
  const filtered = filterTaskItems(tasks, query)
  const buckets = new Map<string, AiTaskDirectoryItem[]>()
  for (const task of filtered) {
    const list = buckets.get(task.group) ?? []
    list.push(task)
    buckets.set(task.group, list)
  }
  const orderedKeys = [
    ...TASK_GROUP_ORDER.filter((g) => buckets.has(g)),
    ...[...buckets.keys()].filter((g) => !(TASK_GROUP_ORDER as readonly string[]).includes(g)),
  ]
  return orderedKeys.map((group) => ({
    group,
    title: taskGroupTitle(group),
    items: buckets.get(group) ?? [],
  }))
}

export interface TaskRouteDraft {
  provider_id: string
  model: string
  fallback_provider_id: string
  fallback_model: string
}

export const EMPTY_TASK_DRAFT: TaskRouteDraft = {
  provider_id: '',
  model: '',
  fallback_provider_id: '',
  fallback_model: '',
}

/**
 * 行编辑草稿初始化：
 * 优先 GET /model-routes 的显式自有行（缺失行 provider_id 为 null）；
 * 没有自有行时回退 overview.tasks 的有效解析值（继承命中的主/备模型），
 * 让用户在继承基础上改一行即可生成覆盖，同时不丢失当前 fallback 展示。
 */
export function draftFromTask(task: AiTaskDirectoryItem, ownRoute?: ModelRoute | null): TaskRouteDraft {
  const own = ownRoute && ownRoute.provider_id ? ownRoute : null
  return {
    provider_id: own?.provider_id ?? task.provider_id ?? '',
    model: own?.model ?? task.model ?? '',
    fallback_provider_id: own?.fallback_provider_id ?? task.fallback_provider_id ?? '',
    fallback_model: own?.fallback_model ?? task.fallback_model ?? '',
  }
}

export interface RoutePayloadRow {
  task_type: string
  provider_id: string | null
  model: string
  fallback_provider_id: string | null
  fallback_model: string
}

/**
 * 构造单行 PUT /model-routes 载荷（数组仅 1 个元素；后端只处理提交行，其他任务行不动）。
 * - 主供应商/模型必须成对；两者皆空表示改回继承（后端 DELETE 该行，fallback 一并清空）。
 * - 备用供应商/模型必须成对；草稿缺省字段用 baseline（自有行或 overview 有效值）合并，
 *   保证只改主模型时 fallback 原值随单行保留，不会被后端当成清空。
 */
export function buildRowPayload(
  taskType: string,
  draft: Partial<TaskRouteDraft>,
  baseline?: Partial<RoutePayloadRow> | ModelRoute | null,
): RoutePayloadRow {
  const providerId = (draft.provider_id ?? baseline?.provider_id ?? '') as string | null | undefined
  const model = (draft.model ?? baseline?.model ?? '').trim()
  const fbProviderRaw = draft.fallback_provider_id !== undefined
    ? draft.fallback_provider_id
    : (baseline?.fallback_provider_id ?? '')
  const fbModelRaw = draft.fallback_model !== undefined
    ? draft.fallback_model
    : (baseline?.fallback_model ?? '')
  const fbProvider = (fbProviderRaw ?? '').trim()
  const fbModel = (fbModelRaw ?? '').trim()
  const primaryProvider = (providerId ?? '').trim()

  if (primaryProvider && !model) throw new Error('请选择主模型后再保存')
  if (!primaryProvider && model) throw new Error('请选择主供应商；如要恢复继承请清空主供应商')
  if (fbProvider && !fbModel) throw new Error('备用供应商与备用模型必须成对选择')
  if (!fbProvider && fbModel) throw new Error('备用模型必须与备用供应商成对选择')

  if (!primaryProvider) {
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
    provider_id: primaryProvider,
    model,
    fallback_provider_id: fbProvider || null,
    fallback_model: fbModel,
  }
}

/** 「改回继承」专用载荷：provider_id:null、model:""，并显式清空 fallback。 */
export function buildResetPayload(taskType: string): RoutePayloadRow[] {
  return [{
    task_type: taskType,
    provider_id: null,
    model: '',
    fallback_provider_id: null,
    fallback_model: '',
  }]
}

/** 单行保存：PUT /model-routes 只发送该行数组；返回后端最新全量路由列表。 */
export async function saveTaskRouteRow(deps: {
  put: <T>(url: string, body?: unknown) => Promise<T>
  taskType: string
  draft: TaskRouteDraft
  baseline?: ModelRoute | RoutePayloadRow | null
}): Promise<ModelRoute[]> {
  const row = buildRowPayload(deps.taskType, deps.draft, deps.baseline ?? null)
  return deps.put<ModelRoute[]>('/model-routes', [row])
}

export interface TaskRouteAccess {
  readOnly: boolean
  hint: string
  role: WorkspaceRole | null
}

/**
 * 权限矩阵（与 AiAccessPage 既有 Notice / roleReadOnlyHint 口径一致）：
 * owner 可写；editor/viewer 只读；role 未加载时按只读处理（安全默认）。
 * 显式 readOnly/roleReadOnlyHint 仅供测试与父容器覆盖，不替代服务端鉴权。
 */
export function resolveTaskRouteAccess(
  role: WorkspaceRole | null | undefined,
  explicitReadOnly?: boolean,
  hintOverride?: string,
): TaskRouteAccess {
  const resolvedRole = role ?? null
  const readOnly = explicitReadOnly ?? resolvedRole !== 'owner'
  const hint = hintOverride
    ?? (resolvedRole === 'viewer'
      ? '你是观察者，只能查看任务路由；仅工作区所有者可以修改。'
      : resolvedRole === 'editor'
        ? '你是编辑者，可查看任务路由，但不能修改模型路由；仅工作区所有者可以修改。'
        : roleReadOnlyHint.owner)
  return { readOnly, hint, role: resolvedRole }
}

// ---------------------------------------------------------------------------
// 组件
// ---------------------------------------------------------------------------

export interface AdvancedTaskRoutesProps {
  /** 已加载的供应商列表；不传时组件在首次展开后自行请求 GET /model-providers。 */
  providers?: Provider[]
  /** 默认折叠（AI-27 装配时传 false）；默认 false。 */
  defaultOpen?: boolean
  /** 深链定位任务键：自动展开、填入搜索并高亮滚动（AI-27 从 ?focus=task 传入）。 */
  focusTask?: string | null
  /** focusTask 的兼容别名（可选）。 */
  initialTask?: string | null
  /** 显式角色；不传时取 useMe()。 */
  role?: WorkspaceRole | null
  /** 显式只读覆盖（测试/父容器）；不传按 role 推导。 */
  readOnly?: boolean
  /** 自定义只读原因（测试/父容器）。 */
  roleReadOnlyHint?: string
  /** 注入 overview（测试或父容器已取数时）；不传自行请求 GET /ai/overview。 */
  overviewData?: AiOverview | null
  /** 注入 GET /model-routes 结果（测试用）。 */
  routesData?: ModelRoute[] | null
  /** 注入供应商（测试用）。 */
  providersData?: Provider[] | null
  /** 保存成功回调（父容器可刷新其他查询）。 */
  onSaved?: (routes: ModelRoute[]) => void
  className?: string
}

export function AdvancedTaskRoutes(props: AdvancedTaskRoutesProps) {
  const {
    providers,
    defaultOpen = false,
    focusTask,
    initialTask,
    role,
    readOnly: readOnlyProp,
    roleReadOnlyHint: hintProp,
    overviewData,
    routesData,
    providersData,
    onSaved,
    className,
  } = props

  const deepTask = focusTask ?? initialTask ?? null
  const [open, setOpen] = useState<boolean>(defaultOpen === true || !!deepTask)
  // 首次展开前不挂载重型表格、不发请求；展开后保持挂载以保留搜索/草稿状态。
  const [mounted, setMounted] = useState<boolean>(defaultOpen === true || !!deepTask)
  const [query, setQuery] = useState<string>(deepTask ?? '')
  const [drafts, setDrafts] = useState<Record<string, TaskRouteDraft>>({})
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({})
  const [savingKey, setSavingKey] = useState<string | null>(null)
  const rowAnchorRef = useRef<HTMLDivElement | null>(null)

  const { data: me } = useMe()
  const access = resolveTaskRouteAccess(role ?? me?.role ?? null, readOnlyProp, hintProp)
  const inv = useInvalidate()

  const overviewQuery = useQuery({
    queryKey: ['ai-overview', 'task-routes'],
    queryFn: () => getAiOverview(),
    enabled: mounted && overviewData === undefined,
    staleTime: 30_000,
  })
  const routesQuery = useQuery({
    queryKey: ['routes'],
    queryFn: () => get<ModelRoute[]>('/model-routes'),
    enabled: mounted && routesData === undefined,
  })
  const providersQuery = useQuery({
    queryKey: ['providers'],
    queryFn: () => get<Provider[]>('/model-providers'),
    enabled: mounted && providersData === undefined && providers === undefined,
  })

  const overview = overviewData ?? overviewQuery.data ?? null
  const routes = routesData ?? routesQuery.data ?? []
  const providerList = providersData ?? providers ?? providersQuery.data ?? []
  const tasks = overview?.tasks ?? []

  const ownRouteMap = useMemo(() => {
    const map = new Map<string, ModelRoute>()
    for (const route of routes) {
      if (route.provider_id) map.set(route.task_type, route)
    }
    return map
  }, [routes])

  // 任务/路由到达后为每行初始化草稿（已存在的草稿不覆盖，避免打断编辑）。
  useEffect(() => {
    if (!mounted) return
    setDrafts((prev) => {
      let changed = false
      const next: Record<string, TaskRouteDraft> = { ...prev }
      for (const task of tasks) {
        if (!next[task.task_type]) {
          next[task.task_type] = draftFromTask(task, ownRouteMap.get(task.task_type) ?? null)
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [mounted, tasks, ownRouteMap])

  // 深链：展开后把焦点行滚动到可视区（SSR/无 DOM 环境安全跳过）。
  useEffect(() => {
    if (!deepTask || !mounted || typeof document === 'undefined') return
    const timer = window.setTimeout(() => {
      document.getElementById(`ai-access-task-row-${deepTask}`)?.scrollIntoView({ block: 'center' })
    }, 0)
    return () => window.clearTimeout(timer)
  }, [deepTask, mounted, tasks.length])

  const groups = useMemo(() => groupTaskItems(tasks, query), [tasks, query])
  const filteredCount = groups.reduce((sum, group) => sum + group.items.length, 0)
  const customCount = useMemo(() => tasks.filter((t) => t.inferred_source === 'custom').length, [tasks])

  const toggleOpen = () => {
    setOpen((prev) => {
      const next = !prev
      if (next) setMounted(true)
      return next
    })
  }

  const updateDraft = (taskType: string, patch: Partial<TaskRouteDraft>) => {
    setDrafts((prev) => ({
      ...prev,
      [taskType]: { ...(prev[taskType] ?? EMPTY_TASK_DRAFT), ...patch },
    }))
  }

  const providerOptionsFor = (draft: TaskRouteDraft): Provider[] => {
    const selected = new Set([draft.provider_id, draft.fallback_provider_id].filter(Boolean))
    return providerList.filter((p) => p.status === 'active' || selected.has(p.id))
  }

  const handleSave = async (task: AiTaskDirectoryItem) => {
    if (access.readOnly || savingKey) return
    const baseline = ownRouteMap.get(task.task_type) ?? null
    const draft = drafts[task.task_type] ?? draftFromTask(task, baseline)
    setSavingKey(task.task_type)
    setRowErrors((prev) => ({ ...prev, [task.task_type]: '' }))
    try {
      const saved = await saveTaskRouteRow({ put, taskType: task.task_type, draft, baseline })
      setDrafts((prev) => ({
        ...prev,
        [task.task_type]: {
          provider_id: saved.find((r) => r.task_type === task.task_type)?.provider_id ?? draft.provider_id,
          model: saved.find((r) => r.task_type === task.task_type)?.model ?? draft.model,
          fallback_provider_id: saved.find((r) => r.task_type === task.task_type)?.fallback_provider_id ?? draft.fallback_provider_id,
          fallback_model: saved.find((r) => r.task_type === task.task_type)?.fallback_model ?? draft.fallback_model,
        },
      }))
      toast.success(`「${task.label}」路由已保存，仅更新该任务`)
      await Promise.all([routesQuery.refetch?.(), overviewQuery.refetch?.()])
      inv(['routes'], ['ai-overview'])
      onSaved?.(saved)
    } catch (e) {
      const message = errorMessage(e)
      setRowErrors((prev) => ({ ...prev, [task.task_type]: message }))
      toast.error(message)
    } finally {
      setSavingKey(null)
    }
  }

  const handleReset = async (task: AiTaskDirectoryItem) => {
    if (access.readOnly || savingKey) return
    setSavingKey(task.task_type)
    setRowErrors((prev) => ({ ...prev, [task.task_type]: '' }))
    try {
      const saved = await put<ModelRoute[]>('/model-routes', buildResetPayload(task.task_type))
      setDrafts((prev) => ({ ...prev, [task.task_type]: { ...EMPTY_TASK_DRAFT } }))
      toast.success(`「${task.label}」已改回继承，该任务独立路由行已删除`)
      await Promise.all([routesQuery.refetch?.(), overviewQuery.refetch?.()])
      inv(['routes'], ['ai-overview'])
      onSaved?.(saved)
    } catch (e) {
      const message = errorMessage(e)
      setRowErrors((prev) => ({ ...prev, [task.task_type]: message }))
      toast.error(message)
    } finally {
      setSavingKey(null)
    }
  }

  const renderProviderSelect = (
    task: AiTaskDirectoryItem,
    draft: TaskRouteDraft,
    kind: 'primary' | 'fallback',
  ) => {
    const value = kind === 'primary' ? draft.provider_id : draft.fallback_provider_id
    const label = kind === 'primary' ? `${task.label} 主供应商` : `${task.label} 备用供应商`
    const onChange = (next: string) => {
      const provider = providerList.find((p) => p.id === next)
      if (kind === 'primary') {
        updateDraft(task.task_type, {
          provider_id: next,
          model: next ? (provider?.models[0] ?? '') : '',
        })
      } else {
        updateDraft(task.task_type, {
          fallback_provider_id: next,
          fallback_model: next ? (provider?.models[0] ?? '') : '',
        })
      }
    }
    return (
      <Select
        aria-label={label}
        data-testid={`ai-access-task-${kind === 'primary' ? 'primary' : 'fallback'}-provider-${task.task_type}`}
        value={value}
        disabled={access.readOnly}
        disabledHint={access.hint}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">{kind === 'primary' ? '跟随继承（不单独覆盖）' : '不设备用'}</option>
        {providerOptionsFor(draft).map((p) => (
          <option key={p.id} value={p.id}>{p.name}</option>
        ))}
      </Select>
    )
  }

  const renderModelSelect = (
    task: AiTaskDirectoryItem,
    draft: TaskRouteDraft,
    kind: 'primary' | 'fallback',
  ) => {
    const providerId = kind === 'primary' ? draft.provider_id : draft.fallback_provider_id
    const value = kind === 'primary' ? draft.model : draft.fallback_model
    const label = kind === 'primary' ? `${task.label} 主模型` : `${task.label} 备用模型`
    const provider = providerList.find((p) => p.id === providerId)
    return (
      <Select
        aria-label={label}
        data-testid={`ai-access-task-${kind === 'primary' ? 'primary' : 'fallback'}-model-${task.task_type}`}
        value={value}
        disabled={access.readOnly || !providerId}
        disabledHint={access.readOnly ? access.hint : '请先选择供应商'}
        onChange={(e) => updateDraft(task.task_type, kind === 'primary' ? { model: e.target.value } : { fallback_model: e.target.value })}
      >
        {!provider && <option value="">—</option>}
        {provider?.models.map((m) => <option key={m} value={m}>{m}</option>)}
      </Select>
    )
  }

  return (
    <Card data-testid="ai-access-task-routes" className={className}>
      <CardHeader
        title="按任务覆盖（高级）"
        desc="68 个任务可分别指定主模型与备用模型；未单独覆盖的任务按注册表继承默认 / 档位 / 上级路由。默认折叠，日常使用角色卡即可。"
        action={(
          <Button
            size="sm"
            variant="ghost"
            type="button"
            aria-expanded={open}
            aria-controls="ai-access-task-routes-panel"
            data-testid="ai-access-task-routes-toggle"
            onClick={toggleOpen}
          >
            {open ? '收起任务表' : '展开任务覆盖表'}
          </Button>
        )}
      />

      {!open && (
        <p className="px-5 pb-4 text-xs text-mist-500" data-testid="ai-access-task-routes-collapsed-hint">
          高级折叠：按分组 / 搜索调整单个任务的主备模型与继承来源；首次展开后才加载完整任务表。
          {customCount > 0 ? ` 当前已有 ${customCount} 个任务自定义覆盖。` : ''}
        </p>
      )}

      {open && mounted && (
        <div id="ai-access-task-routes-panel" ref={rowAnchorRef}>
          {access.readOnly && (
            <div className="px-5 pb-3" data-testid="ai-access-task-routes-readonly-hint">
              <Notice tone="ink">{access.hint}</Notice>
            </div>
          )}

          <div className="flex flex-col gap-2 px-5 pb-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex items-center gap-2">
              <label htmlFor="ai-access-task-routes-search" className="text-xs font-medium text-mist-600">
                搜索任务
              </label>
              <input
                id="ai-access-task-routes-search"
                data-testid="ai-access-task-routes-search"
                type="search"
                className="h-8 w-64 rounded-lg border border-mist-200 bg-white px-3 text-sm text-mist-800 placeholder:text-mist-400 focus:border-ink-500 focus:outline-none focus:ring-2 focus:ring-ink-100"
                placeholder="输入任务名称或任务键，如 标题 / agent_chat"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="搜索任务（名称或任务键）"
              />
            </div>
            <span className="text-xs text-mist-500" data-testid="ai-access-task-routes-count">
              共 {tasks.length} 个可配置任务{query.trim() ? `，匹配 ${filteredCount} 个` : ''}；{customCount} 个自定义覆盖
            </span>
          </div>

          {overview?.task_aliases?.length ? (
            <div className="space-y-1 px-5 pb-3 text-xs text-mist-500" data-testid="ai-access-task-aliases">
              {overview.task_aliases.map((alias) => (
                <p key={alias.task_type} data-testid={`ai-access-task-alias-${alias.task_type}`}>
                  别名「{alias.label}」（{alias.task_type}）跟随「{alias.alias_of}」的视觉识图路由，不单独建立任务路由行。
                </p>
              ))}
            </div>
          ) : null}
          {overview?.external_tasks?.length ? (
            <div className="space-y-1 px-5 pb-3 text-xs text-mist-500" data-testid="ai-access-task-external">
              {overview.external_tasks.map((external) => (
                <p key={external.task_type} data-testid={`ai-access-task-external-${external.task_type}`}>
                  「{external.label}」（{external.task_type}）属于外部配置（{external.external_config}），在联网搜索来源中配置，不进入模型任务路由表。
                </p>
              ))}
            </div>
          ) : null}

          <div className="overflow-x-auto">
            <table data-testid="ai-access-task-routes-table" className="w-full min-w-[1080px] border-collapse text-sm">
              <thead>
                <tr className="border-y border-mist-100 bg-mist-50/70 text-left text-xs text-mist-500">
                  <th scope="col" className="px-5 py-2 font-medium">任务</th>
                  <th scope="col" className="px-3 py-2 font-medium">有效来源</th>
                  <th scope="col" className="px-3 py-2 font-medium">主供应商</th>
                  <th scope="col" className="px-3 py-2 font-medium">主模型</th>
                  <th scope="col" className="px-3 py-2 font-medium">备用供应商</th>
                  <th scope="col" className="px-3 py-2 font-medium">备用模型</th>
                  <th scope="col" className="px-5 py-2 font-medium">单行操作</th>
                </tr>
              </thead>
              <tbody>
                {groups.map((group) => (
                  <GroupRows
                    key={group.group}
                    group={group}
                    drafts={drafts}
                    ownRouteMap={ownRouteMap}
                    access={access}
                    savingKey={savingKey}
                    rowErrors={rowErrors}
                    deepTask={deepTask}
                    onPrimaryProvider={renderProviderSelect}
                    onPrimaryModel={renderModelSelect}
                    onSave={handleSave}
                    onReset={handleReset}
                  />
                ))}
                {groups.length === 0 && (
                  <tr>
                    <td colSpan={7} className="px-5 py-8 text-center text-sm text-mist-500">
                      没有匹配「{query}」的任务，请更换关键词。
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </Card>
  )
}

// ---------------------------------------------------------------------------
// 分组行（保持文件内聚；props 显式传递，不使用额外 hook）
// ---------------------------------------------------------------------------

interface GroupRowsProps {
  group: TaskGroupView
  drafts: Record<string, TaskRouteDraft>
  ownRouteMap: Map<string, ModelRoute>
  access: TaskRouteAccess
  savingKey: string | null
  rowErrors: Record<string, string>
  deepTask: string | null
  onPrimaryProvider: (task: AiTaskDirectoryItem, draft: TaskRouteDraft, kind: 'primary' | 'fallback') => ReactNode
  onPrimaryModel: (task: AiTaskDirectoryItem, draft: TaskRouteDraft, kind: 'primary' | 'fallback') => ReactNode
  onSave: (task: AiTaskDirectoryItem) => void
  onReset: (task: AiTaskDirectoryItem) => void
}

function GroupRows(props: GroupRowsProps) {
  const { group, drafts, ownRouteMap, access, savingKey, rowErrors, deepTask } = props
  return (
    <>
      <tr data-testid={`ai-access-task-group-${group.group}`} className="border-t border-mist-100 bg-mist-50/40">
        <td colSpan={7} className="px-5 py-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-mist-600">
            {group.title}
            <span className="ml-2 font-normal text-mist-400">{group.items.length} 项</span>
          </h3>
        </td>
      </tr>
      {group.items.map((task) => {
        const draft = drafts[task.task_type] ?? draftFromTask(task, ownRouteMap.get(task.task_type) ?? null)
        const own = ownRouteMap.get(task.task_type) ?? null
        const baseline = draftFromTask(task, own)
        const dirty = JSON.stringify(draft) !== JSON.stringify(baseline)
        const source = taskSourceBadge(task.inferred_source, task.inherit_key)
        const isCustom = task.inferred_source === 'custom' || !!own
        const highlighted = deepTask === task.task_type
        const saving = savingKey === task.task_type
        const error = rowErrors[task.task_type]
        return (
          <tr
            key={task.task_type}
            data-testid={`ai-access-task-row-${task.task_type}`}
            data-task-type={task.task_type}
            className={`border-t border-mist-100 align-top ${highlighted ? 'bg-ink-50/60' : ''}`}
          >
            <th scope="row" className="px-5 py-2.5 text-left font-normal">
              <div className="text-sm font-medium text-mist-800">{task.label}</div>
              <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-mist-400">
                <code className="rounded bg-mist-50 px-1 py-0.5 font-mono text-xs">{task.task_type}</code>
                {task.desktop_supported === false && <Badge tone="gray">仅服务器</Badge>}
                {task.requires ? <span>{taskRequiresText(task.requires)}</span> : null}
              </div>
            </th>
            <td className="px-3 py-2.5">
              <Badge tone={source.tone}>
                <span data-testid={`ai-access-task-source-${task.task_type}`}>{source.label}</span>
              </Badge>
            </td>
            <td className="px-3 py-2.5">{props.onPrimaryProvider(task, draft, 'primary')}</td>
            <td className="px-3 py-2.5">{props.onPrimaryModel(task, draft, 'primary')}</td>
            <td className="px-3 py-2.5">{props.onPrimaryProvider(task, draft, 'fallback')}</td>
            <td className="px-3 py-2.5">{props.onPrimaryModel(task, draft, 'fallback')}</td>
            <td className="px-5 py-2.5">
              <div className="flex flex-col gap-1.5">
                <Button
                  size="sm"
                  variant="primary"
                  type="button"
                  loading={saving}
                  disabled={access.readOnly || !dirty || saving}
                  disabledHint={access.readOnly ? access.hint : undefined}
                  data-testid={`ai-access-task-row-save-${task.task_type}`}
                  onClick={() => props.onSave(task)}
                >
                  保存该行
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  type="button"
                  disabled={access.readOnly || !isCustom || saving}
                  disabledHint={access.readOnly ? access.hint : isCustom ? undefined : '该任务当前继承上级路由，没有独立覆盖行'}
                  data-testid={`ai-access-task-row-reset-${task.task_type}`}
                  onClick={() => props.onReset(task)}
                >
                  改回继承
                </Button>
                {error ? (
                  <p role="alert" data-testid={`ai-access-task-row-error-${task.task_type}`} className="max-w-[220px] text-xs text-danger">
                    {error}
                  </p>
                ) : null}
              </div>
            </td>
          </tr>
        )
      })}
    </>
  )
}

export default AdvancedTaskRoutes
