import { ChevronDown } from 'lucide-react'
import { useState } from 'react'
import { Button } from '@/components/ui'
import type { AgentAction, AgentQuestion } from '@/lib/agent'
import { windowActionMeta } from './WindowActionExtras'

// FN-02：待你处理中心——任务页顶部的统一待处理列表（卡片/问题/权限请求），
// 每条可“定位”到消息并高亮 1.5s；空时不渲染该块；最多 5 条 + 查看全部。
// BW-45：窗口动作按窗口分组（窗口标题+序号+动作数），单张定位操作不变；预留 external_mcp 来源扩展点。
export type PendingWindow = {
  key: string
  label: string
  ordinal?: number
  name: string
}

export type PendingEntry = {
  id: string
  kind: 'action' | 'question'
  label: string
  detail: string
  expired: boolean
  window?: PendingWindow
  /** 预留：BW-58 外部 MCP 确认卡来源（external_mcp）。 */
  source?: string
}

export type PendingGroup = {
  key: string
  label: string
  ordinal?: number
  count: number
  entries: PendingEntry[]
}

export function collectPendingEntries(actions: AgentAction[], questions: AgentQuestion[]): PendingEntry[] {
  const now = Date.now()
  const entries: PendingEntry[] = []
  for (const action of actions) {
    if (action.status !== 'pending' && action.status !== 'needs_input') continue
    const meta = windowActionMeta(action)
    const rawLabel = meta.windowLabel || (meta.ordinal && meta.name ? `#${meta.ordinal} ${meta.name}` : meta.name || '')
    const windowLabel = rawLabel && meta.ordinal && !rawLabel.startsWith('#') ? `#${meta.ordinal} ${rawLabel}` : rawLabel
    entries.push({
      id: action.id,
      kind: 'action',
      label: action.title || action.tool_name,
      detail: action.status === 'needs_input' ? '需要补充信息' : action.gate ? '需要人工确认' : '等待审阅',
      expired: Boolean(action.expires_at && now >= new Date(action.expires_at).getTime()),
      window: meta.isWindow && (meta.windowId || windowLabel) ? {
        key: meta.windowId || windowLabel,
        label: windowLabel || '当前窗口',
        ordinal: meta.ordinal,
        name: meta.name,
      } : undefined,
      source: meta.source || undefined,
    })
  }
  for (const question of questions) {
    if (question.status !== 'pending') continue
    entries.push({
      id: question.id,
      kind: 'question',
      label: question.items[0]?.title || '待回答问题',
      detail: question.items.length > 1 ? `${question.items.length} 个小项` : question.items[0]?.required ? '必答' : '可跳过',
      expired: now >= new Date(question.expires_at).getTime(),
    })
  }
  return entries
}

/** 仅在可见条目含窗口动作时分组；无窗口条目归入「其他待处理」。 */
export function groupPendingEntries(entries: PendingEntry[]): PendingGroup[] {
  if (!entries.some((entry) => entry.kind === 'action' && entry.window)) return []
  const groups: PendingGroup[] = []
  const byWindow = new Map<string, PendingGroup>()
  const others: PendingEntry[] = []
  for (const entry of entries) {
    if (!(entry.kind === 'action' && entry.window)) {
      others.push(entry)
      continue
    }
    const key = entry.window.key
    let group = byWindow.get(key)
    if (!group) {
      group = {
        key,
        label: entry.window.label,
        ordinal: entry.window.ordinal,
        count: 0,
        entries: [],
      }
      byWindow.set(key, group)
      groups.push(group)
    }
    group.entries.push(entry)
    group.count = group.entries.length
  }
  if (others.length) {
    groups.push({ key: 'other', label: '其他待处理', count: others.length, entries: others })
  }
  return groups
}

export function PendingList({ entries }: { entries: PendingEntry[] }) {
  const [expanded, setExpanded] = useState(false)
  if (!entries.length) return null
  const visible = expanded ? entries : entries.slice(0, 5)
  const groups = groupPendingEntries(visible)
  const renderEntry = (entry: PendingEntry) => <li key={`${entry.kind}:${entry.id}`} className={entry.expired ? 'is-expired' : ''}
    data-window-id={entry.window?.key}>
    <span className="desktop-agent-pending-kind" data-kind={entry.kind}>{entry.kind === 'action' ? '卡片' : '问题'}</span>
    {entry.source === 'external_mcp' && <span className="rounded bg-ink-50 px-1 text-xs text-ink-700">外部 MCP</span>}
    <span className="desktop-agent-pending-label" title={entry.label}>{entry.label}</span>
    <span className="desktop-agent-pending-detail">{entry.expired ? '已过期，只能关闭' : entry.detail}</span>
    {entry.kind === 'action' && !entry.expired && <button type="button" className="desktop-agent-pending-locate" onClick={() => {
      const card = document.getElementById(`agent-action-${entry.id}`)
      card?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      card?.focus({ preventScroll: true })
      card?.setAttribute('data-highlight', '1.5s')
      window.setTimeout(() => card?.removeAttribute('data-highlight'), 1_500)
    }}>定位</button>}
  </li>
  return <section className="desktop-agent-pending" aria-label={`待你处理 ${entries.length} 项`} data-testid="agent-pending-list">
    <h4>待你处理 {entries.length}</h4>
    {groups.length > 0
      ? <div className="space-y-2">
        {groups.map((group) => <div key={group.key} className="desktop-agent-pending-group" data-testid="pending-window-group" data-window-id={group.key}>
          <div className="flex items-center justify-between gap-2 px-1 text-xs font-medium text-mist-600">
            <span>{group.label}</span>
            <span>{group.count} 项</span>
          </div>
          <ul>{group.entries.map(renderEntry)}</ul>
        </div>)}
      </div>
      : <ul>{visible.map(renderEntry)}</ul>}
    {entries.length > 5 && <Button type="button" size="sm" variant="ghost" onClick={() => setExpanded((value) => !value)}>
      {expanded ? '收起' : `查看全部 ${entries.length} 条`} <ChevronDown className={`size-3.5 ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
    </Button>}
  </section>
}