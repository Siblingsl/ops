// A-07 / UA-07-5：Reddit 情报引擎前后端共享类型（docs/44 §5.2 / §6.1）。

export type IntelligenceTier = 'oauth' | 'rss' | 'search'
export type IntelligenceIngestTier = 'oauth' | 'rss' | 'desktop' | 'search'
export type IntelligenceSignalType =
  | 'trend_breakout'
  | 'pain_point'
  | 'debate'
  | 'tool_showcase'
  | 'case_study'
export type IntelligenceGap = 'high' | 'medium' | 'low' | 'unknown'
export type IntelligenceSignalStatus = 'new' | 'adopted_topic' | 'saved_material' | 'dismissed'

export interface IntelligencePreset {
  key: string
  name: string
  description: string
  subreddits: string[]
  sort_mode: string
  flair_filters: Record<string, unknown>
  min_score: number
  min_comments: number
}

export interface IntelligenceSource {
  id: string
  provider: string
  tier: IntelligenceTier
  subreddit: string
  sort_mode: string
  flair_filters: Record<string, unknown>
  min_score: number
  min_comments: number
  interval_min: number
  enabled: boolean
  paused_until?: string | null
  fail_count: number
  last_ok_at?: string | null
  last_error: string
  created_at: string
  updated_at: string
}

export interface IntelligenceSignal {
  id: string
  source_id?: string | null
  provider: string
  external_id: string
  subreddit: string
  canonical_url: string
  title_orig: string
  title_zh: string
  summary_zh: string
  signal_type: IntelligenceSignalType
  keywords_bilingual: string[]
  metrics_json: Record<string, unknown>
  velocity_score?: number | null
  debate_ratio?: number | null
  cross_border_gap: IntelligenceGap
  risk_flags: string[]
  synthesis_json: Record<string, unknown>
  ingest_tier: IntelligenceIngestTier
  status: IntelligenceSignalStatus
  adopted_topic_id?: string | null
  first_seen_at: string
  last_seen_at: string
}
