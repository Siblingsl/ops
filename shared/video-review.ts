// D-02 / UD-02-3/4：视频形态复盘聚合共享类型与纯函数。
// 后端只读接口 GET /api/v1/review/video-buckets 返回 VideoReviewBucket[]。
// 本文件为新增独立模块，不改动 shared/types.ts 既有导出契约。

export interface VideoReviewSample {
  work_id: string
  title: string
  completion_rate_bp?: number | null
  avg_view_duration_sec?: number | null
  interactions: number
}

export interface VideoReviewBucket {
  account_id: string
  platform: string
  account_name: string
  content_format: string
  format_label: string
  format_family: string
  works: number
  avg_completion_bp?: number | null
  avg_view_duration_sec?: number | null
  interactions: number
  watch_time_sec: number
  avg_reads?: number | null
  samples: VideoReviewSample[]
}

/** 注册表口径：仅视频族分桶进入复盘视频面板。 */
export function isVideoBucket(bucket: VideoReviewBucket): boolean {
  return bucket.format_family === 'video'
}

/** 完播率基点（0..10000）转百分比文案；无数据返回「暂无」。 */
export function formatCompletionBP(bp?: number | null): string {
  if (bp === null || bp === undefined) return '暂无'
  const percent = Math.min(100, Math.max(0, bp / 100))
  return `${percent.toFixed(2)}%`
}

/** 平均观看时长（秒）文案；无数据返回「暂无」。 */
export function formatAvgViewSec(sec?: number | null): string {
  if (sec === null || sec === undefined) return '暂无'
  if (sec < 60) return `${sec} 秒`
  const minutes = Math.floor(sec / 60)
  const rest = sec % 60
  return rest === 0 ? `${minutes} 分钟` : `${minutes} 分 ${rest} 秒`
}

/** 观看总时长（秒）文案。 */
export function formatWatchSec(sec: number): string {
  return `${sec.toLocaleString('zh-CN')} 秒`
}

/** 完播率漏斗条宽度（0..100），用于柱状/漏斗可视化；无数据返回 0。 */
export function completionBarPercent(bp?: number | null): number {
  if (bp === null || bp === undefined) return 0
  return Math.min(100, Math.max(0, bp / 100))
}

/** 面板是否整体无数据：没有任何视频族分桶。 */
export function hasVideoBuckets(buckets: VideoReviewBucket[]): boolean {
  return buckets.some(isVideoBucket)
}
