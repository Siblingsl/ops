// DEV-DC02-R1（docs/45 §7.4 / §8.3.B / §8.5 / §8.10）：手机画面宿主容器。
// 圆角/边框/阴影/遮罩全部做在宿主容器上；不穿透 `<phone-beam>` 的 Shadow DOM。
// 支持设备工作台（400×840 舞台）与设备坞（紧凑尺寸）两种变体；
// 加载骨架 / 断线占位 / 未授权指引占位 / AI 占用遮罩都在本层渲染。
import { DeviceEmbed, type DeviceEmbedPhase, type DeviceEmbedProps } from './DeviceEmbed'
import type { PhoneBeamConfig, PhoneBeamStats } from '@/lib/device-embed'
import '@/styles/device-embed.css'

export type DeviceScreenVariant = 'workspace' | 'dock'

/** 宿主占位状态：live/loading 走内嵌画面，其余渲染对应占位。 */
export type DeviceScreenStatus = 'loading' | 'live' | 'disconnected' | 'unauthorized' | 'ended'

export type DeviceScreenProps = {
  embedUrl: string
  wsUrl: string
  /** 默认 'iframe'（P0 实测口径）；'component' 为保留可配置项。 */
  embedMode?: DeviceEmbedProps['embedMode']
  /** 工作台 400×840 舞台 / 设备坞紧凑尺寸。 */
  variant?: DeviceScreenVariant
  /** 父级 deviceSessionState 派生的占位状态（兜底状态归父级轮询）。 */
  status?: DeviceScreenStatus
  /** AI 占用（lease active & scope act）：遮罩拦截人手指针。 */
  aiBusy?: boolean
  /** 占位文案覆盖（默认按 status 取 §8.6 文案）。 */
  placeholderText?: string
  onRetry?: () => void
  onPhaseChange?: (phase: DeviceEmbedPhase) => void
  onStats?: (stats: PhoneBeamStats) => void
  onReady?: (config: PhoneBeamConfig) => void
}

const PLACEHOLDER_COPY: Record<Exclude<DeviceScreenStatus, 'loading' | 'live'>, string> = {
  disconnected: '画面连接已断开，正在重连…',
  unauthorized: '设备未授权：请先在手机上完成调试授权或信任此电脑后重试。',
  ended: '连接已断开',
}

export function DeviceScreen({
  embedUrl,
  wsUrl,
  embedMode = 'iframe',
  variant = 'workspace',
  status = 'live',
  aiBusy = false,
  placeholderText,
  onRetry,
  onPhaseChange,
  onStats,
  onReady,
}: DeviceScreenProps) {
  const showEmbed = status === 'live' || status === 'loading'
  const placeholder = placeholderText ?? PLACEHOLDER_COPY[status as keyof typeof PLACEHOLDER_COPY]

  return (
    <div className={`device-screen-shell device-screen-shell--${variant}`} data-testid="device-screen-shell">
      {showEmbed ? (
        <DeviceEmbed
          embedUrl={embedUrl}
          wsUrl={wsUrl}
          embedMode={embedMode}
          onPhaseChange={onPhaseChange}
          onStats={onStats}
          onReady={onReady}
          onRetry={onRetry}
        />
      ) : (
        <div className="device-screen-placeholder" data-testid="device-screen-placeholder">
          <p className="device-screen-placeholder-text">{placeholder}</p>
        </div>
      )}

      {status === 'loading' && (
        <div className="device-screen-loading" aria-hidden="true" data-testid="device-screen-loading" />
      )}

      {aiBusy && (
        <div className="device-screen-ai-mask" role="alert" data-testid="device-screen-ai-mask">
          <span className="device-screen-ai-mask-text">AI 操作中 · 点击人工接管后可手动操作</span>
        </div>
      )}
    </div>
  )
}
