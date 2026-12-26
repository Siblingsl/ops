import { AlertTriangle, BarChart3, Clock, ExternalLink, RefreshCw, ShieldCheck, Wifi, WifiOff } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'
import { Link } from 'react-router-dom'
import { del, errorMessage, get, patch, post, put } from '@/lib/api'
import { fmtTime } from '@/lib/format'
import { platformErrorCopy } from '@/lib/platform-errors'
import { isPlatformTargetCooldown, platformCooldownMessage } from '@/lib/platform-cooldown'
import type { PlatformAccountSnapshot, PlatformAvailability, PlatformConnection, PlatformObservation, PlatformSyncCoverage, PlatformSyncCoverageStage, PlatformSyncOperation, WorkspaceRole } from '@/lib/types'
import { useMe } from '@/lib/session'
import { DESKTOP_LOCAL_SETTINGS_REQUEST, useSettingsDraft } from '@/lib/desktop-settings'
import { requestDesktopPlatformIntent } from '@/lib/desktop-platform-intent'
import { hasDesktopBridgeMethod, openDesktopPlatformLogin } from '@/lib/platform-bridge'
import { getPlatformCollectionDisabledInfo, useDesktopCapabilities } from '@/lib/desktop-capabilities'
import type { DesktopLoginPlatform } from '@/lib/desktop-presentation'
import { platformDescriptor } from '../../shared/platform-registry'
import { PlatformSyncDetails } from './platform-sync-details'
import { Badge, Button, Card, CardHeader, cn, Field, MoreMenu, Notice, platformLabel, roleReadOnlyHint, Switch } from './ui'

// 平台数据连接（D-129 / 20 文档 §14）。页面只展示服务端返回的真实状态：
// 不推断“已同步”，不把未知显示成 0，也不提供任何批量操作入口。

// TP-F02：桌面端支持登录的 5 个平台（与桌面 platform-login 白名单一致）。
// 注意：注册表里 wechat_mp 的 login_mode 为 oauth_wechat，其余四个为 browser_session，故此处显式列出 5 平台。
export const SUPPORTED_DESKTOP_LOGIN_PLATFORMS: ReadonlySet<string> = new Set([
  'wechat_mp', 'xhs', 'toutiao', 'bilibili', 'wechat_channels',
])

const TOUTIAO_SYNC_DISABLED_REASON = '头条当前仅支持桌面填单进草稿，暂未开启后台数据同步'

const availabilityLabel: Record<PlatformAvailability, { text: string; tone: 'ink' | 'gamboge' | 'red' }> = {
  ready: { text: '可用', tone: 'ink' },
  verifying: { text: '验证中', tone: 'ink' },
  unknown: { text: '状态未知', tone: 'ink' },
  login_required: { text: '需要重新登录', tone: 'gamboge' },
  challenge_required: { text: '平台要求验证', tone: 'gamboge' },
  restricted: { text: '账号受限', tone: 'red' },
  identity_mismatch: { text: '账号身份不符', tone: 'red' },
  degraded: { text: '网络受限', tone: 'gamboge' },
  unsupported: { text: '浏览器不支持', tone: 'red' },
}

const unitLabel: Record<string, string> = {
  users: '人数',
  times: '次数',
  count: '计数',
  unknown: '口径不明',
}

const qualityLabel: Record<PlatformObservation['quality_state'], string> = {
  valid: '已校验',
  needs_confirmation: '待确认',
  rejected: '已拒绝',
  superseded: '已被替代',
}

/** 在线判定：服务端 presence TTL 90 秒，这里只按 last_seen_at 如实显示，不猜测。 */
export function presenceState(connection: PlatformConnection, now: number): 'online' | 'offline' | 'unknown' {
  if (!connection.last_seen_at) return 'unknown'
  const seen = Date.parse(connection.last_seen_at)
  if (Number.isNaN(seen)) return 'unknown'
  return now - seen <= 90_000 ? 'online' : 'offline'
}

/** 自动采用在正式验收完成前不可开启（D-129）：界面显示开关但禁用并说明原因。 */
export function autoAdoptDisabledReason(): string {
  return '待每平台 10 篇以上逐字段正式验收完成后开放'
}

/**
 * 评论授权阶段回显（A-05 UA-05-2）：只按连接真实状态分类，不把未核验能力标成已授权。
 * 与服务端 platformCommentAuthorizationStage 口径一致：unauthorized/authorized/restricted/expired/failed。
 * 评论读取始终逐条、由本人在官方客户端授权；这里只回显连接侧状态与失败原因，不承诺批量或自动采集。
 */
export function commentAuthHint(connection: PlatformConnection): { stage: 'unauthorized' | 'authorized' | 'restricted' | 'expired' | 'failed'; text: string; tone: 'ink' | 'gamboge' | 'red' } {
  if (connection.state !== 'active') {
    return { stage: 'unauthorized', text: '连接未激活，评论读取需先恢复平台连接并由本人在官方客户端授权', tone: 'gamboge' }
  }
  switch (connection.availability) {
    case 'ready':
      return { stage: 'authorized', text: '登录态已核验；评论按你本人在官方客户端的授权逐条读取，不批量、不自动采集', tone: 'ink' }
    case 'restricted':
      return { stage: 'restricted', text: '账号受限，评论读取受限，请先核对平台安全状态', tone: 'red' }
    case 'identity_mismatch':
      return { stage: 'restricted', text: '账号身份不符，需重新核对本人登录后才能读取评论', tone: 'red' }
    case 'degraded':
      return { stage: 'restricted', text: '网络受限，评论读取可能不完整', tone: 'gamboge' }
    case 'login_required':
      return { stage: 'unauthorized', text: '需要重新在官方客户端登录授权后才能读取评论', tone: 'gamboge' }
    case 'challenge_required':
      return { stage: 'unauthorized', text: '平台要求完成安全验证后才能读取评论', tone: 'gamboge' }
    default:
      return { stage: 'unauthorized', text: '评论授权状态待核验，请先重新核对平台登录', tone: 'gamboge' }
  }
}

const coverageStageLabel: Record<string, string> = {
  profile: '账号资料',
  catalog: '作品列表',
  content: '作品详情',
  metrics: '作品指标',
}

const coverageStateLabel: Record<string, string> = {
  not_started: '未开始',
  complete: '完整',
  partial: '部分完成',
  denied: '无权限',
  unsupported: '不支持',
  unknown: '未知',
}

