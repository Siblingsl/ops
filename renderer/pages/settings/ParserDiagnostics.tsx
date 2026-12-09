import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'sonner'
import { Badge, Button, Card, CardHeader, Empty, PageHeader, PageState } from '@/components/ui'
import { api, errorMessage, get } from '@/lib/api'
import { useMe } from '@/lib/session'

// REF41 F4（docs/41 §F4）：采集诊断页。失败 Top 10（平台/字段/次数/最近错误）、
// 配方草稿列表（draft/verified/active）与人工 verify/activate。
// 配方只作人工参考，不自动修改桌面适配器。

interface Diag { platform: string; field: string; count: number; last_seen: string; last_error: string }
interface Recipe { id: string; platform: string; field: string; recipe: { selector_candidates?: string[]; regex_candidates?: string[]; notes?: string }; status: string; verified_at: string | null }

const RECIPE_STATUS: Record<string, { label: string; tone: 'gray' | 'gamboge' | 'blue' | 'green' }> = {
  draft: { label: '草稿', tone: 'gamboge' },
  verified: { label: '已验证', tone: 'blue' },
  active: { label: '已启用', tone: 'green' },
  disabled: { label: '已停用', tone: 'gray' },
}

function statusBadge(status: string) {
  const meta = RECIPE_STATUS[status] ?? RECIPE_STATUS.disabled
  return <Badge tone={meta.tone}>{meta.label}</Badge>
}

function formatAt(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export default function ParserDiagnostics() {
  const me = useMe()
  const queryClient = useQueryClient()
  const diag = useQuery({ queryKey: ['parser-diagnostics', me.data?.workspace.id], queryFn: ({ signal }) => get<{ top_fields: Diag[]; recipes: Recipe[] }>('/parser-events/diagnostics', { signal }) })
  const [busyId, setBusyId] = useState('')
  const act = async (id: string, action: 'verify' | 'activate') => {
    setBusyId(id + action)
    try {
      await api('POST', `/parser-recipes/${id}/${action}`, action === 'verify' ? { notes: '人工确认' } : {})
      toast.success(action === 'verify' ? '已标记验证通过' : '已启用（仅作参考，不会自动改适配器）')
      await queryClient.invalidateQueries({ queryKey: ['parser-diagnostics'] })
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusyId('') }
  }
  return (
    <div className="animate-fade-in">
      <PageHeader title="采集诊断" desc="桌面采集失败样本统计与配方建议。配方由规则模板生成，必须人工验证后才可启用；启用也不会自动修改桌面采集适配器。" />
      {(diag.isPending || diag.error) && <PageState loading={diag.isPending} error={diag.error} onRetry={() => void diag.refetch()} />}
      <div className="grid items-start gap-4 xl:grid-cols-2">
        <Card data-testid="parser-top-fields" className="min-w-0">
          <CardHeader title="失败 Top 字段" desc="近 7 天 · 按平台 + 字段聚合 · 最多 10 条" className="px-4 py-3"
            action={<span className="text-[11.5px] tabular-nums text-mist-400">{diag.data?.top_fields.length ?? 0} 个字段</span>} />
          <div className="divide-y divide-mist-100">
            {diag.data?.top_fields.length === 0 && <div className="p-4"><Empty title="近 7 天没有失败样本" desc="桌面采集失败时会自动上报结构化样本。" /></div>}
            {diag.data?.top_fields.map(d => <div key={d.platform + d.field} className="flex items-start justify-between gap-3 px-4 py-2.5 text-[13px]">
              <div className="min-w-0 flex-1">
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                  <span className="font-mono text-[12px] font-semibold text-ink-800">{d.platform}</span>
                  <span className="text-mist-300">/</span>
                  <span className="line-clamp-1 break-all font-mono text-[12px] text-ink-700" title={d.field || '（未指定字段）'}>{d.field || '（未指定字段）'}</span>
                </div>
                <p className="mt-1 line-clamp-2 break-words text-[11.5px] leading-relaxed text-mist-500">
                  最近 <span className="tabular-nums">{formatAt(d.last_seen)}</span>
                  <span className="mx-1 text-mist-300">·</span>
                  {d.last_error
                    ? <code className="break-all font-mono text-red-600" title={d.last_error}>{d.last_error}</code>
                    : <span className="text-mist-400">—</span>}
                </p>
              </div>
              <Badge tone="red" className="shrink-0 tabular-nums">{d.count} 次</Badge>
            </div>)}
          </div>
        </Card>
        <Card data-testid="parser-recipes" className="min-w-0">
          <CardHeader title="配方建议" desc="规则模板生成；启用前需在测试账号跑通一次。" className="px-4 py-3"
            action={<span className="text-[11.5px] tabular-nums text-mist-400">{diag.data?.recipes.length ?? 0} 条</span>} />
          <div className="space-y-2.5 px-3 py-3 text-[13px]">
            {diag.data?.recipes.length === 0 && <div className="p-4"><Empty title="还没有配方建议" desc="同一平台字段 7 天失败 ≥3 次会自动生成草稿。" /></div>}
            {diag.data?.recipes.map(r => <div key={r.id} data-testid={`parser-recipe-${r.id}`} className="min-w-0 rounded-lg border border-mist-200 bg-white p-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                    <span className="font-mono text-[12px] font-semibold text-ink-800">{r.platform}</span>
                    <span className="text-mist-300">/</span>
                    <span className="line-clamp-1 break-all font-mono text-[12px] text-ink-700" title={r.field}>{r.field}</span>
                  </div>
                  <p className="mt-1 line-clamp-1 break-words text-[11.5px] leading-relaxed text-mist-500" title={r.recipe.notes}>{r.recipe.notes || '—'}</p>
                  {(r.recipe.selector_candidates?.length ?? 0) > 0 && <div className="mt-2 flex flex-wrap items-center gap-1">
                    <span className="mr-1 text-[11px] font-medium tracking-wide text-mist-400">selector 候选</span>
                    {r.recipe.selector_candidates!.map(s => <code key={s} className="inline-block max-w-full select-text break-all rounded bg-mist-50 px-1.5 py-0.5 font-mono text-[11px] leading-relaxed text-ink-700" title={s}>{s}</code>)}
                  </div>}
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1.5">
                  {statusBadge(r.status)}
                  {r.status === 'draft' && <Button size="sm" variant="primary" loading={busyId === r.id + 'verify'} data-testid={`parser-verify-${r.id}`} onClick={() => void act(r.id, 'verify')}>{busyId === r.id + 'verify' ? '验证中…' : '标记验证通过'}</Button>}
                  {r.status === 'verified' && <Button size="sm" variant="ghost" loading={busyId === r.id + 'activate'} data-testid={`parser-activate-${r.id}`} onClick={() => void act(r.id, 'activate')}>{busyId === r.id + 'activate' ? '启用中…' : '启用'}</Button>}
                </div>
              </div>
              <p className="mt-2 border-t border-mist-100 pt-1.5 text-[11px] leading-snug text-mist-500">配方仅作人工参考；启用前需在测试账号跑通一次。</p>
            </div>)}
          </div>
        </Card>
      </div>
    </div>
  )
}
