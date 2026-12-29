import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { useState } from 'react'
import { toast } from 'sonner'
import { Card, CardHeader, cn, Empty, Input, PageHeader, PageState, Tabs } from '@/components/ui'
import { BackToSettings } from '@/components/back-to-settings'
import { get } from '@/lib/api'
import { fmtCostMicros, fmtNum } from '@/lib/format'
import type { AILimit } from '@/lib/types'
import { QualityBoard } from './Quality'

interface Row {
  key: string
  calls: number
  prompt_tokens: number
  completion_tokens: number
  failed: number
  cost: number | null
  accepted: number
  with_feedback: number
  adoption_rate: number | null
}
interface UsageResp { group_by: string; from: string; to: string; rows: Row[]; total: Row; today_tokens: number; limit: AILimit }
interface AgentCostRow { key: string; currency: string; runs: number; prompt_tokens: number; completion_tokens: number; cost_micros: number | null; unpriced_runs: number }
interface AgentCostCurrency { currency: string; runs: number; prompt_tokens: number; completion_tokens: number; cost_micros: number | null; unpriced_runs: number }
interface AgentCostResp { group_by: string; from: string; to: string; rows: AgentCostRow[]; runs: number; prompt_tokens: number; completion_tokens: number; cost_micros: number | null; currency: string; unpriced_runs: number; currencies: AgentCostCurrency[] }

const day = (d: Date) => {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d)
  const part = (type: string) => parts.find((item) => item.type === type)!.value
  return `${part('year')}-${part('month')}-${part('day')}`
}
const money = (v: number | null) => (v == null ? '—' : `¥${v < 1 ? v.toFixed(3) : v.toFixed(2)}`)
const rate = (r: Row) => (r.adoption_rate == null ? '—' : `${Math.round(r.adoption_rate * 100)}%`)
const taskLabels: Record<string, string> = { agent_chat: '智能体对话', agent_summary: '智能体摘要' }

/** Usage and cost (P-18 / EX-P-03), with the quality board (EX-P-02) as a second tab. */
export default function Usage() {
  const [tab, setTab] = useState<'usage' | 'quality' | 'agentcost'>('usage')
  return (
    <div className="animate-fade-in space-y-6" data-testid="usage-page">
      <PageHeader eyebrow="高级与诊断 / 完整用量报表" title="AI 用量" desc="按 token 统计；模型调用按供应商单价估算费用，智能体成本按每次 run 结束时落库。采纳率 = 直接采用或小改后采用的次数 / 有反馈的调用次数。"
        action={<><BackToSettings /><Tabs value={tab} onChange={setTab} items={[{ value: 'usage', label: '用量与费用' }, { value: 'agentcost', label: '智能体成本' }, { value: 'quality', label: '质量' }]} /></>} />
      {tab === 'usage' ? <UsageStats /> : tab === 'agentcost' ? <AgentCostStats /> : <QualityBoard />}
    </div>
  )
}

