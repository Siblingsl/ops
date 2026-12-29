// AI-28（B06 / Q1=A，docs/53 §2.4 冻结契约、§4.22 施工卡）：
// 桌面设置窗「AI 接入」三页签共享壳层：服务器(/settings/models)、此电脑(/settings/local/ai)、工作区策略(/settings/desktop-ai)。
// 职责仅限：共享页头、页签导航与 ai-access-shared-status 稳定 slot；不承载业务表单、不改权限/IPC/未保存守卫。
// AI-43（C04）：slot 内续写只读共享状态摘要（同一 react-query 状态源）；禁止在此渲染
// model-execution-location-bar（AiAccessPage 内已有一条，避免重复 testid，见 ai-access-navigation 守卫）。
import { useQuery } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { NavLink, useLocation, type Location } from 'react-router-dom'
import { get } from '@/lib/api'
import { getAiOverview } from '@/lib/ai-access'
import { isElectronDesktop } from '@/lib/desktop-presentation.js'
import { getDesktopClientDiagnostics } from '@/lib/platform-bridge'
import { useMe } from '@/lib/session'
import { aiAccessTabForPath, aiAccessTabs } from '@/lib/settings-registry'
import type { DesktopPolicyState } from './ai-access/types'
import './DesktopAiTabs.css'

export interface DesktopAiTabsProps {
  children: ReactNode
  /**
   * 桌面设置宿主（DesktopSettingsHost）在离开守卫期间会用 delayed `shown` location 覆盖 Routes 匹配；
   * 显式传入该 location 可保证页签高亮与当前渲染路由一致；缺省回退到 router location（主窗口场景）。
   */
  location?: Location
}

type SharedState = 'ok' | 'warn' | 'bad' | 'unknown'

// AI-43 修复（pages-color-tokens 守卫）：状态点只引用 @theme 静态 token 类名，不内联裸 hex。
const SHARED_DOT_CLS: Record<SharedState, string> = {
  ok: 'bg-success',
  warn: 'bg-gamboge-400',
  bad: 'bg-danger',
  unknown: 'bg-mist-400',
}

function SharedPill({ label, state, children }: { label: string; state: SharedState; children: ReactNode }) {
  return (
    <li className="inline-flex min-w-0 items-center gap-1.5 text-xs" data-shared-state={state}>
      <span
        className={`size-1.5 shrink-0 rounded-full ${SHARED_DOT_CLS[state]}`}
        aria-hidden="true"
      />
      <span className="shrink-0 text-mist-500">{label}</span>
      <span className="min-w-0 truncate font-semibold text-ink-900">{children}</span>
    </li>
  )
}

/**
 * AI-43：三页签共享状态摘要。
 * 复用 AiAccessPage / DesktopPolicy 同一查询键（['ai-overview']、['desktop-policy', ws]）与本机诊断桥，
 * 只做只读展示与系统管理条件入口；不复制 model-execution-location-bar testid，也不改变任何权限判定。
 */
