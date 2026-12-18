// DEV-DC05-R4（docs/45 §8.3.C / §8.5 / §7.11 / §8.10 / §8.6）：AI 对话设备坞。
// 会话生命周期按当前 conversation 的活动 grant / target_request 建立与释放；切换会话由
// useDeviceSession 释放旧会话；轮询仅在坞打开且页面可见时进行，卸载清理。
// 输入/按键/刷新优先走主进程 deviceSendInput（WS 兜底），不依赖 <phone-beam> 自定义元素方法。
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { PanelRightClose, RefreshCw, ExternalLink, Smartphone } from 'lucide-react'
import { deviceApi, deviceErrorHint } from '@/lib/device-api'
import {
  deviceGetSettings,
  deviceList,
  deviceRuntimeStatus,
  deviceSaveScreenshot,
  deviceSendInput,
} from '@/lib/device-bridge'
import {
  useConversationGrants,
  useDeviceCapabilities,
  useDeviceCommands,
  useDevicePhase,
  useDeviceSession,
} from '@/lib/use-device'
import { usePageVisible } from '@/lib/visibility'
import type {
  DeviceEmbedMode,
  DevicePlatform,
  DeviceState,
  DeviceSummary,
  DeviceSessionStateResult,
} from '@/lib/desktop-presentation'
import type { DeviceKeyName } from '@/lib/device-embed'
import { DeviceScreen, type DeviceScreenStatus } from './DeviceScreen'
import { DeviceTextInput } from './DeviceTextInput'
import { DeviceControlBar, type DeviceControlBarStatus } from './DeviceControlBar'
import '@/styles/device-dock.css'

/** 坞内设备行：本机设备可起会话；服务端记录但本机未列出的设备为 local=false（§8.6 文案）。 */
type DockDevice = {
  key: string
  shortId: string
  platform: DevicePlatform
  name: string
  state: DeviceState
  online: boolean
  local: boolean
  activeGrantId: string | null
  activeGrantScope: 'act' | 'observe' | null
}

export type DeviceDockProps = {
  conversationId: string | undefined
  open: boolean
  /** URL `?device=<short_id>` 预选设备。 */
  preselectShortId?: string
  /** 本会话待确认的 device_command 卡片数（用于 waiting_confirmation 相位派生）。 */
  pendingCardCount: number
  onClose: () => void
  /** 打开 DevicePicker（空态主按钮 / 切换设备确认后）。 */
  onPickDevice: (preselectShortId?: string) => void
}

function platformLabel(platform: DevicePlatform): string {
  return platform === 'android' ? 'Android' : 'iPhone'
}

