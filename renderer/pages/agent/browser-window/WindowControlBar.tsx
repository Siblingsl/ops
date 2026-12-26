import { ArrowLeft, Hand, Handshake, RefreshCw, Square } from 'lucide-react'
import { useState } from 'react'
import { post } from '@/lib/api'
import type { ControlState, SandboxStatus } from '../../../../shared/browser-window'
import { WINDOW_COPY, windowErrorCopy } from '../../../../shared/browser-window-copy'
import { WindowBadge } from './WindowBadge'

export interface WindowControlInfo {
  id: string
  ordinal?: number
  name: string
  label?: string
  title?: string
  url?: string
  sandboxStatus?: SandboxStatus
  controlState?: ControlState
  epoch?: number
}

export interface WindowControlBarProps {
  windowInfo: WindowControlInfo
  currentStep?: string
  activeWindows?: { ordinal: number; label?: string }[]
  externalCountdownSeconds?: number | null
  runId?: string
  onBack?: () => void
  onRefresh?: () => void
  onTakeover?: () => void | Promise<void>
  onHandback?: () => void | Promise<void>
  onStop?: () => void | Promise<void>
}

function domainOf(url?: string) {
  if (!url) return ''
  try { return new URL(url).hostname.replace(/^www\./, '') } catch { return '' }
}

/** R14：单窗顶部控制条（36px）；接管/交还/停止走用户侧 HTTP API，无窗口控制时不渲染。 */
export function WindowControlBar({
  windowInfo, currentStep = '', activeWindows, externalCountdownSeconds, runId,
  onBack, onRefresh, onTakeover, onHandback, onStop,
}: WindowControlBarProps) {
  const [busy, setBusy] = useState<'' | 'takeover' | 'handback' | 'stop'>('')
  const [error, setError] = useState('')
  const ordinal = windowInfo.ordinal || 1
  const label = windowInfo.label || `#${ordinal} ${windowInfo.name}`
  const domain = domainOf(windowInfo.url)
  const operatingList = (activeWindows?.length ? activeWindows : [{ ordinal, label }]).map((item) => `#${item.ordinal}`).join('、')
  const current = currentStep ? `当前：${currentStep.startsWith('#') ? currentStep : `#${ordinal} ${currentStep}`}` : ''
  const userOwned = windowInfo.controlState === 'user_controlled'
  const statusLine = windowInfo.controlState === 'awaiting_takeover'
    ? `窗口 #${ordinal} 等待你确认 · 接管中`
    : userOwned ? WINDOW_COPY.takeover_paused
      : `Agent 正在操作 ${operatingList}${current ? ` · ${current}` : ''}`
  const awaiting = windowInfo.controlState === 'awaiting_takeover'

  const run = async (kind: 'takeover' | 'handback' | 'stop') => {
    if (busy) return
    if (kind === 'stop' && typeof window !== 'undefined' && !window.confirm('停止后将中止当前任务，确定停止吗？')) return
    setBusy(kind)
    setError('')
    try {
      if (kind === 'takeover') await (onTakeover ? onTakeover() : post(`/agent/windows/${windowInfo.id}/takeover`, {}))
      else if (kind === 'handback') await (onHandback ? onHandback() : post(`/agent/windows/${windowInfo.id}/handback`, {}))
      else if (onStop) await onStop()
      else if (runId) await post(`/agent/runs/${runId}/cancel`, {})
    } catch (cause) {
      setError(windowErrorCopy((cause as { code?: string } | null)?.code))
    } finally {
      setBusy('')
    }
  }

  return <div className={`bwin-control-bar flex h-9 items-center gap-2 rounded-lg border px-2 text-sm text-mist-700 ${awaiting ? 'border-gamboge-300 bg-gamboge-50' : 'border-ink-200 bg-mist-0'}`}
    data-testid="bwin-control-bar" data-control-state={windowInfo.controlState || 'idle'}>
    {onBack && <button type="button" className="rounded p-1 hover:bg-ink-50" aria-label="返回" title="返回" onClick={onBack}>
      <ArrowLeft className="size-4" aria-hidden="true" />
    </button>}
    <WindowBadge ordinal={ordinal} name={windowInfo.name} label={label} compact
      controlState={windowInfo.controlState} sandboxStatus={windowInfo.sandboxStatus} />
    <div className="min-w-0 flex-1">
      <div className="truncate font-medium text-ink-900">{windowInfo.title || windowInfo.name || label}</div>
      {domain && <div className="truncate text-xs text-mist-500">{domain}</div>}
    </div>
    {externalCountdownSeconds != null && <span className="shrink-0 text-xs text-gamboge-700" data-testid="bwin-external-countdown">
      {WINDOW_COPY.cdp_external_controlling} · 剩余 {Math.max(0, externalCountdownSeconds)} 秒
    </span>}
    <span className="min-w-0 max-w-48 truncate text-xs text-mist-600" data-testid="bwin-control-status">{statusLine}</span>
    {/* 按钮文案：接管窗口 / 交还 AI / 停止任务（WINDOW_COPY 单一事实源） */}
    {onRefresh && <button type="button" className="rounded p-1 hover:bg-ink-50" aria-label="刷新" title="刷新" onClick={onRefresh}>
      <RefreshCw className="size-4" aria-hidden="true" />
    </button>}
    {userOwned
      ? <button type="button" className="inline-flex h-7 items-center gap-1 rounded-md bg-ink-600 px-2 text-xs text-mist-0 disabled:opacity-50"
          data-testid="bwin-control-handback" disabled={!!busy} onClick={() => void run('handback')}>
          <Handshake className="size-3.5" aria-hidden="true" />{WINDOW_COPY.handback_button}
        </button>
      : <button type="button" className="inline-flex h-7 items-center gap-1 rounded-md border border-ink-300 bg-mist-0 px-2 text-xs text-ink-700 disabled:opacity-50"
          data-testid="bwin-control-takeover" disabled={!!busy} onClick={() => void run('takeover')}>
          <Hand className="size-3.5" aria-hidden="true" />{WINDOW_COPY.takeover_button}
        </button>}
    <button type="button" className="ml-auto inline-flex h-7 items-center gap-1 rounded-md border border-danger/40 bg-mist-0 px-2 text-xs text-danger disabled:opacity-50"
      data-testid="bwin-control-stop" disabled={!!busy} onClick={() => void run('stop')}>
      <Square className="size-3.5" aria-hidden="true" />停止任务
    </button>
    {error && <span role="alert" className="shrink-0 text-xs text-danger" data-testid="bwin-control-error">{error}</span>}
  </div>
}