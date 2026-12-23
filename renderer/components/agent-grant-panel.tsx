import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Ban, FileText, ListChecks, RefreshCw, ShieldCheck } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError, errorMessage } from '@/lib/api'
import { Button, Card, Empty, Select, Spinner, StatusBadge, formatLabel } from '@/components/ui'
import { Dialog } from '@/components/dialog'
import {
  AGENT_GRANT_ACTION_READONLY,
  AGENT_GRANT_FEATURE_FLAG,
  AGENT_GRANT_MAX_ITEMS,
  AGENT_GRANT_TTL_MINUTES,
  applyAgentGrantItem,
  createAgentGrant,
  listGrantableWorks,
  revokeAgentGrant,
  type AgentGrantActionType,
  type AgentGrantResultSummary,
  type AgentGrantView,
} from '@/lib/agent-grant'
import { useAgentBootstrap } from '@/lib/agent'

// B-11 / D-250.15：受限一次性授权面板（首批只读）。
// 红线（D-250 Q1–Q8）：
//   - 用户手动逐项勾选；不提供整份清单自动执行入口；
//   - 一次创建的清单最多 20 项、有效期 15 分钟；每项独立执行、独立重试、独立审计；
//   - 不循环自动执行整份清单；写入类 / 草稿入库 / 外部发布不开放；
//   - token 仅在内存展示一次，不写本机持久存储、不落日志。

type ItemStatus = 'pending' | 'running' | 'succeeded' | 'failed' | 'revoked'

interface ItemState {
  status: ItemStatus
  summary?: AgentGrantResultSummary
  errorCode?: string
  errorMessage?: string
  attempt?: number
}

const statusMeta: Record<ItemStatus, { label: string; tone: 'gray' | 'green' | 'red' | 'gamboge' | 'blue' }> = {
  pending: { label: '待执行', tone: 'gamboge' },
  running: { label: '执行中', tone: 'blue' },
  succeeded: { label: '已完成', tone: 'green' },
  failed: { label: '未成功', tone: 'red' },
  revoked: { label: '已撤销', tone: 'gray' },
}

const actionMeta: Record<AgentGrantActionType, { label: string; hint: string }> = {
  readonly: { label: '只读查询', hint: '仅查询作品基础信息，不生成建议、不调用模型' },
  summary: { label: '本地确定性汇总', hint: '仅按本地库固定顺序聚合段落数与正文字符数，不联网、不写业务表' },
}

