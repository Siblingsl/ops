import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Badge, Button, Card, Notice } from '@/components/ui'
import { Dialog } from '@/components/dialog'
import { type AgentAction, useAgentBootstrap } from '@/lib/agent'
import { invalidateAgentAction, type AgentMutationTarget } from '@/lib/agent-invalidate'
import { trackAgentEvent } from '@/lib/agent-telemetry-client'
import { shouldPromptDraftSwitch } from '@/lib/agent-ui'
import { errorMessage, post, stream } from '@/lib/api'
import { agentWechatPayload } from '@/lib/wechat-html'
import { DeviceActionCard, type DeviceActionCardView } from './DeviceActionCard'
import { ActionCardContent, ActionReviewDrawer, agentActionStatusText, type ReviewDraft } from './ActionReviewDrawer'
import { WindowActionExtras } from './WindowActionExtras'

export interface AgentActionCardsProps {
  actions: AgentAction[]
  running: boolean
  onRefresh: () => Promise<unknown> | void
  onContinue: () => Promise<unknown> | void
  desktopPresentation?: boolean
  /** 多组卡片按消息插入时，由对话页统一传播执行锁。 */
  onExecutingChange?: (executing: boolean) => void
  /** FN-04：审阅抽屉由对话页统一持有，消息里只留只读摘要。 */
  reviewActionID?: string | null
  onOpenReview?: (actionID: string) => void
  onCloseReview?: () => void
}

interface ActionDone {
  action: AgentAction
  can_continue: boolean
  target?: AgentMutationTarget
  result_summary?: string
  secret_once?: Record<string, unknown>
  replayed?: boolean
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

/** 把服务端 device_command 卡片视图收敛成确认卡 props（approval_hash 只进确认请求体，不进 DOM）。 */
function deviceCardView(action: AgentAction): DeviceActionCardView {
  const exec = object((action as unknown as Record<string, unknown>).device_execution)
  const change = (field: string) => action.changes.find((c) => c.field === field)?.after ?? ''
  const str = (value: unknown, fallback: unknown) => (typeof value === 'string' && value ? value : typeof fallback === 'string' ? fallback : '')
  const snapshot = (value: unknown): string | null => (typeof value === 'string' && value ? value : null)
  const err = object(action.error)
  const lastErr = object(action.last_error)
  const errorCode = str(exec.error_code, str(err.code, lastErr.code))
  const errorMsg = str(exec.error_message, str(err.message, lastErr.message))
  return {
    card_id: action.id,
    summary: str(exec.summary, change('summary') || action.result_summary),
    device_name: str(exec.device_name, change('device_name') || action.target.name),
    platform: str(exec.platform, change('platform')),
    short_id: str(exec.short_id, change('short_id')),
    reason: str(exec.reason, change('reason')),
    preview_snapshot_id: snapshot(exec.preview_snapshot_id) ?? snapshot(change('preview_snapshot_id')),
    state: action.status,
    error_code: errorCode || null,
    error_message: errorMsg || null,
    post_snapshot_id: snapshot(exec.post_snapshot_id) ?? snapshot(change('post_snapshot_id')),
    approval_hash: str(exec.approval_hash, ''),
  }
}

export function AgentActionCards({ actions, running, onRefresh, onContinue, onExecutingChange, desktopPresentation = false, reviewActionID = null, onOpenReview, onCloseReview }: AgentActionCardsProps) {
  const [busy, setBusy] = useState<string | null>(null)
  const busyRef = useRef(false)
  const executionRequests = useRef<Record<string, { key: string; id: string }>>({})
  const requestIDsEnabled = useAgentBootstrap().data?.features?.event_resume === true
  const mounted = useRef(true)
  const [updated, setUpdated] = useState<Record<string, AgentAction>>({})
  const [continueReady, setContinueReady] = useState(false)
  const [error, setError] = useState('')
  const client = useQueryClient()
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => { setUpdated({}) }, [actions])

