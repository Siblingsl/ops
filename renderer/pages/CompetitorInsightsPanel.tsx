// A-08 / UA-08-5：行业榜单、指标对比、趋势图与选题机会（只读建议）。
// 导出 CSV 复用既有下载链路；选题机会为只读建议，需人工确认后再入库。
import { useEffect, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button, Card, CardHeader, Empty, Field, Select, Spinner, Badge, Notice } from '@/components/ui'
import { errorMessage, get, rawRequest } from '@/lib/api'
import { toast } from 'sonner'
import type { CompareEntry, CompetitorAccount, Opportunity, RankingEntry, TrendPoint } from './CompetitorTypes'
import { COMPETITOR_METRICS, formatMetric, metricLabel, providerLabel } from './CompetitorTypes'
import { CompetitorTrendChart } from './CompetitorTrendChart'

const OPPORTUNITY_META: Record<Opportunity['kind'], { label: string; tone: 'blue' | 'ink' | 'gamboge' }> = {
  benchmark: { label: '对标参考', tone: 'blue' },
  top_work: { label: '高互动作品', tone: 'ink' },
  sparse_data: { label: '样本偏少', tone: 'gamboge' },
}

async function downloadCompetitorCSV(metric: string) {
  const response = await rawRequest('GET', `/competitors/export.csv?metric=${encodeURIComponent(metric)}`)
  const disposition = response.headers.get('Content-Disposition') || ''
  const utf8Name = /filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1]
  const ordinaryName = /filename="?([^";]+)"?/i.exec(disposition)?.[1]
  const name = utf8Name ? decodeURIComponent(utf8Name) : ordinaryName || 'competitor-analysis.csv'
  const url = URL.createObjectURL(await response.blob())
  try {
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = name
    anchor.click()
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }
}