function AiAccessSharedStatus() {
  const { data: me } = useMe()
  const desktop = isElectronDesktop(navigator.userAgent)
  const workspaceId = me?.workspace?.id ?? ''
  const override = Boolean(me?.admin_override)
  const isSystemAdmin = Boolean(me?.is_system_admin)

  const overviewQuery = useQuery({
    queryKey: ['ai-overview'],
    queryFn: () => getAiOverview(),
    staleTime: 30_000,
    enabled: Boolean(workspaceId) && !override,
  })
  const policyQuery = useQuery({
    queryKey: ['desktop-policy', workspaceId],
    queryFn: () => get<DesktopPolicyState>('/desktop/policy'),
    enabled: desktop && Boolean(workspaceId) && !override,
    retry: false,
  })
  const diagnosticsQuery = useQuery({
    queryKey: ['desktop-client-diagnostics'],
    queryFn: async () => {
      const result = await getDesktopClientDiagnostics()
      if (!result.ok) throw new Error(result.message)
      return result.diagnostics
    },
    enabled: desktop && Boolean(workspaceId) && !override,
    refetchInterval: 15_000,
    retry: false,
  })

  const desktopProjection = overviewQuery.data?.desktop ?? null
  const policy = policyQuery.data
  const diagnostics = diagnosticsQuery.data ?? null

  const globalEnabled = policy?.global_enabled ?? desktopProjection?.global_enabled ?? null
  const policyEnabled = policy?.policy.enabled ?? desktopProjection?.policy_enabled ?? null
  const authorizationRevision = policy?.policy.authorization_revision
    ?? desktopProjection?.authorization_revision
    ?? null
  const reauthRequired = diagnostics?.reauthRequired ?? null
  const channelState = diagnostics?.channelState ?? null
  const mode = diagnostics?.mode ?? null
  const draftPending = desktopProjection?.draft_pending ?? false

  const globalState: SharedState = globalEnabled === true ? 'ok' : globalEnabled === false ? 'bad' : 'unknown'
  const policyState: SharedState = policyEnabled === true ? 'ok' : policyEnabled === false ? 'warn' : 'unknown'
  const reauthState: SharedState = reauthRequired === true ? 'bad' : reauthRequired === false ? 'ok' : 'unknown'
  const channelStateUi: SharedState = channelState === 'ready'
    ? 'ok'
    : channelState === 'connecting'
      ? 'warn'
      : channelState === 'error'
        ? 'bad'
        : channelState === 'disconnected'
          ? 'warn'
          : 'unknown'
  const modeState: SharedState = draftPending ? 'warn' : mode ? 'ok' : 'unknown'

  const channelLabel = channelState === 'ready'
    ? '已连接'
    : channelState === 'connecting'
      ? '连接中'
      : channelState === 'error'
        ? '异常'
        : channelState === 'disconnected'
          ? '未连接'
          : '未知'
  const modeLabel = mode === 'desktop' ? '此电脑' : mode === 'server' ? '服务器' : '未知'

  return (
    <div data-testid="ai-access-shared-readiness" className="flex flex-col gap-2">
      <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5" aria-label="AI 接入共享状态摘要">
        <SharedPill label="全局开关" state={globalState}>
          {globalEnabled === true ? '已开启' : globalEnabled === false ? '未开启' : '未知'}
        </SharedPill>
        <SharedPill label="工作区策略" state={policyState}>
          {policyEnabled === true
            ? `已启用${authorizationRevision != null ? ` r${authorizationRevision}` : ''}`
            : policyEnabled === false ? '未启用' : '未知'}
        </SharedPill>
        <SharedPill label="重新认证" state={reauthState}>
          {reauthRequired === true ? '需认证（5 分钟）' : reauthRequired === false ? '已认证' : '未知'}
        </SharedPill>
        <SharedPill label="本机通道" state={channelStateUi}>{channelLabel}</SharedPill>
        <SharedPill label="执行模式" state={modeState}>
          {modeLabel}{draftPending ? ' · 有草稿' : ''}
        </SharedPill>
      </ul>
      <div className="flex flex-wrap items-center gap-2">
        {override ? (
          <span role="note" className="text-xs font-medium text-gamboge-700">
            系统管理员代访工作区：桌面 AI 状态只读，不提供策略、通道、模式或系统管理操作入口。
          </span>
        ) : isSystemAdmin ? (
          <NavLink
            to="/settings/admin"
            data-testid="ai-access-shared-admin"
            className="inline-flex items-center rounded-md border border-ink-100 bg-white px-2 py-0.5 text-xs font-semibold text-ink-700 transition hover:bg-ink-50"
          >
            系统管理
          </NavLink>
        ) : null}
        <span className="text-xs text-mist-500">
          状态来自 AI 总览、桌面策略与本机诊断；操作入口请使用上方页签或服务器页状态条。
        </span>
      </div>
    </div>
  )
}

export default function DesktopAiTabs({ children, location: locationProp }: DesktopAiTabsProps) {
  const routerLocation = useLocation()
  const location = locationProp ?? routerLocation
  const activeKey = aiAccessTabForPath(location.pathname)?.key

  return (
    <div className="ai-access-tabs-shell" data-testid="ai-access-tabs-shell" data-active-tab={activeKey ?? ''}>
      <header className="ai-access-tabs-header" data-testid="ai-access-shared-header">
        <div className="ai-access-tabs-heading">
          <span className="ai-access-tabs-eyebrow">AI 接入</span>
          {/* 共享页头副标题保留旧名「模型配置」与三个旧入口语义；不使用 h1/h2，避免与设置窗宿主 h1 及页面内标题重复。 */}
          <p className="ai-access-tabs-subtitle">AI 接入（模型配置）· 原「模型配置 / 服务器模型 / 本机 AI 配置 / 桌面 AI 策略」入口统一在此切换，旧链接与搜索均保留。</p>
        </div>
        <nav className="ai-access-tabs-nav" aria-label="AI 接入页签">
          {aiAccessTabs.map((tab) => {
            const selected = activeKey === tab.key
            return (
              <NavLink
                key={tab.key}
                to={tab.path}
                data-testid={tab.testid}
                data-active={selected ? 'true' : 'false'}
                aria-current={selected ? 'page' : undefined}
                className={({ isActive }) => `ai-access-tabs-tab${selected || isActive ? ' is-active' : ''}`}
              >
                {tab.label}
              </NavLink>
            )
          })}
        </nav>
        {/* AI-43 续写区域：共享执行位置/前置条件状态条；AI-28 只保留稳定空 slot。 */}
        <div
          className="ai-access-shared-status"
          data-testid="ai-access-shared-status"
          data-status-slot="ai-access-shared-status"
          aria-live="polite"
        >
          <AiAccessSharedStatus />
        </div>
      </header>
      <div className="ai-access-tabs-body">{children}</div>
    </div>
  )
}