  const decide = async (action: AgentAction, request?: Record<string, unknown>) => {
    if (running || busyRef.current || actions.some((item) => item.status === 'executing')) return
    if (request) trackAgentEvent('agent_review_execute', action.kind)
    busyRef.current = true
    setBusy(action.id)
    onExecutingChange?.(true)
    setError('')
    const route = window.location.pathname + window.location.search
    let canContinue = false
    try {
      // 电脑操作卡片不走 /agent/actions/{id}/execute：那张端点按工具目录执行，
      // computer_command 不在目录里。这里把确认卡转成一条电脑命令（一次点击一条）。
      if (action.computer_execution && request) {
        const exec = action.computer_execution
        const result = await post<{ state?: string }>('/agent/computer/commands', {
          grant_id: exec.grant_id,
          expected_generation: exec.generation,
          action: exec.action_kind,
          payload: exec.payload,
          card_id: action.id,
          approval_hash: exec.approval_hash,
          request_id: crypto.randomUUID(),
        })
        if (result?.state === 'unknown_outcome') {
          setError('执行结果未知：命令可能已生效，请人工核对目标应用，不要重复操作。')
          setUpdated((old) => ({ ...old, [action.id]: { ...action, status: 'failed' } }))
        } else {
          setUpdated((old) => ({ ...old, [action.id]: { ...action, status: 'executing' } }))
        }
        await onRefresh()
        return
      }
      if (request) {
        if (action.tool_name === 'wechat__push' || action.tool_name === 'checks__start') request.client_payload = await agentWechatPayload(action.tool_name, action.target.id)
        if (requestIDsEnabled) {
          const key = JSON.stringify({ revision: action.revision, request })
          const previous = executionRequests.current[action.id]
          const requestID = previous?.key === key ? previous.id : crypto.randomUUID()
          executionRequests.current[action.id] = { key, id: requestID }
          request.request_id = requestID
        }
        const done = await stream<ActionDone>(`/agent/actions/${action.id}/execute`, request, {
          onEvent: (event, data: unknown) => {
            if (event === 'done') return
            const value = object(data)
            const label = [value.label, value.name, value.stage, value.message, value.status].filter((v) => typeof v === 'string').join(' · ')
            if (label) setProgress((old) => ({ ...old, [action.id]: `${label}${typeof value.current === 'number' && typeof value.total === 'number' ? ` · ${value.current}/${value.total}` : ''}` }))
          },
        })
        if (!done?.action) throw new Error('执行流已断开，尚未收到最终结果，请刷新后核对卡片状态。')
        delete executionRequests.current[action.id]
        setUpdated((old) => ({ ...old, [action.id]: done.action }))
        if (done.secret_once) setSecrets((old) => ({ ...old, [action.id]: done.secret_once! }))
        canContinue = done.can_continue && done.replayed !== true
        if (done.action.status === 'succeeded') {
          setDrafts((old) => { const next = { ...old }; delete next[action.id]; return next })
          try { await invalidateAgentAction(client, action.tool_name, done.target) }
          catch (e) { setError(errorMessage(e)) }
        }
      } else {
        const result = await post<{ batch_resolved: boolean; can_continue: boolean }>(`/agent/actions/${action.id}/reject`)
        canContinue = result.can_continue === true
      }
      await onRefresh()
    } catch (e) {
      setError(errorMessage(e))
      await onRefresh()
    } finally {
      busyRef.current = false
      setBusy(null)
      onExecutingChange?.(false)
    }
    if (canContinue) {
      if (mounted.current && route === window.location.pathname + window.location.search) {
        try { await onContinue() }
        catch (e) { setError(errorMessage(e)); setContinueReady(true) }
      } else setContinueReady(true)
    }
  }
  const [progress, setProgress] = useState<Record<string, string>>({})
  // 一次性值仅保留在当前组件内存，不写入查询缓存、localStorage 或对话消息。
  const [secrets, setSecrets] = useState<Record<string, Record<string, unknown>>>({})
  // FN-04：草稿按 actionId 存在对话页，关闭抽屉或切换卡片都不丢。
  const [drafts, setDrafts] = useState<Record<string, ReviewDraft>>({})
  const [pendingReviewID, setPendingReviewID] = useState<string | null>(null)
  const locked = running || !!busy || actions.some((action) => action.status === 'executing')
  const resolved = (original: AgentAction) => updated[original.id] ?? original
  const reviewAction = reviewActionID ? actions.map(resolved).find((action) => action.id === reviewActionID) : undefined
  const reviewDraft = reviewAction ? drafts[reviewAction.id] ?? { edits: {}, types: {} } : undefined
  const hasDraft = (actionID: string) => Object.keys(drafts[actionID]?.edits ?? {}).length > 0
  const requestReview = (actionID: string) => {
    if (shouldPromptDraftSwitch(reviewActionID, actionID, !!reviewActionID && hasDraft(reviewActionID))) {
      setPendingReviewID(actionID)
      return
    }
    onOpenReview?.(actionID)
  }
  const keepDraft = () => {
    const target = pendingReviewID
    setPendingReviewID(null)
    if (target) onOpenReview?.(target)
  }
  const discardDraft = () => {
    const current = reviewActionID
    const target = pendingReviewID
    if (current) setDrafts((old) => { const next = { ...old }; delete next[current!]; return next })
    setPendingReviewID(null)
    if (target) onOpenReview?.(target)
  }
  useEffect(() => {
    if (!reviewActionID || pendingReviewID) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      onCloseReview?.()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [reviewActionID, pendingReviewID, onCloseReview])
  return <div className="space-y-3">
    {error && <Notice tone="red">{error}</Notice>}
    {actions.map((original) => {
      const action = resolved(original)
      if (action.tool_name === 'device_command') {
        return <DeviceActionCard key={action.id} view={deviceCardView(action)} runId={action.run_id} onRefresh={onRefresh} />
      }
      if (desktopPresentation && onOpenReview) {
        return <ActionSummaryCard key={action.id} action={action} onReview={() => requestReview(action.id)} />
      }
      return <ActionCard key={action.id} action={action} locked={locked} running={running} busy={busy === action.id}
        progress={progress[action.id]} secret={secrets[action.id]} onDismissSecret={() => setSecrets((old) => { const next = { ...old }; delete next[action.id]; return next })}
        onExecute={(request) => decide(action, request)} onReject={() => decide(action)} desktopPresentation={desktopPresentation} />
    })}
    {continueReady && <Button type="button" disabled={locked} onClick={() => { setContinueReady(false); void onContinue() }}>继续</Button>}
    {desktopPresentation && reviewAction && <ActionReviewDrawer
      action={reviewAction}
      overlayClassName="desktop-agent-review-overlay"
      onClose={onCloseReview}
      locked={locked} running={running} busy={busy === reviewAction.id}
      progress={progress[reviewAction.id]} secret={secrets[reviewAction.id]}
      onDismissSecret={() => setSecrets((old) => { const next = { ...old }; delete next[reviewAction.id]; return next })}
      onExecute={(request) => decide(reviewAction, request)} onReject={() => decide(reviewAction)}
      reviewDraft={reviewDraft}
      onReviewDraftChange={(actionID, draft) => setDrafts((old) => ({ ...old, [actionID]: draft }))}
    />}
    <Dialog open={!!pendingReviewID} onClose={() => setPendingReviewID(null)} title="当前审阅有未提交的修改"
      footer={<><Button type="button" size="sm" variant="ghost" onClick={() => setPendingReviewID(null)}>取消</Button><Button type="button" size="sm" variant="outline" onClick={discardDraft}>丢弃草稿</Button><Button type="button" size="sm" onClick={keepDraft}>保留草稿</Button></>}>
      <p className="text-sm text-mist-700">切换到另一张卡片前，请选择保留当前修改回到原卡片继续，或丢弃后切换。</p>
    </Dialog>
  </div>
}

// FN-04：消息里的卡片只是只读摘要，改变更、门槛勾选和执行按钮都收进唯一审阅抽屉。
function ActionSummaryCard({ action, onReview }: { action: AgentAction; onReview: () => void }) {
  return <Card id={`agent-action-${action.id}`} tabIndex={-1} className="desktop-agent-action-summary" data-action-id={action.id}>
    <div className="desktop-agent-action-summary-head">
      <h3>{action.title}</h3>
      <Badge tone={action.kind === 'X' ? 'red' : action.kind === 'H' ? 'gamboge' : 'gray'}>{action.kind === 'X' ? '不可撤销' : action.kind === 'H' ? `人工确认 ${action.gate}` : '普通写入'}</Badge>
      <span className="desktop-agent-action-summary-status">{agentActionStatusText[action.status] ?? action.status}</span>
    </div>
    <p className="desktop-agent-action-summary-target">{action.target.name ? `目标：${action.target.name}` : `目标：${action.target.type}`}</p>
    <WindowActionExtras action={action} compact />
    {action.changes.slice(0, 2).map((change) => <div key={change.field} className="desktop-agent-action-summary-change">
      <span>{change.label}</span>
      <span className="desktop-agent-action-summary-after">{change.after || '（空）'}</span>
    </div>)}
    {action.changes.length > 2 && <p className="desktop-agent-action-summary-more">另有 {action.changes.length - 2} 项变更在审阅抽屉中查看</p>}
    <div className="desktop-agent-action-summary-foot">
      <Button type="button" size="sm" variant="outline" onClick={onReview}>查看修改</Button>
      {'pending' === action.status && <span>执行仍需你在抽屉里逐项确认</span>}
    </div>
  </Card>
}

/** 兼容既有调用点：单张确认卡主体在 ActionReviewDrawer.tsx，本包装保持 FN-04 单张绑定。 */
function ActionCard(props: Parameters<typeof ActionCardContent>[0]) {
  return <ActionCardContent {...props} />
}