export function CompetitorInsightsPanel() {
  const [metric, setMetric] = useState('fans')
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [trendId, setTrendId] = useState('')

  const { data: accounts } = useQuery({
    queryKey: ['cmp-accounts'],
    queryFn: () => get<CompetitorAccount[]>('/competitors/accounts'),
    staleTime: 30_000,
  })

  const accountList = useMemo(() => accounts ?? [], [accounts])

  useEffect(() => {
    if (accountList.length === 0) {
      setSelectedIds([])
      setTrendId('')
      return
    }
    setSelectedIds((prev) => {
      const kept = prev.filter((id) => accountList.some((a) => a.id === id))
      return kept.length > 0 ? kept : accountList.slice(0, 2).map((a) => a.id)
    })
    setTrendId((prev) => (prev && accountList.some((a) => a.id === prev) ? prev : accountList[0].id))
  }, [accountList])

  const { data: ranking, isLoading: rankingLoading } = useQuery({
    queryKey: ['cmp-ranking', metric],
    queryFn: () => get<RankingEntry[]>(`/competitors/ranking?metric=${encodeURIComponent(metric)}`),
    staleTime: 30_000,
  })

  const { data: compare, isLoading: compareLoading } = useQuery({
    queryKey: ['cmp-compare', selectedIds.join(','), metric],
    queryFn: () => get<CompareEntry[]>(`/competitors/compare?account_ids=${encodeURIComponent(selectedIds.join(','))}&metric=${encodeURIComponent(metric)}`),
    enabled: selectedIds.length > 0,
    staleTime: 30_000,
  })

  const { data: trend, isLoading: trendLoading } = useQuery({
    queryKey: ['cmp-trend', trendId, metric],
    queryFn: () => get<{ points: TrendPoint[] }>(`/competitors/${trendId}/trends?metric=${encodeURIComponent(metric)}&days=30`),
    enabled: !!trendId,
    staleTime: 30_000,
  })

  const { data: opportunities, isLoading: opportunitiesLoading } = useQuery({
    queryKey: ['cmp-opportunities'],
    queryFn: () => get<Opportunity[]>('/competitors/opportunities'),
    staleTime: 30_000,
  })

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]))
  }

  const handleExport = async () => {
    try {
      await downloadCompetitorCSV(metric)
      toast.success('榜单 CSV 已导出')
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const trendAccount = accountList.find((a) => a.id === trendId)

  return (
    <>
      <Card className="cmp-card">
        <CardHeader
          title="行业榜单"
          desc="按所选指标对已刷新快照的竞品账号排序；数据仅来自已导入报表。"
          action={(
            <div className="cmp-header-actions">
              <Field label="指标" plain>
                <Select value={metric} onChange={(e) => setMetric(e.target.value)}>
                  {COMPETITOR_METRICS.map((m) => (
                    <option key={m.key} value={m.key}>{m.label}</option>
                  ))}
                </Select>
              </Field>
              <Button variant="secondary" onClick={() => void handleExport()}>导出 CSV</Button>
            </div>
          )}
        />

        {rankingLoading ? (
          <div className="cmp-loading"><Spinner /> 读取中…</div>
        ) : !ranking || ranking.length === 0 ? (
          <Empty title="暂无榜单数据" desc="登记竞品账号并刷新快照后，这里会展示指标排行。" />
        ) : (
          <div className="cmp-table-wrap">
            <table className="cmp-table">
              <thead>
                <tr>
                  <th>排名</th>
                  <th>账号</th>
                  <th>来源</th>
                  <th>平台</th>
                  <th>{metricLabel(metric)}</th>
                  <th>作品数</th>
                  <th>事实数</th>
                  <th>快照日期</th>
                </tr>
              </thead>
              <tbody>
                {ranking.map((entry) => (
                  <tr key={entry.id}>
                    <td className="cmp-cell-rank">{entry.rank}</td>
                    <td className="cmp-cell-name">{entry.name}</td>
                    <td><Badge tone="gray">{providerLabel(entry.provider)}</Badge></td>
                    <td className="cmp-cell-platform">{entry.platform || '—'}</td>
                    <td className="cmp-cell-metric">{formatMetric(entry.metric_value)}</td>
                    <td>{entry.work_count}</td>
                    <td>{entry.source_fact_count}</td>
                    <td className="cmp-cell-date">{entry.snapshot_date || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card className="cmp-card">
        <CardHeader title="指标对比" desc="勾选要对比的账号；展示最新快照、窗口均值与趋势曲线。" />
        {accountList.length === 0 ? (
          <Empty title="暂无可比账号" desc="先在账号库登记对标账号。" />
        ) : (
          <>
            <div className="cmp-compare-picks">
              {accountList.map((account) => (
                <label key={account.id} className="cmp-compare-pick">
                  <input
                    type="checkbox"
                    checked={selectedIds.includes(account.id)}
                    onChange={() => toggleSelected(account.id)}
                  />
                  <span>{account.name}</span>
                </label>
              ))}
            </div>

            {compareLoading ? (
              <div className="cmp-loading"><Spinner /> 读取中…</div>
            ) : !compare || compare.length === 0 ? (
              <Empty title="未选择对比账号" desc="勾选账号后展示指标对比。" />
            ) : (
              <div className="cmp-table-wrap">
                <table className="cmp-table">
                  <thead>
                    <tr>
                      <th>账号</th>
                      <th>最新快照</th>
                      <th>当前{metricLabel(metric)}</th>
                      <th>窗口均值</th>
                      <th>快照数</th>
                      <th>作品数</th>
                      <th>事实数</th>
                    </tr>
                  </thead>
                  <tbody>
                    {compare.map((entry) => (
                      <tr key={entry.id}>
                        <td className="cmp-cell-name">{entry.name}</td>
                        <td className="cmp-cell-date">{entry.latest_snapshot_date || '—'}</td>
                        <td className="cmp-cell-metric">{formatMetric(entry.metric_value)}</td>
                        <td className="cmp-cell-metric">{formatMetric(entry.metric_average)}</td>
                        <td>{entry.snapshot_count}</td>
                        <td>{entry.work_count}</td>
                        <td>{entry.source_fact_count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="cmp-trend-block">
              <div className="cmp-trend-head">
                <Field label="趋势账号" plain>
                  <Select value={trendId} onChange={(e) => setTrendId(e.target.value)}>
                    {accountList.map((account) => (
                      <option key={account.id} value={account.id}>{account.name}</option>
                    ))}
                  </Select>
                </Field>
                <span className="cmp-trend-caption">{trendAccount ? `「${trendAccount.name}」${metricLabel(metric)}近 30 天趋势` : ''}</span>
              </div>
              {trendLoading ? (
                <div className="cmp-loading"><Spinner /> 读取中…</div>
              ) : (
                <CompetitorTrendChart points={trend?.points ?? []} metricLabel={metricLabel(metric)} />
              )}
            </div>
          </>
        )}
      </Card>

      <Card className="cmp-card">
        <CardHeader title="选题机会（只读建议）" desc="基于已导入事实的规则式建议；仅生成待确认选题卡片文本，需人工确认后再入库。" />
        <Notice tone="gamboge" className="cmp-notice">
          下列建议需人工判断后再采纳；系统不会自动写入选题库或对外发布。
        </Notice>
        {opportunitiesLoading ? (
          <div className="cmp-loading"><Spinner /> 读取中…</div>
        ) : !opportunities || opportunities.length === 0 ? (
          <Empty title="暂无选题建议" desc="补充已导入报表并刷新快照后，这里会给出对标参考与高互动作品线索。" />
        ) : (
          <ul className="cmp-opportunity-list">
            {opportunities.map((opp, index) => {
              const meta = OPPORTUNITY_META[opp.kind]
              return (
                <li key={`${opp.kind}-${index}`} className="cmp-opportunity">
                  <div className="cmp-opportunity-head">
                    <Badge tone={meta.tone}>{meta.label}</Badge>
                    <span className="cmp-opportunity-title">{opp.title}</span>
                  </div>
                  <p className="cmp-opportunity-rationale">{opp.rationale}</p>
                  <p className="cmp-opportunity-card">建议选题：{opp.suggested_card}</p>
                  {opp.source_refs.length > 0 && (
                    <p className="cmp-opportunity-refs">参照：{opp.source_refs.join('、')}</p>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </Card>
    </>
  )
}
