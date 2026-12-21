// A-08 / UA-08-5：竞品分析页共享类型与指标/来源字典。
// 数据只来自已导入/已授权来源（external_account_fact / external_work_fact）；
// 选题机会为只读建议，需人工确认后再入库。

export interface CompetitorAccount {
  id: string
  name: string
  provider: string
  platform: string
  external_key: string
  note: string
  created_by: string
  created_at: string
  updated_at: string
}

export interface CompetitorWatch {
  id: string
  competitor_account_id: string
  metric_keys: string[]
  enabled: boolean
  interval_minutes: number | null
  created_by: string
  created_at: string
  updated_at: string
}

export interface CompetitorSnapshot {
  id: string
  competitor_account_id: string
  snapshot_date: string
  platform: string
  metrics: Record<string, number | string>
  work_count: number
  source_fact_count: number
  created_at: string
}

export interface RankingEntry extends CompetitorAccount {
  snapshot_date: string
  metrics: Record<string, number | string>
  work_count: number
  source_fact_count: number
  rank: number
  metric_value: number | null
}

export interface CompareEntry extends CompetitorAccount {
  latest_snapshot_date: string
  metric_value: number | null
  metric_average: number | null
  snapshot_count: number
  work_count: number
  source_fact_count: number
}

export interface TrendPoint {
  date: string
  value: number | null
}

export interface Opportunity {
  kind: 'benchmark' | 'top_work' | 'sparse_data'
  title: string
  rationale: string
  suggested_card: string
  source_refs: string[]
}

export const COMPETITOR_METRICS: { key: string; label: string }[] = [
  { key: 'fans', label: '粉丝' },
  { key: 'likes', label: '点赞' },
  { key: 'collects', label: '收藏' },
  { key: 'comments', label: '评论' },
  { key: 'plays', label: '播放' },
  { key: 'shares', label: '转发' },
]

export const COMPETITOR_PROVIDERS: { key: string; label: string }[] = [
  { key: 'qiangua', label: '千瓜' },
  { key: 'chanmama', label: '蝉妈妈' },
  { key: 'huitun', label: '灰豚' },
  { key: 'manual', label: '手动录入' },
]

export function metricLabel(key: string): string {
  return COMPETITOR_METRICS.find((item) => item.key === key)?.label ?? key
}

export function providerLabel(key: string): string {
  return COMPETITOR_PROVIDERS.find((item) => item.key === key)?.label ?? key
}

export function metricValue(metrics: Record<string, number | string> | undefined, key: string): number | null {
  if (!metrics) return null
  const raw = metrics[key]
  if (raw === undefined || raw === null || raw === '') return null
  const n = typeof raw === 'number' ? raw : Number(raw)
  return Number.isFinite(n) ? n : null
}

export function formatMetric(value: number | null): string {
  if (value === null) return '—'
  if (Math.abs(value) >= 10_000) return `${(value / 10_000).toFixed(1)} 万`
  return String(Math.round(value * 100) / 100)
}
