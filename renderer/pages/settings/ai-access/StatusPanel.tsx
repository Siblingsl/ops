// AI-21（docs/53 §4.15 / §2.4 冻结契约；docs/52 §4.1 ①、§4.3 流程 D、§4.8、§5.2 B02、§5.4）：
// AI 接入页顶部状态条 + 问题修复区容器。
//
// 数据策略：
// - 优先调用 AI-15 的 getAiOverview()（GET /ai/overview，只读聚合）；
// - 失败时降级调用既有 GET /ai/status（F-48：响应字段不变），仅保留
//   ready / vision_route / image_route / tokens_today 四个旧字段并展示降级态，不阻断旧功能；
// - 也支持宿主（AI-27 react-query）通过 data prop 注入受控数据，避免重复请求。
//
// 边界：只读展示，不做权限/业务门禁；不自动改路由、不发起写请求；
// 动作仅通过 onNavigate(内部 key) / onAction(issue) 回调，未知 target 由 RepairIssues 渲染为纯文本。
import { useEffect, useState } from 'react'
import { Laptop, RefreshCw, Server } from 'lucide-react'
import { Badge, Button, Notice, cn } from '@/components/ui'
import { getAiOverview, type AiDesktopOverview, type AiIssue, type AiOverview } from '@/lib/ai-access'
import { get } from '@/lib/api'
import type { AIStatus } from '@/lib/v3'
import {
  RepairIssues,
  resolveIssueNavKey,
  resolveStatusPermission,
  type AiAccessNavKey,
} from './RepairIssues'

/** GET /ai/status 旧契约四字段（F-48，禁止改字段名；类型复用既有 AIStatus）。 */
export type AiStatusLegacy = AIStatus

export type StatusData =
  | { kind: 'overview'; overview: AiOverview }
  | { kind: 'fallback'; status: AiStatusLegacy }

export interface StatusLoaderDeps {
  /** 测试 / 宿主注入：默认走 AI-15 getAiOverview。 */
  getOverview?: () => Promise<AiOverview>
  /** 测试 / 宿主注入：默认走既有 get('/ai/status')。 */
  getLegacyStatus?: () => Promise<AiStatusLegacy>
}

/**
 * 取数编排（纯异步函数，便于 node 单测）：
 * overview 成功 → overview；overview 失败 → 降级 /ai/status；两者都失败 → reject 由组件展示错误态。
 */
export async function loadAiStatusData(deps: StatusLoaderDeps = {}): Promise<StatusData> {
  const fetchOverview = deps.getOverview ?? getAiOverview
  const fetchLegacyStatus = deps.getLegacyStatus ?? (() => get<AiStatusLegacy>('/ai/status'))
  try {
    const overview = await fetchOverview()
    return { kind: 'overview', overview }
  } catch {
    const status = await fetchLegacyStatus()
    return { kind: 'fallback', status }
  }
}

/**
 * 问题动作统一分发（纯函数，便于单测）：
 * 先通知外部 onAction（如有），再把合法 action_target 映射为内部 key 调 onNavigate；
 * 未知 target 不产生导航（UI 层 RepairIssues 对未知 target 只渲染文本，不会触发本函数）。
 */
export function dispatchIssueAction(
  issue: AiIssue,
  callbacks: {
    onAction?: (issue: AiIssue) => void
    onNavigate?: (target: AiAccessNavKey) => void
  },
): void {
  callbacks.onAction?.(issue)
  const key = resolveIssueNavKey(issue.action_target)
  if (key) callbacks.onNavigate?.(key)
}

export interface StatusPanelProps {
  /** 当前用户角色（me.role）；缺省按保守只读处理。 */
  role?: string
  /** 系统管理员代访工作区（admin_override）：desktop 摘要可能为 null。 */
  adminOverride?: boolean
  /** 内部导航回调，key 见 AiAccessNavKey；由 AI-27 装配到 react-router / 深链。 */
  onNavigate?: (target: AiAccessNavKey) => void
  /** 问题动作的额外通知回调（内部 target→onNavigate 映射仍会执行）。 */
  onAction?: (issue: AiIssue) => void
  /** 受控数据：传入即跳过自取（null 表示宿主查询加载中）；不传则组件自行请求。 */
  data?: StatusData | null
  /** 自定义取数依赖（测试用）。 */
  loader?: StatusLoaderDeps
  className?: string
}

