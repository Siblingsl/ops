// DEV-DC02-R0（docs/45 §8.10 / §7.11）：设备连接器数据钩子与纯函数 phase 派生。
// 服务端租约/命令/卡片状态一律来自服务端接口（单一真相，不本地乐观改终态）；
// 会话状态由主进程事件推送为准；approval_hash 只在确认请求 body 中使用，不写 DOM 文本或日志。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  deviceApi,
  deviceErrorCode,
  DEVICE_POLL_COMMANDS_MS,
  DEVICE_POLL_GRANTS_MS,
  DEVICE_POLL_TARGET_REQUESTS_MS,
  type DeviceCommandView,
  type DeviceGrantView,
  type DeviceTargetRequest,
} from './device-api'
import {
  deviceOnSessionEvent,
  deviceReleaseSession,
  deviceSessionState,
  deviceStartSession,
} from './device-bridge'
import type {
  DeviceEmbedMode,
  DeviceSessionEvent,
  DeviceSessionStateResult,
} from './desktop-presentation'

// ---------------------------------------------------------------------------
// DevicePicker 去重：同一 request_id 只弹一次（sessionStorage 键 §8.10 契约）。
// ---------------------------------------------------------------------------

const PICKER_SEEN_PREFIX = 'ops.device.pickerSeen.'

export function pickerSeenKey(requestId: string): string {
  return `${PICKER_SEEN_PREFIX}${requestId}`
}

function readStorage(): Storage | null {
  return typeof window !== 'undefined' ? window.sessionStorage : null
}

export function isPickerSeen(requestId: string, storage?: Storage): boolean {
  const store = storage ?? readStorage()
  if (!store) return false
  return store.getItem(pickerSeenKey(requestId)) === '1'
}

export function markPickerSeen(requestId: string, storage?: Storage): void {
  const store = storage ?? readStorage()
  store?.setItem(pickerSeenKey(requestId), '1')
}

// ---------------------------------------------------------------------------
// 纯函数：deriveDevicePhase（§8.10 八级短路规则，无副作用，可单测）
// ---------------------------------------------------------------------------

export type DevicePhase =
  | 'observing'
  | 'acting'
  | 'waiting_confirmation'
  | 'human_owned'
  | 'stopping'
  | 'disconnected'
  | 'no_vision'

export type DevicePhaseInput = {
  /** 当前最新活动/待确认租约（无则 null）。 */
  grant: DeviceGrantView | null
  /** 会话命令视图（供 acting / 后截图判定）。 */
  commands: DeviceCommandView[]
  /** 存在待确认卡（pending 卡片）。 */
  cardPending: boolean
  /** 主进程推送的会话状态（无会话则 null）。 */
  sessionState: DeviceSessionStateResult | null
  /** 当前模型是否支持看图。 */
  modelVisionOk: boolean
  /** 用户本地动作记录：人工接管 / 停止；切会话清零。 */
  lastUserAction: 'handoff' | 'stop' | null
  /** 租约设备在本机 deviceList() 找不到（如授权来自另一台电脑/已拔线）。 */
  deviceMissing: boolean
}

export type DevicePhaseResult = {
  phase: DevicePhase | null
  label: string
  detail: string
  colorToken: string
}

const DEVICE_PHASE_META: Record<DevicePhase, { label: string; detail: string; colorToken: string }> = {
  observing: { label: '观察中', detail: 'AI 正在查看手机画面，不会点击。', colorToken: '--ops-accent' },
  acting: { label: '正在操作', detail: 'AI 正在执行一条已确认的动作。', colorToken: '--ops-accent' },
  waiting_confirmation: { label: '等待你确认', detail: '对话里有一张手机操作确认卡等待你逐张确认。', colorToken: '--ops-confirm' },
  human_owned: { label: '已由你接管', detail: 'AI 已停止操作，你可以直接操作手机画面。', colorToken: '--ops-muted' },
  stopping: { label: '正在停止', detail: '正在撤销授权并停止 AI 操作。', colorToken: '--ops-muted' },
  disconnected: { label: '连接已断开', detail: '手机已断开，请重新连接数据线后刷新。', colorToken: '--ops-danger' },
  no_vision: { label: '当前模型不能看图', detail: '请切换支持看图的模型后再让 AI 操作手机。', colorToken: '--ops-confirm' },
}

const EMPTY_PHASE: DevicePhaseResult = { phase: null, label: '', detail: '', colorToken: '' }

function phaseResult(phase: DevicePhase): DevicePhaseResult {
  const meta = DEVICE_PHASE_META[phase]
  return { phase, label: meta.label, detail: meta.detail, colorToken: meta.colorToken }
}

/**
 * 按 §8.10 优先级从高到低逐条短路：
 * 1. modelVisionOk === false → no_vision
 * 2. deviceMissing → disconnected
 * 3. 会话 disconnected/ended 且存在 pending/active 租约 → disconnected
 * 4. 租约 revoking：lastUserAction === 'stop' → stopping；否则（人工接管）→ human_owned
 * 5. 无 pending/active 租约：lastUserAction === 'handoff' 且会话 live → human_owned；否则空态
 * 6. 存在待确认卡 → waiting_confirmation
 * 7. 存在 queued/dispatched 命令或 executing 卡片 → acting
 * 8. 租约 active → observing
 */