/** 租约剩余时间（mm:ss，超 1h 为 h:mm:ss）；到期/非法时间显示「已到期」。 */
function formatCountdown(expiresAt: string, now: number): string {
  const ms = new Date(expiresAt).getTime() - now
  if (Number.isNaN(ms) || ms <= 0) return '已到期'
  const total = Math.floor(ms / 1000)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

/** 与 DeviceScreen 状态映射同口径（§8.6 / R1）。 */
function deriveScreenStatus(row: DockDevice | undefined, state: DeviceSessionStateResult | null): DeviceScreenStatus {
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

/** 合并本机 deviceList / runtimeStatus 与服务端 GET /agent/devices（按 short_id = maskedId 匹配）。 */
async function loadDockDevices(): Promise<DockDevice[]> {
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
  const rows: DockDevice[] = deduped.map((device) => {
    const sv = server.find((item) => item.short_id === device.maskedId)
    return {
      key: device.deviceKey,
      shortId: device.maskedId,
      platform: device.platform,
      name: device.name,
      state: device.state,
      online: device.state !== 'offline' && device.state !== 'unknown',
      local: true,
      activeGrantId: sv?.active_grant_id ?? null,
      activeGrantScope: sv?.active_grant_scope ?? null,
    }
  })

  for (const sv of server) {
    if (!rows.some((row) => row.shortId === sv.short_id)) {
      rows.push({
        key: sv.id,
        shortId: sv.short_id,
        platform: sv.platform,
        name: sv.name,
        state: sv.state as DeviceState,
        online: sv.online,
        local: false,
        activeGrantId: sv.active_grant_id,
        activeGrantScope: sv.active_grant_scope,
      })
    }
  }
  return rows
}

export function DeviceDock({
  conversationId,
  open,
  preselectShortId,
  pendingCardCount,
  onClose,
  onPickDevice,
}: DeviceDockProps) {
  const pageVisible = usePageVisible()
  const caps = useDeviceCapabilities()

  const [rows, setRows] = useState<DockDevice[]>([])
  const [embedMode, setEmbedMode] = useState<DeviceEmbedMode>('iframe')
  const [selectedShortId, setSelectedShortId] = useState<string | undefined>(preselectShortId)
  const [textOpen, setTextOpen] = useState(false)
  const [actionError, setActionError] = useState('')
  const [switchConfirm, setSwitchConfirm] = useState(false)
  const [pendingSwitchShortId, setPendingSwitchShortId] = useState<string | undefined>(undefined)
  const [lastUserAction, setLastUserAction] = useState<'handoff' | 'stop' | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const stageRef = useRef<HTMLDivElement | null>(null)

  const pollingEnabled = open && pageVisible && !!conversationId

  // 拉取本机设备与服务端设备记录；会话切换时刷新。
  useEffect(() => {
    if (!open) return
    let alive = true
    void (async () => {
      const [next, settingsRes] = await Promise.all([loadDockDevices(), deviceGetSettings()])
      if (!alive) return
      setRows(next)
      if (settingsRes.ok) setEmbedMode(settingsRes.settings.embedMode)
    })()
    return () => { alive = false }
  }, [open, conversationId])

  // 切换会话：清零本地接管/停止记录（§8.10 lastUserAction 切会话清零）。
  useEffect(() => {
    setLastUserAction(null)
    setActionError('')
    setSwitchConfirm(false)
    setPendingSwitchShortId(undefined)
  }, [conversationId])

  useEffect(() => {
    if (preselectShortId) setSelectedShortId(preselectShortId)
  }, [preselectShortId])

  const { grant } = useConversationGrants(conversationId ?? '', pollingEnabled)
  const { byCardId } = useDeviceCommands(conversationId ?? '', !!grant && pollingEnabled)

  // 租约倒计时：打开且有 grant 时 1s 跳动；卸载/关闭清理定时器。
  useEffect(() => {
    if (!open || !grant) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [open, grant])
  const commands = useMemo(() => Object.values(byCardId), [byCardId])

  const grantRow = grant ? rows.find((row) => row.shortId === grant.short_id) : undefined
  const deviceMissing = !!grant && !grantRow
  const deviceKey = grantRow?.key ?? ''

  const session = useDeviceSession(deviceKey, embedMode)

  const phase = useDevicePhase({
    grant,
    commands,
    cardPending: pendingCardCount > 0,
    sessionState: session.sessionState,
    modelVisionOk: caps.modelVisionOk,
    lastUserAction,
    deviceMissing,
  })

  const statusMeta: DeviceControlBarStatus | null = phase.phase
    ? { phase: phase.phase, label: phase.label, detail: phase.detail, colorToken: phase.colorToken }
    : null

  const screenStatus = deriveScreenStatus(grantRow, session.sessionState)
  const aiBusy = grant?.state === 'active' && grant.scope === 'act'
  // 仅特性开关关闭时显示「尚未启用」；离线/无权限/无视觉模型由各自占位与提示承担。
  const flagOff = !caps.loading && !caps.available && caps.reason === 'agent_feature_unavailable'
  const onlineRows = rows.filter((row) => row.online && row.local)

  const sendKey = useCallback((name: DeviceKeyName) => {
    if (!session.sessionId) return
    void deviceSendInput(session.sessionId, { type: 'key', name })
  }, [session.sessionId])

  const sendText = useCallback((text: string) => {
    setTextOpen(false)
    if (!session.sessionId) return
    void deviceSendInput(session.sessionId, { type: 'text', text })
  }, [session.sessionId])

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

  const handoff = useCallback(async () => {
    if (!grant) return
    setActionError('')
    try {
      await deviceApi.handoffGrant(grant.id)
      setLastUserAction('handoff')
    } catch (error) {
      setActionError(deviceErrorHint(error))
    }
  }, [grant])

  const stop = useCallback(async () => {
    if (!grant) return
    setActionError('')
    try {
      await deviceApi.revokeGrant(grant.id)
      setLastUserAction('stop')
    } catch (error) {
      setActionError(deviceErrorHint(error))
    }
  }, [grant])

  const requestSwitch = useCallback((shortId: string) => {
    if (grant) {
      setPendingSwitchShortId(shortId)
      setSwitchConfirm(true)
      return
    }
    setSelectedShortId(shortId)
  }, [grant])

  const confirmSwitch = useCallback(async () => {
    const target = pendingSwitchShortId
    setSwitchConfirm(false)
    setPendingSwitchShortId(undefined)
    if (grant) {
      setActionError('')
      try {
        await deviceApi.handoffGrant(grant.id)
        setLastUserAction('handoff')
      } catch (error) {
        setActionError(deviceErrorHint(error))
      }
    }
    if (target) onPickDevice(target)
  }, [grant, pendingSwitchShortId, onPickDevice])

  if (!open) return null

  return (
    <>
      <div className="device-dock-backdrop" onClick={onClose} aria-hidden="true" />
      <aside className="device-dock" data-testid="device-dock" data-open={open}>
        <header className="device-dock-header">
          <span className="device-dock-header-icon" aria-hidden="true"><Smartphone size={16} /></span>
          <span className="device-dock-header-title">设备</span>
          {rows.length > 0 && (
            <select
              className="device-dock-device-select"
              aria-label="切换设备"
              value={selectedShortId ?? grant?.short_id ?? ''}
              onChange={(event) => requestSwitch(event.target.value)}
            >
              {onlineRows.map((row) => (
                <option key={row.key} value={row.shortId}>
                  {row.name} · {platformLabel(row.platform)} · {row.shortId}
                </option>
              ))}
              {grantRow && !onlineRows.some((row) => row.shortId === grantRow.shortId) && (
                <option value={grantRow.shortId}>{grantRow.name} · {platformLabel(grantRow.platform)} · {grantRow.shortId}</option>
              )}
            </select>
          )}
          <button
            type="button"
            className="device-dock-header-action"
            aria-label="重连画面"
            title="重连画面"
            onClick={() => void session.reload()}
          >
            <RefreshCw size={15} aria-hidden="true" />
          </button>
          <Link
            to="/agent/devices"
            className="device-dock-header-action"
            aria-label="前往设备工作台"
            title="前往设备工作台"
          >
            <ExternalLink size={15} aria-hidden="true" />
          </Link>
          <button
            type="button"
            className="device-dock-collapse"
            data-testid="device-dock-toggle"
            aria-label="收起设备坞"
            title="收起设备坞"
            onClick={onClose}
          >
            <PanelRightClose size={16} aria-hidden="true" />
          </button>
        </header>

        {flagOff ? (
          <div className="device-dock-empty" data-testid="device-dock-empty">
            <p className="device-dock-empty-text">设备连接器尚未启用（服务端未打开 device_connector）。</p>
          </div>
        ) : !grant ? (
          <div className="device-dock-empty" data-testid="device-dock-empty">
            <p className="device-dock-empty-text">
              还没有把手机交给 AI。先由你在手机上解锁并打开要操作的页面，再选择设备授权。
            </p>
            {onlineRows.length > 0 && (
              <ul className="device-dock-device-list">
                {onlineRows.map((row) => (
                  <li key={row.key}>
                    <button
                      type="button"
                      className="device-dock-device-row"
                      aria-pressed={selectedShortId === row.shortId}
                      onClick={() => setSelectedShortId(row.shortId)}
                    >
                      <span className="device-dock-device-name">{row.name}</span>
                      <span className="device-dock-device-meta">{platformLabel(row.platform)} · {row.shortId}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {onlineRows.length === 0 && (
              <p className="device-dock-empty-hint">
                未检测到手机，去 <Link to="/settings/local/devices">设置 → 手机设备</Link> 查看指引。
              </p>
            )}
            <button
              type="button"
              className="device-dock-pick"
              data-testid="device-dock-pick"
              onClick={() => onPickDevice(selectedShortId ?? preselectShortId)}
            >
              选择设备交给 AI
            </button>
          </div>
        ) : (
          <>
            <div className="device-dock-caption" role="status">
              {grantRow?.name ?? grant.device_name} · {platformLabel(grant.platform)} · 剩余 {formatCountdown(grant.expires_at, now)}
            </div>
            <div className="device-dock-screen" data-testid="device-dock-screen" ref={stageRef}>
              <DeviceScreen
                embedUrl={session.embedUrl}
                wsUrl={session.wsUrl}
                embedMode={embedMode}
                variant="dock"
                status={screenStatus}
                aiBusy={aiBusy}
                onRetry={session.reload}
              />
            </div>

            <DeviceControlBar
              platform={grantRow?.platform ?? grant.platform}
              disabled={aiBusy || screenStatus === 'disconnected' || screenStatus === 'unauthorized' || screenStatus === 'ended'}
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

            {deviceMissing && (
              <p className="device-dock-inline-error" role="alert">
                这台手机未连接在当前电脑上：请在连接它的电脑上操作，或重新连接数据线后重新授权。
              </p>
            )}
            {actionError && (
              <p className="device-dock-inline-error" role="alert">{actionError}</p>
            )}

            {switchConfirm && (
              <div className="device-dock-switch-confirm" role="alert">
                <p className="device-dock-switch-text">
                  切换设备将结束当前授权（{grantRow?.name ?? grant.device_name}），需要重新选择授权。是否继续？
                </p>
                <div className="device-dock-switch-actions">
                  <button type="button" className="device-dock-btn device-dock-btn--secondary" onClick={() => { setSwitchConfirm(false); setPendingSwitchShortId(undefined) }}>
                    取消
                  </button>
                  <button type="button" className="device-dock-btn device-dock-btn--primary" onClick={() => void confirmSwitch()}>
                    继续
                  </button>
                </div>
              </div>
            )}

            <footer className="device-dock-footer">
              <button
                type="button"
                className="device-dock-btn device-dock-btn--secondary"
                data-testid="device-handoff"
                disabled={!grant}
                onClick={() => void handoff()}
              >
                人工接管
              </button>
              <button
                type="button"
                className="device-dock-btn device-dock-btn--danger"
                data-testid="device-stop"
                disabled={!grant}
                onClick={() => void stop()}
              >
                停止
              </button>
            </footer>
          </>
        )}
      </aside>
    </>
  )
}
