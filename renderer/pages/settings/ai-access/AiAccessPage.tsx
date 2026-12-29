// AI-27（docs/53 §4.21 / §2.4 冻结契约；docs/52 §4.1/§4.3/§4.8/§4.9/§5.2 B07）：
// AI 接入（模型配置）页面装配层。
//
// 装配顺序（§4.21 步骤 2）：
// PageHeader（Q1=A 标题「AI 接入（模型配置）」）+ 只读 Notice
// → StatusPanel（AI-21，受控 overview，不重复发请求）
// → RoleCards（AI-22，默认展开的角色槽位容器 ai-access-role-cards）
// → ProviderList 供应商区块（容器 ai-access-providers，保留全部原卡片操作）
// → AdvancedSettings + AdvancedTaskRoutes（AI-24/25，默认折叠，深链展开）
// → ExecutionLocationBar（保留 model-execution-location-bar）
// → ProviderDialog / QuickSetupDialog（统一向导兼容包装）/ SelfTestDialog。
//
// 边界：本文件只做装配、查询去重、深链与显式确认编排；不修改 AI-21～26 组件内部。
// 自检弹窗 onApplyRole 只触发本页显式保存编排：先 plan，空槽位直接保存，已有占用必须二次确认，
// 绝不自动保存、绝不覆盖已有自定义路由（AI-22 契约）。
import { useQuery } from '@tanstack/react-query'
import { Plus, Zap } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { confirm } from '@/components/dialog'
import { isElectronDesktop, type DesktopClientDiagnostics } from '@/lib/desktop-presentation.js'
import { Button, Notice, PageHeader, PageLoading, roleReadOnlyHint } from '@/components/ui'
import { ApiError, del, errorMessage, get, patch, post } from '@/lib/api'
import { getDesktopClientDiagnostics, hasDesktopBridgeMethod } from '@/lib/platform-bridge'
import { useInvalidate, useMe } from '@/lib/session'
import type { ModelRoute, Provider } from '@/lib/types'
import { useEmbeddedSettings, useSettingsDraft } from '@/lib/desktop-settings'
import { pagePollIntervalMs } from '@/lib/page-poll'
import { usePageVisible } from '@/lib/visibility'
import { getAiOverview } from '@/lib/ai-access'
import { ExecutionLocationBar } from './ExecutionLocationBar'
import { ProviderDialog } from './ProviderDialog'
import { ProviderList } from './ProviderList'
import { QuickSetupDialog } from './QuickSetupDialog'
import { SelfTestDialog } from './SelfTestDialog'
import { StatusPanel, type StatusData } from './StatusPanel'
import { AdvancedSettings } from './AdvancedSettings'
import { AdvancedTaskRoutes } from './AdvancedTaskRoutes'
import { RoleCards, applyRoleFromSelfTest, planRoleApply } from './RoleCards'
import { AI_ACCESS_NAV_PATHS, type AiAccessNavKey } from './RepairIssues'
import type { DesktopPolicyState, SelfTestResult } from './types'
import '@/styles/ai-access.css'

/** §4.21 深链 focus 白名单；未知值一律忽略（不报错、不滚动）。 */
export const AI_ACCESS_FOCUS_KEYS = ['overview', 'roles', 'providers', 'advanced'] as const
export type AiAccessFocusKey = (typeof AI_ACCESS_FOCUS_KEYS)[number]

const FOCUS_SCROLL_TARGET: Record<AiAccessFocusKey, string> = {
  overview: 'ai-access-status-panel',
  roles: 'ai-access-role-cards',
  providers: 'ai-access-providers',
  advanced: 'ai-access-task-routes',
}

/** 旧 /settings/models#<anchor> 锚点尽力兼容映射（新深链为 ?focus=）。 */
const LEGACY_HASH_TARGETS: Record<string, string> = {
  'ai-access-status-panel': 'ai-access-status-panel',
  'ai-access-role-cards': 'ai-access-role-cards',
  'ai-access-providers': 'ai-access-providers',
  'ai-access-advanced': 'ai-access-task-routes',
  overview: 'ai-access-status-panel',
  roles: 'ai-access-role-cards',
  providers: 'ai-access-providers',
  advanced: 'ai-access-task-routes',
}