function RoleBadge({ role }: { role?: string }) {
  const permission = resolveStatusPermission(role)
  if (permission.canWrite) {
    return (
      <span data-testid="ai-access-role-badge">
        <Badge tone="ink">所有者 · 可修改</Badge>
      </span>
    )
  }
  return (
    <span data-testid="ai-access-role-badge">
      <Badge tone={role === 'editor' ? 'gamboge' : 'gray'}>
        {permission.roleLabel} · 只读
      </Badge>
    </span>
  )
}

function LegacyField({
  testid,
  label,
  value,
  ok,
}: {
  testid: string
  label: string
  value: string
  ok?: boolean
}) {
  return (
    <div data-testid={testid} className="rounded-lg border border-mist-200 bg-mist-50 px-3 py-2">
      <dt className="text-xs text-mist-500">{label}</dt>
      <dd
        className={cn(
          'mt-0.5 text-sm font-semibold',
          ok === undefined ? 'text-ink-800' : ok ? 'text-emerald-700' : 'text-orange-700',
        )}
      >
        {value}
      </dd>
    </div>
  )
}

function DesktopSummary({ desktop, adminOverride }: { desktop: AiDesktopOverview | null; adminOverride?: boolean }) {
  if (desktop === null) {
    return (
      <div
        data-testid="ai-access-desktop-summary"
        data-state="unreadable"
        className="rounded-lg border border-mist-200 bg-mist-50 px-3 py-2.5"
      >
        <div className="flex items-center gap-2">
          <Laptop className="size-4 shrink-0 text-mist-500" aria-hidden="true" />
          <h3 className="text-sm font-semibold text-ink-900">执行位置 · 此电脑</h3>
          <Badge tone="gray">状态不可读</Badge>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-mist-600">
          {adminOverride
            ? '系统管理员代访工作区时不能读取桌面 AI 状态；请由工作区成员账号查看「此电脑」页签。'
            : '桌面 AI 状态当前不可读（可能为管理员代访或桌面服务暂不可用），不影响服务器侧配置。'}
        </p>
      </div>
    )
  }

  const pending = !desktop.applied
  return (
    <div
      data-testid="ai-access-desktop-summary"
      data-state={desktop.applied ? 'applied' : 'pending'}
      className="rounded-lg border border-mist-200 bg-white px-3 py-2.5"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Laptop className="size-4 shrink-0 text-mist-700" aria-hidden="true" />
        <h3 className="text-sm font-semibold text-ink-900">执行位置 · 此电脑</h3>
        {desktop.applied ? (
          <Badge tone="green">此电脑 AI 运行中 · 已应用</Badge>
        ) : (
          <Badge tone="gamboge">此电脑 AI 尚未完全就绪</Badge>
        )}
      </div>
      <p className="mt-1 text-xs leading-relaxed text-mist-600">
        已登记设备 {desktop.device_count} 台 · 在线连接 {desktop.online_connections} 个
        {desktop.draft_pending ? ' · 路由草稿待应用' : ''}
        {desktop.stale_route_devices > 0 ? ` · ${desktop.stale_route_devices} 台路由版本过期` : ''}
        {desktop.stale_auth_connections > 0 ? ` · ${desktop.stale_auth_connections} 个连接授权版本过期` : ''}
        {!desktop.global_enabled ? ' · 服务端全局开关未开' : ''}
        {!desktop.policy_enabled ? ' · 工作区策略未启用' : ''}
      </p>
      {pending && (
        <p className="mt-1 text-xs text-gamboge-700">
          可在「此电脑」页签完成配对、应用路由草稿或重新认证；下方问题区给出对应入口。
        </p>
      )}
    </div>
  )
}

function OverviewBody({
  overview,
  role,
  adminOverride,
  onNavigate,
  onAction,
}: {
  overview: AiOverview
  role?: string
  adminOverride?: boolean
  onNavigate?: (target: AiAccessNavKey) => void
  onAction?: (issue: AiIssue) => void
}) {
  const { readiness, issues, desktop } = overview
  const issueList = issues ?? readiness?.issues ?? []

  return (
    <>
      <div className="grid gap-2 sm:grid-cols-2">
        <div
          data-testid="ai-access-readiness-summary"
          data-ready={String(readiness.ready)}
          className="rounded-lg border border-mist-200 bg-white px-3 py-2.5"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Server className="size-4 shrink-0 text-ink-700" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-ink-900">服务器执行状态</h3>
            {readiness.ready ? <Badge tone="green">AI 可用</Badge> : <Badge tone="red">AI 尚未就绪</Badge>}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-mist-600">
            {readiness.server_ready
              ? '主写作模型（default 路由）与可用供应商已就绪。'
              : '主写作模型尚未就绪：请先添加 AI 服务并设置「写作与对话」模型，或处理下方问题。'}
          </p>
        </div>
        <DesktopSummary desktop={desktop} adminOverride={adminOverride} />
      </div>
      <RepairIssues
        issues={issueList}
        role={role}
        onAction={(issue) => dispatchIssueAction(issue, { onAction, onNavigate })}
      />
    </>
  )
}

