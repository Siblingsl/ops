import type { AgentAction } from '@/lib/agent'
import { Badge, Button, cn } from '@/components/ui'

/** 窗口动作预览投影（docs/50 §5.7：preview + 既有 changes/editable_fields 兼容读取）。 */
export interface WindowDraftSummary {
  key: string
  label: string
  summary: string
}

export interface WindowActionMeta {
  isWindow: boolean
  windowId: string
  windowLabel: string
  ordinal?: number
  name: string
  platform: string
  domain: string
  targetDesc: string
  actionDesc: string
  externalPublish: boolean
  handoff: boolean
  instructions: string
  drafts: WindowDraftSummary[]
  source: string
}

type Bag = Record<string, unknown>

function bag(value: unknown): Bag {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Bag : {}
}

function text(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
    if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  }
  return ''
}

function limit(value: string, max: number): string {
  const chars = Array.from(value || '')
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : value
}

function draftKey(key: string): boolean {
  return key.startsWith('call:') || key.startsWith('autofill:') || key.includes(':task:') || key.includes(':step:')
}

function refineChange(action: AgentAction, field: string): string {
  return action.changes.find((change) => change.field === field)?.after ?? ''
}

function collectDrafts(action: AgentAction, raw: Bag, preview: Bag): WindowDraftSummary[] {
  const out: WindowDraftSummary[] = []
  const seen = new Set<string>()
  const add = (key: string, label: string, summary: string) => {
    if (!key && !summary) return
    const finalKey = key || `draft:${out.length + 1}`
    if (seen.has(finalKey)) return
    seen.add(finalKey)
    out.push({ key: finalKey, label: label || '草稿摘要', summary: limit(summary, 40) })
  }
  const editable = Array.isArray(action.editable_fields) ? action.editable_fields : []
  for (const key of editable) {
    if (typeof key === 'string' && draftKey(key)) {
      add(key, action.changes.find((change) => change.field === key)?.label || '草稿摘要', refineChange(action, key))
    }
  }
  for (const change of action.changes) {
    if (draftKey(change.field)) add(change.field, change.label || '草稿摘要', change.after || '')
    else if (['draft', 'draft_summary', 'drafts'].includes(change.field)) add('', change.label || '草稿摘要', change.after || '')
  }
  const previewDrafts = preview.drafts ?? raw.drafts ?? preview.draft_summary ?? raw.draft_summary
  if (Array.isArray(previewDrafts)) {
    previewDrafts.slice(0, 8).forEach((item, index) => {
      if (typeof item === 'string') add('', '草稿摘要', item)
      else {
        const record = bag(item)
        const key = text(record.key, record.field, `draft:${index + 1}`)
        add(key, text(record.label, '草稿摘要'), text(record.summary, record.text, record.after, record.value))
      }
    })
  } else {
    const summary = text(previewDrafts)
    if (summary) add('', '草稿摘要', summary)
  }
  return out.slice(0, 8)
}

/** 从 AgentAction 的既有字段与窗口 preview 投影中归一化窗口动作展示数据。 */
export function windowActionMeta(action: AgentAction): WindowActionMeta {
  const raw = action as unknown as Bag
  const preview = bag(raw.preview)
  const params = bag(raw.params)
  const windowInfo = bag(raw.window)
  const ordinalValue = raw.window_ordinal ?? preview.window_ordinal ?? windowInfo.ordinal ?? raw.windowOrdinal
  const parsedOrdinal = typeof ordinalValue === 'number' && ordinalValue > 0 ? ordinalValue
    : typeof ordinalValue === 'string' && /^\d+$/.test(ordinalValue) && Number(ordinalValue) > 0 ? Number(ordinalValue) : undefined
  const name = text(
    raw.window_name, preview.window_name, windowInfo.name,
    action.target?.type === 'browser_window' ? action.target.name : '',
  )
  let windowLabel = text(
    raw.window_label, preview.window_label, windowInfo.label, windowInfo.display_label,
    refineChange(action, 'window_label'), refineChange(action, 'window'),
  )
  if (!windowLabel && name) windowLabel = parsedOrdinal ? `#${parsedOrdinal} ${name}` : name
  if (!windowLabel && action.gate === 'window_handoff') windowLabel = '当前窗口'

  const url = text(raw.url, preview.url, refineChange(action, 'url'))
  let domain = text(raw.domain, preview.domain, refineChange(action, 'domain'), params.domain, windowInfo.domain)
  if (!domain && url) {
    try { domain = new URL(url).host } catch { domain = '' }
  }
  const platform = text(raw.platform, preview.platform, refineChange(action, 'platform'), params.platform, windowInfo.platform)
  const targetDesc = text(
    preview.target_desc, raw.target_desc, refineChange(action, 'target_desc'),
    refineChange(action, 'target_summary'), raw.target_summary,
  )
  const actionDesc = text(preview.action_desc, raw.action_desc, refineChange(action, 'action_desc'))
  const externalPublish = action.kind === 'X' || action.gate === 'window_publish'
    || raw.external_publish === true || preview.external_publish === true
    || params.purpose === 'publish_or_submit' || refineChange(action, 'external_publish') === 'true'
  const handoff = action.gate === 'window_handoff'
  const windowId = text(raw.window_id, preview.window_id, windowInfo.id, action.target?.type === 'browser_window' ? action.target.id : '')
  const source = text(raw.source, raw.origin_kind, preview.source, params.source)
  const isWindow = Boolean(
    windowId || windowLabel || parsedOrdinal || platform || domain || handoff || preview.window_label
    || preview.window_id || Object.keys(windowInfo).length > 0 || action.target?.type === 'browser_window'
    || (action.tool_name || '').startsWith('bwin_'),
  )
  const instructions = text(
    preview.instructions, preview.handoff_instructions, raw.instructions,
    refineChange(action, 'instructions'),
  ) || `${windowLabel || '该窗口'} 需要你手动完成发布：已为你打开页面；请在窗口中点击「发布」，完成后点「我已完成发布」。`

  return {
    isWindow,
    windowId,
    windowLabel,
    ordinal: parsedOrdinal,
    name,
    platform,
    domain,
    targetDesc,
    actionDesc,
    externalPublish,
    handoff,
    instructions,
    drafts: collectDrafts(action, raw, preview),
    source,
  }
}

