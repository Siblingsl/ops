import { useQuery } from '@tanstack/react-query'
import { Clapperboard } from 'lucide-react'
import { Badge, Card, CardHeader, Empty, Notice, Skeleton } from '@/components/ui'
import { get } from '@/lib/api'
import { fmtNum } from '@/lib/format'
import type { VideoReviewBucket } from '../../../shared/video-review'
import {
  completionBarPercent,
  formatAvgViewSec,
  formatCompletionBP,
  formatWatchSec,
  hasVideoBuckets,
  isVideoBucket,
} from '../../../shared/video-review'
import './video-review.css'

function BucketCard({ bucket }: { bucket: VideoReviewBucket }) {
  return (
    <div className="video-review-bucket">
      <div className="video-review-bucket-head">
        <Badge tone="ink">{bucket.format_label || bucket.content_format}</Badge>
        <span className="video-review-bucket-works">{bucket.works} 篇</span>
      </div>
      <div className="video-review-stats">
        <div className="video-review-stat">
          <span className="video-review-stat-label">完播率</span>
          <span className="video-review-stat-value">{formatCompletionBP(bucket.avg_completion_bp)}</span>
          <div className="video-review-funnel" aria-hidden>
            <div className="video-review-funnel-bar" style={{ width: `${completionBarPercent(bucket.avg_completion_bp)}%` }} />
          </div>
        </div>
        <div className="video-review-stat">
          <span className="video-review-stat-label">平均观看时长</span>
          <span className="video-review-stat-value">{formatAvgViewSec(bucket.avg_view_duration_sec)}</span>
        </div>
        <div className="video-review-stat">
          <span className="video-review-stat-label">互动量</span>
          <span className="video-review-stat-value">{fmtNum(bucket.interactions)}</span>
        </div>
        <div className="video-review-stat">
          <span className="video-review-stat-label">观看总时长</span>
          <span className="video-review-stat-value">{formatWatchSec(bucket.watch_time_sec)}</span>
        </div>
      </div>
      {bucket.samples.length > 0 && (
        <ul className="video-review-samples">
          {bucket.samples.map((sample) => (
            <li key={sample.work_id} className="video-review-sample">
              <span className="video-review-sample-title">{sample.title || '未命名作品'}</span>
              <span className="video-review-sample-meta">
                完播 {formatCompletionBP(sample.completion_rate_bp)} · 均看 {formatAvgViewSec(sample.avg_view_duration_sec)} · 互动 {fmtNum(sample.interactions)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** VideoReviewPanel：当前账号的视频形态复盘分桶（完播率漏斗、平均观看时长、互动）；无数据显示「暂无」。 */
export function VideoReviewPanel({ accountId }: { accountId: string }) {
  const query = useQuery({
    queryKey: ['video-review', accountId],
    queryFn: () => get<VideoReviewBucket[]>('/review/video-buckets'),
    staleTime: 0,
    refetchOnMount: 'always',
  })
  const buckets = (query.data ?? []).filter((b) => b.account_id === accountId && isVideoBucket(b))
  return (
    <Card className="video-review-panel">
      <CardHeader
        title="视频形态复盘"
        desc="按形态汇总完播率、平均观看时长与互动表现；真实平台数据待采集上线后回填"
        action={<Clapperboard className="size-4 text-mist-400" />}
      />
      {query.isLoading ? (
        <Skeleton className="video-review-loading" />
      ) : query.isError ? (
        <Notice tone="gamboge">读取复盘数据失败。<ButtonRetry onRetry={() => void query.refetch()} /></Notice>
      ) : !hasVideoBuckets(buckets) ? (
        <Empty icon={<Clapperboard className="size-5" />} title="暂无" desc="录入视频作品的数据后，这里展示完播率与观看时长汇总。" />
      ) : (
        <div className="video-review-buckets">
          {buckets.map((bucket) => <BucketCard key={`${bucket.account_id}:${bucket.content_format}`} bucket={bucket} />)}
        </div>
      )}
    </Card>
  )
}

function ButtonRetry({ onRetry }: { onRetry: () => void }) {
  return (
    <button type="button" className="video-review-retry" onClick={onRetry}>重试</button>
  )
}
