// DEV-DC05-R5（docs/45 §8.3.D / §6.4 / 附录 C / §8.8）：手机操作确认卡。
// 服务端卡片视图/摘要只读本组件 props；approval_hash 仅用于确认请求体，
// 不进入 DOM 文本、不写日志。命令状态由 useDeviceCommands 按 card_id 匹配轮询，
// 服务端是单一真相，前端不本地乐观改终态。
import { useEffect, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import {
  deviceApi,
  deviceErrorHint,
  DEVICE_ERROR_HINTS,
  fetchDeviceSnapshot,
  type DeviceCommandView,
  type DeviceErrorCode,
} from '@/lib/device-api'
import { useDeviceCommands } from '@/lib/use-device'
import '@/styles/device-card.css'

/** §8.3.D 卡片视图字段（服务端下发；approval_hash 除外，凭据不进 DOM）。 */
export type DeviceActionCardView = {
  card_id: string
  summary: string
  device_name: string
  platform: string
  short_id: string
  reason: string
  preview_snapshot_id: string | null
  state: string
  error_code: string | null
  error_message: string | null
  post_snapshot_id: string | null
  approval_hash: string
}

type ResolvedState =
  | 'pending'
  | 'executing'
  | 'succeeded'
  | 'failed'
  | 'cancelled'
  | 'expired'
  | 'unknown'

const EXECUTING_STATES = new Set(['queued', 'dispatched', 'executing'])

function resolveState(view: DeviceActionCardView, command?: DeviceCommandView): ResolvedState {
  const raw = command?.state || view.state
  if (EXECUTING_STATES.has(raw)) return 'executing'
  if (raw === 'succeeded') return 'succeeded'
  if (raw === 'failed') return 'failed'
  // agent_action 的终态枚举没有 cancelled：用户取消/人工接管取消待确认卡都落 rejected，
  // 卡片统一显示「已取消」（服务端 loadDeviceCard 同样把 rejected 投影为 cancelled）。
  if (raw === 'cancelled' || raw === 'rejected') return 'cancelled'
  if (raw === 'expired') return 'expired'
  if (raw === 'unknown_outcome' || raw === 'timeout') return 'unknown'
  return 'pending'
}

const STATE_LABEL: Record<ResolvedState, string> = {
  pending: '待确认',
  executing: '执行中',
  succeeded: '已执行',
  failed: '失败',
  cancelled: '已取消',
  expired: '已过期',
  unknown: '结果未知',
}

function platformLabel(platform: string): string {
  if (platform === 'android') return 'Android'
  if (platform === 'ios') return 'iOS'
  return platform
}

function errorText(code: string | null, message: string | null): string {
  if (!code) return message ?? ''
  return DEVICE_ERROR_HINTS[code as DeviceErrorCode] ?? message ?? ''
}

function formatClock(iso?: string): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
}

