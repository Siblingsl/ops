import type { VideoBeat } from './video-assets'

// D-05 / 视频形态跨平台派生：前后端共享类型。
// 派生目标仅为只读建议；planned 平台尚未开放，不可创建作品。切片清单逐篇确认保存，
// 不做批量造作品、不做自动发布。

export interface DeriveTargetOption {
  platform: string
  format: string
  platform_label: string
  format_label: string
  available: boolean
  planned: boolean
}

export interface DeriveTargetsView {
  source_platform: string
  source_format: string
  source_labels: { platform: string; format: string }
  targets: DeriveTargetOption[]
  note: string
}

// 口播稿 ↔ beats 预览互转（纯预览，不落库）。
export interface ScriptPreviewResponse {
  script?: string
  beats?: VideoBeat[]
  draft?: boolean
}

export interface SliceCandidate {
  position: number
  start_sec: number
  end_sec: number
  title: string
  hook_text: string
  subtitle_suggestion: string
  source: 'beat' | 'auto'
}

export interface SlicePreviewResponse {
  candidates: SliceCandidate[]
}

export interface SliceSaveItem {
  start_sec: number
  end_sec: number
  title: string
  hook_text: string
  subtitle_suggestion: string
}

export interface SliceSaveRequest {
  slices: SliceSaveItem[]
}

export interface SliceRecord {
  id: string
  work_id: string
  position: number
  start_sec: number
  end_sec: number
  title: string
  hook_text: string
  subtitle_suggestion: string
  created_by: string | null
  created_at: string
}

export interface SliceListResponse {
  slices: SliceRecord[]
}

export interface TopicReviewWork {
  work_id: string
  source_work_id?: string | null
  title: string
  platform: string
  platform_label: string
  content_format: string
  format_label: string
  format_family: string
  status: string
  reads?: number | null
  impressions?: number | null
  interactions: number
  completion_rate_bp?: number | null
  avg_view_duration_sec?: number | null
  watch_time_sec: number
}

export interface TopicReviewResult {
  work_id: string
  topic_id?: string | null
  works: TopicReviewWork[]
  summary: Record<string, unknown>
}

// 单次保存切片数量上限（与后端 maxSliceCandidates 对齐）。
export const MAX_SLICE_SLICES = 12
