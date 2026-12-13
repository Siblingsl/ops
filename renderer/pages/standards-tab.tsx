import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, ArchiveRestore, Plus } from 'lucide-react'
import { useState } from 'react'
import { Badge, Button, Card, CardHeader, Field, Input, Notice, PageState, Textarea } from '@/components/ui'
import { ApiError, errorMessage, get, post } from '@/lib/api'
import { useCanWrite } from '@/lib/session'
import type { Account } from '@/lib/types'

// DEV-CX13-F / FR-CX-23：运营标准版本表。
// 软口径快照：定位说明不回写 profile；DNA 只引用不可变版本；版本不可改/删，只能新增；归档只变可见性。

interface TextRule { text: string }
interface StandardVersion {
  version: number
  positioning: string
  text_rules: TextRule[]
  visual_rules: { preferred_ratio?: string; min_images_hint?: number; dna_version: number | null }
  content_hash: string
  effective_from: string
  archived_at: string | null
}

function apiErrorText(reason: unknown) {
  if (reason instanceof ApiError && reason.code === 'version_conflict') return '标准已被其他窗口新增，请刷新后重试。'
  if (reason instanceof ApiError && reason.code === 'standard_exists') return '该生效日期或版本号已有标准。'
  return errorMessage(reason)
}

export default function StandardsTab({ account }: { account: Account }) {
  const qc = useQueryClient()
  const canWrite = useCanWrite()
  const [positioning, setPositioning] = useState('')
  const [rules, setRules] = useState('')
  const [effectiveFrom, setEffectiveFrom] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const list = useQuery({
    queryKey: ['standards', account.id],
    queryFn: () => get<{ items: StandardVersion[] }>(`/accounts/${account.id}/standards`),
  })
  const effective = useQuery({
    queryKey: ['standards-effective', account.id],
    queryFn: () => get<{ standard: StandardVersion | null }>(`/accounts/${account.id}/standards/effective?at=${new Date().toISOString().slice(0, 10)}`),
  })

  const create = async () => {
    if (!canWrite || busy || !effectiveFrom) return
    setBusy(true)
    setError('')
    try {
      const current = list.data?.items[0]?.version ?? 0
      const textRules = rules.split('\n').map((s) => s.trim()).filter(Boolean).map((text) => ({ text }))
      await post(`/accounts/${account.id}/standards`, {
        base_version: current, positioning: positioning.trim(), text_rules: textRules,
        visual_rules: { dna_version: null }, effective_from: effectiveFrom,
      })
      setPositioning(''); setRules(''); setEffectiveFrom('')
      await qc.invalidateQueries({ queryKey: ['standards', account.id] })
      await qc.invalidateQueries({ queryKey: ['standards-effective', account.id] })
    } catch (reason) {
      setError(apiErrorText(reason))
    } finally {
      setBusy(false)
    }
  }

  const archive = async (version: number, archived: boolean) => {
    try {
      await post(`/accounts/${account.id}/standards/${version}/archive`, { archived })
      await qc.invalidateQueries({ queryKey: ['standards', account.id] })
      await qc.invalidateQueries({ queryKey: ['standards-effective', account.id] })
    } catch (reason) {
      setError(apiErrorText(reason))
    }
  }

  return (
    <div className="space-y-4" data-testid="standards-tab">
      <Card className="overflow-hidden border-0 shadow-card">
        <CardHeader className="items-start gap-[18px] border-0 p-[18px_20px_12px] [&>div>h3]:text-[16px] [&>div>h3]:font-bold [&>div>h3]:leading-[1.35] [&>div>h3]:tracking-[-0.012em] [&>div>p]:mt-[5px] [&>div>p]:max-w-[860px] [&>div>p]:text-[12.5px] [&>div>p]:leading-[1.65] [&>div:last-child]:gap-[7px]"
          title={<span className="flex items-center gap-2">回复标准<Badge tone="gray">版本不可修改 · 归档只隐藏</Badge></span>}
          desc="这是给你的软口径备忘：定位说明与文本建议只约束你自己的写作取舍，不替代平台硬检查；当前生效版本会随每次发布前检查冻结留档。" />
        <div className="p-[8px_20px_20px]">
          {error && <div className="mb-2"><Notice tone="red">{error}</Notice></div>}
          {effective.isError ? (
            <div className="mt-2" data-testid="standards-effective-error">
              <Notice tone="red">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span>当前生效标准读取失败：{errorMessage(effective.error)}</span>
                  <Button size="sm" variant="secondary" loading={effective.isFetching} onClick={() => void effective.refetch()}>重试</Button>
                </div>
              </Notice>
            </div>
          ) : effective.isLoading ? (
            <p className="mt-2 text-[12px] text-mist-400" data-testid="standards-effective-loading">正在读取当前生效标准…</p>
          ) : effective.data?.standard ? (
            <div className="mt-2 flex flex-wrap items-start gap-2 rounded-[9px] border border-[rgba(30,145,98,.2)] bg-[color-mix(in_srgb,var(--ops-success-soft)_60%,var(--ops-surface))] px-[11px] py-[10px] text-[12px]" data-testid="standards-effective">
              <p className="text-[12.5px] font-semibold text-[var(--ops-success)]">当前生效 v{effective.data.standard.version}（自 {effective.data.standard.effective_from}）</p>
              {effective.data.standard.positioning && <p className="w-full text-mist-600">{effective.data.standard.positioning}</p>}
            </div>
          ) : (
            <p className="mt-2 text-[12px] text-mist-400" data-testid="standards-effective-empty">当前没有生效的回复标准。</p>
          )}
          <div className="mt-3 grid grid-cols-1 gap-[14px] min-[1261px]:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]">
            {canWrite && <div className="space-y-2">
              <Field label={`定位说明（≤500 字，不回写账号定位）`}>
                <Textarea rows={2} value={positioning} maxLength={500} aria-label="定位说明" onChange={(e) => setPositioning(e.target.value)} />
              </Field>
              <Field label="文本建议（每行一条，≤200 字、最多 20 条）">
                <Textarea rows={3} value={rules} aria-label="文本建议" onChange={(e) => setRules(e.target.value)}
                  placeholder={'开头先给结论\n每段配一个可复现的小例子'} />
              </Field>
              <Field label="生效日期（可为未来日期）">
                <Input type="date" value={effectiveFrom} aria-label="生效日期" onChange={(e) => setEffectiveFrom(e.target.value)} />
              </Field>
              <div className="flex justify-end">
                <Button size="sm" variant="primary" icon={<Plus className="size-3.5" />} loading={busy}
                  disabled={!canWrite || busy || !effectiveFrom} onClick={() => void create()}>保存为新版本</Button>
              </div>
            </div>}
            <div data-testid="standards-list" className={`min-w-0 space-y-[7px] ${canWrite ? '' : 'min-[1261px]:col-span-2'}`}>
              {list.isError ? <PageState loading={false} error={list.error} retrying={list.isFetching} onRetry={() => void list.refetch()} /> : list.isLoading ? <p className="text-[12px] text-mist-400" data-testid="standards-list-loading">正在读取标准版本…</p> : list.data?.items.map((item) => (
                <Card key={item.version} className={`rounded-[10px] border border-mist-100 bg-white p-[10px_11px] shadow-none ${item.archived_at ? 'border-dashed opacity-80' : ''}`} data-testid="standard-version-item">
                  <div className="flex flex-wrap items-center gap-[6px]">
                    <strong className="text-[13px] font-semibold text-mist-900">v{item.version}</strong>
                    <Badge tone="gray">自 {item.effective_from}</Badge>
                    <span className="ml-auto font-mono text-[12px] text-mist-400">哈希 {item.content_hash.slice(0, 12)}…</span>
                    <Button size="sm" variant="ghost"
                      icon={item.archived_at ? <ArchiveRestore className="size-3.5" /> : <Archive className="size-3.5" />}
                      disabled={!canWrite} onClick={() => void archive(item.version, !item.archived_at)}>
                      {item.archived_at ? '恢复显示' : '归档'}
                    </Button>
                  </div>
                  {item.positioning && <p className="mt-[5px] text-[12px] leading-[1.6] text-mist-500">{item.positioning}</p>}
                  {item.text_rules.length > 0 && <ul className="mt-[5px] list-disc pl-[17px] text-[12px] leading-[1.6] text-mist-500">
                    {item.text_rules.map((rule, index) => <li key={index}>{rule.text}</li>)}
                  </ul>}
                </Card>
              ))}
              {!list.isError && !list.isLoading && list.data && list.data.items.length === 0 && <p className="text-[12px] text-mist-400">还没有标准版本。留空也可以，发布前检查不因此阻断。</p>}
            </div>
          </div>
        </div>
      </Card>
    </div>
  )
}
