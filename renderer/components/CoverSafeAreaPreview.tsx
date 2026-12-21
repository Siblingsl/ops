import { coverSafeArea, type CoverRatio } from '../../shared/video-assets'

interface CoverSafeAreaPreviewProps {
  ratio: CoverRatio
  height?: number
  showOcclusions?: boolean
}

// 双封面安全区预览（3:4 竖版推荐流 / 16:9 横版转发卡片）。
// 虚线框为安全区，阴影带为平台常见遮挡位置；只作设计提醒，不保证平台端不裁切。
export function CoverSafeAreaPreview({ ratio, height = 160, showOcclusions = true }: CoverSafeAreaPreviewProps) {
  const area = coverSafeArea(ratio)
  return (
    <div
      className="cover-safe-area"
      data-testid={`cover-safe-area-${ratio}`}
      style={{ aspectRatio: ratio === '3:4' ? '3 / 4' : '16 / 9', height }}
    >
      <div
        className="cover-safe-area__frame"
        style={{
          left: `${area.x * 100}%`,
          top: `${area.y * 100}%`,
          width: `${area.width * 100}%`,
          height: `${area.height * 100}%`,
        }}
      />
      {showOcclusions && area.occlusions.map((o) => (
        <div
          key={o.id}
          className="cover-safe-area__occlusion"
          title={o.label}
          style={{
            left: `${o.x * 100}%`,
            top: `${o.y * 100}%`,
            width: `${o.width * 100}%`,
            height: `${o.height * 100}%`,
          }}
        />
      ))}
    </div>
  )
}
