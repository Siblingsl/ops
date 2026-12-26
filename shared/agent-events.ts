import { ApiError, rawRequest } from './api'
import { CLIENT_CLOSED_RETRY_DELAY_MS, isClientClosedRequest } from './agent-stream-retry'
// BW-02（docs/50 §6.3）：AI 浏览器窗口域事件载荷类型，仅类型引用，无运行时副作用。
import type {
  ControlState,
  SandboxStatus,
  WindowAuditKind,
  WindowCommandState,
} from './browser-window'

export interface AgentRunAcceptance {
  run_id: string
  message_id?: string
  events_url: string
  last_event_seq: number
}

export interface AgentRunEnd {
  status: string
  reason?: string
  error_code?: string
}

function eventRequestPath(path: string, afterEventSeq: number) {
  const apiPath = path.startsWith('/api/v1/') ? path.slice('/api/v1'.length) : path
  const [pathname, query = ''] = apiPath.split('?', 2)
  const params = new URLSearchParams(query)
  params.set('after_event_seq', String(afterEventSeq))
  return `${pathname}?${params.toString()}`
}

function waitForActivePage(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const finish = () => {
      if (signal.aborted) {
        cleanup()
        reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
      } else if (document.visibilityState === 'visible' && navigator.onLine) {
        cleanup()
        resolve()
      }
    }
    const cleanup = () => {
      window.clearInterval(timer)
      window.removeEventListener('online', finish)
      document.removeEventListener('visibilitychange', finish)
      signal.removeEventListener('abort', finish)
    }
    const timer = window.setInterval(finish, 1000)
    window.addEventListener('online', finish)
    document.addEventListener('visibilitychange', finish)
    signal.addEventListener('abort', finish)
    finish()
  })
}

/** Opens the private replay stream, reconnecting from the last delivered event sequence. */
export async function streamAgentEvents(path: string, initialAfter: number, options: {
  signal: AbortSignal
  runID: string
  onEvent: (type: string, event: AgentEventEnvelope) => void
  onConnectionState?: (state: 'live' | 'reconnecting' | 'paused') => void
  onResume: () => Promise<{ after: number; ended?: AgentRunEnd }>
}): Promise<AgentRunEnd> {
  let after = initialAfter
  let failures = 0
  let needsSnapshot = !!options.runID
  while (!options.signal.aborted) {
    if (document.visibilityState !== 'visible' || !navigator.onLine) {
      options.onConnectionState?.('paused')
      await waitForActivePage(options.signal)
      const snapshot = await options.onResume()
      if (snapshot.ended) return snapshot.ended
      after = Math.max(after, snapshot.after)
      needsSnapshot = false
    }
    const connection = new AbortController()
    const abortConnection = () => {
      if (document.visibilityState !== 'visible' || !navigator.onLine) connection.abort()
    }
    document.addEventListener('visibilitychange', abortConnection)
    window.addEventListener('offline', abortConnection)
    let clientClosed = false
    try {
      // A recovered view can retain an active run while its cursor already includes run.ended.
      if (needsSnapshot) {
        const snapshot = await options.onResume()
        if (snapshot.ended) return snapshot.ended
        after = Math.max(after, snapshot.after)
        needsSnapshot = false
      }
      const response = await rawRequest('GET', eventRequestPath(path, after), undefined,
        { signal: AbortSignal.any([options.signal, connection.signal]) }, true)
      options.onConnectionState?.('live')
      const reader = response.body?.getReader()
      if (!reader) throw new ApiError(502, 'incomplete_stream', '事件连接没有响应体')
      const decoder = new TextDecoder()
      let buffer = ''
      let completed: AgentRunEnd | undefined
      const handle = (block: string) => {
        if (options.signal.aborted) return
        let id = ''
        let type = 'message'
        let data = ''
        for (const line of block.split('\n')) {
          if (line.startsWith('id:')) id = line.slice(3).trim()
          else if (line.startsWith('event:')) type = line.slice(6).trim()
          else if (line.startsWith('data:')) data += line.slice(5).trimStart()
        }
        if (!data) return
        const envelope = JSON.parse(data) as AgentEventEnvelope
        const seq = envelope.event_seq ?? Number.parseInt(id, 10)
        if (!Number.isFinite(seq) || seq <= after) return
        after = seq
        options.onEvent(type, envelope)
        if (type === 'run.ended' && envelope.run_id === options.runID) completed = (envelope.data ?? {}) as AgentRunEnd
      }
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        buffer = buffer.replaceAll('\r\n', '\n')
        let boundary: number
        while ((boundary = buffer.indexOf('\n\n')) >= 0) {
          handle(buffer.slice(0, boundary))
          buffer = buffer.slice(boundary + 2)
          if (completed) {
            await reader.cancel()
            return completed
          }
        }
      }
      if (buffer.trim()) handle(buffer)
      if (completed) return completed
      failures++
    } catch (error) {
      if (options.signal.aborted) throw options.signal.reason ?? error
      if (connection.signal.aborted) {
        options.onConnectionState?.('paused')
        await waitForActivePage(options.signal)
        const snapshot = await options.onResume()
        if (snapshot.ended) return snapshot.ended
        after = Math.max(after, snapshot.after)
        continue
      }
      if (isClientClosedRequest(error)) {
        // 499 表示这次传输在鉴权完成前被取消（常见于新旧事件流交接）。
        // 它不是业务错误；下一次连接先读快照游标，若 run 已结束则直接收敛。
        clientClosed = true
        needsSnapshot = true
      } else if (error instanceof ApiError && error.status !== 0 && ![502, 503, 504].includes(error.status)) {
        throw error
      }
      failures++
    } finally {
      document.removeEventListener('visibilitychange', abortConnection)
      window.removeEventListener('offline', abortConnection)
    }
    options.onConnectionState?.('reconnecting')
    const baseDelay = clientClosed ? Math.min(CLIENT_CLOSED_RETRY_DELAY_MS * 2 ** Math.min(Math.max(failures - 1, 0), 5), 10_000)
      : failures === 1 ? 0 : Math.min(1000 * 2 ** Math.min(failures - 2, 5), 30_000)
    if (baseDelay > 0) await new Promise<void>((resolve, reject) => {
      const abort = () => {
        window.clearTimeout(timer)
        reject(options.signal.reason ?? new DOMException('Aborted', 'AbortError'))
      }
      const timer = window.setTimeout(() => {
        options.signal.removeEventListener('abort', abort)
        resolve()
      }, baseDelay * (0.8 + Math.random() * 0.4))
      options.signal.addEventListener('abort', abort, { once: true })
    })
  }
  throw options.signal.reason ?? new DOMException('Aborted', 'AbortError')
}

