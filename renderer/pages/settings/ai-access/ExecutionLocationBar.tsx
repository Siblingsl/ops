import { useQuery } from '@tanstack/react-query'
import {
  CircleAlert,
  Cpu,
  KeyRound,
  Laptop,
  Server,
  Settings2,
  ShieldCheck,
  Wifi,
} from 'lucide-react'
import type { ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { Badge, Button, Notice } from '@/components/ui'
import { apiBase } from '@/lib/api-base'
import { getAiOverview, type AiDesktopOverview } from '@/lib/ai-access'
import { shouldWarnRemoteLoopback } from '@/lib/model-execution-guard'
import type { DesktopClientDiagnostics } from '@/lib/desktop-presentation.js'
import type { Me } from '@/lib/types'
import type { DesktopPolicyState } from './types'

export function ExecutionLocationSwitch({ onSwitchToLocal }: { onSwitchToLocal: () => void }) {
  return (
    <div data-testid="model-dialog-execution-switch" className="grid grid-cols-2 gap-2">
      <div aria-pressed="true" className="min-w-0 rounded-lg border border-ink-400 bg-ink-50 px-3 py-2 text-left">
        <div className="flex items-center gap-1.5 text-sm font-medium text-ink-800">
          <Server className="size-3.5 shrink-0" />
          <span>后端服务器执行</span>
        </div>
        <p className="mt-0.5 text-xs leading-snug text-ink-700">由后端服务器发起请求，团队共享，需公网地址</p>
      </div>
      <button type="button" aria-pressed="false" onClick={onSwitchToLocal}
        className="min-w-0 cursor-pointer rounded-lg border border-mist-200 bg-white px-3 py-2 text-left transition hover:border-ink-300 hover:bg-mist-50">
        <div className="flex items-center gap-1.5 text-sm font-medium text-mist-800">
          <Laptop className="size-3.5 shrink-0" />
          <span>本机客户端执行</span>
        </div>
        <p className="mt-0.5 text-xs leading-snug text-mist-500">走此电脑网络（127.0.0.1 / Ollama），去本机 AI 配置 →</p>
      </button>
    </div>
  )
}

export function LoopbackBaseUrlNotice({ baseUrl, desktop, onSwitchToLocal }: { baseUrl: string; desktop: boolean; onSwitchToLocal?: () => void }) {
  const origin = typeof window !== 'undefined' ? window.location.origin : ''
  if (!shouldWarnRemoteLoopback(baseUrl, apiBase(), origin)) return null
  return (
    <Notice tone="gamboge" icon={<CircleAlert className="size-4" />} data-testid="model-loopback-warning" className="mt-2">
      <div className="space-y-2">
        <p>当前连接的是远程后端服务器，此处填写的 <code className="font-mono">127.0.0.1 / localhost</code> 会由远程服务器访问它自身，导致 <code className="font-mono">connection refused</code>。如需调用此电脑上的本地模型网关（如 <code className="font-mono">127.0.0.1:3425</code>、Ollama、LM Studio），请改到「本机 AI 配置」填写。</p>
        {desktop && onSwitchToLocal && (
          <div>
            <Button type="button" size="sm" variant="secondary" onClick={onSwitchToLocal}>改去本机 AI 配置</Button>
          </div>
        )}
      </div>
    </Notice>
  )
}

type ReadinessState = 'ok' | 'warn' | 'bad' | 'unknown'

// AI-43 修复（pages-color-tokens 守卫）：状态点只允许引用 @theme 静态 token 类名，
// 不内联裸 hex；完整类名字符串保留在源码中以被 Tailwind 扫描。
const STATE_DOT_CLS: Record<ReadinessState, string> = {
  ok: 'bg-success',
  warn: 'bg-gamboge-400',
  bad: 'bg-danger',
  unknown: 'bg-mist-400',
}

function badgeTone(state: ReadinessState): 'green' | 'gamboge' | 'red' | 'gray' {
  if (state === 'ok') return 'green'
  if (state === 'warn') return 'gamboge'
  if (state === 'bad') return 'red'
  return 'gray'
}

interface ReadinessRowProps {
  testid: string
  icon: ReactNode
  label: string
  state: ReadinessState
  value: string
  hint?: string | null
  action?: ReactNode
}

function ReadinessRow({ testid, icon, label, state, value, hint, action }: ReadinessRowProps) {
  return (
    <li
      data-testid={testid}
      data-state={state}
      className="flex min-w-0 items-start gap-2.5 rounded-lg border border-mist-200 bg-white p-3"
    >
      <span
        className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md bg-ink-50 text-ink-700"
        aria-hidden="true"
      >
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs font-semibold text-ink-900">
          <span>{label}</span>
          <span className="inline-flex items-center gap-1 font-medium text-mist-500">
            <span
              className={`size-1.5 shrink-0 rounded-full ${STATE_DOT_CLS[state]}`}
              aria-hidden="true"
            />
            {value}
          </span>
        </p>
        {hint ? <p className="mt-1 text-xs leading-relaxed text-mist-500">{hint}</p> : null}
        {action ? <div className="mt-2">{action}</div> : null}
      </div>
    </li>
  )
}

export interface ExecutionLocationBarProps {
  clientDiagnostics?: DesktopClientDiagnostics | null
  desktopPolicy?: DesktopPolicyState | undefined
  desktopReady?: boolean
  me?: Me | undefined
  onGoLocalAI?: () => void
  onGoDesktopPolicy?: () => void
  onGoAdmin?: () => void
  /**
   * AI-43 可选注入：总览中的桌面投影（AiOverview.desktop）。
   * 不传时复用 AiAccessPage 同一 react-query 键 ['ai-overview'] 缓存，不新增轮询；
   * 显式传 null 可禁用该查询（向后兼容旧调用方）。
   */
  desktopOverview?: AiDesktopOverview | null
  /** 可选草稿/版本摘要（未来宿主注入；缺省从 overview.desktop 读取）。 */
  routeSummary?: {
    hasDraft?: boolean
    draftRevision?: number | null
    policyRevision?: number | null
  } | null
}

/**
 * AI-43（C04）：执行位置 + 前置条件状态条。
 * 只做只读汇总与入口跳转：全局开关/工作区策略来自 desktopPolicy 或 overview.desktop，
 * 重新认证/通道/模式来自本机诊断；不改变 F-47/F-54 错误码语义与既有保存/应用逻辑。
 * testid model-execution-location-bar 全 renderer 仅此一处真实声明（AI-28 壳层不得复制）。
 */
export function ExecutionLocationBar({
  clientDiagnostics,
  desktopPolicy,
  desktopReady,
  me,
  onGoLocalAI,
  onGoDesktopPolicy,
  onGoAdmin,
  desktopOverview,
  routeSummary,
}: ExecutionLocationBarProps) {
  const navigate = useNavigate()
  const overviewQuery = useQuery({
    queryKey: ['ai-overview'],
    queryFn: () => getAiOverview(),
    staleTime: 30_000,
    enabled: desktopOverview === undefined,
  })
  // 显式注入 desktopOverview 时直接作为桌面投影；缺省复用 ['ai-overview'] 查询缓存。
  const desktopProjection: AiDesktopOverview | null = desktopOverview === undefined
    ? (overviewQuery.data?.desktop ?? null)
    : desktopOverview

  const goLocalAI = onGoLocalAI ?? (() => navigate('/settings/local/ai'))
  const goDesktopPolicy = onGoDesktopPolicy ?? (() => navigate('/settings/desktop-ai'))
  const goAdmin = onGoAdmin ?? (() => navigate('/settings/admin'))
  const goServer = () => navigate('/settings/models')

  const adminOverride = Boolean(me?.admin_override)
  const isSystemAdmin = Boolean(me?.is_system_admin)

  const globalEnabled = desktopPolicy?.global_enabled ?? desktopProjection?.global_enabled ?? null
  const policyEnabled = desktopPolicy?.policy.enabled
    ?? desktopProjection?.policy_enabled
    ?? (desktopReady ? true : null)
  const authorizationRevision = desktopPolicy?.policy.authorization_revision
    ?? desktopProjection?.authorization_revision
    ?? null

  const reauthRequired = clientDiagnostics?.reauthRequired ?? null
  const channelState = clientDiagnostics?.channelState ?? null
  const channelMessage = clientDiagnostics?.channelMessage ?? ''
  const mode = clientDiagnostics?.mode ?? null
  const routeRevision = clientDiagnostics?.routeRevision ?? desktopProjection?.route_revision ?? null
  const draftPending = routeSummary?.hasDraft ?? desktopProjection?.draft_pending ?? false
  const applied = desktopProjection?.applied ?? null
  const draftRevision = routeSummary?.draftRevision ?? null
  const policyRevision = routeSummary?.policyRevision ?? desktopProjection?.route_revision ?? null

  // 1) 服务端全局开关。
  const globalState: ReadinessState = globalEnabled === true ? 'ok' : globalEnabled === false ? 'bad' : 'unknown'
  const globalValue = globalEnabled === true ? '已开启' : globalEnabled === false ? '未开启' : '状态未知'
  const globalHint = globalEnabled === false
    ? '服务端尚未全局开启「桌面本机 AI」，需先由系统管理员在系统管理启用。'
    : globalEnabled === true
      ? '服务端全局开关已开启。'
      : '正在读取服务端全局开关；若客户端版本较旧，可在业务页面「AI 接入 → 工作区策略」查看。'

  // 2) 工作区策略。
  const policyState: ReadinessState = policyEnabled === true ? 'ok' : policyEnabled === false ? 'warn' : 'unknown'
  const policyValue = policyEnabled === true
    ? `已启用${authorizationRevision != null ? ` · 授权 r${authorizationRevision}` : ''}`
    : policyEnabled === false ? '未启用' : '状态未知'
  const policyHint = policyEnabled === false
    ? '当前工作区尚未开启桌面 AI 策略，开启后即可按任务走本机客户端执行。'
    : policyEnabled === true
      ? '工作区策略已允许桌面 AI；成员端点范围以工作区策略页为准。'
      : '正在读取工作区策略；也可直接进入「工作区策略」页查看。'

  // 3) 重新认证（5 分钟窗口）。
  const reauthState: ReadinessState = reauthRequired === true ? 'bad' : reauthRequired === false ? 'ok' : 'unknown'
  const reauthValue = reauthRequired === true ? '需要重新认证' : reauthRequired === false ? '已认证' : '本机状态未知'
  const reauthHint = reauthRequired === true
    ? '敏感操作需在重新认证有效期（5 分钟）内确认；可前往「此电脑」设置完成重新认证。'
    : reauthRequired === false
      ? '认证状态有效；重新认证窗口为 5 分钟，过期后保存映射会再次要求认证。'
      : '本机诊断桥不可用时无法读取重新认证状态；不影响服务器模式配置。'

  // 4) 本机通道。
  let channelStateUi: ReadinessState = 'unknown'
  let channelValue = '通道状态未知'
  if (channelState === 'ready') {
    channelStateUi = 'ok'
    channelValue = '通道已连接'
  } else if (channelState === 'connecting') {
    channelStateUi = 'warn'
    channelValue = '连接中'
  } else if (channelState === 'error') {
    channelStateUi = 'bad'
    channelValue = '通道异常'
  } else if (channelState === 'disconnected') {
    channelStateUi = 'warn'
    channelValue = '未连接'
  }
  const channelHint = channelMessage
    || (channelState === 'ready'
      ? 'WSS 通道正常；通道连接不会发起计费模型请求。'
      : '通道状态来自本机客户端诊断；连接与断开仍在「此电脑」设置窗操作。')

  // 5) 当前执行模式（含草稿/应用状态与版本）。
  const modeLabel = mode === 'desktop' ? '此电脑 AI' : mode === 'server' ? '服务器 AI' : '模式未知'
  const modeState: ReadinessState = draftPending ? 'warn' : mode ? 'ok' : 'unknown'
  const modeValue = `${modeLabel}${draftPending ? ' · 有未应用草稿' : applied === true ? ' · 已应用' : ''}`
  const versionParts = [
    routeRevision != null ? `路由 r${routeRevision}` : null,
    policyRevision != null ? `线上 r${policyRevision}` : null,
    draftRevision != null ? `草稿 r${draftRevision}` : null,
  ].filter(Boolean)
  const modeHint = [
    draftPending ? '存在未应用的本机映射草稿，应用模式并在业务页重载后生效。' : null,
    versionParts.length ? versionParts.join(' · ') : null,
    mode === 'desktop' ? '请求路由当前走此电脑网络；任务映射以已保存线上版本为准。' : '默认由后端服务器执行；切换此电脑模式前请先在「此电脑」保存任务映射草稿。',
  ].filter(Boolean).join(' ')

  return (
    <section
      data-testid="model-execution-location-bar"
      aria-label="执行位置与 AI 接入前置条件"
      className="rounded-xl border border-ink-100 bg-mist-50 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-ink-600 text-white" aria-hidden="true">
            <Cpu className="size-4" />
          </span>
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-ink-900">执行位置与就绪状态</h3>
            <p className="text-xs text-mist-500">服务器 / 此电脑 / 工作区策略统一入口；状态只读汇总，处理仍在原页面完成。</p>
          </div>
        </div>
        <Badge tone={badgeTone(modeState)}>
          {modeValue}
        </Badge>
      </div>

      <ul className="mt-3 grid gap-2 md:grid-cols-2" aria-label="AI 接入前置条件清单">
        <ReadinessRow
          testid="execution-readiness-global"
          icon={<ShieldCheck className="size-3.5" />}
          label="服务端全局开关"
          state={globalState}
          value={globalValue}
          hint={globalHint}
          action={!adminOverride && globalEnabled === false && isSystemAdmin ? (
            <Button size="sm" variant="secondary" data-testid="execution-inline-admin" onClick={goAdmin}>
              <ShieldCheck className="size-3.5" />前往系统管理
            </Button>
          ) : undefined}
        />
        <ReadinessRow
          testid="execution-readiness-policy"
          icon={<Settings2 className="size-3.5" />}
          label="工作区策略"
          state={policyState}
          value={policyValue}
          hint={policyHint}
          action={!adminOverride && policyEnabled === false ? (
            <Button size="sm" variant="secondary" data-testid="execution-inline-policy" onClick={goDesktopPolicy}>
              <Settings2 className="size-3.5" />去开启桌面 AI 策略
            </Button>
          ) : undefined}
        />
        <ReadinessRow
          testid="execution-readiness-reauth"
          icon={<KeyRound className="size-3.5" />}
          label="重新认证（5 分钟窗口）"
          state={reauthState}
          value={reauthValue}
          hint={reauthHint}
          action={!adminOverride && reauthRequired === true ? (
            <Button size="sm" variant="secondary" data-testid="execution-inline-reauth" onClick={goLocalAI}>
              <KeyRound className="size-3.5" />前往本机 AI 重新认证
            </Button>
          ) : undefined}
        />
        <ReadinessRow
          testid="execution-readiness-channel"
          icon={<Wifi className="size-3.5" />}
          label="本机通道连接"
          state={channelStateUi}
          value={channelValue}
          hint={channelHint}
          action={!adminOverride && (channelState === 'disconnected' || channelState === 'error') ? (
            <Button size="sm" variant="secondary" data-testid="execution-inline-channel" onClick={goLocalAI}>
              <Wifi className="size-3.5" />检查本机通道
            </Button>
          ) : undefined}
        />
        <ReadinessRow
          testid="execution-readiness-mode"
          icon={<Cpu className="size-3.5" />}
          label="当前执行模式"
          state={modeState}
          value={modeValue}
          hint={modeHint}
          action={!adminOverride ? (
            <Button size="sm" variant="secondary" data-testid="execution-inline-mode" onClick={goLocalAI}>
              <Laptop className="size-3.5" />切换执行模式
            </Button>
          ) : undefined}
        />
      </ul>

      {adminOverride ? (
        <Notice
          tone="gamboge"
          className="mt-3"
          data-testid="execution-admin-override-notice"
          icon={<CircleAlert className="size-4" />}
        >
          系统管理员代访工作区时不能使用桌面 AI。以下状态仅只读展示，不提供策略、通道、模式或系统管理操作入口。
        </Notice>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-2" role="group" aria-label="AI 接入页面入口">
          <Button
            size="sm"
            variant="secondary"
            aria-current="page"
            data-testid="execution-entry-server"
            onClick={goServer}
          >
            <Server className="size-3.5" />服务器
          </Button>
          <Button
            size="sm"
            variant="secondary"
            data-testid="execution-entry-local"
            onClick={goLocalAI}
          >
            <Laptop className="size-3.5" />本机 AI
          </Button>
          <Button
            size="sm"
            variant="ghost"
            data-testid="execution-entry-policy"
            onClick={goDesktopPolicy}
          >
            <Settings2 className="size-3.5" />工作区策略
          </Button>
          {isSystemAdmin && (
            <Button
              size="sm"
              variant="ghost"
              data-testid="execution-entry-admin"
              onClick={goAdmin}
            >
              <ShieldCheck className="size-3.5" />系统管理
            </Button>
          )}
        </div>
      )}
    </section>
  )
}
