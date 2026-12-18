// DEV-DC02-R2（docs/45 §8.3.B / §8.4 / §8.5 / §8.7 / §8.8 / §8.10）：
// `/agent/devices` 设备工作台：左设备坞 + 中画面舞台 + 右会话信息。
// 设备数据来自 R0 桌面桥（deviceList/deviceRuntimeStatus）与服务端 GET /agent/devices（按 short_id 匹配）；
// 会话由 useDeviceSession 建立/复用，卸载或切设备由 hook 释放 viewer 引用。无假数据，无批量入口。
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { RefreshCw, Smartphone } from 'lucide-react'
import { deviceApi } from '@/lib/device-api'
import {
  deviceGetSettings,
  deviceList,
  deviceRuntimeStatus,
  deviceSaveScreenshot,
  deviceSendInput,
  deviceStopSession,
} from '@/lib/device-bridge'
import { useDeviceCapabilities, useDeviceSession } from '@/lib/use-device'
import { isElectronDesktop } from '@/lib/desktop-presentation.js'
import type {
  DeviceConnection,
  DeviceEmbedMode,
  DevicePlatform,
  DeviceSessionStateResult,
  DeviceState,
  DeviceSummary,
} from '@/lib/desktop-presentation'
import type { DeviceKeyName, PhoneBeamConfig } from '@/lib/device-embed'
import { DeviceScreen, type DeviceScreenStatus } from './DeviceScreen'
import { DeviceTextInput } from './DeviceTextInput'
import { DeviceControlBar, type DeviceControlBarStatus } from './DeviceControlBar'
import '@/styles/device-workspace.css'

/** 工作台设备行：本地设备为主，服务端记录按 short_id 附着租约信息。 */
type DeviceRow = {
  /** 本地 deviceKey（服务端-only 行用服务端 id 占位，不可起会话）。 */
  key: string
  shortId: string
  platform: DevicePlatform
  name: string
  state: DeviceState
  connection: DeviceConnection
  online: boolean
  /** 本机设备才可发起/复用投屏会话；服务端记录但本机未列出的设备为 false。 */
  local: boolean
  activeGrantId: string | null
  activeGrantScope: 'act' | 'observe' | null
}

function platformLabel(platform: DevicePlatform): string {
  return platform === 'android' ? 'Android' : 'iPhone'
}

/** 桥结果成功型不能靠 ok 窄化出错误型；按字面量读取 code/message（仿 LocalDevices）。 */
function bridgeError(res: unknown): { code: string; message: string } {
  if (typeof res === 'object' && res !== null) {
    const maybe = res as { code?: unknown; message?: unknown }
    return {
      code: typeof maybe.code === 'string' ? maybe.code : '',
      message: typeof maybe.message === 'string' ? maybe.message : '',
    }
  }
  return { code: '', message: '' }
}

function stateDot(row: DeviceRow): { kind: 'success' | 'confirm' | 'danger' | 'muted'; label: string } {
  switch (row.state) {
    case 'device':
      return { kind: 'success', label: '已连接' }
    case 'unauthorized':
    case 'unpaired':
      return { kind: 'confirm', label: '未授权' }
    case 'offline':
      return { kind: 'muted', label: '已断开' }
    default:
      return { kind: 'muted', label: '未检测' }
  }
}

function deriveScreenStatus(row: DeviceRow | undefined, state: DeviceSessionStateResult | null): DeviceScreenStatus {
  if (!row) return 'unauthorized'
  if (!row.local) return 'disconnected'
  if (row.state === 'unauthorized' || row.state === 'unpaired') return 'unauthorized'
  if (!state) return 'loading'
  switch (state.state) {
    case 'connecting':
      return 'loading'
    case 'disconnected':
      return 'disconnected'
    case 'ended':
      return 'ended'
    default:
      return 'live'
  }
}

const STATUS_META: Record<DeviceScreenStatus, DeviceControlBarStatus> = {
  loading: { phase: 'connecting', label: '连接中', detail: '正在连接手机画面…', colorToken: '--ops-muted' },
  live: { phase: 'live', label: '实时', detail: '画面已连接，可手动操作。', colorToken: '--ops-success' },
  disconnected: { phase: 'disconnected', label: '连接已断开', detail: '手机已断开，请重新连接数据线后刷新。', colorToken: '--ops-danger' },
  unauthorized: { phase: 'unauthorized', label: '未授权', detail: '请先在手机上完成调试授权或信任此电脑。', colorToken: '--ops-confirm' },
  ended: { phase: 'disconnected', label: '连接已断开', detail: '画面会话已结束，请重新连接。', colorToken: '--ops-danger' },
}

