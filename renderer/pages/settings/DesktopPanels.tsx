import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { Badge, Button, Card, CardHeader, Field, Input, Notice, PageHeader, PageState, Switch } from '@/components/ui'
import { errorMessage, get, put } from '@/lib/api'
import { useSettingsDraft } from '@/lib/desktop-settings'
import { fmtBytes, fmtNum } from '@/lib/format'
import { useMe, useSystemInfo } from '@/lib/session'
import type { AILimit } from '@/lib/types'

export function BudgetSettings() {
  const { data: me } = useMe()
  const owner = me?.role === 'owner'
  const navigate = useNavigate()
  const qc = useQueryClient()
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' })
  const usage = useQuery({ queryKey: ['settings-usage-summary', today], queryFn: () => get<{ today_tokens: number; total: { cost: number | null; calls: number }; limit: AILimit }>(`/usage?group_by=day&from=${today}&to=${today}`) })
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => get<{ ai_limit: AILimit }>('/settings'), enabled: owner })
  const [limit, setLimit] = useState<AILimit | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (settings.data) setLimit(settings.data.ai_limit) }, [settings.data])
  useSettingsDraft(!!limit && JSON.stringify(limit) !== JSON.stringify(settings.data?.ai_limit), busy)
  const save = async () => {
    if (!limit) return
    setBusy(true)
    try {
      await put('/settings', { ai_limit: limit })
      await Promise.all([qc.invalidateQueries({ queryKey: ['settings'] }), qc.invalidateQueries({ queryKey: ['usage'] }), usage.refetch()])
      toast.success('每日上限已保存')
    } catch (error) { toast.error(errorMessage(error)) } finally { setBusy(false) }
  }
  return <div className="space-y-5">
    <PageHeader title="AI 用量与成本" desc="查看工作区今日消耗并设置每日上限；完整分组统计在独立报表中查看。"
      action={<Button variant="secondary" onClick={() => navigate('/settings/usage')}>在主窗口打开完整用量报表 ↗</Button>} />
    {usage.isPending || !usage.data ? <PageState loading={usage.isPending} error={usage.error} retrying={usage.isFetching} onRetry={() => void usage.refetch()} /> : <Card>
      <CardHeader title="今日用量" desc="按北京时间统计；费用按供应商单价估算。" action={<Badge tone="ink">今日</Badge>} />
      <div className="grid grid-cols-3 gap-4 p-5">
        <div className="rounded-lg bg-mist-50 px-4 py-3">
          <div className="text-[11.5px] text-mist-500">今日 token</div>
          <strong className="mt-1 block text-2xl tabular-nums text-mist-900">{fmtNum(usage.data.today_tokens)}</strong>
        </div>
        <div className="rounded-lg bg-mist-50 px-4 py-3">
          <div className="text-[11.5px] text-mist-500">今日调用</div>
          <strong className="mt-1 block text-2xl tabular-nums text-mist-900">{fmtNum(usage.data.total.calls)}<span className="ml-1 text-sm font-normal text-mist-500">次</span></strong>
        </div>
        <div className="rounded-lg bg-mist-50 px-4 py-3">
          <div className="text-[11.5px] text-mist-500">今日估算费用</div>
          <strong className="mt-1 block text-2xl tabular-nums text-mist-900">{usage.data.total.cost == null ? '—' : `¥${usage.data.total.cost.toFixed(3)}`}</strong>
        </div>
      </div>
    </Card>}
    {owner ? settings.isPending || !limit ? <PageState loading={settings.isPending} error={settings.error} retrying={settings.isFetching} onRetry={() => void settings.refetch()} /> : <Card>
      <CardHeader title="每日 token 上限" desc="达到上限后，当天 AI 暂停；手动编辑、规则检查与发布操作仍可使用。"
        action={<div className="flex items-center gap-2">
          <Badge tone={limit.enabled ? 'green' : 'gray'}>{limit.enabled ? '已启用' : '未启用'}</Badge>
          <Switch label="启用每日 token 上限" checked={limit.enabled} disabled={busy} onChange={(enabled) => setLimit({ ...limit, enabled })} />
        </div>} />
      <div className="space-y-4 p-5">
        {limit.enabled
          ? <Field label="每日上限（token）" hint="最低 1,000；按整数 token 保存，次日 00:00 自动重置。"><Input type="number" min={1000} step={1000} value={limit.daily_tokens} disabled={busy} onChange={(event) => setLimit({ ...limit, daily_tokens: Number(event.target.value) })} /></Field>
          : <p className="rounded-lg bg-mist-50 px-3 py-2.5 text-[12.5px] text-mist-500">当前未启用每日上限；开启后可设置工作区每天可用的 token 总量。</p>}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-mist-100 pt-3">
          <p className="text-[11.5px] text-mist-500">上限达到 80% / 100% 时会在通知与任务中心提示；不会阻断手动操作。</p>
          <Button variant="primary" loading={busy} disabled={limit.enabled && (!Number.isInteger(limit.daily_tokens) || limit.daily_tokens < 1000)} onClick={() => void save()}>保存每日上限</Button>
        </div>
      </div>
    </Card> : <Notice>每日上限仅所有者可修改。当前{usage.data?.limit.enabled ? `上限为 ${fmtNum(usage.data.limit.daily_tokens)} token` : '未启用上限'}。</Notice>}
  </div>
}

export function AboutSettings() {
  const query = useSystemInfo()
  return <div className="space-y-5"><p className="text-sm text-mist-500">OPS 灵感空间</p>{query.isPending || !query.data ? <PageState loading={query.isPending} error={query.error} retrying={query.isFetching} onRetry={() => void query.refetch()} /> : <Card className="space-y-4 p-5"><div className="flex justify-between gap-4"><span className="text-mist-500">服务版本</span><span>{query.data.version}</span></div><div className="flex justify-between gap-4"><span className="text-mist-500">服务运行模式</span><span>{query.data.dev ? '本地开发（模拟接口）' : '生产'}</span></div><div className="flex justify-between gap-4"><span className="text-mist-500">服务数据占用</span><span>{fmtBytes(query.data.data_bytes)}</span></div></Card>}<Notice>以上信息来自当前连接的服务。客户端安装版本可在本机设置的“连接与模式”中查看。</Notice></div>
}
