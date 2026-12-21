// A-08 / UA-08-5：单账号指标趋势图（纯 SVG，不引入新依赖）。
// 只连接已采样的快照点；空值断点不补线。颜色收敛到 competitor-analytics.css 的 cmp- Token。
import { useMemo } from 'react'
import type { TrendPoint } from './CompetitorTypes'
import { formatMetric } from './CompetitorTypes'

const WIDTH = 640
const HEIGHT = 220
const MARGIN = { top: 18, right: 20, bottom: 28, left: 52 }

interface CompetitorTrendChartProps {
  points: TrendPoint[]
  metricLabel: string
}

export function CompetitorTrendChart({ points, metricLabel }: CompetitorTrendChartProps) {
  const model = useMemo(() => {
    const valid = points.filter((p): p is TrendPoint & { value: number } => p.value !== null)
    if (valid.length === 0) return null
    const max = Math.max(...valid.map((p) => p.value))
    const safeMax = max > 0 ? max : 1
    const plotW = WIDTH - MARGIN.left - MARGIN.right
    const plotH = HEIGHT - MARGIN.top - MARGIN.bottom
    const x = (index: number) => MARGIN.left + (valid.length === 1 ? plotW / 2 : (index / (valid.length - 1)) * plotW)
    const y = (value: number) => MARGIN.top + (1 - value / safeMax) * plotH
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((ratio) => ({
      ratio,
      value: safeMax * ratio,
      y: MARGIN.top + (1 - ratio) * plotH,
    }))
    const labelStep = Math.max(1, Math.ceil(valid.length / 5))
    return { valid, safeMax, x, y, ticks, labelStep }
  }, [points])

  if (!model) {
    return (
      <div className="cmp-chart-empty" role="img" aria-label={`${metricLabel}趋势暂无数据`}>
        暂无已导入的快照数据，刷新快照后展示趋势。
      </div>
    )
  }

  const { valid, x, y, ticks, labelStep } = model
  const linePath = valid.map((p, index) => `${index === 0 ? 'M' : 'L'}${x(index).toFixed(1)} ${y(p.value).toFixed(1)}`).join(' ')

  return (
    <svg
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      role="img"
      aria-label={`${metricLabel}近段时间趋势，共 ${valid.length} 个采样点`}
      className="cmp-chart"
    >
      {ticks.map((tick) => (
        <g key={`tick-${tick.ratio}`}>
          <line className="cmp-chart-grid" x1={MARGIN.left} y1={tick.y} x2={WIDTH - MARGIN.right} y2={tick.y} />
          <text x={MARGIN.left - 8} y={tick.y + 3.5} textAnchor="end" fontSize={10.5} className="cmp-chart-axis">
            {formatMetric(tick.value)}
          </text>
        </g>
      ))}
      {valid.map((p, index) => (
        <g key={`point-${p.date}-${index}`}>
          {index % labelStep === 0 && (
            <text x={x(index)} y={HEIGHT - 8} textAnchor="middle" fontSize={10} className="cmp-chart-axis">
              {p.date.slice(5)}
            </text>
          )}
          <circle className="cmp-chart-dot" cx={x(index)} cy={y(p.value)} r={3} />
        </g>
      ))}
      <path className="cmp-chart-line" d={linePath} fill="none" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}
