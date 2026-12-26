import type { ControlState, SandboxStatus } from '../../../../shared/browser-window'
import {
  formatWindowLabel, WINDOW_CONTROL_STATE_COPY, WINDOW_SANDBOX_STATUS_COPY,
} from '../../../../shared/browser-window-copy'

const STEP_COPY: Record<string, string> = {
  running: '进行中', ok: '完成', done: '完成', failed: '失败', error: '异常', skipped: '已跳过', waiting: '待你处理', pending: '未开始',
}

export interface WindowBadgeProps {
  ordinal?: number | null
  name?: string
  label?: string
  status?: string
  controlState?: ControlState
  sandboxStatus?: SandboxStatus
  compact?: boolean
}

/** R8/R11/R17 复用：窗口徽标（#N 名称 + 状态点/中文状态标签），状态色只用既有蓝盘与语义 token。 */
export function WindowBadge({ ordinal, name, label, status, controlState, sandboxStatus, compact = false }: WindowBadgeProps) {
  const base = label || formatWindowLabel(ordinal, name || '未命名窗口')
  const shown = compact && ordinal ? `#${ordinal}` : base
  const stateCopy = controlState ? WINDOW_CONTROL_STATE_COPY[controlState]
    : sandboxStatus ? WINDOW_SANDBOX_STATUS_COPY[sandboxStatus] : STEP_COPY[status || ''] || ''
  const dot = controlState === 'awaiting_takeover' || status === 'waiting' || status === 'pending' ? 'bg-gamboge-400'
    : controlState === 'user_controlled' ? 'bg-ink-300'
      : status === 'failed' || status === 'error' || sandboxStatus === 'error' ? 'bg-danger'
        : status === 'done' || status === 'ok' || status === 'completed' ? 'bg-success'
          : status === 'skipped' || controlState === 'idle' || sandboxStatus === 'stopped' || sandboxStatus === 'hibernated' ? 'bg-mist-400'
            : 'bg-ink-500'
  return <span className="bwin-window-badge inline-flex items-center gap-1 rounded-md border border-ink-200 bg-ink-50 px-1.5 py-0.5 text-xs font-medium text-ink-700"
    data-testid="bwin-window-badge" data-status={status || controlState || sandboxStatus || ''} title={stateCopy ? `${base} · ${stateCopy}` : base}>
    <span className={`size-1.5 shrink-0 rounded-full ${dot}`} aria-hidden="true" />
    <span>{shown}</span>
    {stateCopy && <span className="text-ink-500" data-testid="bwin-window-badge-status">{stateCopy}</span>}
  </span>
}