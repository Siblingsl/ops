// DEV-DC02-R1（docs/45 §7.4 / §7.11.C / §8.10）：内嵌显示面宿主封装。
// P0 实测口径（DC00）：phonebeam@0.1.2 本构建 /embed.js 404、未暴露 `<phone-beam>`
// 自定义元素/事件/方法；故默认 embedMode='iframe'（session.embed 纯画面），控制条/文本/
// 按键经主进程 deviceSendInput（WS）兜底。component 模式仅作为将来 embed.js 可用时的
// 可配置保留项，不作为默认依赖。
// iframe 模式：直接渲染 `<iframe src={embedUrl} allow="fullscreen">`，状态由父级
// deviceSessionState 轮询处理，本组件 props 保持清晰。
import { useEffect, useRef, useState } from 'react'
import {
  createPhoneBeamElement,
  loadEmbedScript,
  type PhoneBeamConfig,
  type PhoneBeamElement,
  type PhoneBeamStats,
} from '@/lib/device-embed'
import type { DeviceEmbedMode } from '@/lib/desktop-presentation'
import '@/styles/device-embed.css'

export type DeviceEmbedPhase = 'ready' | 'ended' | 'error'

export type DeviceEmbedProps = {
  embedUrl: string
  wsUrl: string
  /** 默认 'iframe'（P0 实测口径）；'component' 为保留可配置项。 */
  embedMode?: DeviceEmbedMode
  onPhaseChange?: (phase: DeviceEmbedPhase) => void
  onStats?: (stats: PhoneBeamStats) => void
  onReady?: (config: PhoneBeamConfig) => void
  /** 脚本加载失败后的「重新连接」回调（父级 release 后重新 start 会话）。 */
  onRetry?: () => void
}

type EmbedStatus = 'loading' | 'ready' | 'failed'

export function DeviceEmbed({
  embedUrl,
  wsUrl,
  embedMode = 'iframe',
  onPhaseChange,
  onStats,
  onReady,
  onRetry,
}: DeviceEmbedProps) {
  const hostRef = useRef<HTMLDivElement | null>(null)
  const [status, setStatus] = useState<EmbedStatus>('loading')
  const [attempt, setAttempt] = useState(0)

  // 回调经 ref 取最新值，避免父级内联函数引用变化导致 effect 重复挂载/摘元素。
  const callbacksRef = useRef({ onPhaseChange, onStats, onReady })
  callbacksRef.current = { onPhaseChange, onStats, onReady }

  useEffect(() => {
    if (embedMode === 'iframe') return
    let cancelled = false
    let el: PhoneBeamElement | null = null
    const handlers: Partial<Record<'ready' | 'stats' | 'ended' | 'error', EventListener>> = {}

    void loadEmbedScript(embedUrl)
      .then(() => {
        if (cancelled) return
        const host = hostRef.current
        if (!host) return
        el = createPhoneBeamElement(wsUrl)

        handlers.ready = (event) => callbacksRef.current.onReady?.((event as CustomEvent<PhoneBeamConfig>).detail)
        handlers.stats = (event) => callbacksRef.current.onStats?.((event as CustomEvent<PhoneBeamStats>).detail)
        handlers.ended = () => callbacksRef.current.onPhaseChange?.('ended')
        handlers.error = () => callbacksRef.current.onPhaseChange?.('error')

        for (const [type, handler] of Object.entries(handlers)) {
          if (handler) el?.addEventListener(type, handler)
        }
        host.appendChild(el)
        if (!cancelled) setStatus('ready')
      })
      .catch(() => {
        if (!cancelled) setStatus('failed')
      })

    return () => {
      cancelled = true
      if (el) {
        for (const [type, handler] of Object.entries(handlers)) {
          if (handler) el.removeEventListener(type, handler)
        }
        if (el.parentElement) el.parentElement.removeChild(el)
      }
      el = null
    }
  }, [embedUrl, wsUrl, attempt, embedMode])

  // iframe 兜底模式（§7.11.C）：纯画面 iframe，不挂 `<phone-beam>`。
  if (embedMode === 'iframe') {
    return (
      <div className="device-embed-host" data-testid="device-screen">
        <iframe
          className="device-embed-iframe"
          src={embedUrl}
          allow="fullscreen"
          title="device-screen"
        />
      </div>
    )
  }

  if (status === 'failed') {
    return (
      <div className="device-embed-host device-embed-host--failed" data-testid="device-screen">
        <p className="device-embed-failed-text">画面组件加载失败，请重新连接手机。</p>
        <button
          type="button"
          className="device-embed-retry"
          data-testid="device-embed-retry"
          onClick={() => {
            setAttempt((value) => value + 1)
            onRetry?.()
          }}
        >
          重新连接
        </button>
      </div>
    )
  }

  return (
    <div className="device-embed-host" data-testid="device-screen" ref={hostRef}>
      {status === 'loading' && <div className="device-embed-loading" aria-hidden="true" />}
    </div>
  )
}