export interface AgentEventEnvelope {
  event_seq: number
  conversation_id: string
  run_id?: string
  type: string
  created_at: string
  data: Record<string, any>
}

// ============================================================================
// BW-02 增量：AI 浏览器窗口域 SSE 事件（docs/50 §6.3）
// 规则：只追加，不修改上方既有事件字段形状；新事件与旧事件走同一序列化管道，
// 不得改变 ack→start→delta→run_status→done 的既有顺序语义。
// ============================================================================

/** §6.3 agent_window_step 载荷：只投影中文步骤标题与摘要，不含参数 JSON/ref 原串。 */
export interface AgentWindowStepEventData {
  window_id: string
  window_label: string
  step_id: string
  tool: string
  title: string
  detail?: string
  status: 'running' | 'ok' | 'failed' | 'skipped'
  started_at: string
  duration_ms: number
  epoch: number
}

/** §6.3 agent_window_status 载荷：右栏状态点、控制条据此更新。 */
export interface AgentWindowStatusEventData {
  window_id: string
  sandbox_status: SandboxStatus
  control_state: ControlState
  epoch: number
}

/** §6.3 agent_window_takeover_requested 载荷：接管卡（验证码/扫码/2FA/风控）。 */
export interface AgentWindowTakeoverRequestedEventData {
  window_id: string
  window_label: string
  reason: string
  instructions: string
  confirm_id: string
}

/** §6.3 agent_window_memory_updated 载荷：上下文页签刷新（不带正文）。 */
export interface AgentWindowMemoryUpdatedEventData {
  window_id: string
  updated_at: string
  has_memory: boolean
}

/** 既有 agent_action 相关事件新增的可选 window 投影（旧端忽略未知字段兼容）。 */
export interface AgentWindowActionProjection {
  id: string
  label: string
  ordinal: number
}

/** 既有 step/timeline 事件新增的可选 window 投影（buildRunTimeline 据此显示徽标）。 */
export interface AgentWindowTimelineProjection {
  window_id: string
  label: string
  ordinal: number
}

/**
 * 清单/信任/发布相关事件载荷预留（docs/50 §6.3 未规定独立 SSE 事件名，
 * 仅定义载荷契约；事件名由 BW-47/BW-49 接线时按契约增量确认，不得在本文件私增 wire 名）。
 */
export interface AgentWindowManifestEventData {
  manifest_id: string
  window_ids: string[]
  item_count: number
  manifest_hash?: string
  expires_at?: string
  phase: 'created' | 'consumed' | 'revoked' | 'rejected'
}

export interface AgentWindowTrustEventData {
  trust_id: string
  conversation_id: string
  window_id: string
  action: 'granted' | 'revoked'
  expires_at?: string
}

export interface AgentWindowPublishEventData {
  action_id: string
  window_id: string
  outcome: 'succeeded' | 'failed' | 'unknown'
  via: 'single' | 'manifest' | 'handoff'
  error_code?: string
  receipt_url?: string
}

/** 窗口域审计事件投影（供审阅抽屉/设置页实时刷新，载荷脱敏）。 */
export interface AgentWindowAuditEventData {
  id: number
  kind: WindowAuditKind
  window_id?: string | null
  action_id?: string | null
  manifest_id?: string | null
  detail: Record<string, unknown>
  created_at: string
}

/** 窗口命令状态变更投影（命令账本状态机，docs/50 §5.5）。 */
export interface AgentWindowCommandEventData {
  command_id: string
  window_id: string
  tool_name: string
  state: WindowCommandState
  epoch: number
  error_code?: string
  error_message?: string
  seq?: number
}

/** docs/50 §6.3 已命名的四个窗口 SSE 事件 type 常量（唯一事实来源）。 */
export const AGENT_WINDOW_SSE_EVENTS = {
  step: 'agent_window_step',
  status: 'agent_window_status',
  takeoverRequested: 'agent_window_takeover_requested',
  memoryUpdated: 'agent_window_memory_updated',
} as const

export type AgentWindowSseEventType =
  (typeof AGENT_WINDOW_SSE_EVENTS)[keyof typeof AGENT_WINDOW_SSE_EVENTS]