const coverageReasonLabel: Record<string, string> = {
  page_budget: '达到本次读取页数上限，仍有后续页面',
  page_repeated: '平台重复返回同一页，无法确认列表是否读完',
  catalog_inconsistent: '作品列表边界发生变化，无法确认覆盖完整',
  target_not_in_bounded_window: '目标作品不在本次可读取范围内',
  content_capability_unverified: '作品详情读取能力尚未核验',
  metrics_capability_unverified: '作品指标读取能力尚未核验',
  profile_capability_unverified: '账号资料读取能力尚未核验',
  access_denied: '平台拒绝访问，请核对登录状态和权限',
  temporarily_unavailable: '平台暂时不可用',
  author_identity_unverified: '尚未确认平台账号身份',
  content_size_exceeded: '作品内容超过可读取大小限制',
  unsupported_type: '平台作品类型暂不支持',
  network_unavailable: '平台网络暂不可用',
  no_accessible_works: '当前没有可读取的平台作品',
  platform_risk: '平台要求先完成安全验证',
}

const rootCoverageKeys = new Set([
  'state', 'reason', 'pages_read', 'has_more', 'incomplete_reason', 'retryable',
  'total_count', 'discovered', 'succeeded', 'failed', 'pending', 'consistency',
])

function isCoverageStage(value: unknown): value is PlatformSyncCoverageStage {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function operationCoverageRows(coverage: PlatformSyncCoverage | null | undefined): Array<[string, PlatformSyncCoverageStage]> {
  if (!coverage) return []
  const rows = Object.entries(coverage).flatMap(([stage, value]): Array<[string, PlatformSyncCoverageStage]> =>
    !rootCoverageKeys.has(stage) && isCoverageStage(value) ? [[stage, value]] : [])
  const rootCoverage: PlatformSyncCoverageStage = {}
  for (const key of rootCoverageKeys) {
    const value = coverage[key]
    if (value !== undefined) rootCoverage[key] = value
  }
  if (Object.keys(rootCoverage).length > 0) {
    const catalogIndex = rows.findIndex(([stage]) => stage === 'catalog')
    if (catalogIndex === -1) rows.unshift(['catalog', rootCoverage])
    else rows[catalogIndex] = ['catalog', { ...rootCoverage, ...rows[catalogIndex][1] }]
  }
  return rows
}

function coverageReasonText(reason: string): string {
  return coverageReasonLabel[reason] ?? reason.replace(/_/g, ' ')
}

function coverageStateText(state: string): string {
  return coverageStateLabel[state] ?? state.replace(/_/g, ' ')
}

export function PlatformConnectionCard({ accountId, platform, canManage, role = 'viewer', adminOverride = false, accountStatus = 'active', actionsTarget }: {
  accountId: string
  platform: string
  canManage: boolean
  role?: WorkspaceRole
  adminOverride?: boolean
  accountStatus?: 'active' | 'disabled'
  actionsTarget?: HTMLElement | null
}) {
  const desktopPresentation = document.documentElement.dataset.presentation === 'ops-creative-desktop'
  const descriptor = platformDescriptor(platform)
  const supportsDesktopLogin = SUPPORTED_DESKTOP_LOGIN_PLATFORMS.has(platform)
  const supportsCollection = descriptor?.capabilities.collect === true
  const supportsMetrics = descriptor?.capabilities.metrics === true
  const { data: me } = useMe()
  const policyQuery = useQuery({
    queryKey: ['platform-collection-policy', me?.workspace.id ?? ''],
    queryFn: () => get<{ global_enabled: boolean; account_sync_platforms?: string[]; metrics_refresh_platforms?: string[]; policy: { enabled: boolean; allow_member_connections: boolean; authorization_revision: number } }>('/platform-collection/policy'),
    enabled: supportsDesktopLogin && !!me?.workspace.id,
    staleTime: 60_000,
    retry: false,
  })
  const capabilitiesQuery = useDesktopCapabilities(desktopPresentation && supportsDesktopLogin)
  const [connection, setConnection] = useState<PlatformConnection | null>(null)
  const [observations, setObservations] = useState<PlatformObservation[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState('')
  const [connectionError, setConnectionError] = useState('')
  const [observationError, setObservationError] = useState('')
  const [now, setNow] = useState(() => Date.now())
  const [detailsOperation, setDetailsOperation] = useState<{ accountId: string; id: string } | null>(null)
  const generation = useRef(0)
  const controller = useRef<AbortController | null>(null)
  const activeAccountId = useRef(accountId)
  const pendingPlatformIntent = useRef(false)
  useSettingsDraft(false, busy !== '')

  const operationsQuery = useQuery({
    queryKey: ['platform-sync-operations', accountId],
    queryFn: () => get<{ items: PlatformSyncOperation[] }>(`/accounts/${accountId}/platform-sync-operations?limit=20`),
    enabled: desktopPresentation && !!connection && supportsDesktopLogin,
    staleTime: 5_000,
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? []
      const active = items.some((item) => ['queued', 'running', 'paused', 'waiting_budget', 'waiting_device', 'waiting_login'].includes(item.status))
      if (!active) return false
      return document.visibilityState === 'visible' ? 5_000 : 30_000
    },
  })
  const snapshotQuery = useQuery({
    queryKey: ['platform-account-snapshot', accountId],
    queryFn: () => get<{ snapshot: PlatformAccountSnapshot | null; state: string }>(`/accounts/${accountId}/platform-profile`),
    enabled: desktopPresentation && !!connection && supportsDesktopLogin,
    staleTime: 30_000,
  })
  const operationsRefetch = useRef(operationsQuery.refetch)
  operationsRefetch.current = operationsQuery.refetch
  const snapshotRefetch = useRef(snapshotQuery.refetch)
  snapshotRefetch.current = snapshotQuery.refetch
  const latestSync = operationsQuery.data?.items.find((item) => item.kind === 'account_sync')
  useEffect(() => {
    if (latestSync) void snapshotRefetch.current()
  }, [accountId, latestSync?.id, latestSync?.revision, latestSync?.status])

  const load = useCallback(async () => {
    const currentGeneration = ++generation.current
    controller.current?.abort()
    const requestController = new AbortController()
    controller.current = requestController
    setLoading(true)
    setConnectionError('')
    setObservationError('')
    let loadedConnection: PlatformConnection | null = null
    try {
      const res = await get<{ connection: PlatformConnection | null }>(`/accounts/${accountId}/platform-connection`, { signal: requestController.signal })
      if (currentGeneration !== generation.current) return
      loadedConnection = res.connection
      setConnection(loadedConnection)
    } catch (e) {
      if (currentGeneration !== generation.current || requestController.signal.aborted) return
      setConnectionError(errorMessage(e))
      return
    } finally {
      if (currentGeneration === generation.current) setLoading(false)
    }
    if (!loadedConnection) { setObservations([]); return }
    try {
      const obs = await get<{ observations: PlatformObservation[] }>(`/accounts/${accountId}/metrics/observations`, { signal: requestController.signal })
      if (currentGeneration === generation.current) setObservations(obs.observations ?? [])
    } catch (e) {
      if (currentGeneration !== generation.current || requestController.signal.aborted) return
      setObservationError(errorMessage(e))
    }
  }, [accountId, platform])

  useEffect(() => {
    void load()
    return () => { generation.current++; controller.current?.abort() }
  }, [load])
  useEffect(() => {
    if (activeAccountId.current === accountId) return
    activeAccountId.current = accountId
    setBusy('')
    setDetailsOperation(null)
  }, [accountId])

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])

  const patchConnection = async (body: Record<string, unknown>, label: string) => {
    setBusy(label)
    try {
      const updated = await patch<PlatformConnection>(`/accounts/${accountId}/platform-connection`, body)
      setConnection(updated)
      toast.success(`${label}已保存`)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy('')
    }
  }

  // 工作区平台数据读取策略（20 文档 §17.2）：登录前的设备登记就要求开启，
  // 因此 owner 的开关在“尚未连接”与“已连接”两个分支都要可操作。
  const saveWorkspacePolicy = async (enabled: boolean) => {
    const policy = policyQuery.data?.policy
    if (!policy || busy !== '') return
    setBusy('workspace-policy')
    try {
      await put('/platform-collection/policy', {
        enabled,
        allow_member_connections: policy.allow_member_connections,
        authorization_revision: policy.authorization_revision,
      })
      toast.success(enabled ? '已启用本工作区的平台数据读取' : '已关闭本工作区的平台数据读取')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      await policyQuery.refetch()
      setBusy('')
    }
  }

  const requestAccountSync = async (mode: 'incremental' | 'full_reconcile' = 'incremental') => {
    if (!connection || pendingPlatformIntent.current) return
    if (accountSyncReason) {
      toast.error(accountSyncReason)
      return
    }

    const requestAccountId = accountId
    pendingPlatformIntent.current = true
    setBusy('account-sync')
    try {
      const result = await requestDesktopPlatformIntent({
        type: 'platform-account-sync',
        accountId,
        mode,
        connectionRevision: connection.authorization_revision,
      })
      if (result.status === 'existing') toast.info('已有同步操作，正在刷新进度。')
      else if (result.status === 'no_targets') toast.info('当前没有可同步的平台作品。')
      else toast.success(mode === 'full_reconcile' ? '已建立历史核对操作' : '已建立平台账号同步操作')
      void operationsRefetch.current()
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      pendingPlatformIntent.current = false
      if (activeAccountId.current === requestAccountId) setBusy('')
    }
  }

  const requestMetricsRefresh = async () => {
    if (!connection || pendingPlatformIntent.current) return
    if (metricsRefreshReason) {
      toast.error(metricsRefreshReason)
      return
    }

    const requestAccountId = accountId
    pendingPlatformIntent.current = true
    setBusy('metrics-refresh')
    try {
      const result = await requestDesktopPlatformIntent({
        type: 'platform-metrics-refresh',
        accountId,
        connectionRevision: connection.authorization_revision,
      })
      if (result.status === 'existing') toast.info('已有同目标的指标刷新操作，正在刷新进度。')
      else if (result.status === 'no_targets') toast.info('当前没有可刷新指标的作品。')
      else toast.success('已建立作品指标刷新操作')
      void operationsRefetch.current()
    } catch (error) {
      toast.error(isPlatformTargetCooldown(error) ? platformCooldownMessage(error) : errorMessage(error))
    } finally {
      pendingPlatformIntent.current = false
      if (activeAccountId.current === requestAccountId) setBusy('')
    }
  }

  const resumeSyncOperation = async (operation: PlatformSyncOperation) => {
    if (pendingPlatformIntent.current) return
    const requestAccountId = accountId
    pendingPlatformIntent.current = true
    setBusy('operation-resume')
    try {
      await requestDesktopPlatformIntent({
        type: 'platform-sync-resume',
        accountId,
        operationId: operation.id,
        expectedOperationRevision: operation.revision,
      })
      toast.success('同步已继续')
      await operationsQuery.refetch()
    } catch (error) {
      toast.error(errorMessage(error))
      await operationsQuery.refetch()
    } finally {
      pendingPlatformIntent.current = false
      if (activeAccountId.current === requestAccountId) setBusy('')
    }
  }

  const actOnOperation = async (operation: PlatformSyncOperation, action: 'pause' | 'resume' | 'cancel') => {
    if (action === 'resume') {
      await resumeSyncOperation(operation)
      return
    }
    setBusy(`operation-${action}`)
    try {
      await post(`/accounts/${accountId}/platform-sync-operations/${operation.id}/actions`, {
        action,
        expected_operation_revision: operation.revision,
      })
      toast.success(action === 'pause' ? '同步已暂停' : '同步已取消')
      await operationsQuery.refetch()
    } catch (e) {
      toast.error(errorMessage(e))
      await operationsQuery.refetch()
    } finally {
      setBusy('')
    }
  }

  const revoke = async () => {
    setBusy('revoke')
    try {
      await del(`/accounts/${accountId}/platform-connection`)
      toast.success('连接已撤销')
      await load()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy('')
    }
  }

  const confirmOne = async (observationId: string) => {
    setBusy(observationId)
    try {
      await post(`/metrics/observations/${observationId}/confirm`, {})
      toast.success('已确认这一条观测')
      await load()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy('')
    }
  }

  if (loading) {
    return <Card className="p-5 text-sm text-mist-400">正在读取平台连接…</Card>
  }

  if (connectionError) return <Card role="alert" className="space-y-3 p-5">
    <div className="font-semibold text-mist-900">平台连接状态读取失败</div>
    <p className="text-sm text-mist-600">{connectionError}</p>
    <Button size="sm" variant="secondary" onClick={() => void load()}>重试</Button>
  </Card>

  const policyReady = !!policyQuery.data?.global_enabled && !!policyQuery.data.policy.enabled
  const canStartConnection = !adminOverride && accountStatus === 'active' && policyReady
    && (role === 'owner' || (role === 'editor' && policyQuery.data?.policy.allow_member_connections))
  const canOpenToutiao = !adminOverride && accountStatus === 'active' && role !== 'viewer'
  const canConfirmObservations = !adminOverride && role !== 'viewer'
  const isToutiao = platform === 'toutiao'
  // OPT-U06（docs/43 §4）：服务端关闭全局采集时，账号卡与偏好页都显示同一份原因，不再静默停采。
  const platformDisabled = getPlatformCollectionDisabledInfo(capabilitiesQuery.data)
  // OPT-U04（docs/43 §4）：新宿主优先走固定 IPC 直接打开平台登录窗，绕开会返回 null 的 window.open；
  // 只有旧宿主没有 openPlatformLogin 时才退回自定义协议深链。失败如实提示，不静默吞错。
  const openPlatformLogin = async () => {
    const loginPlatform = SUPPORTED_DESKTOP_LOGIN_PLATFORMS.has(platform) ? (platform as DesktopLoginPlatform) : null
    if (hasDesktopBridgeMethod('openPlatformLogin') && loginPlatform) {
      const res = await openDesktopPlatformLogin({ accountId, platform: loginPlatform })
      if (!res.ok) {
        toast.error(res.message)
        return
      }
    } else {
      window.open(`ops-desktop://ui/platform-login/${accountId}/${platform}`, '_blank', 'noopener,noreferrer')
    }
    window.dispatchEvent(new CustomEvent(DESKTOP_LOCAL_SETTINGS_REQUEST, { detail: { panel: 'account-device' } }))
  }

  if (!connection) {
    const loginAction = desktopPresentation && (isToutiao ? canOpenToutiao : canStartConnection) && (
      <Button size="sm" variant="primary" icon={<ExternalLink className="size-3.5" />} onClick={openPlatformLogin}
        aria-label={isToutiao ? '打开头条官方登录页' : '在本机扫码登录'}
        title={isToutiao ? '打开头条官方登录页' : '在本机扫码登录'}
        className={actionsTarget !== undefined ? '!px-2 !text-xs' : undefined}>
        {isToutiao ? (actionsTarget !== undefined ? '登录' : '打开头条官方登录页') : (actionsTarget !== undefined ? '登录' : '在本机扫码登录')}
      </Button>
    )
    const syncAction = <Button size="sm" variant="secondary" disabled title="请先登录并核对平台身份" aria-label="同步平台账号"
      className={actionsTarget !== undefined ? '!px-2 !text-xs' : undefined}>{actionsTarget !== undefined ? '同步' : '同步平台账号'}</Button>
    const actions = actionsTarget !== undefined
      ? <div className="flex min-w-0 flex-wrap items-center gap-1">{loginAction}{syncAction}</div>
      : <div className="flex flex-wrap items-center gap-2 pt-1">{loginAction}{syncAction}</div>
    return (
      <Card className={desktopPresentation ? 'desktop-platform-connection @container' : undefined}>
        <CardHeader title="平台登录与同步" desc={`${platformLabel[platform as keyof typeof platformLabel] ?? platform} 登录态保存在本机；登录核验与作品同步是两个独立操作。`} className={desktopPresentation ? 'desktop-platform-connection-header flex-wrap py-4' : undefined} />
        <div className={cn('space-y-2 text-sm leading-relaxed text-mist-600', desktopPresentation ? 'desktop-platform-disconnected p-4 @[640px]:p-5' : 'p-5')}>
          {desktopPresentation && supportsCollection && platformDisabled && (
            <Notice tone="gamboge" data-testid="platform-collection-disabled-notice">{platformDisabled.hint}</Notice>
          )}
          <p>{isToutiao
            ? '头条稳定身份与数据读取能力尚未验证。登录后不会自动同步作品，作品仍通过发布包手动发布。'
            : '尚未连接。登录平台账号后需要本人核对稳定身份；登录不会自动同步历史作品。'} </p>
          <p className="text-mist-400">服务端不会代你登录，也不会保存平台 Cookie 或密码。</p>
          {/* A-05 UA-05-2：评论授权引导文案定稿。不夸大能力：评论读取需由你本人在小红书
              官方客户端完成授权；OPS 不代你登录，也不会自动读取评论。 */}
          <p className="text-xs text-mist-500">评论区读取：需由你本人在小红书官方客户端完成授权后开通；OPS 不会代你登录，也不会自动读取评论。</p>
          {supportsCollection && canManage && !adminOverride && policyQuery.data && (
            <div className="flex flex-wrap items-center gap-3 border-t border-mist-100 pt-3">
              <Switch label="启用本工作区平台数据读取" checked={policyQuery.data.policy.enabled} disabled={busy !== ''}
                onChange={(v) => void saveWorkspacePolicy(v)} />
              <span className="text-sm text-mist-600">{policyQuery.data.policy.enabled ? '已启用：可登录平台账号并发起同步' : '未启用：登录平台账号前需要先开启'}</span>
            </div>
          )}
          {actionsTarget === undefined ? actions : actionsTarget ? createPortal(actions, actionsTarget) : null}
          {!desktopPresentation && <p className="text-xs text-mist-500">请在 OPS 桌面客户端登录平台账号。</p>}
          <p className="text-xs text-mist-500">同步入口会在连接、作品列表能力和服务端验收开关均满足后开放。</p>
          {desktopPresentation && supportsCollection && policyQuery.isError && <p role="alert" className="text-xs text-danger">无法核实工作区平台连接策略，请重试后再登录。</p>}
          {desktopPresentation && supportsCollection && policyQuery.isLoading && <p className="text-xs text-mist-500">正在核实工作区平台连接权限…</p>}
          {desktopPresentation && supportsCollection && !policyQuery.isLoading && policyQuery.data && role === 'editor' && !policyQuery.data.policy.allow_member_connections && <p className="text-xs text-mist-500">工作区尚未允许成员建立本人持有的平台连接，请联系所有者。</p>}
          {desktopPresentation && role === 'viewer' && <p className="text-xs text-mist-500">当前角色为只读，平台登录与修改操作需由工作区所有者或授权成员完成。</p>}
          {desktopPresentation && supportsCollection && !policyQuery.isLoading && !policyQuery.isError && !policyReady && <p className="text-xs text-mist-500">工作区平台数据连接未启用；你仍可使用人工数据回填。</p>}
          {accountStatus === 'disabled' && <p className="text-xs text-gamboge-700">此账号已停用，不能启动平台登录或新的采集。</p>}
        </div>
      </Card>
    )
  }

  const presence = presenceState(connection, now)
  const availability = availabilityLabel[connection.availability]
  const syncReason = (kind: 'account_sync' | 'metrics_refresh'): string | null => {
    if (!supportsCollection) return isToutiao ? TOUTIAO_SYNC_DISABLED_REASON : '该平台暂未开启后台数据同步。'
    if (!desktopPresentation) return '请在 OPS 桌面客户端发起本机平台读取。'
    if (!hasDesktopBridgeMethod('onPlatformIntentResult')) return kind === 'account_sync'
      ? '当前 OPS 桌面客户端不支持账号同步，请重启客户端后重试。'
      : '当前 OPS 桌面客户端不支持指标刷新，请重启客户端后重试。'
    if (adminOverride) return '系统管理员代入工作区时只能查看，不能发起平台读取。'
    if (role === 'viewer') return '当前角色为只读，不能发起平台读取。'
    if (accountStatus !== 'active') return '此账号已停用，不能发起新的平台读取。'
    if (!connection.is_holder) return '请由平台连接保管人在保存登录态的主设备上发起。'
    if (connection.state !== 'active') return '平台连接已暂停或撤销，请先恢复连接。'
    if (connection.availability !== 'ready') return `平台连接状态为“${availability.text}”，请先重新核对登录。`
    // OPT-U06：服务端关闭采集时本机不会发心跳，presence 会离线；必须先说明根因，再判客户端离线。
    if (platformDisabled) return platformDisabled.hint
    if (presence !== 'online') return '保存该平台登录态的本机客户端当前离线。'
    if (policyQuery.isLoading) return '正在核实工作区平台读取权限…'
    if (policyQuery.isError || !policyQuery.data) return '无法核实服务端能力与工作区策略，请重试状态查询。'
    if (!policyQuery.data.global_enabled || !policyQuery.data.policy.enabled) return '服务端或工作区尚未启用平台数据读取。'
    const enabledPlatforms = kind === 'account_sync' ? policyQuery.data.account_sync_platforms : policyQuery.data.metrics_refresh_platforms
    if (!enabledPlatforms?.includes(platform)) {
      if (kind === 'metrics_refresh' && supportsMetrics) return '该平台暂未开启单作品指标刷新，请使用账号同步更新指标。'
      return kind === 'account_sync'
        ? '该平台的账号同步能力尚未通过验收并启用。'
        : '该平台的作品指标刷新能力尚未通过验收并启用。'
    }
    const capability = kind === 'account_sync' ? connection.sync_capabilities?.catalog : connection.sync_capabilities?.metrics
    if (capability !== 'supported') return kind === 'account_sync'
      ? '平台作品列表读取能力尚未核验，暂不能同步账号。'
      : '平台作品指标读取能力尚未核验，暂不能刷新指标。'
    return null
  }
  const accountSyncReason = syncReason('account_sync')
  const metricsRefreshReason = syncReason('metrics_refresh')
  const canOpenPlatform = desktopPresentation && !adminOverride && role !== 'viewer' && accountStatus === 'active' && connection.is_holder
  const operations = operationsQuery.data?.items ?? []
  const activeStatuses = ['queued', 'running', 'paused', 'waiting_budget', 'waiting_device', 'waiting_login']
  const progressOperation = operations.find((item) => activeStatuses.includes(item.status)) ?? operations[0]
  const selectedDetails = detailsOperation?.accountId === accountId
    ? operations.find((item) => item.id === detailsOperation.id) : undefined
  const stageLabel: Record<string, string> = { ...coverageStageLabel, complete: '已结束', queued: '排队中' }
  const operationStatusLabel: Record<string, string> = {
    queued: '排队中', running: '进行中', paused: '已暂停', waiting_budget: '等待读取窗口', waiting_device: '等待本机客户端',
    waiting_login: '等待重新登录', succeeded: '已完成', partial: '部分完成', failed: '失败', canceled: '已取消'
  }
  const progressText = (operation: PlatformSyncOperation) => {
    const counters = operation.counters
    const parts = [
      Number.isFinite(counters.discovered) ? `发现 ${counters.discovered} 篇` : '',
      Number.isFinite(counters.content_received) ? `详情完成 ${counters.content_received} 篇` : '',
      Number.isFinite(counters.metrics_observed) ? `统计观测 ${counters.metrics_observed} 篇` : '',
      Number.isFinite(counters.failed) && counters.failed > 0 ? `未完成 ${counters.failed} 项` : '',
    ].filter(Boolean)
    return parts.join(' · ') || '等待本机执行器回报阶段结果'
  }
  const coverageRows = progressOperation ? operationCoverageRows(progressOperation.coverage) : []
  const hasPartialCoverage = !!progressOperation && (
    progressOperation.status === 'partial' || coverageRows.some(([, coverage]) =>
      coverage.state === 'partial' || coverage.has_more === true || !!coverage.incomplete_reason || !!coverage.reason)
  )
  const hasQueuedContinuation = !!progressOperation && ['queued', 'running'].includes(progressOperation.status) && coverageRows.some(([, coverage]) =>
    coverage.has_more === true || coverage.reason === 'page_budget' || coverage.incomplete_reason === 'page_budget')
  const resumeWithCoverage = hasPartialCoverage && !!progressOperation?.available_actions.includes('resume')
  const displayedOperationStatus = progressOperation
    ? (progressOperation.status === 'succeeded' && hasPartialCoverage ? 'partial' : progressOperation.status)
    : ''
  const terminalIncompleteAccountSync = progressOperation?.kind === 'account_sync' && ['succeeded', 'partial'].includes(progressOperation.status) && hasPartialCoverage
  const platformAccountField = <Field label="平台账号" plain className={desktopPresentation ? 'desktop-platform-field' : undefined}>
    <div className="flex flex-wrap items-center gap-2 text-sm text-mist-700">
      <Badge tone="ink">{connection.external_account_key}</Badge>
      <Badge tone={availability.tone}>{availability.text}</Badge>
      <span className={cn('inline-flex items-center gap-1 text-xs', presence === 'online' ? 'text-ink-600' : 'text-mist-400')}>
        {presence === 'online' ? <Wifi className="size-3.5" /> : <WifiOff className="size-3.5" />}
        {presence === 'online' ? '客户端在线' : presence === 'offline' ? '客户端离线' : '在线状态未知'}
      </span>
    </div>
  </Field>
  const platformProfileField = <Field label="平台资料" plain className={desktopPresentation ? 'desktop-platform-field' : undefined}>
    <div className="text-sm text-mist-600">
      {snapshotQuery.isError && <p role="alert" className="text-danger">平台资料读取失败：{errorMessage(snapshotQuery.error)} <button className="underline" onClick={() => void snapshotQuery.refetch()}>重试资料</button></p>}
      {snapshotQuery.data?.snapshot ? <div className="space-y-1.5">
        {connection.availability !== 'ready' && <p role="status" data-testid="platform-profile-stale-note" className="rounded border border-gamboge-200 bg-gamboge-50 px-2 py-1 text-xs text-gamboge-800">
          当前连接为“{availability.text}”，以下为上次成功核对的最后已知资料，不代表当前登录态。
        </p>}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>{snapshotQuery.data.snapshot.display_name || '平台未提供昵称'}</span>
          {snapshotQuery.data.snapshot.public_account_id && <span className="text-mist-500">公开账号号：{snapshotQuery.data.snapshot.public_account_id}</span>}
          {snapshotQuery.data.snapshot.remote_account_type && <Badge tone="gray">{snapshotQuery.data.snapshot.remote_account_type}</Badge>}
          {snapshotQuery.data.snapshot.verified_type && <Badge tone="ink">{snapshotQuery.data.snapshot.verified_type}</Badge>}
        </div>
        {snapshotQuery.data.snapshot.bio && <p className="max-w-2xl whitespace-pre-wrap break-words text-xs text-mist-500">{snapshotQuery.data.snapshot.bio}</p>}
        {Object.keys(snapshotQuery.data.snapshot.safe_fields ?? {}).length > 0 && <p className="break-words text-xs text-mist-500">
          {Object.entries(snapshotQuery.data.snapshot.safe_fields ?? {}).map(([key, value]) => `${key}：${value}`).join(' · ')}
        </p>}
        {Object.entries(snapshotQuery.data.snapshot.field_states ?? {}).filter(([, state]) => state !== 'present').length > 0 && <p className="text-xs text-mist-500">
          未取得字段：{Object.entries(snapshotQuery.data.snapshot.field_states).filter(([, state]) => state !== 'present').map(([key, state]) => `${key}（${state}）`).join('、')}
        </p>}
        {snapshotQuery.data.snapshot.observed_at && <p className="text-xs text-mist-400">资料核对于 {fmtTime(snapshotQuery.data.snapshot.observed_at)}</p>}
      </div> : snapshotQuery.isLoading ? '正在读取平台资料…' : snapshotQuery.isError ? null : '尚未同步或平台未提供'}
    </div>
  </Field>
  const consentField = <Field label="数据读取同意" plain className={desktopPresentation ? 'desktop-platform-field' : undefined}>
    <div className="text-sm text-mist-600">
      <span className="inline-flex items-center gap-1"><ShieldCheck className="size-3.5" />已同意第 {connection.platform_consent_version} 版说明</span>
      {connection.consented_at && <span className="ml-2 text-mist-400">{fmtTime(connection.consented_at)}</span>}
    </div>
  </Field>
  const autoCollectField = <Field label="自动采集" hint="关闭后不再领取新任务；已领任务按取消处理" className={desktopPresentation ? 'desktop-platform-field' : undefined}>
    <label className="flex items-center gap-2 text-sm text-mist-700">
      <input
        type="checkbox"
        className="accent-ink-600"
        checked={connection.auto_collect}
        disabled={!canManage || busy !== '' || accountStatus !== 'active'}
        title={!canManage ? roleReadOnlyHint.writer : accountStatus !== 'active' ? '账号未启用，暂不能自动采集' : busy !== '' ? '正在处理，请稍候' : undefined}
        onChange={(e) => void patchConnection({
          auto_collect: e.target.checked,
          authorization_revision: connection.authorization_revision,
        }, '自动采集')}
      />
      {connection.auto_collect ? '已开启' : '已关闭'}
    </label>
  </Field>
  const autoAdoptField = <Field label="自动采用（写入正式指标）" hint={autoAdoptDisabledReason()} className={desktopPresentation ? 'desktop-platform-field' : undefined}>
    <label className="flex items-center gap-2 text-sm text-mist-400">
      <input type="checkbox" className="accent-ink-600" checked={connection.auto_adopt} disabled readOnly title={autoAdoptDisabledReason()} />
      {connection.auto_adopt ? '已开启' : '未开启'}
    </label>
  </Field>
  const workspacePolicyField = supportsCollection && canManage && !adminOverride && policyQuery.data && <Field label="工作区平台数据读取" hint="关闭后本工作区不能登录平台账号或发起新的读取" plain className={desktopPresentation ? 'desktop-platform-field' : undefined}>
    <label className="flex items-center gap-2 text-sm text-mist-700">
      <input type="checkbox" className="accent-ink-600" checked={policyQuery.data.policy.enabled} disabled={busy !== ''}
        onChange={(e) => void saveWorkspacePolicy(e.target.checked)} />
      {policyQuery.data.policy.enabled ? '已启用' : '已关闭'}
    </label>
  </Field>
  const lastVerifiedField = <Field label="最近验证" plain className={desktopPresentation ? 'desktop-platform-field' : undefined}>
    <div className="text-sm text-mist-600">{connection.last_verified_at ? fmtTime(connection.last_verified_at) : '尚未验证'}</div>
  </Field>
  const nextDueField = <Field label="下次计划" plain className={desktopPresentation ? 'desktop-platform-field' : undefined}>
    <div className="inline-flex items-center gap-1 text-sm text-mist-600">
      <Clock className="size-3.5" />
      {connection.next_due_at ? fmtTime(connection.next_due_at) : '等待下一轮调度'}
    </div>
  </Field>
  const failureField = connection.failure_count > 0 && <Field label="连续失败" plain className={desktopPresentation ? 'desktop-platform-field' : undefined}>
    <div className="inline-flex items-center gap-1 text-sm text-orange-700">
      <AlertTriangle className="size-3.5" />{connection.failure_count} 次，达到 5 次会暂停自动采集
    </div>
  </Field>
  const commentAuth = commentAuthHint(connection)
  const commentAuthStageLabel: Record<typeof commentAuth.stage, string> = {
    unauthorized: '未授权', authorized: '已授权', restricted: '受限', expired: '已过期', failed: '失败'
  }
  const commentAuthField = <Field label="评论读取授权" plain className={desktopPresentation ? 'desktop-platform-field' : undefined}>
    <div className="inline-flex flex-wrap items-center gap-2 text-sm">
      <Badge tone={commentAuth.tone}>{commentAuthStageLabel[commentAuth.stage]}</Badge>
      <span className="text-mist-600">{commentAuth.text}</span>
    </div>
  </Field>
  const loginAction = canOpenPlatform && <Button size="sm" variant="secondary" icon={<ExternalLink className="size-3.5" />} disabled={busy !== ''}
    onClick={openPlatformLogin} aria-label={connection.availability === 'ready' ? '打开平台后台或重新登录' : '重新登录平台账号'}
    title={connection.availability === 'ready' ? '打开平台后台或重新登录' : '重新登录平台账号'}
    className={actionsTarget !== undefined ? '!px-2 text-xs' : undefined}>
    {actionsTarget !== undefined ? (connection.availability === 'ready' ? '后台' : '重登') : connection.availability === 'ready' ? '打开平台后台 / 重新登录' : '重新登录平台账号'}
  </Button>
  const syncAction = <Button size="sm" variant="primary" icon={<RefreshCw className="size-3.5" />} disabled={busy !== '' || !!accountSyncReason}
    loading={busy === 'account-sync'} onClick={() => void requestAccountSync()} aria-label="同步平台账号"
    className={actionsTarget !== undefined ? '!px-2 !text-xs' : undefined}>
    {actionsTarget !== undefined ? '同步' : '同步平台账号'}
  </Button>
  const refreshAction = <Button size="sm" variant="ghost" icon={actionsTarget !== undefined ? <BarChart3 className="size-3.5" /> : <RefreshCw className="size-3.5" />} disabled={busy !== '' || !!metricsRefreshReason}
    loading={busy === 'metrics-refresh'} onClick={requestMetricsRefresh} aria-label="刷新作品指标"
    title={metricsRefreshReason ?? '刷新作品指标'} className={actionsTarget !== undefined ? '!px-2 !text-xs' : undefined}>
    {actionsTarget !== undefined ? '指标' : '刷新作品指标'}
  </Button>
  const moreAction = <MoreMenu items={[
    { label: '重新核对历史作品', disabled: busy !== '' || !!accountSyncReason, loading: busy === 'account-sync', onClick: () => void requestAccountSync('full_reconcile') }
  ]} className={actionsTarget !== undefined ? 'shrink-0 [&>button]:!px-2 [&>button]:!text-xs' : undefined} />
  const actions = actionsTarget !== undefined
    ? <div className="flex min-w-0 flex-wrap items-center gap-1">{loginAction}{syncAction}{refreshAction}{moreAction}</div>
    : <div className={cn('flex flex-wrap items-center gap-2 border-b border-line/60', desktopPresentation ? 'px-4 py-3 @[640px]:px-5 @[640px]:py-4' : 'px-5 py-4')}>
      {loginAction}{syncAction}{moreAction}{refreshAction}
    </div>
  const renderedActions = actionsTarget === undefined ? actions : actionsTarget ? createPortal(actions, actionsTarget) : null

  return (
    <Card className={desktopPresentation ? 'desktop-platform-connection @container' : undefined}>
      <CardHeader
        title="平台登录与同步"
        desc="只读取本人后台数据；平台会话保存在你自己的电脑上。登录核验不会自动同步作品。"
        className={desktopPresentation ? 'desktop-platform-connection-header flex-wrap py-4' : undefined}
        action={(canManage || connection.is_holder) ? (
          <div className="flex gap-2">
            <Button size="sm" variant="danger" disabled={busy !== ''} onClick={revoke}>撤销连接</Button>
          </div>
        ) : undefined}
      />
      {renderedActions}
      {desktopPresentation && supportsCollection && platformDisabled && <div className="border-b border-line/60 px-5 py-3">
        <Notice tone="gamboge" data-testid="platform-collection-disabled-notice">{platformDisabled.hint}</Notice>
      </div>}
      {desktopPresentation && operationsQuery.isError && <div role="alert" className="border-b border-line/60 px-5 py-3 text-sm text-danger">
        同步进度读取失败：{errorMessage(operationsQuery.error)} <button className="underline" onClick={() => void operationsQuery.refetch()}>重试进度</button>
      </div>}
      {(accountSyncReason || metricsRefreshReason) && <div className={cn('border-b border-line/60 text-xs text-mist-600', desktopPresentation ? 'desktop-platform-connection-notices px-5 py-3.5' : 'space-y-1 bg-mist-50/50 px-5 py-3')}>
        {accountSyncReason && <p>账号同步：{accountSyncReason}</p>}
        {metricsRefreshReason && <p>指标刷新：{metricsRefreshReason}</p>}
      </div>}
      {desktopPresentation && progressOperation && <div className="desktop-platform-connection-progress border-b border-line/60 px-5 py-4" aria-live="polite">
        <div className="flex flex-wrap items-center gap-2 text-sm font-semibold text-mist-800">
          <span>{progressOperation.kind === 'account_sync' ? '账号同步进度' : '指标刷新进度'}</span>
          <Badge tone={displayedOperationStatus === 'succeeded' ? 'ink' : displayedOperationStatus === 'failed' ? 'red' : 'gamboge'}>
            {operationStatusLabel[displayedOperationStatus] ?? displayedOperationStatus}
          </Badge>
          <span className="font-normal text-mist-500">{stageLabel[progressOperation.stage] ?? progressOperation.stage}</span>
          {progressOperation.next_allowed_at && <span className="font-normal text-mist-500">下次可继续 {fmtTime(progressOperation.next_allowed_at)}</span>}
        </div>
        <p className="mt-1 text-xs text-mist-600">{progressText(progressOperation)}</p>
        {/* PB-10：内部错误码要翻成用户能看懂的话，并说清下一步该做什么。 */}
        {progressOperation.last_error?.code && (() => {
          const copy = platformErrorCopy(progressOperation.last_error.code)
          if (!copy) return null
          return (
            <div className="mt-1 text-xs text-gamboge-700" data-testid="platform-operation-error">
              <span className="font-medium">最近状态：{copy.title}</span>
              <span className="ml-1 text-mist-600">{copy.hint}</span>
              {canOpenPlatform && (progressOperation.last_error.code === 'platform_login_required'
                || progressOperation.last_error.code === 'platform_challenge_required'
                || progressOperation.last_error.code === 'platform_session_expired') ? (
                  <button type="button" className="ml-1 text-ink-700 underline" onClick={openPlatformLogin}>重新核对平台登录</button>
                ) : null}
            </div>
          )
        })()}
        <div className="mt-2 flex flex-wrap gap-2">
          {progressOperation.kind === 'account_sync' && <Button size="sm" variant="secondary" onClick={() => setDetailsOperation({ accountId, id: progressOperation.id })}>查看作品同步明细</Button>}
          {progressOperation.available_actions.includes('pause') && <Button size="sm" variant="ghost" disabled={busy !== ''} onClick={() => void actOnOperation(progressOperation, 'pause')}>暂停</Button>}
          {progressOperation.available_actions.includes('resume') && !resumeWithCoverage && <Button size="sm" variant="secondary" disabled={busy !== ''} onClick={() => void actOnOperation(progressOperation, 'resume')}>继续同步</Button>}
          {progressOperation.available_actions.includes('cancel') && <Button size="sm" variant="ghost" disabled={busy !== ''} onClick={() => void actOnOperation(progressOperation, 'cancel')}>取消</Button>}
          {operationsQuery.isFetching && <span className="self-center text-xs text-mist-400">正在更新项目进度</span>}
        </div>
      </div>}
      {desktopPresentation && progressOperation?.kind === 'account_sync' && (coverageRows.length > 0 || progressOperation.status === 'partial') && <section className="desktop-platform-connection-coverage border-b border-line/60 px-5 py-4" aria-label="账号同步采集覆盖" data-testid="platform-sync-coverage">
        <div className="mb-2 text-sm font-semibold text-mist-800">本次采集覆盖</div>
        {coverageRows.length === 0 ? <p className="text-xs text-mist-500">服务端没有返回阶段覆盖明细。</p> : <ul className="space-y-2">
          {coverageRows.map(([stage, coverage]) => {
            const reasons = [...new Set([coverage.incomplete_reason, coverage.reason].filter((reason): reason is string => typeof reason === 'string' && reason.trim() !== ''))]
            const details = [
              typeof coverage.pages_read === 'number' && Number.isFinite(coverage.pages_read) ? `已读取 ${coverage.pages_read} 页` : '',
              typeof coverage.has_more === 'boolean' ? (coverage.has_more ? '还有后续页面' : '没有后续页面') : '',
              typeof coverage.total_count === 'number' && Number.isFinite(coverage.total_count) ? `平台作品 ${coverage.total_count} 篇` : '',
              typeof coverage.discovered === 'number' && Number.isFinite(coverage.discovered) ? `发现 ${coverage.discovered} 篇` : '',
              typeof coverage.succeeded === 'number' && Number.isFinite(coverage.succeeded) ? `完成 ${coverage.succeeded} 项` : '',
              typeof coverage.failed === 'number' && Number.isFinite(coverage.failed) && coverage.failed > 0 ? `失败 ${coverage.failed} 项` : '',
              typeof coverage.pending === 'number' && Number.isFinite(coverage.pending) && coverage.pending > 0 ? `待处理 ${coverage.pending} 项` : '',
              typeof coverage.retryable === 'boolean' ? (coverage.retryable ? '可重试' : '不可直接重试') : '',
              coverage.consistency ? `一致性：${coverage.consistency === 'best_effort' ? '尽力读取' : coverage.consistency.replace(/_/g, ' ')}` : '',
            ].filter(Boolean)
            return <li key={stage} className="rounded-lg border border-mist-200 bg-white/70 px-3 py-2.5 text-xs text-mist-600">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold text-mist-800">{coverageStageLabel[stage] ?? stage.replace(/_/g, ' ')}</span>
                {coverage.state && <Badge tone={coverage.state === 'complete' ? 'ink' : coverage.state === 'partial' ? 'gamboge' : 'gray'}>{coverageStateText(coverage.state)}</Badge>}
              </div>
              {details.length > 0 && <p className="mt-1">{details.join(' · ')}</p>}
              {reasons.map((reason) => <p key={reason} className="mt-1 text-gamboge-700">未完整原因：{coverageReasonText(reason)}</p>)}
              {coverage.state === 'partial' && reasons.length === 0 && <p className="mt-1 text-gamboge-700">此阶段未完成，服务端未提供具体原因。</p>}
            </li>
          })}
        </ul>}
        {hasPartialCoverage && <div className="mt-3 rounded-lg bg-gamboge-50 px-3 py-3 text-xs text-mist-700">
          <p>{hasQueuedContinuation
            ? '后续页面已排队，系统会从保存的进度继续读取；请等待本次操作完成。'
            : resumeWithCoverage
              ? '当前操作可从保存的进度继续，不会重新开始已完成阶段。'
              : terminalIncompleteAccountSync
                ? '本次操作已结束。你可以查看已采集的平台作品，或手动重新核对历史作品；自动采用保持关闭。'
                : '本次覆盖仍有未完成阶段。你可以先查看已采集的平台作品，再根据原因处理。'}</p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Link to={`/a/${accountId}/works?source=platform`} className="text-ink-700 underline underline-offset-2">查看已采集的平台作品</Link>
            {resumeWithCoverage && progressOperation && <Button size="sm" variant="secondary" disabled={busy !== ''} onClick={() => void actOnOperation(progressOperation, 'resume')}>继续同步</Button>}
            {terminalIncompleteAccountSync && <Button size="sm" variant="secondary" disabled={busy !== '' || !!accountSyncReason} loading={busy === 'account-sync'} title={accountSyncReason ?? undefined} onClick={() => void requestAccountSync('full_reconcile')}>重新核对历史作品</Button>}
          </div>
        </div>}
      </section>}
      {desktopPresentation ? (
        <div className="desktop-platform-details">
          <section className="desktop-platform-information-grid" aria-label="连接信息">
            {platformAccountField}{platformProfileField}{consentField}{commentAuthField}{lastVerifiedField}
          </section>
          <section className="desktop-platform-collection" aria-label="采集设置">
            <div className="desktop-platform-collection-grid">{autoCollectField}{autoAdoptField}{workspacePolicyField}</div>
            <div className={cn('desktop-platform-schedule-grid', connection.failure_count === 0 && 'desktop-platform-schedule-single')}>{nextDueField}{failureField}</div>
          </section>
        </div>
      ) : <div className="grid gap-4 p-5 sm:grid-cols-2">
        {platformAccountField}{platformProfileField}{consentField}{commentAuthField}{autoCollectField}{autoAdoptField}{workspacePolicyField}{lastVerifiedField}{nextDueField}{failureField}
      </div>}

      {selectedDetails && <PlatformSyncDetails key={`${accountId}:${selectedDetails.id}`} accountId={accountId} operation={selectedDetails} onClose={() => setDetailsOperation(null)} />}
      <div className={cn('border-t border-line/60', desktopPresentation ? 'desktop-platform-observations px-5 py-4' : 'px-5 py-4')}>
        <div className="mb-2 text-sm font-semibold text-mist-700">最近观测</div>
        {observations.length === 0 ? (
          <p className="text-sm text-mist-400">还没有观测记录。采集到数据后会显示在这里，需要你逐条确认才写入正式指标。</p>
        ) : (
          <ul className="space-y-2">
            {observations.slice(0, 8).map((o) => (
              <li key={o.id} className="flex flex-wrap items-center gap-2 text-sm text-mist-600">
                <Badge tone={o.quality_state === 'valid' ? 'ink' : o.quality_state === 'rejected' ? 'red' : 'gamboge'}>
                  {qualityLabel[o.quality_state]}
                </Badge>
                <span className="text-mist-500">{o.external_id ?? '账号级'}</span>
                <span className="text-mist-400">{fmtTime(o.as_of_at ?? o.observed_at)}</span>
                <span className="text-mist-400">
                  {Object.entries(o.values).map(([key, v]) => `${key}=${v.value}（${unitLabel[v.unit] ?? v.unit}）`).join('，')}
                </span>
                {o.quality_state === 'needs_confirmation' && canConfirmObservations && (
                  <Button size="sm" variant="ghost" disabled={busy === o.id} onClick={() => void confirmOne(o.id)}>
                    确认这一条
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {observationError && <div role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-xs text-danger"><span>观测记录读取失败：{observationError}</span><Button size="sm" variant="ghost" disabled={busy !== ''} onClick={() => void load()}>重试</Button></div>}
        <p className="mt-3 text-xs text-mist-400">
          单位“口径不明”的字段（例如小红书的观看、公众号的阅读）在平台确认是人数还是次数之前只存观测，不计入正式统计。
        </p>
      </div>
    </Card>
  )
}