/**
 * 解析查询参数深链（纯函数，便于 node 单测）：
 * - focus 仅接受 §4.21 白名单，未知值归为 null；
 * - task 为可选任务类型标识，去除空白并截断，原样交给 AdvancedTaskRoutes 过滤/定位。
 */
export function parseAiAccessDeepLink(search: string): { focus: AiAccessFocusKey | null; task: string | null } {
  const params = new URLSearchParams(search)
  const rawFocus = params.get('focus')
  const focus =
    rawFocus && (AI_ACCESS_FOCUS_KEYS as readonly string[]).includes(rawFocus)
      ? (rawFocus as AiAccessFocusKey)
      : null
  const rawTask = params.get('task')
  const task = rawTask && rawTask.trim() ? rawTask.trim().slice(0, 128) : null
  return { focus, task }
}

// AI-27：页面装配层。AI-20 旧请求/确认/轮询/清草稿守卫全部保留，仅把区块替换为 AI-21～26 新组件。
export default function AiAccessPage() {
  const { data: me } = useMe()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const isOwner = me?.role === 'owner'
  // 权限矩阵：owner 可写全部；editor 可看/连通测试/自检但不可写供应商与路由；viewer 只读；
  // admin_override 代访按只读处理（后端仍独立鉴权，前端不暴露写入口）。
  const canWrite = isOwner && !me?.admin_override
  const desktop = isElectronDesktop(navigator.userAgent)
  const embedded = useEmbeddedSettings()
  const pageVisible = usePageVisible()
  const inv = useInvalidate()

  const deepLink = useMemo(() => parseAiAccessDeepLink(searchParams.toString()), [searchParams])
  const focus = deepLink.focus
  const task = deepLink.task
  // 仅带 task（无合法 focus）时也展开高级任务表；focus=advanced 同样展开。
  const advancedDeep = focus === 'advanced' || !!task

  // DEV-P08：隐藏页无请求；可见时按失败次数指数退避（AI-20 原逻辑保留）。
  const providersQuery = useQuery({
    queryKey: ['providers'],
    queryFn: () => get<Provider[]>('/model-providers'),
    refetchInterval: (q) => pagePollIntervalMs(pageVisible, 5000, q.state.fetchFailureCount),
    refetchIntervalInBackground: false,
  })
  const desktopPolicyQuery = useQuery({
    queryKey: ['desktop-policy', me?.workspace.id ?? ''],
    queryFn: () => get<DesktopPolicyState>('/desktop/policy'),
    enabled: desktop && !!me?.workspace.id && !me.admin_override,
    retry: false,
  })
  // AI-27：页面统一持有 overview/routes 查询并向下注入，避免 StatusPanel/RoleCards/TaskRoutes 重复发冲突请求。
  const overviewQuery = useQuery({
    queryKey: ['ai-overview'],
    queryFn: () => getAiOverview(),
    staleTime: 30_000,
  })
  const routesQuery = useQuery({
    queryKey: ['routes'],
    queryFn: () => get<ModelRoute[]>('/model-routes'),
  })

  const [clientDiagnostics, setClientDiagnostics] = useState<DesktopClientDiagnostics | null>(null)
  const [dialog, setDialog] = useState<{ editing: Provider | null } | null>(null)
  const [quick, setQuick] = useState(false)
  const [testing, setTesting] = useState<string | null>(null)
  const [selfTesting, setSelfTesting] = useState<string | null>(null)
  const [selfTest, setSelfTest] = useState<{
    providerName: string
    providerId: string
    result: SelfTestResult
  } | null>(null)
  useSettingsDraft(false, testing !== null || selfTesting !== null)

  useEffect(() => {
    if (!desktop || !hasDesktopBridgeMethod('getClientDiagnostics')) return
    let cancelled = false
    void getDesktopClientDiagnostics().then((res) => {
      if (!cancelled && res.ok) setClientDiagnostics(res.diagnostics)
    }).catch(() => {})
    return () => { cancelled = true }
  }, [desktop])

  // 深链滚动：等待高级区懒挂载与首屏供应商加载完成；未知 focus 在解析层已忽略。
  useEffect(() => {
    if (!focus && !task) return
    const targetId = focus
      ? FOCUS_SCROLL_TARGET[focus]
      : advancedDeep
        ? FOCUS_SCROLL_TARGET.advanced
        : null
    if (!targetId) return
    const timer = window.setTimeout(() => {
      document.querySelector(`[data-testid="${targetId}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, advancedDeep ? 220 : 80)
    return () => window.clearTimeout(timer)
  }, [focus, task, advancedDeep, providersQuery.isLoading, overviewQuery.data])

  // 旧 hash 锚点兼容（尽力而为；新链接使用 ?focus=）。
  useEffect(() => {
    if (focus || task || typeof window === 'undefined') return
    const hash = window.location.hash.replace(/^#/, '')
    const targetId = hash ? LEGACY_HASH_TARGETS[hash] : null
    if (!targetId) return
    const timer = window.setTimeout(() => {
      document.querySelector(`[data-testid="${targetId}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    }, 120)
    return () => window.clearTimeout(timer)
  }, [focus, task])

  const list = providersQuery.data ?? []
  const routes = routesQuery.data ?? []
  const overview = overviewQuery.data ?? null

  // 受控注入 StatusPanel：加载中传 null（面板显示加载态且不自取）；
  // overview 成功传 overview；overview 失败且无缓存时传 undefined，交面板走 /ai/status 降级自取。
  const statusData: StatusData | null | undefined = overviewQuery.isLoading
    ? null
    : overviewQuery.data
      ? { kind: 'overview', overview: overviewQuery.data }
      : undefined

  const goLocalAI = () => navigate('/settings/local/ai')
  const goDesktopPolicy = () => navigate('/settings/desktop-ai')
  const goAdmin = () => navigate('/settings/admin')
  const desktopPolicy = desktopPolicyQuery.data
  const desktopReady = !!desktopPolicy?.global_enabled && !!desktopPolicy.policy.enabled

  const refreshAiAccessQueries = async () => {
    await inv(['providers'], ['routes'], ['ai-overview'], ['agent-bootstrap'])
  }

  const test = async (p: Provider) => {
    setTesting(p.id)
    try {
      const r = await post<{ ok: boolean; result: string }>(`/model-providers/${p.id}/test`)
      r.ok ? toast.success(r.result) : toast.error(r.result)
      void providersQuery.refetch()
      void inv(['ai-overview'])
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setTesting(null)
    }
  }

  const runSelfTest = async (p: Provider) => {
    setSelfTesting(p.id)
    try {
      const r = await post<SelfTestResult>(`/model-providers/${p.id}/selftest`, {})
      setSelfTest({ providerName: p.name, providerId: p.id, result: r })
      await inv(['providers'], ['agent-bootstrap'], ['ai-overview'])
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setSelfTesting(null)
    }
  }

  // F-01/F-03：删除被引用时后端返回 confirm_required，必须二次确认并以 confirm=true 重试。
  const remove = async (p: Provider, confirmed = false): Promise<void> => {
    if (!confirmed && !(await confirm({ title: `删除「${p.name}」？`, desc: '密钥会一并删除。', confirmText: '删除', danger: true }))) return
    try {
      await del(`/model-providers/${p.id}`, { confirm: confirmed })
      await inv(['providers'], ['routes'], ['ai-overview'], ['agent-bootstrap'])
    } catch (e) {
      if (e instanceof ApiError && e.code === 'confirm_required') {
        if (await confirm({ title: '仍要删除？', desc: e.message, confirmText: '删除', danger: true })) return remove(p, true)
      } else toast.error(errorMessage(e))
    }
  }

  const toggle = async (p: Provider) => {
    await patch(`/model-providers/${p.id}`, { status: p.status === 'active' ? 'disabled' : 'active' }).catch((e) => toast.error(errorMessage(e)))
    void providersQuery.refetch()
    void inv(['ai-overview'])
  }

  const applyFocusParam = (next: AiAccessFocusKey, taskValue?: string | null) => {
    const params: Record<string, string> = { focus: next }
    if (taskValue) params.task = taskValue
    setSearchParams(params, { replace: false })
  }

  // StatusPanel 问题动作 / RoleCards 内部导航统一分发：内部 key 走深链，外部 key 走既有路由。
  const handleNavigate = (key: AiAccessNavKey) => {
    if (key === 'overview' || key === 'roles' || key === 'providers' || key === 'advanced') {
      applyFocusParam(key)
      return
    }
    navigate(AI_ACCESS_NAV_PATHS[key])
  }

  // RoleCards「查看覆盖任务」：展开高级任务表并过滤到首个绑定任务键。
  const handleViewOverrides = (_roleKey: string, bindingKeys: string[]) => {
    applyFocusParam('advanced', bindingKeys[0] ?? null)
  }

  // AI-26 自检弹窗「用于角色」显式保存编排（AI-22 契约）：
  // 1) plan 判定空槽位 / 已有占用；2) 占用必须弹确认说明将写哪些 key、是否覆盖；
  // 3) 仅空槽位或用户明确确认后才调用 applyRoleFromSelfTest 保存；弹窗自身绝不写路由。
  const handleApplyRole = async (roleKey: string, providerId: string, model: string) => {
    if (!canWrite) {
      toast.error(me?.role === 'viewer' ? roleReadOnlyHint.writer : roleReadOnlyHint.owner)
      return
    }
    if (routesQuery.isLoading) {
      toast.error('路由配置尚未加载完成，请稍后再试')
      return
    }
    const plan = planRoleApply({ roleKey, provider_id: providerId, model, routes })
    if (plan.action === 'skip') {
      toast.error(plan.reason)
      return
    }
    if (plan.action === 'confirm') {
      const approved = await confirm({
        title: '确认套用并覆盖已有角色路由？',
        desc: `本次将写入角色槽位：${plan.keys.join('、')}。其中已有自定义路由、会被覆盖的槽位：${plan.occupiedKeys.join('、')}。确认后仅覆盖上述已有路由，其余空槽位按当前模型写入；取消则不做任何修改。`,
        confirmText: '确认覆盖并保存',
        danger: true,
      })
      if (!approved) return
    }
    const capability =
      list.find((p) => p.id === providerId)?.capabilities?.find((c) => c.model === model) ?? null
    const overviewRole = overview?.roles.find((r) => r.key === roleKey) ?? null
    const result = await applyRoleFromSelfTest(
      {
        roleKey,
        provider_id: providerId,
        model,
        confirmed: plan.action === 'confirm',
      },
      {
        routes,
        cap: capability,
        affectedCount: overviewRole?.affected_count ?? null,
        overrideCount: overviewRole?.override_count ?? null,
        invalidate: async () => {
          await inv(['routes'], ['ai-overview'], ['providers'], ['agent-bootstrap'])
        },
      },
    )
    if (result.status === 'saved') {
      setSelfTest(null)
      await refreshAiAccessQueries()
    } else if (result.status === 'skipped') {
      toast.error(result.error ?? result.plan.reason)
    }
  }

  const selfTestReadOnlyHint =
    me?.role === 'viewer' ? roleReadOnlyHint.writer : roleReadOnlyHint.owner

  return (
    <div className="ai-access-page animate-fade-in space-y-6">
      <PageHeader
        title="AI 接入（模型配置）"
        desc="接入工作区自己的大模型 API（原「模型配置」）。密钥加密保存、仅展示掩码；可先连通测试与能力自检，再把通过自检的模型显式套用到角色槽位。"
        action={
          <>
            {desktop && !embedded && (
              <Button variant="ghost" onClick={() => window.open('ops-desktop://ui/settings', '_blank', 'noopener,noreferrer')}>客户端设置 ↗</Button>
            )}
            {canWrite && (
              <>
                <Button icon={<Plus className="size-4" />} onClick={() => setDialog({ editing: null })}>手动添加</Button>
                <Button variant="primary" icon={<Zap className="size-4" />} onClick={() => setQuick(true)}>快速配置</Button>
              </>
            )}
          </>
        }
      />

      {!canWrite && (
        <Notice tone="ink" data-testid="ai-access-role-notice">
          {me?.admin_override
            ? '当前为系统管理员代访工作区（admin_override），仅可查看 AI 接入配置，不能修改供应商、路由或策略；如需变更请由工作区所有者操作。'
            : me?.role === 'viewer'
              ? '你是观察者，只能查看模型配置；密钥与路由由所有者或编辑者维护。'
              : '你是编辑者，可查看模型配置，但不能修改密钥或路由；可对供应商发起连通测试与能力自检，角色路由与高级策略需所有者保存。'}
        </Notice>
      )}

      <StatusPanel
        role={me?.role}
        adminOverride={!!me?.admin_override}
        onNavigate={handleNavigate}
        data={statusData}
      />

      <RoleCards
        providers={list}
        overview={overview}
        routes={routes}
        role={me?.role ?? null}
        readOnly={!canWrite}
        onViewOverrides={handleViewOverrides}
        onSaved={() => void inv(['routes'], ['ai-overview'])}
      />

      <section
        data-testid="ai-access-providers"
        aria-label="模型供应商"
        className="ai-access-providers"
      >
        {providersQuery.isLoading ? (
          <PageLoading />
        ) : (
          <ProviderList
            list={list}
            isOwner={canWrite}
            me={me}
            testingId={testing}
            selfTestingId={selfTesting}
            onQuickSetup={() => setQuick(true)}
            onAdd={() => setDialog({ editing: null })}
            onEdit={(p) => setDialog({ editing: p })}
            onDelete={remove}
            onToggle={toggle}
            onTest={test}
            onSelfTest={runSelfTest}
          />
        )}
      </section>

      <div className="ai-access-advanced-region" role="region" aria-label="高级 AI 设置与任务路由覆盖">
        <AdvancedSettings
          role={me?.role ?? null}
          readOnly={!canWrite}
          focus={focus === 'advanced' ? 'advanced' : null}
        />
        <AdvancedTaskRoutes
          key={`ai-access-task-routes-${advancedDeep ? 'deep' : 'closed'}-${task ?? 'none'}`}
          providers={list}
          overviewData={overview}
          routesData={routes}
          role={me?.role ?? null}
          readOnly={!canWrite}
          roleReadOnlyHint={selfTestReadOnlyHint}
          defaultOpen={advancedDeep}
          focusTask={task}
          initialTask={task}
          onSaved={() => void inv(['routes'], ['ai-overview'])}
        />
      </div>

      {desktop && (
        <ExecutionLocationBar
          clientDiagnostics={clientDiagnostics}
          desktopPolicy={desktopPolicy}
          desktopReady={desktopReady}
          me={me}
          onGoLocalAI={goLocalAI}
          onGoDesktopPolicy={goDesktopPolicy}
          onGoAdmin={goAdmin}
        />
      )}

      {canWrite && dialog && (
        <ProviderDialog editing={dialog.editing} desktop={desktop} onGoLocalAI={goLocalAI} onClose={() => setDialog(null)} />
      )}
      {canWrite && quick && (
        <QuickSetupDialog desktop={desktop} onGoLocalAI={goLocalAI} onClose={() => setQuick(false)} />
      )}
      {selfTest && (
        <SelfTestDialog
          result={selfTest.result}
          onClose={() => setSelfTest(null)}
          providerId={selfTest.providerId}
          model={selfTest.result.model}
          readOnly={!canWrite}
          canApplyRole={canWrite}
          roleReadOnlyHint={selfTestReadOnlyHint}
          onApplyRole={handleApplyRole}
        />
      )}
    </div>
  )
}