function FallbackBody({ status }: { status: AiStatusLegacy }) {
  return (
    <div>
      <Notice tone="gamboge" role="status" data-testid="ai-access-status-degraded" className="mt-3">
        <p className="font-medium">概览暂不可用，已显示基础状态</p>
        <p className="mt-0.5">
          GET /ai/overview 读取失败，已降级读取既有 GET /ai/status；问题修复列表暂不可用，不影响其他设置与旧功能。
        </p>
      </Notice>
      <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
        <LegacyField
          testid="ai-access-degraded-ready"
          label="基础就绪（ready）"
          value={status.ready ? '已就绪' : '未就绪'}
          ok={status.ready}
        />
        <LegacyField
          testid="ai-access-degraded-vision"
          label="视觉识图（vision_route）"
          value={status.vision_route ? '已配置' : '未配置'}
          ok={status.vision_route}
        />
        <LegacyField
          testid="ai-access-degraded-image"
          label="AI 出图（image_route）"
          value={status.image_route ? '已配置' : '未配置'}
          ok={status.image_route}
        />
        <LegacyField
          testid="ai-access-degraded-tokens"
          label="今日 token（tokens_today）"
          value={String(status.tokens_today)}
        />
      </dl>
    </div>
  )
}

export interface StatusPanelViewProps extends StatusPanelProps {
  view: StatusData | null
  failed?: boolean
  onRetry?: () => void
}

/** 纯展示视图（无 hooks，便于 SSR / 单测）；容器负责取数。 */
export function StatusPanelView({
  role,
  adminOverride,
  onNavigate,
  onAction,
  className,
  view,
  failed = false,
  onRetry,
}: StatusPanelViewProps) {
  return (
    <section
      data-testid="ai-access-status-panel"
      aria-label="AI 接入状态与问题修复"
      className={cn(
        'rounded-xl border border-mist-200 bg-white p-4 shadow-sm',
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold text-ink-900">
          <span className="inline-flex size-6 items-center justify-center rounded-md bg-ink-600 text-white">
            <Server className="size-3.5" aria-hidden="true" />
          </span>
          AI 接入状态
        </h2>
        <RoleBadge role={role} />
      </div>

      {view === null && !failed && (
        <p role="status" data-testid="ai-access-status-loading" className="mt-3 text-sm text-mist-500">
          正在读取 AI 接入状态…
        </p>
      )}

      {failed && (
        <Notice tone="red" role="alert" data-testid="ai-access-status-error" className="mt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>AI 接入状态读取失败，请稍后重试；不影响其他设置与旧功能使用。</span>
            {onRetry && (
              <Button
                type="button"
                size="sm"
                variant="secondary"
                data-testid="ai-access-status-retry"
                onClick={onRetry}
              >
                <RefreshCw className="size-3.5" aria-hidden="true" />
                重新加载
              </Button>
            )}
          </div>
        </Notice>
      )}

      {view?.kind === 'fallback' && <FallbackBody status={view.status} />}
      {view?.kind === 'overview' && (
        <OverviewBody
          overview={view.overview}
          role={role}
          adminOverride={adminOverride}
          onNavigate={onNavigate}
          onAction={onAction}
        />
      )}
    </section>
  )
}

/** 顶部状态条容器：自取数（overview 优先、/ai/status 降级），也支持 data 受控注入。 */
export function StatusPanel(props: StatusPanelProps) {
  const { data, loader } = props
  const controlled = data !== undefined
  const [internal, setInternal] = useState<StatusData | null>(null)
  const [failed, setFailed] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    if (controlled) return
    let cancelled = false
    setFailed(false)
    loadAiStatusData(loader)
      .then((next) => {
        if (!cancelled) setInternal(next)
      })
      .catch(() => {
        if (!cancelled) setFailed(true)
      })
    return () => {
      cancelled = true
    }
  }, [controlled, loader, reloadKey])

  const view = controlled ? (data ?? null) : internal
  return (
    <StatusPanelView
      {...props}
      view={view}
      failed={failed}
      onRetry={() => setReloadKey((key) => key + 1)}
    />
  )
}

export default StatusPanel