export function deriveDevicePhase(input: DevicePhaseInput): DevicePhaseResult {
  const { grant, commands, cardPending, sessionState, modelVisionOk, lastUserAction, deviceMissing } = input
  const hasActiveOrPendingGrant = !!grant && (grant.state === 'pending' || grant.state === 'active')
  const disconnectedSession = !!sessionState && (sessionState.state === 'disconnected' || sessionState.state === 'ended')

  if (modelVisionOk === false) return phaseResult('no_vision')
  if (deviceMissing) return phaseResult('disconnected')
  if (disconnectedSession && hasActiveOrPendingGrant) return phaseResult('disconnected')
  if (grant && grant.state === 'revoking') {
    return phaseResult(lastUserAction === 'stop' ? 'stopping' : 'human_owned')
  }
  if (!hasActiveOrPendingGrant) {
    if (lastUserAction === 'handoff' && sessionState?.state === 'live') return phaseResult('human_owned')
    return EMPTY_PHASE
  }
  if (cardPending) return phaseResult('waiting_confirmation')
  const inFlight = commands.some(
    (command) => command.state === 'queued' || command.state === 'dispatched' || command.state === 'executing',
  )
  if (inFlight) return phaseResult('acting')
  if (grant.state === 'active') return phaseResult('observing')
  return EMPTY_PHASE
}

// ---------------------------------------------------------------------------
// Hooks（轮询间隔与 §7.11.A 对照表一致）
// ---------------------------------------------------------------------------

/** 能力投影：挂载 1 次 + 窗口 focus 时 1 次（§8.10）。 */
export function useDeviceCapabilities() {
  const [state, setState] = useState<{
    loading: boolean
    available: boolean
    reason: string
    modelVisionOk: boolean
    connectedDevices: number
    runtimeState: string
  }>({ loading: true, available: false, reason: '', modelVisionOk: false, connectedDevices: 0, runtimeState: 'unknown' })

  const load = useCallback(async () => {
    try {
      const caps = await deviceApi.capabilities()
      setState({
        loading: false,
        available: caps.available,
        reason: caps.reason ?? '',
        modelVisionOk: caps.model_vision_ok,
        connectedDevices: caps.connected_devices,
        runtimeState: caps.runtime_state,
      })
    } catch (e) {
      // 服务端 flag 关闭时 capabilities 返回 409 agent_feature_unavailable；保留 reason 供关闭态判定，
      // 避免离线/无权限与「尚未启用」混为一谈。
      const code = deviceErrorCode(e)
      setState((prev) => ({ ...prev, loading: false, available: false, reason: code || prev.reason }))
    }
  }, [])

  useEffect(() => {
    let alive = true
    void load()
    const refresh = () => { if (alive) void load() }
    window.addEventListener('focus', refresh)
    return () => { alive = false; window.removeEventListener('focus', refresh) }
  }, [load])

  return state
}

