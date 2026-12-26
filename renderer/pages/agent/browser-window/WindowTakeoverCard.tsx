import { useEffect, useState } from 'react'
import { post } from '@/lib/api'
import { WINDOW_COPY, windowErrorCopy } from '../../../../shared/browser-window-copy'
import { WindowBadge } from './WindowBadge'

export interface WindowTakeoverRequest {
  windowId: string
  windowLabel: string
  reason?: string
  instructions?: string
  confirmId?: string
  expiresAt?: string | number
}

type TakeoverPhase = 'pending' | 'user_controlled' | 'handed_back' | 'expired' | 'aborted' | 'dismissed'

export interface WindowTakeoverCardProps {
  request: WindowTakeoverRequest
  runId?: string
  timeoutSeconds?: number
  onTakeover?: () => void | Promise<void>
  onHandback?: () => void | Promise<void>
  onAbort?: () => void | Promise<void>
  onLater?: () => void
  onStateChange?: (phase: TakeoverPhase) => void
}

function initialRemaining(request: WindowTakeoverRequest, timeoutSeconds: number) {
  const expiresAt = request.expiresAt
  const deadline = typeof expiresAt === 'number' ? expiresAt
    : typeof expiresAt === 'string' && !Number.isNaN(Date.parse(expiresAt)) ? Date.parse(expiresAt) : NaN
  if (Number.isFinite(deadline)) return Math.max(0, Math.round((deadline - Date.now()) / 1000))
  return Math.max(0, Math.round(timeoutSeconds))
}

/** R15：接管卡（验证码/扫码/2FA/风控）——倒计时/超时态 + 接管→交还状态同步；接管/交还走用户侧 HTTP API。 */
export function WindowTakeoverCard({
  request, runId, timeoutSeconds = 120, onTakeover, onHandback, onAbort, onLater, onStateChange,
}: WindowTakeoverCardProps) {
  const [phase, setPhase] = useState<TakeoverPhase>(() => initialRemaining(request, timeoutSeconds) <= 0 ? 'expired' : 'pending')
  const [remaining, setRemaining] = useState(() => initialRemaining(request, timeoutSeconds))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const label = request.windowLabel || `#${request.windowId}`
  const title = WINDOW_COPY.takeover_card_title_template.replace('{label}', label)

  useEffect(() => {
    if (phase !== 'pending') return
    if (remaining <= 0) {
      setPhase('expired')
      onStateChange?.('expired')
      return
    }
    const timer = window.setTimeout(() => setRemaining((value) => Math.max(0, value - 1)), 1000)
    return () => window.clearTimeout(timer)
  }, [phase, remaining, onStateChange])

  const leave = (next: TakeoverPhase) => {
    setPhase(next)
    onStateChange?.(next)
  }

  const act = async (kind: 'takeover' | 'handback' | 'abort' | 'later') => {
    if (busy) return
    if (kind === 'later') {
      leave('dismissed')
      onLater?.()
      return
    }
    setBusy(true)
    setError('')
    try {
      if (kind === 'takeover') {
        await (onTakeover ? onTakeover() : post(`/agent/windows/${request.windowId}/takeover`, {}))
        leave('user_controlled')
      } else if (kind === 'handback') {
        await (onHandback ? onHandback() : post(`/agent/windows/${request.windowId}/handback`, {}))
        leave('handed_back')
      } else {
        if (onAbort) await onAbort()
        else if (runId) await post(`/agent/runs/${runId}/cancel`, {})
        leave('aborted')
      }
    } catch (cause) {
      setError(windowErrorCopy((cause as { code?: string } | null)?.code))
    } finally {
      setBusy(false)
    }
  }

  if (phase === 'dismissed') return null
  return <section aria-live="polite" className="bwin-takeover-card rounded-lg border border-gamboge-300 bg-gamboge-50 p-3 text-sm text-ink-900"
    data-testid="bwin-takeover-card" data-phase={phase}>
    <div className="flex flex-wrap items-center gap-2">
      <WindowBadge label={label} status="waiting" />
      <strong data-testid="bwin-takeover-title">{title}</strong>
    </div>
    <p className="mt-1 text-mist-700" data-testid="bwin-takeover-reason">{request.reason || WINDOW_COPY.takeover_reason}</p>
    {request.instructions && <p className="mt-1 text-mist-600" data-testid="bwin-takeover-instructions">{request.instructions}</p>}
    {phase === 'pending' && <p className="mt-1 text-xs text-gamboge-700" data-testid="bwin-takeover-countdown">请在 {remaining} 秒内完成接管</p>}
    {phase === 'user_controlled' && <p className="mt-1 text-xs text-ink-700" data-testid="bwin-takeover-state">{WINDOW_COPY.takeover_paused}</p>}
    {phase === 'handed_back' && <p className="mt-1 text-xs text-success" data-testid="bwin-takeover-state">{WINDOW_COPY.handback_done}</p>}
    {phase === 'aborted' && <p className="mt-1 text-xs text-mist-600" data-testid="bwin-takeover-state">任务已中止</p>}
    {phase === 'expired' && <p className="mt-1 text-xs text-danger" data-testid="bwin-takeover-expired">接管请求已超时，请重新发起或中止任务</p>}
    {error && <p role="alert" className="mt-1 text-xs text-danger" data-testid="bwin-takeover-error">{error}</p>}
    {/* 按钮文案：我来接管 / 暂不处理 / 我已完成并交还 AI / 中止任务 */}
    <div className="mt-2 flex flex-wrap gap-2">
      {phase === 'pending' && <button type="button" className="h-7 rounded-md bg-ink-600 px-2 text-xs text-mist-0 disabled:opacity-50"
        data-testid="bwin-takeover-start" disabled={busy} onClick={() => void act('takeover')}>我来接管</button>}
      {phase === 'pending' && <button type="button" className="h-7 rounded-md border border-ink-200 bg-mist-0 px-2 text-xs text-ink-700"
        data-testid="bwin-takeover-later" disabled={busy} onClick={() => void act('later')}>暂不处理</button>}
      {phase === 'user_controlled' && <button type="button" className="h-7 rounded-md bg-ink-600 px-2 text-xs text-mist-0 disabled:opacity-50"
        data-testid="bwin-takeover-handback" disabled={busy} onClick={() => void act('handback')}>{WINDOW_COPY.takeover_confirm_handback}</button>}
      {['pending', 'user_controlled', 'expired'].includes(phase) && <button type="button"
        className="h-7 rounded-md border border-danger/40 bg-mist-0 px-2 text-xs text-danger disabled:opacity-50"
        data-testid="bwin-takeover-abort" disabled={busy} onClick={() => void act('abort')}>{WINDOW_COPY.takeover_abort_run}</button>}
    </div>
  </section>
}