export interface WindowActionExtrasProps {
  action: AgentAction
  /** 只读摘要（消息内）不展示可编辑草稿列表，也不渲染人工交接执行按钮。 */
  compact?: boolean
  /** 仅在审阅抽屉/确认卡内允许显示「我已完成发布」按钮；摘要卡始终为只读。 */
  allowHandoffAction?: boolean
  handoffBusy?: boolean
  onHandoffAck?: () => void
}

/**
 * 窗口动作扩展（BW-45）：窗口 #N 徽标、平台/域名、目标/动作摘要、草稿摘要与编辑 key、
 * 红色「外部发布」标签、人工交接卡 gate='window_handoff' 的指引与「我已完成发布」按钮。
 * 仅使用既有 ink/mist/gamboge/success/danger 语义 token，无硬编码色值。
 */
export function WindowActionExtras({ action, compact = false, allowHandoffAction = false, handoffBusy = false, onHandoffAck }: WindowActionExtrasProps) {
  const meta = windowActionMeta(action)
  if (!meta.isWindow) return null
  const showHandoffButton = allowHandoffAction && meta.handoff && !!onHandoffAck
  return <section
    data-testid="window-action-extras"
    data-window-id={meta.windowId || undefined}
    data-draft-count={meta.drafts.length}
    className={cn('space-y-2 rounded-lg border border-ink-200 bg-ink-50/40 text-sm text-ink-800', compact ? 'p-2.5' : 'p-3')}
  >
    <div className="flex flex-wrap items-center gap-1.5 text-xs">
      {meta.windowLabel && <span data-testid="window-action-badge" className="inline-flex items-center rounded-md border border-ink-200 bg-ink-50 px-1.5 py-0.5 font-medium text-ink-700">{meta.windowLabel}</span>}
      {meta.platform && <span data-testid="window-action-platform" className="rounded bg-mist-100 px-1.5 py-0.5 text-mist-700">平台：{meta.platform}</span>}
      {meta.domain && <span data-testid="window-action-domain" className="rounded bg-mist-100 px-1.5 py-0.5 text-mist-700">域名：{meta.domain}</span>}
      {meta.externalPublish && <Badge tone="red">外部发布</Badge>}
      {meta.handoff && <Badge tone="gamboge">人工交接</Badge>}
      {meta.source === 'external_mcp' && <Badge tone="gray">外部 MCP</Badge>}
    </div>
    {meta.targetDesc && <p data-testid="window-action-target" className="break-words text-mist-700"><span className="text-mist-500">目标摘要：</span>{meta.targetDesc}</p>}
    {meta.actionDesc && <p data-testid="window-action-desc" className="break-words text-mist-700"><span className="text-mist-500">将执行：</span>{meta.actionDesc}</p>}
    {!compact && meta.drafts.length > 0 && <div data-testid="window-action-drafts" className="space-y-1">
      <p className="text-xs font-medium text-mist-600">关联草稿（{meta.drafts.length} 项，按窗口独立）</p>
      <ul className="space-y-1">
        {meta.drafts.map((draft) => <li key={draft.key} className="rounded border border-ink-100 bg-white px-2 py-1.5">
          <div className="break-words text-mist-800">{draft.summary || '（空草稿）'}</div>
          <div className="mt-0.5 break-all text-xs text-ink-600" data-draft-key={draft.key}>编辑 key：{draft.key}</div>
        </li>)}
      </ul>
    </div>}
    {meta.handoff && <div data-testid="window-handoff-notice" className="space-y-2 rounded-md border border-gamboge-300 bg-gamboge-50/60 p-2.5 text-mist-800">
      <p className="break-words">{meta.instructions}</p>
      {showHandoffButton && <Button type="button" size="sm" variant="human" loading={handoffBusy} disabled={handoffBusy} onClick={onHandoffAck}>我已完成发布</Button>}
    </div>}
  </section>
}