/** 目标请求：1.5s 轮询；同一 request_id 只弹一次（pickerSeen sessionStorage 去重）。 */
export function usePendingTargetRequests(conversationId: string, enabled: boolean) {
  const [pendingRequest, setPendingRequest] = useState<DeviceTargetRequest | null>(null)

  useEffect(() => {
    if (!enabled || !conversationId) {
      setPendingRequest(null)
      return
    }
    let cancelled = false
    const load = async () => {
      try {
        const res = await deviceApi.listPendingTargetRequests(conversationId)
        const next = (res.requests ?? [])[0] ?? null
        if (next && !isPickerSeen(next.request_id)) markPickerSeen(next.request_id)
        if (!cancelled) setPendingRequest(next && !isPickerSeen(next.request_id) ? next : null)
      } catch {
        // 轮询失败保留上一次状态；下一轮重试
      }
    }
    void load()
    const timer = window.setInterval(load, DEVICE_POLL_TARGET_REQUESTS_MS)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [conversationId, enabled])

  return { pendingRequest }
}

/** 会话租约：1.5s 轮询；grant 为当前最新活动/待确认租约。 */
export function useConversationGrants(conversationId: string, enabled: boolean) {
  const [grants, setGrants] = useState<DeviceGrantView[]>([])

  useEffect(() => {
    if (!enabled || !conversationId) {
      setGrants([])
      return
    }
    let cancelled = false
    const load = async () => {
      try {
        const res = await deviceApi.listGrants(conversationId)
        if (!cancelled) setGrants(res.grants ?? [])
      } catch {
        // 轮询失败保留上一次状态；下一轮重试
      }
    }
    void load()
    const timer = window.setInterval(load, DEVICE_POLL_GRANTS_MS)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [conversationId, enabled])

  const grant = grants[0] ?? null
  return { grant, grants }
}

/** 命令状态：active 时 1s 轮询；byCardId 供确认卡取状态/后截图，latest 为最新一条。 */
export function useDeviceCommands(conversationId: string, active: boolean) {
  const [commands, setCommands] = useState<DeviceCommandView[]>([])

  useEffect(() => {
    if (!active || !conversationId) {
      setCommands([])
      return
    }
    let cancelled = false
    const load = async () => {
      try {
        const res = await deviceApi.listCommands(conversationId)
        if (!cancelled) setCommands(res.commands ?? [])
      } catch {
        // 轮询失败保留上一次状态；下一轮重试
      }
    }
    void load()
    const timer = window.setInterval(load, DEVICE_POLL_COMMANDS_MS)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [conversationId, active])

  const byCardId: Record<string, DeviceCommandView> = {}
  for (const command of commands) byCardId[command.card_id] = command
  const latest = commands[0] ?? null
  return { byCardId, latest }
}

/** 卸载/切设备时释放本窗口 viewer 引用；不杀进程（进程由主进程 §7.3 规则回收）。 */
export async function releaseTrackedDeviceSession(sessionId: string | null): Promise<void> {
  if (!sessionId) return
  await deviceReleaseSession(sessionId)
}

/**
 * 设备会话：挂载调 deviceStartSession（幂等）；卸载/切设备调 deviceReleaseSession；
 * 订阅 deviceOnSessionEvent。embedMode 由 DeviceEmbed 消费（component/iframe 兜底），
 * 这里保留签名透传，不重复起会话。
 */
export function useDeviceSession(deviceKey: string, embedMode?: DeviceEmbedMode) {
  void embedMode
  const [session, setSession] = useState<{
    sessionId: string
    embedUrl: string
    wsUrl: string
    healthUrl: string
    sessionState: DeviceSessionStateResult | null
  }>({ sessionId: '', embedUrl: '', wsUrl: '', healthUrl: '', sessionState: null })
  const releaseRef = useRef<string | null>(null)

  const start = useCallback(async () => {
    if (!deviceKey) return
    const res = await deviceStartSession(deviceKey, {})
    if (res.ok) {
      releaseRef.current = res.sessionId
      setSession({
        sessionId: res.sessionId,
        embedUrl: res.embedUrl,
        wsUrl: res.wsUrl,
        healthUrl: res.healthUrl,
        sessionState: { ok: true, state: 'connecting' },
      })
      // 复用主进程已存在的会话时不会再有 live 事件推送，需主动查询当前状态，
      // 否则 UI 永远停在 connecting，人工接管后的 human_owned 判定也会失效。
      void deviceSessionState(res.sessionId).then((st) => {
        if (!st.ok || !st.state) return
        setSession((prev) => (prev.sessionId === res.sessionId ? { ...prev, sessionState: st } : prev))
      })
    }
  }, [deviceKey])

  useEffect(() => {
    void start()
    const refreshAfterRestart = (expectedSessionId: string, state: DeviceSessionStateResult, attempt = 0) => {
      if (!deviceKey || attempt > 8) return
      // 主进程断线自愈会重启 phonebeam 并分配新端口，sessionId 仍按设备固定；
      // 这里重新取一次会话信息刷新 embedUrl/wsUrl/healthUrl，避免 iframe 留在旧端口死链。
      // live 事件可能早于下一次设备发现（lastDevices 缓存短暂缺少该设备），失败时短暂重试。
      void deviceStartSession(deviceKey, {}).then((res) => {
        if (!res.ok) {
          window.setTimeout(() => refreshAfterRestart(expectedSessionId, state, attempt + 1), 600)
          return
        }
        releaseRef.current = res.sessionId
        setSession((prev) => (prev.sessionId === expectedSessionId
          ? { ...prev, sessionId: res.sessionId, embedUrl: res.embedUrl, wsUrl: res.wsUrl, healthUrl: res.healthUrl, sessionState: state }
          : prev))
      })
    }
    const unsub = deviceOnSessionEvent((event: DeviceSessionEvent) => {
      if (event.sessionId && event.state) {
        const state = event.state
        setSession((prev) => (prev.sessionId === event.sessionId ? { ...prev, sessionState: state } : prev))
        if (state.state === 'live' && event.sessionId) refreshAfterRestart(event.sessionId, state)
      }
    })
    return () => {
      unsub()
      void releaseTrackedDeviceSession(releaseRef.current)
      releaseRef.current = null
    }
  }, [deviceKey, start])

  const reload = useCallback(async () => {
    await releaseTrackedDeviceSession(releaseRef.current)
    releaseRef.current = null
    await start()
  }, [start])

  return {
    sessionId: session.sessionId,
    embedUrl: session.embedUrl,
    wsUrl: session.wsUrl,
    healthUrl: session.healthUrl,
    sessionState: session.sessionState,
    reload,
  }
}

/** phase 派生钩子：输入变化时重算 deriveDevicePhase（纯函数，无副作用）。 */
export function useDevicePhase(input: DevicePhaseInput): DevicePhaseResult {
  return useMemo(() => deriveDevicePhase(input), [input])
}
