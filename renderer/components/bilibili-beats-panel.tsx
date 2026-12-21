import { Badge, Card } from '@/components/ui'
import {
  BILIBILI_BEAT_MARKERS,
  BILIBILI_MARKER_LABEL,
  airdropChapters,
  formatAirdropStamp,
  type BilibiliBeatInput,
  type BilibiliBeatMarker,
} from '@/lib/bilibili-beats'
import '@/styles/bilibili-beats.css'

interface BilibiliBeatsPanelProps {
  beats: BilibiliBeatInput[]
  canWrite?: boolean
  onToggleMarker?: (index: number, marker: BilibiliBeatMarker) => void
}

// C-06 UC-06-2：B站节拍标记最小可行面板。
// 复用 D-01 beats 类型；不直接改 BeatsEditor/Editor.tsx，由后续编辑器接入。
export function BilibiliBeatsPanel({ beats, canWrite = false, onToggleMarker }: BilibiliBeatsPanelProps) {
  const chapters = airdropChapters(beats)

  return (
    <section className="bili-beats-panel" data-testid="bilibili-beats-panel">
      <Card className="overflow-hidden">
        <div className="bili-beats-head">
          <h2 className="bili-beats-title">B站节拍标记</h2>
          <p className="bili-beats-desc">
            弹幕互动位引导发弹幕；三连唤醒位放在干货交付后的高峰节拍，不在开头 10 秒；空降坐标汇总为分段看点。
          </p>
        </div>

        <ul className="bili-beat-list">
          {beats.map((beat, index) => {
            const markers = beat.bilibili_markers ?? []
            return (
              <li key={`${beat.id ?? 'draft'}-${index}`} className="bili-beat-item">
                <div className="bili-beat-row">
                  <span className="bili-beat-name">{beat.chapter_title || `第 ${index + 1} 拍`}</span>
                  <div className="bili-marker-chips">
                    {BILIBILI_BEAT_MARKERS.map((marker) => {
                      const active = markers.includes(marker)
                      return (
                        <button
                          key={marker}
                          type="button"
                          disabled={!canWrite}
                          aria-pressed={active}
                          className={`bili-marker-chip ${active ? 'is-active' : ''}`}
                          onClick={() => onToggleMarker?.(index, marker)}
                        >
                          {BILIBILI_MARKER_LABEL[marker]}
                        </button>
                      )
                    })}
                  </div>
                </div>
                {markers.map((marker) => (
                  <Badge key={marker} tone="ink" className="bili-marker-badge">
                    {BILIBILI_MARKER_LABEL[marker]}
                  </Badge>
                ))}
              </li>
            )
          })}
        </ul>

        {chapters.length > 0 && (
          <div className="bili-airdrop">
            <h3 className="bili-airdrop-title">分段看点 / 空降坐标</h3>
            <ul className="bili-airdrop-list">
              {chapters.map((chapter) => (
                <li key={chapter.start_sec} className="bili-airdrop-item">
                  <span className="bili-airdrop-time">{formatAirdropStamp(chapter.start_sec)}</span>
                  <span className="bili-airdrop-name">{chapter.title}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>
    </section>
  )
}
