import { Check, ChevronDown, LoaderCircle, SkipForward, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { AgentAction, AgentPlan, AgentToolCall } from '@/lib/agent'
import { buildRunTimeline, formatDuration } from '@/lib/agent-ui.js'
import { WindowBadge } from './browser-window/WindowBadge'

type WindowProjection = { id?: string; window_id?: string; ordinal?: number; label?: string }
type TimelineObject = { id: string; label: string; domain?: string }
type TimelineRow = {
  id: string
  title: string
  count: number
  status: string
  durationMs: number
  objects: TimelineObject[]
  window?: WindowProjection
  defaultOpen?: boolean
}
type TimelineGroup = { window: WindowProjection; status: string; rows: TimelineRow[] }
type TimelineView = {
  title: string
  status: string
  durationMs: number
  objects: number
  rows: TimelineRow[]
  groups?: TimelineGroup[]
  multiWindow?: boolean
}

function stepStateIcon(status: string) {
  if (status === 'running' || status === 'in_progress') {
    return <LoaderCircle className="size-3.5 shrink-0 animate-spin text-ink-500" aria-label="进行中" />
  }
  if (status === 'failed') return <X className="size-3.5 shrink-0 text-danger" aria-label="失败" />
  if (status === 'skipped') return <SkipForward className="size-3.5 shrink-0 text-mist-500" aria-label="已跳过" />
  return <Check className="size-3.5 shrink-0 text-success" aria-label="完成" />
}

// FN-03 / R8 / R9：运行轨迹是业务步骤组，不是思维链；成功折叠、失败展开，不展示工具参数。
export function AgentRunTimeline({ toolCalls, actions, plan, runId }: {
  toolCalls: AgentToolCall[]
  actions: AgentAction[]
  plan?: AgentPlan | null
  runId: string
}) {
  const timeline = useMemo(() => buildRunTimeline({ plan, toolCalls, actions }) as TimelineView | null, [plan, toolCalls, actions])
  const [open, setOpen] = useState<boolean | null>(null)
  if (!timeline) return null
  const expanded = open === null ? timeline.status !== 'done' : open
  const id = `agent-run-timeline-${runId}`
  const groups = timeline.groups || []
  const showGroups = !!timeline.multiWindow && groups.length > 1
  const looseRows = showGroups ? timeline.rows.filter((row) => !row.window) : []

  const renderRow = (row: TimelineRow, index: number) => <div key={row.id} className="desktop-agent-timeline-row" data-status={row.status} data-window-id={row.window?.id || row.window?.window_id || ''}>
    <span className="desktop-agent-timeline-index" aria-hidden="true">{index + 1}</span>
    {row.window && <WindowBadge compact ordinal={row.window.ordinal} label={row.window.label} name={row.window.label} status={row.status} />}
    {stepStateIcon(row.status)}
    <span className="desktop-agent-timeline-title">{row.title}</span>
    {row.count > 0 && <span className="desktop-agent-timeline-count">{row.count} 项</span>}
    {row.durationMs > 0 && row.status !== 'running' && <span className="desktop-agent-timeline-time">{formatDuration(row.durationMs)}</span>}
    <span className="desktop-agent-timeline-state" data-status={row.status}>
      {{ running: '进行中', done: '完成', failed: '失败', waiting: '待你处理', pending: '未开始', completed: '完成', skipped: '已跳过', in_progress: '进行中', waiting_user: '待你处理' }[row.status] || row.status}
    </span>
    {expanded && row.objects.length > 0 && <span className="desktop-agent-timeline-objects">
      {row.objects.map((object) => <span key={`${object.domain || ''}:${object.id}`} className="desktop-agent-timeline-object">{object.label}</span>)}
    </span>}
  </div>

  return <div className={`desktop-agent-timeline is-${timeline.status}`}>
    <button type="button" className="desktop-agent-timeline-head" aria-expanded={expanded} aria-controls={id}
      onClick={() => setOpen((value) => !(value === null ? timeline.status !== 'done' : value))}>
      {timeline.status === 'running' ? <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />
        : <ChevronDown className={`size-4 ${expanded ? '' : '-rotate-90'}`} aria-hidden="true" />}
      <span>{timeline.title}</span>
      {timeline.status === 'failed' && <em>有失败步骤</em>}
      {timeline.status === 'waiting' && <em>待你处理</em>}
    </button>
    <div id={id} aria-hidden={!expanded} className={`desktop-agent-timeline-body ${expanded ? 'is-open' : ''}`}>
      <div className="desktop-agent-timeline-inner">
        {showGroups ? <>
          {groups.map((group) => <div key={group.window.id || group.window.window_id || group.window.label} className="desktop-agent-timeline-window-group" data-testid="bwin-timeline-group">
            <div className="desktop-agent-timeline-group-head" data-testid="bwin-timeline-group-head">
              {stepStateIcon(group.status)}
              <WindowBadge ordinal={group.window.ordinal} label={group.window.label} name={group.window.label} status={group.status} />
            </div>
            {group.rows.map(renderRow)}
          </div>)}
          {looseRows.map(renderRow)}
        </> : timeline.rows.map(renderRow)}
      </div>
    </div>
  </div>
}