const ANDROID_STEPS = [
  '安装 Android Platform Tools（adb，需在系统 PATH 中）；PhoneBeam 运行时已随 OPS 分发。',
  '用数据线连接 Android 手机并解锁屏幕。',
  '在手机「开发者选项」开启「USB 调试」，弹窗点「允许」。',
  '回到本页点「重新检测」，投屏期间保持亮屏。',
]

const IOS_STEPS = [
  '在 Windows 上安装 Apple Mobile Device 服务。',
  '用数据线连接 iPhone，解锁后点「信任此电脑」。',
  'iOS 17.4+：在 设置 → 隐私与安全性 → 开发者模式 开启开发者模式。',
  '首次连接会自动安装 Developer Disk Image（约 1–2 分钟），保持手机解锁。',
]

async function loadRows(): Promise<DeviceRow[]> {
  const [listRes, runtimeRes, serverRes] = await Promise.allSettled([
    deviceList(),
    deviceRuntimeStatus(false),
    deviceApi.listDevices(),
  ])

  const locals: DeviceSummary[] = []
  if (listRes.status === 'fulfilled' && listRes.value.ok) locals.push(...listRes.value.devices)
  if (runtimeRes.status === 'fulfilled' && runtimeRes.value.ok) locals.push(...runtimeRes.value.devices)
  const seenKeys = new Set<string>()
  const deduped = locals.filter((device) => {
    if (seenKeys.has(device.deviceKey)) return false
    seenKeys.add(device.deviceKey)
    return true
  })

  const server = serverRes.status === 'fulfilled' ? serverRes.value.devices : []
  const rows: DeviceRow[] = deduped.map((device) => {
    const sv = server.find((item) => item.short_id === device.maskedId)
    return {
      key: device.deviceKey,
      shortId: device.maskedId,
      platform: device.platform,
      name: device.name,
      state: device.state,
      connection: device.connection,
      online: device.state !== 'offline' && device.state !== 'unknown',
      local: true,
      activeGrantId: sv?.active_grant_id ?? null,
      activeGrantScope: sv?.active_grant_scope ?? null,
    }
  })

  // 服务端记录但本机当前未列出的设备（如已拔线/来自另一台电脑）：保留展示并标离线。
  for (const sv of server) {
    if (!rows.some((row) => row.shortId === sv.short_id)) {
      rows.push({
        key: sv.id,
        shortId: sv.short_id,
        platform: sv.platform,
        name: sv.name,
        state: sv.state as DeviceState,
        connection: sv.connection as DeviceConnection,
        online: sv.online,
        local: false,
        activeGrantId: sv.active_grant_id,
        activeGrantScope: sv.active_grant_scope,
      })
    }
  }
  return rows
}