export function DeviceActionCard({ view, runId, onRefresh }: {
  view: DeviceActionCardView
  runId: string
  onRefresh?: () => Promise<unknown> | void
}) {
  const { conversationId } = useParams<{ conversationId?: string }>()
  // 命令状态 1s 轮询；终态卡片停止轮询。
  const active = view.state === 'pending' || view.state === 'executing'
  const { byCardId } = useDeviceCommands(conversationId ?? '', active)
  const command = byCardId[view.card_id]

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [localState, setLocalState] = useState<ResolvedState | null>(null)
  const [enlarged, setEnlarged] = useState(false)

  const resolved: ResolvedState = localState ?? resolveState(view, command)

  // 缩略图 objectURL：替换/卸载时 revoke，避免 blob 泄漏。
  const objectUrls = useRef<Map<string, string>>(new Map())
  const [previewUrl, setPreviewUrl] = useState('')
  const [postUrl, setPostUrl] = useState('')

  const postSnapshotId = command?.post_snapshot_id ?? view.post_snapshot_id
  useEffect(() => {
    let alive = true
    const load = async (snapshotId: string | null, setter: (url: string) => void) => {
      if (!snapshotId) { setter(''); return }
      try {
        const blob = await fetchDeviceSnapshot(snapshotId)
        if (!alive) return
        const previous = objectUrls.current.get(snapshotId)
        if (previous) URL.revokeObjectURL(previous)
        const url = URL.createObjectURL(blob)
        objectUrls.current.set(snapshotId, url)
        setter(url)
      } catch {
        if (alive) setter('')
      }
    }
    void load(view.preview_snapshot_id, setPreviewUrl)
    void load(postSnapshotId, setPostUrl)
    return () => {
      alive = false
      objectUrls.current.forEach((url) => URL.revokeObjectURL(url))
      objectUrls.current.clear()
    }
  }, [view.preview_snapshot_id, postSnapshotId])

  // request_id v4 生成一次，重试复用（同 request_id 服务端幂等）。
  const requestIdRef = useRef('')

  const confirm = async () => {
    if (busy || resolved !== 'pending') return
    setBusy(true)
    setError('')
    try {
      if (!requestIdRef.current) requestIdRef.current = crypto.randomUUID()
      await deviceApi.confirmCommand({
        run_id: runId,
        request_id: requestIdRef.current,
        card_id: view.card_id,
        approval_hash: view.approval_hash,
      })
      await onRefresh?.()
    } catch (e) {
      setError(deviceErrorHint(e))
    } finally {
      setBusy(false)
    }
  }

  const cancel = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await deviceApi.cancelCommandCard(view.card_id)
      setLocalState('cancelled')
      await onRefresh?.()
    } catch (e) {
      setError(deviceErrorHint(e))
    } finally {
      setBusy(false)
    }
  }

  const failedMessage = errorText(command?.error_code ?? view.error_code, command?.error_message ?? view.error_message)
  const terminal = resolved === 'succeeded' || resolved === 'failed' || resolved === 'cancelled'
    || resolved === 'expired' || resolved === 'unknown'

  return <section className="device-action-card" data-testid="device-action-card">
    <header className="device-action-card-head">
      <h3 className="device-action-card-title">手机操作确认</h3>
      <span
        className="device-action-card-state"
        data-testid="device-action-card-state"
        data-state={resolved}
        role="status"
      >
        {STATE_LABEL[resolved]}
      </span>
    </header>

    <div className="device-action-card-meta">
      <span className="device-action-card-platform">
        <span className="device-action-card-platform-dot" data-platform={view.platform} aria-hidden="true" />
        {platformLabel(view.platform)}
      </span>
      <span>{view.device_name}</span>
      {view.short_id && <span>· {view.short_id}</span>}
    </div>

    {view.summary && <p className="device-action-card-summary">{view.summary}</p>}
    {view.reason && <p className="device-action-card-reason">原因：{view.reason}</p>}

    {(previewUrl || postUrl) && (
      <div className="device-action-card-media">
        {previewUrl && !enlarged && (
          <img
            className="device-action-card-thumb"
            data-testid="device-action-card-thumb"
            src={previewUrl}
            alt="操作前手机画面预览"
            onClick={() => setEnlarged(true)}
          />
        )}
        {enlarged && previewUrl && (
          <img
            className="device-action-card-thumb-large"
            src={previewUrl}
            alt="操作前手机画面放大预览"
            onClick={() => setEnlarged(false)}
          />
        )}
        {postUrl && resolved === 'succeeded' && (
          <img
            className="device-action-card-post"
            data-testid="device-action-card-post"
            src={postUrl}
            alt="操作后手机画面"
          />
        )}
        <div className="device-action-card-thumb-meta">
          {previewUrl && <span>当时画面</span>}
          {resolved === 'succeeded' && <span>已执行 · {formatClock(command?.updated_at)}</span>}
        </div>
      </div>
    )}

    {resolved === 'failed' && (
      <div className="device-action-card-error" role="alert">
        <span>{failedMessage || '动作没有达到预期结果；请重新观察后再决定。'}</span>
        <span className="device-action-card-error-hint">重新观察后让 AI 再试</span>
      </div>
    )}
    {resolved === 'unknown' && (
      <div className="device-action-card-result" role="alert">
        <span>结果未知，请人工核对手机画面</span>
      </div>
    )}
    {error && <div className="device-action-card-error" role="alert">{error}</div>}

    {!terminal && (
      <footer className="device-action-card-foot">
        <button
          type="button"
          className="device-action-card-btn device-action-card-btn-secondary"
          data-testid="device-action-card-cancel"
          disabled={busy}
          onClick={() => void cancel()}
        >
          取消
        </button>
        <span className="device-action-card-foot-spacer" />
        <button
          type="button"
          className="device-action-card-btn device-action-card-btn-primary"
          data-testid="device-action-card-confirm"
          disabled={busy || resolved !== 'pending'}
          onClick={() => void confirm()}
        >
          {busy || resolved === 'executing' ? '执行中…' : '确认执行'}
        </button>
      </footer>
    )}
  </section>
}