function AgentCostStats() {
  const [group, setGroup] = useState<'day' | 'model' | 'origin' | 'run'>('day')
  const [from, setFrom] = useState(day(new Date(Date.now() - 29 * 86400_000)))
  const [to, setTo] = useState(day(new Date()))
  const changeFrom = (value: string) => { if (value > to) { toast.error('开始日期不能晚于结束日期'); return } setFrom(value) }
  const changeTo = (value: string) => { if (value < from) { toast.error('结束日期不能早于开始日期'); return } setTo(value) }
  const { data, isLoading, error, failureReason, isFetching, refetch } = useQuery({
    queryKey: ['agent-cost', group, from, to],
    queryFn: () => get<AgentCostResp>(`/usage/agent-cost?group_by=${group}&from=${from}&to=${to}`),
  })
  if (isLoading || !data) return <PageState loading={isLoading} error={error ?? failureReason} retrying={isFetching} onRetry={() => void refetch()} emptyTitle="暂无智能体成本数据" />
  const costText = data.currencies.length === 0
    ? '未配置价格'
    : data.currency === 'MIXED'
      ? '按币种分列（见下表）'
      : fmtCostMicros(data.cost_micros, data.currency)
  return (
    <div className="space-y-6" data-testid="agent-cost">
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Card className="p-5">
          <div className="text-xs text-mist-500">智能体 run</div>
          <div className="mt-1 font-display text-3xl font-bold tabular-nums text-mist-900">{fmtNum(data.runs)}</div>
          <div className="mt-2 text-xs text-mist-500">区间内完成的运行数（含失败/停止）</div>
        </Card>
        <Card className="p-5">
          <div className="text-xs text-mist-500">区间 token</div>
          <div className="mt-1 font-display text-3xl font-bold tabular-nums text-mist-900">{fmtNum(data.prompt_tokens + data.completion_tokens)}</div>
          <div className="mt-2 text-xs text-mist-500">输入 {fmtNum(data.prompt_tokens)} · 输出 {fmtNum(data.completion_tokens)}</div>
        </Card>
        <Card className="p-5">
          <div className="text-xs text-mist-500">费用</div>
          <div className="mt-1 font-display text-3xl font-bold tabular-nums text-mist-900">{costText}</div>
          <div className="mt-2 text-xs text-mist-400">按 run 结束时的供应商单价计算，不回溯历史价格</div>
        </Card>
        <Card className="p-5" data-testid="agent-cost-unpriced">
          <div className="text-xs text-mist-500">未定价 run</div>
          <div className="mt-1 font-display text-3xl font-bold tabular-nums text-mist-900">{fmtNum(data.unpriced_runs)}</div>
          <div className="mt-2 text-xs text-mist-400">{data.unpriced_runs > 0 ? <>这些 run 没有完整价格，费用不估算 · <Link to="/settings/models" className="text-ink-600 underline">去配置单价</Link></> : '全部 run 都有价格'}</div>
        </Card>
      </div>
      <Card data-testid="agent-cost-table">
        <CardHeader className="max-xl:flex-col max-xl:items-stretch max-xl:gap-3" title={<Tabs value={group} onChange={setGroup} items={[{ value: 'day', label: '按天' }, { value: 'model', label: '按模型' }, { value: 'origin', label: '按来源' }, { value: 'run', label: '按 run' }]} />}
          action={<div className="flex items-center gap-2 text-sm text-mist-500">
            <Input type="date" value={from} onChange={(e) => changeFrom(e.target.value)} className="h-8 w-36 text-sm" />至
            <Input type="date" value={to} onChange={(e) => changeTo(e.target.value)} className="h-8 w-36 text-sm" />
          </div>} />
        {data.rows.length === 0 ? <Empty title="这段时间没有智能体运行" /> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead><tr className="border-b border-mist-100 text-left text-xs text-mist-400">
                <th className="py-2.5 pl-5 font-medium">{{ day: '日期', model: '模型', origin: '来源', run: 'Run' }[group]}</th>
                <th className="py-2.5 text-right font-medium">run</th>
                <th className="py-2.5 text-right font-medium">输入</th>
                <th className="py-2.5 text-right font-medium">输出</th>
                <th className="py-2.5 text-right font-medium">未定价</th>
                <th className="py-2.5 pr-5 text-right font-medium">费用</th>
              </tr></thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={`${r.key}-${r.currency}`} className="border-b border-mist-50" data-testid="agent-cost-row">
                    <td className="py-2.5 pl-5 font-mono text-mist-800">{r.key || '（空）'}</td>
                    <td className="py-2.5 text-right tabular-nums">{r.runs}</td>
                    <td className="py-2.5 text-right tabular-nums text-mist-600">{fmtNum(r.prompt_tokens)}</td>
                    <td className="py-2.5 text-right tabular-nums text-mist-600">{fmtNum(r.completion_tokens)}</td>
                    <td className="py-2.5 text-right tabular-nums text-gamboge-700">{r.unpriced_runs || '—'}</td>
                    <td className="py-2.5 pr-5 text-right tabular-nums text-mist-600">{fmtCostMicros(r.cost_micros, r.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {data.currencies.length > 1 && (
        <Card className="p-5">
          <div className="text-xs text-mist-500">按币种</div>
          <div className="mt-3 grid gap-3 md:grid-cols-3">
            {data.currencies.map((c) => (
              <div key={c.currency} className="rounded-lg border border-mist-100 p-3 text-sm">
                <div className="font-medium text-mist-800">{c.currency} · {fmtCostMicros(c.cost_micros, c.currency)}</div>
                <div className="mt-1 text-xs text-mist-500">{c.runs} 个 run · 未定价 {c.unpriced_runs}</div>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  )
}

function UsageStats() {
  const [group, setGroup] = useState<'day' | 'task' | 'model' | 'account'>('day')
  const [from, setFrom] = useState(day(new Date(Date.now() - 29 * 86400_000)))
  const [to, setTo] = useState(day(new Date()))
  const changeFrom = (value: string) => { if (value > to) { toast.error('开始日期不能晚于结束日期'); return } setFrom(value) }
  const changeTo = (value: string) => { if (value < from) { toast.error('结束日期不能早于开始日期'); return } setTo(value) }
  const { data, isLoading, error, failureReason, isFetching, refetch } = useQuery({ queryKey: ['usage', group, from, to], queryFn: () => get<UsageResp>(`/usage?group_by=${group}&from=${from}&to=${to}`) })
  if (isLoading || !data) return <PageState loading={isLoading} error={error ?? failureReason} retrying={isFetching} onRetry={() => void refetch()} emptyTitle="暂无用量数据" />
  const max = Math.max(1, ...data.rows.map((r) => r.prompt_tokens + r.completion_tokens))
  const pct = data.limit.enabled ? Math.min(100, (data.today_tokens / data.limit.daily_tokens) * 100) : 0
  const hasCost = data.total.cost != null
  return (
    <div className="space-y-6" data-testid="usage-panel">
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Card className="p-5">
          <div className="text-xs text-mist-500">今日用量</div>
          <div className="mt-1 font-display text-3xl font-bold tabular-nums text-mist-900">{fmtNum(data.today_tokens)}</div>
          {data.limit.enabled ? (
            <>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-mist-100" data-testid="usage-limit-progress"><div className={cn('h-full rounded-full', pct > 90 ? 'bg-danger' : pct > 70 ? 'bg-gamboge-400' : 'bg-ink-500')} style={{ width: `${pct}%` }} /></div>
              <div className="mt-1.5 text-xs text-mist-500">上限 {fmtNum(data.limit.daily_tokens)} token · 已用 {Math.round(pct)}%</div>
              {/* AI-29（B07a / §6.3 Q7=A，D-279）：上限唯一编辑位置为 /settings/budget；AI 接入高级区仅摘要+跳转，本页保持只读。 */}
              <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-mist-400" data-testid="usage-limit-links">
                <Link to="/settings/budget" data-testid="usage-limit-edit-link" className="text-ink-600 underline">调整每日上限</Link>
                <span aria-hidden="true">·</span>
                <Link to="/settings/models?focus=advanced" data-testid="usage-limit-ai-access-link" className="text-ink-600 underline">AI 接入高级区摘要</Link>
              </div>
            </>
          ) : <div className="mt-2 text-xs text-mist-400">未设上限 · <Link to="/settings/budget" data-testid="usage-limit-setting-link" className="text-ink-600 underline">设置</Link></div>}
        </Card>
        <Card className="p-5">
          <div className="text-xs text-mist-500">区间合计</div>
          <div className="mt-1 font-display text-3xl font-bold tabular-nums text-mist-900">{fmtNum(data.total.prompt_tokens + data.total.completion_tokens)}</div>
          <div className="mt-2 text-xs text-mist-500">输入 {fmtNum(data.total.prompt_tokens)} · 输出 {fmtNum(data.total.completion_tokens)} · 调用 {fmtNum(data.total.calls)} 次，失败 {data.total.failed} 次</div>
        </Card>
        <Card className="p-5">
          <div className="text-xs text-mist-500">估算费用</div>
          <div className="mt-1 font-display text-3xl font-bold tabular-nums text-mist-900">{money(data.total.cost)}</div>
          <div className="mt-2 text-xs text-mist-400">{hasCost ? '按供应商单价估算，以供应商账单为准' : <>未填写单价 · <Link to="/settings/models" className="text-ink-600 underline">去填写</Link></>}</div>
        </Card>
        <Card className="p-5">
          <div className="text-xs text-mist-500">AI 结果采纳率</div>
          <div className="mt-1 font-display text-3xl font-bold tabular-nums text-mist-900">{rate(data.total)}</div>
          <div className="mt-2 text-xs text-mist-500">{data.total.with_feedback} 次有反馈，其中采用 {data.total.accepted} 次 · <Link to="/settings/quality" className="text-ink-600 underline">质量看板</Link></div>
        </Card>
      </div>
      <Card data-testid="usage-table">
        <CardHeader className="max-xl:flex-col max-xl:items-stretch max-xl:gap-3" title={<Tabs value={group} onChange={setGroup} items={[{ value: 'day', label: '按天' }, { value: 'task', label: '按任务' }, { value: 'model', label: '按模型' }, { value: 'account', label: '按账号' }]} />}
          action={<div className="flex items-center gap-2 text-sm text-mist-500">
            <Input type="date" value={from} onChange={(e) => changeFrom(e.target.value)} className="h-8 w-36 text-sm" />至
            <Input type="date" value={to} onChange={(e) => changeTo(e.target.value)} className="h-8 w-36 text-sm" />
          </div>} />
        {data.rows.length === 0 ? <Empty title="这段时间没有 AI 调用" /> : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead><tr className="border-b border-mist-100 text-left text-xs text-mist-400">
                <th className="py-2.5 pl-5 font-medium">{{ day: '日期', task: '任务', model: '模型', account: '账号' }[group]}</th>
                <th className="w-1/4 py-2.5 font-medium" />
                <th className="py-2.5 text-right font-medium">调用</th>
                <th className="py-2.5 text-right font-medium">输入</th>
                <th className="py-2.5 text-right font-medium">输出</th>
                <th className="py-2.5 text-right font-medium">失败</th>
                {hasCost && <th className="py-2.5 text-right font-medium">费用</th>}
                <th className="py-2.5 pr-5 text-right font-medium">采纳率</th>
              </tr></thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.key} className="border-b border-mist-50" data-testid="usage-row">
                    <td className="py-2.5 pl-5 text-mist-800">{group === 'task' ? taskLabels[r.key] ?? r.key : r.key}</td>
                    <td className="py-2.5 pr-4"><div className="h-2 rounded-full bg-ink-400/80" style={{ width: `${((r.prompt_tokens + r.completion_tokens) / max) * 100}%` }} /></td>
                    <td className="py-2.5 text-right tabular-nums">{r.calls}</td>
                    <td className="py-2.5 text-right tabular-nums text-mist-600">{fmtNum(r.prompt_tokens)}</td>
                    <td className="py-2.5 text-right tabular-nums text-mist-600">{fmtNum(r.completion_tokens)}</td>
                    <td className={cn('py-2.5 text-right tabular-nums', r.failed ? 'text-danger' : 'text-mist-400')}>{r.failed}</td>
                    {hasCost && <td className="py-2.5 text-right tabular-nums text-mist-600">{money(r.cost)}</td>}
                    <td className="py-2.5 pr-5 text-right tabular-nums text-mist-600" title={`${r.accepted} / ${r.with_feedback}`}>{rate(r)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-mist-100 px-5 py-2.5 text-xs leading-5 text-mist-400" data-testid="usage-table-footer">
          <span>共 {data.rows.length} 行</span>
          <span>查询范围 {data.from} 至 {data.to}</span>
          <span>只读报表</span>
          <span>{hasCost ? '费用按供应商单价估算，以供应商账单为准' : '未填写单价，费用不估算'}</span>
        </div>
      </Card>
    </div>
  )
}