export default function Devices() {
  const desktop = isElectronDesktop(navigator.userAgent)
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const caps = useDeviceCapabilities()
  // 仅特性开关关闭时显示「尚未启用」整页态；device_offline / policy / vision 等能力原因走各自状态提示，避免误报。
  const flagOff = !caps.loading && !caps.available && caps.reason === 'agent_feature_unavailable'

  const [rows, setRows] = useState<DeviceRow[]>([])
  const [selectedKey, setSelectedKey] = useState('')
  const [textOpen, setTextOpen] = useState(false)
  const [mirrorError, setMirrorError] = useState('')
  const [readyConfig, setReadyConfig] = useState<PhoneBeamConfig | null>(null)
  const [embedMode, setEmbedMode] = useState<DeviceEmbedMode>('iframe')
  const stageRef = useRef<HTMLElement | null>(null)

  const refresh = useCallback(async () => {
    const next = await loadRows()
    setRows(next)
    setSelectedKey((current) => {
      const hit = current ? next.find((row) => row.key === current) : undefined
      return hit?.key ?? next.find((row) => row.online)?.key ?? next[0]?.key ?? ''
    })
  }, [])

  useEffect(() => {
    let alive = true
    void (async () => {
      const [next, settingsRes] = await Promise.all([loadRows(), deviceGetSettings()])
      if (!alive) return
      setRows(next)
      if (settingsRes.ok) setEmbedMode(settingsRes.settings.embedMode)
      const param = searchParams.get('device')
      const hit = param
        ? next.find((row) => row.key === param || row.shortId === param)
        : next.find((row) => row.online) ?? next[0]
      setSelectedKey(hit?.key ?? '')
    })()
    return () => { alive = false }
  }, [searchParams])

  const selectedRow = rows.find((row) => row.key === selectedKey)
  // 特性关闭时不启动/复用任何投屏会话，避免在禁用态仍拉起本机运行时。
  const session = useDeviceSession(selectedRow?.local && !flagOff ? selectedRow.key : '', embedMode)
  const status = deriveScreenStatus(selectedRow, session.sessionState)
  const statusMeta = STATUS_META[status]
  const aiBusy = selectedRow?.activeGrantScope === 'act'

  const sendKey = useCallback(
    (name: DeviceKeyName) => {
      if (!session.sessionId) return
      void deviceSendInput(session.sessionId, { type: 'key', name })
    },
    [session.sessionId],
  )

  const sendText = useCallback(
    (text: string) => {
      setTextOpen(false)
      if (!session.sessionId) return
      void deviceSendInput(session.sessionId, { type: 'text', text })
    },
    [session.sessionId],
  )

  const sendKeyframe = useCallback(() => {
    if (!session.sessionId) return
    void deviceSendInput(session.sessionId, { type: 'keyframe' })
  }, [session.sessionId])

  const saveScreenshot = useCallback(() => {
    if (!session.sessionId) return
    void deviceSaveScreenshot(session.sessionId)
  }, [session.sessionId])

  const enterFullscreen = useCallback(() => {
    const stage = stageRef.current
    if (stage && typeof stage.requestFullscreen === 'function') void stage.requestFullscreen()
  }, [])

  const stopMirror = useCallback(async () => {
    setMirrorError('')
    if (!session.sessionId) return
    const res = await deviceStopSession(session.sessionId)
    if (!res.ok) {
      const err = bridgeError(res)
      setMirrorError(
        err.code === 'device_grant_active'
          ? 'AI 正在使用这台手机，请先点「人工接管」或「停止」，再关闭投屏。'
          : err.message || '关闭投屏失败，请重试。',
      )
    }
  }, [session.sessionId])

  const askAi = useCallback(() => {
    if (!selectedRow) return
    navigate(`/agent?device=${encodeURIComponent(selectedRow.shortId)}&pick=1`)
  }, [navigate, selectedRow])

  const useInAi = useCallback(() => {
    if (!selectedRow) return
    navigate(`/agent?device=${encodeURIComponent(selectedRow.shortId)}`)
  }, [navigate, selectedRow])

  // §8.6：Web 端不显示入口；直接访问 URL 给桌面端专属空态，不画假画面。
  if (!desktop) {
    return (
      <div className="devices-page" data-testid="devices-page">
        <div className="devices-empty" data-testid="devices-empty">
          <div className="device-empty-icon" aria-hidden="true"><Smartphone /></div>
          <h1 className="device-empty-title">手机设备连接器仅在 OPS 桌面端可用。</h1>
          <p className="device-empty-text">浏览器端不支持连接手机投屏与反控；请在 OPS 桌面端打开手机设备。</p>
          <button type="button" className="device-btn device-btn--primary" onClick={() => navigate('/settings/local/devices')}>
            去设置开启
          </button>
        </div>
      </div>
    )
  }

  // 服务端 flag 关闭：整页如实提示，不渲染设备列表/操作入口（§8.6、红线 §10.4）。
  if (flagOff) {
    return (
      <div className="devices-page" data-testid="devices-page">
        <div className="devices-empty" data-testid="devices-empty">
          <div className="device-empty-icon"><Smartphone aria-hidden="true" /></div>
          <h1 className="device-empty-title">设备连接器尚未启用（服务端未打开 device_connector）。</h1>
          <p className="device-empty-text">请联系管理员在智能体能力中打开后再使用手机设备。</p>
        </div>
      </div>
    )
  }

  const width = Number(readyConfig?.width)
  const height = Number(readyConfig?.height)
  const resolution = Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0 ? `${width}×${height}` : '—'
  const orientation = Number.isFinite(width) && width > 0 ? (width <= height ? '竖屏+' : '横屏+') : '—'
  const fps = session.sessionState?.fps
  const caption = [
    selectedRow?.name,
    selectedRow ? platformLabel(selectedRow.platform) : '',
    resolution,
    fps ? `${fps}fps` : '',
    statusMeta.label,
  ].filter(Boolean).join(' · ')

  return (
    <div className="devices-page" data-testid="devices-page">
      <aside className="devices-list" data-testid="devices-list">
        <header className="devices-list-head">
          <span className="devices-list-title">设备列表</span>
          <button
            type="button"
            className="devices-refresh"
            data-testid="device-refresh"
            aria-label="刷新设备列表"
            onClick={() => void refresh()}
          >
            <RefreshCw size={15} aria-hidden="true" />
          </button>
        </header>

        {rows.length === 0 ? (
          <p className="devices-list-empty">把手机用数据线连到电脑，解锁并允许调试 / 信任后点刷新。</p>
        ) : (
          <ul className="devices-list-body">
            {rows.map((row) => {
              const dot = stateDot(row)
              const active = row.key === selectedKey
              return (
                <li key={row.key}>
                  <button
                    type="button"
                    className={`device-row${active ? ' device-row--active' : ''}`}
                    data-testid={`device-row-${row.shortId}`}
                    aria-pressed={active}
                    onClick={() => setSelectedKey(row.key)}
                  >
                    <Smartphone size={20} className="device-row-icon" aria-hidden="true" />
                    <span className="device-row-main">
                      <span className="device-row-name">{row.name}</span>
                      <span className="device-row-sub">{platformLabel(row.platform)} · {row.shortId}</span>
                    </span>
                    <span className={`device-dot device-dot--${dot.kind}`} aria-hidden="true" />
                    <span className="device-row-state">{dot.label}</span>
                  </button>
                </li>
              )
            })}
          </ul>
        )}

        <footer className="devices-list-foot">
          <button
            type="button"
            className="device-btn device-btn--secondary"
            disabled={!selectedRow}
            onClick={useInAi}
          >
            在 AI 对话中使用
          </button>
        </footer>
      </aside>

      <section className="device-stage" data-testid="device-stage" ref={stageRef}>
        {rows.length === 0 ? (
          <div className="devices-empty" data-testid="devices-empty">
            <div className="device-empty-icon" aria-hidden="true"><Smartphone /></div>
            <h1 className="device-empty-title">还没有连接手机</h1>
            <p className="device-empty-text">按以下步骤准备 Android 或 iPhone，连接后回到本页刷新。</p>
            <div className="devices-empty-guides">
              <div className="devices-empty-guide">
                <p className="devices-empty-guide-platform">Android</p>
                <ol>{ANDROID_STEPS.map((step, index) => <li key={index}>{step}</li>)}</ol>
              </div>
              <div className="devices-empty-guide">
                <p className="devices-empty-guide-platform">iPhone（iOS）</p>
                <ol>{IOS_STEPS.map((step, index) => <li key={index}>{step}</li>)}</ol>
              </div>
            </div>
            <div className="devices-empty-actions">
              <button type="button" className="device-btn device-btn--secondary" onClick={() => void refresh()}>
                重新检测
              </button>
              <button type="button" className="device-btn device-btn--primary" onClick={() => navigate('/settings/local/devices')}>
                去设置开启
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="device-stage-caption" role="status">{caption}</div>
            <div className="device-stage-screen">
              <DeviceScreen
                embedUrl={session.embedUrl}
                wsUrl={session.wsUrl}
                embedMode={embedMode}
                variant="workspace"
                status={status}
                aiBusy={aiBusy}
                onRetry={session.reload}
                onReady={setReadyConfig}
              />
            </div>
            <DeviceControlBar
              platform={selectedRow?.platform ?? 'android'}
              disabled={aiBusy || status === 'disconnected' || status === 'unauthorized' || status === 'ended'}
              status={statusMeta}
              onKey={sendKey}
              onText={() => setTextOpen(true)}
              onKeyframe={sendKeyframe}
              onScreenshot={saveScreenshot}
              onFullscreen={enterFullscreen}
            />
            {textOpen && (
              <DeviceTextInput onSend={sendText} onCancel={() => setTextOpen(false)} autoFocus />
            )}
          </>
        )}
      </section>

      <aside className="devices-info" data-testid="device-session-info">
        <h2 className="devices-info-name">{selectedRow?.name ?? '未选择设备'}</h2>
        {selectedRow && (
          <span className="device-platform-badge" data-platform={selectedRow.platform}>{platformLabel(selectedRow.platform)}</span>
        )}

        <dl className="devices-info-list">
          <div className="devices-info-row">
            <dt>状态</dt>
            <dd>{statusMeta.label}{fps ? ` · ${fps}fps` : ''}</dd>
          </div>
          <div className="devices-info-row">
            <dt>分辨率</dt>
            <dd>{resolution}</dd>
          </div>
          <div className="devices-info-row">
            <dt>方向</dt>
            <dd>{orientation}</dd>
          </div>
        </dl>

        <div className="devices-shortcuts">
          <p className="devices-shortcuts-title">快捷键</p>
          <ul>
            <li>左键 · 点按</li>
            <li>拖拽 · 滑动</li>
            <li>右键 / Esc · 返回</li>
            <li>滚轮 · 滚动</li>
          </ul>
        </div>

        <div className="devices-info-actions">
          <button
            type="button"
            className="device-btn device-btn--secondary"
            data-testid="device-stop-mirror"
            disabled={!selectedRow}
            onClick={() => void stopMirror()}
          >
            关闭投屏
          </button>
          <button
            type="button"
            className="device-btn device-btn--primary"
            data-testid="device-ask-ai"
            disabled={!selectedRow}
            onClick={askAi}
          >
            请 AI 操作此机
          </button>
        </div>
        {mirrorError && (
          <p className="devices-info-error" role="alert">{mirrorError}</p>
        )}
      </aside>
    </div>
  )
}