export function AgentGrantPanel({ accountId, onClose }: { accountId: string; onClose: () => void }) {
  const bootstrap = useAgentBootstrap()
  const enabled = bootstrap.data?.features?.[AGENT_GRANT_FEATURE_FLAG] === true

  const [grant, setGrant] = useState<AgentGrantView | null>(null)
  const [items, setItems] = useState<Record<string, ItemState>>({})
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [actionType, setActionType] = useState<AgentGrantActionType>(AGENT_GRANT_ACTION_READONLY)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [creating, setCreating] = useState(false)

  const worksQuery = useQuery({
    queryKey: ['agent-grant-works', accountId],
    queryFn: () => listGrantableWorks(accountId, ''),
    enabled: enabled && !!accountId,
  })
  const works = worksQuery.data?.items ?? []

  const selectedWorks = useMemo(
    () => works.filter((w) => selected.has(w.id)),
    [works, selected],
  )

  if (!enabled) return null

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else if (next.size < AGENT_GRANT_MAX_ITEMS) next.add(id)
      return next
    })
  }

  const confirmGrant = async () => {
    if (selected.size === 0) return
    setCreating(true)
    try {
      const view = await createAgentGrant([...selected].map((id) => ({ item_id: id })), actionType)
      const init: Record<string, ItemState> = {}
      for (const it of view.items) init[it.item_id] = { status: 'pending' }
      setGrant(view)
      setItems(init)
      setConfirmOpen(false)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setCreating(false)
    }
  }

  const restartGrant = () => {
    // 清单绑定已失效时不能靠单次重试恢复；丢弃当前内存凭证，回到重新勾选/申请流程。
    setGrant(null)
    setItems({})
  }

  const executeItem = async (itemId: string) => {
    if (!grant?.token) return
    const view = grant.items.find((it) => it.item_id === itemId)
    if (!view) return
    setItems((prev) => ({ ...prev, [itemId]: { status: 'running' } }))
    try {
      const res = await applyAgentGrantItem(grant.id, itemId, grant.token, view.item_hash)
      setItems((prev) => ({
        ...prev,
        [itemId]: { status: 'succeeded', summary: res.result, attempt: res.attempt },
      }))
    } catch (e) {
      const code = e instanceof ApiError ? e.code : ''
      setItems((prev) => ({
        ...prev,
        [itemId]: { status: 'failed', errorCode: code, errorMessage: errorMessage(e) },
      }))
    }
  }

  const revokePending = async () => {
    if (!grant) return
    try {
      await revokeAgentGrant(grant.id)
      setItems((prev) => {
        const next = { ...prev }
        for (const [id, st] of Object.entries(next)) {
          if (st.status === 'pending' || st.status === 'running') next[id] = { status: 'revoked' }
        }
        return next
      })
      toast.success('未执行项已撤销')
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const pendingCount = Object.values(items).filter((st) => st.status === 'pending' || st.status === 'running').length

  return (
    <Dialog open onClose={onClose} title="受限授权" desc="为显式勾选的作品申请一次性受限授权；每项需单独执行。" width="max-w-2xl">
      {!grant ? (
        <div className="flex flex-col gap-3">
          <div className="flex items-center gap-3 rounded-xl border border-mist-200 px-3.5 py-2.5">
            <span className="shrink-0 text-[13px] text-mist-500">动作类型</span>
            <Select
              value={actionType}
              onChange={(e) => setActionType(e.target.value as AgentGrantActionType)}
              aria-label="选择授权动作类型"
            >
              <option value="readonly">只读查询</option>
              <option value="summary">本地确定性汇总</option>
            </Select>
            <span className="min-w-0 flex-1 text-[12px] text-mist-500">{actionMeta[actionType].hint}</span>
          </div>
          {worksQuery.isLoading ? <Spinner className="mx-auto" /> : works.length === 0 ? (
            <Empty icon={<FileText className="size-5" />} title="当前账号没有可授权的作品" />
          ) : (
            <ul className="flex flex-col gap-2">
              {works.map((w) => {
                const checked = selected.has(w.id)
                return (
                  <li key={w.id}>
                    <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-mist-200 px-3.5 py-2.5 hover:border-ink-300">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSelect(w.id)}
                        aria-label={`勾选作品 ${w.title || '未命名作品'}`}
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[14px] font-medium text-mist-900">{w.title || '未命名作品'}</span>
                        <span className="mt-0.5 block text-[12px] text-mist-500">{formatLabel[w.content_format] ?? w.content_format}</span>
                      </span>
                      <StatusBadge status={w.status} />
                    </label>
                  </li>
                )
              })}
            </ul>
          )}
          <div className="flex items-center justify-between gap-3 pt-1">
            <span className="text-[13px] text-mist-500">已勾选 {selected.size} 项（上限 {AGENT_GRANT_MAX_ITEMS} 项）</span>
            <Button
              variant="primary"
              disabled={selected.size === 0 || worksQuery.isLoading}
              onClick={() => setConfirmOpen(true)}
              icon={<ListChecks className="size-4" />}
            >
              为已勾选的 {selected.size} 项申请授权
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="rounded-xl border border-gamboge-200 bg-gamboge-50 px-3.5 py-2.5 text-[12.5px] leading-relaxed text-gamboge-800">
            授权凭证仅本次在内存展示一次，不落本机存储；有效期 {AGENT_GRANT_TTL_MINUTES} 分钟，一次性使用。请逐项点击「执行此项」，系统不自动执行整份清单。
            {grant.token && (
              <code className="mt-1.5 block break-all rounded-md bg-white/70 px-2 py-1 text-[11.5px] text-mist-700">{grant.token}</code>
            )}
          </div>
          <ul className="flex flex-col gap-2">
            {grant.items.map((it) => {
              const state = items[it.item_id] ?? { status: 'pending' as ItemStatus }
              const meta = statusMeta[state.status]
              const summary = state.summary
              return (
                <li key={it.item_id}>
                  <Card className="flex flex-col gap-2 px-3.5 py-3">
                    <div className="flex items-center justify-between gap-3">
                      <span className="min-w-0 flex-1 truncate text-[14px] font-medium text-mist-900">
                        {summary?.title ?? works.find((w) => w.id === it.item_id)?.title ?? '未命名作品'}
                      </span>
                      <span className="text-[12px] text-mist-500">{meta.label}</span>
                    </div>
                    {summary?.summary_text && (
                      <p className="text-[12.5px] leading-relaxed text-mist-600">{summary.summary_text}</p>
                    )}
                    {summary && (
                      <div className="grid gap-1 text-[12.5px] text-mist-600 sm:grid-cols-2">
                        <span>形态：{summary.format_family || summary.content_format}</span>
                        <span>状态：{summary.status}</span>
                        <span>账号：{summary.account_name}</span>
                        <span>版本：{summary.revision}</span>
                        {summary.section_count != null && <span>段落数：{summary.section_count}</span>}
                        {summary.body_chars != null && <span>正文字符数：{summary.body_chars}</span>}
                      </div>
                    )}
                    {state.status === 'failed' && (
                      <p className="text-[12.5px] text-danger">{state.errorMessage || '执行未成功，可单项重试。'}</p>
                    )}
                    {state.status === 'failed' && state.errorCode === 'grant_manifest_mismatch' && (
                      <p className="text-[12.5px] leading-relaxed text-gamboge-800">授权绑定已失效，重试不会通过；请重新发起授权并逐项确认。</p>
                    )}
                    <div className="flex items-center gap-2">
                      {state.status === 'pending' && (
                        <Button size="sm" variant="secondary" onClick={() => void executeItem(it.item_id)} icon={<ShieldCheck className="size-3.5" />}>
                          执行此项
                        </Button>
                      )}
                      {state.status === 'running' && <Spinner />}
                      {state.status === 'failed' && state.errorCode === 'grant_manifest_mismatch' ? (
                        <Button size="sm" variant="secondary" onClick={restartGrant} icon={<RefreshCw className="size-3.5" />}>
                          重新发起授权
                        </Button>
                      ) : state.status === 'failed' && (
                        <Button size="sm" variant="secondary" onClick={() => void executeItem(it.item_id)} icon={<RefreshCw className="size-3.5" />}>
                          重试此项
                        </Button>
                      )}
                    </div>
                  </Card>
                </li>
              )
            })}
          </ul>
          <div className="flex items-center justify-between gap-3 pt-1">
            <span className="text-[13px] text-mist-500">待执行 {pendingCount} 项</span>
            <Button size="sm" variant="ghost" disabled={pendingCount === 0} onClick={() => void revokePending()} icon={<Ban className="size-3.5" />}>
              撤销未执行项
            </Button>
          </div>
        </div>
      )}

      <Dialog
        open={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        title="确认申请授权"
        desc="授权仅用于只读查询 / 本地确定性汇总，不含写入、草稿入库或外部发布。"
        width="max-w-md"
      >
        <p autoFocus className="text-[13px] leading-relaxed text-mist-600">
          将为 {selectedWorks.length} 项作品申请授权；动作类型：{actionMeta[actionType].label}；有效期 {AGENT_GRANT_TTL_MINUTES} 分钟；凭证一次性使用，不落本机存储。
        </p>
        <ul className="mt-3 flex max-h-40 flex-col gap-1.5 overflow-y-auto">
          {selectedWorks.map((w) => (
            <li key={w.id} className="flex items-center gap-2 text-[12.5px] text-mist-700">
              <FileText className="size-3.5 text-mist-400" />
              <span className="truncate">{w.title || '未命名作品'}</span>
            </li>
          ))}
        </ul>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setConfirmOpen(false)}>取消</Button>
          <Button variant="primary" loading={creating} onClick={() => void confirmGrant()}>确认申请</Button>
        </div>
      </Dialog>
    </Dialog>
  )
}
