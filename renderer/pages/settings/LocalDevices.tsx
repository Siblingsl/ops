// DEV-DC01-R3（docs/45 §8.3.A / §7.7 / §7.9 / §7.10 / §8.4 / §8.6 / §8.7 / §8.8）：
// 设置 → 本机客户端 → 手机设备：环境自检、运行时与画质、已连接设备、AI 操作权限、最近设备操作。
// 数据全部来自 R0 桌面桥（device-bridge / device-api）；样式走 device-settings.css 的 --ops-* token。
import { useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'
import { ChevronDown, RefreshCw, Smartphone, X } from 'lucide-react'
import { toast } from 'sonner'
import { deviceApi, deviceErrorCode } from '@/lib/device-api'
import {
  deviceGetLicense,
  deviceGetSettings,
  deviceList,
  deviceLocalAudit,
  devicePickRuntimeExe,
  deviceRuntimeStatus,
  deviceSetSettings,
  deviceStartSession,
} from '@/lib/device-bridge'
import { hasDesktopBridgeMethod, openDesktopUpdateDownload } from '@/lib/platform-bridge'
import { isElectronDesktop } from '@/lib/desktop-presentation.js'
import type {
  DeviceAuditEntry,
  DeviceLicenseResult,
  DeviceLocalSettings,
  DevicePlatform,
  DeviceQuality,
  DeviceRuntimeStatusResult,
  DeviceSummary,
} from '@/lib/desktop-presentation'
import '@/styles/device-settings.css'

/** PhoneBeam 源码仓库（README / package.json 登记）；许可接口未回传时作为兜底展示。 */
const PHONEBEAM_SOURCE_URL = 'https://github.com/Siblingsl/phonebeam'

type CardKey = 'env' | 'runtime' | 'devices' | 'ai' | 'audit'
type DotKind = 'success' | 'confirm' | 'danger' | 'muted'

const QUALITY_OPTIONS: { value: DeviceQuality; label: string; detail: string; testid?: string }[] = [
  { value: 'smooth', label: '流畅', detail: '960p / 30fps' },
  { value: 'balanced', label: '均衡', detail: '1280p / 60fps', testid: 'device-quality-balanced' },
  { value: 'sharp', label: '清晰', detail: '1600p / 60fps' },
]

/** 安装指引步骤来自 PhoneBeam README 环境要求与 FAQ；纯文字，不自动执行设备端设置命令。 */
const ANDROID_STEPS = [
  '安装 Android Platform Tools（adb，需在系统 PATH 中）；PhoneBeam 运行时已随 OPS 分发，无需另行安装。',
  '用数据线把 Android 手机连接到这台电脑，解锁手机屏幕。',
  '在手机「开发者选项」中开启「USB 调试」，弹出授权窗口时点「允许」。',
  '投屏期间保持亮屏（息屏或 Doze 可能导致 adb 隧道超时），回到本页点「刷新」。',
]

const IOS_STEPS = [
  '在 Windows 上安装 Apple Mobile Device 服务（iTunes 或 Apple Devices）。',
  '用数据线连接 iPhone，解锁后在手机上点「信任此电脑」。',
  'iOS 17.4+：在 设置 → 隐私与安全性 → 开发者模式 中开启开发者模式；如看不到开关，先连接电脑并解锁手机后重试。',
  '首次连接会自动安装 Developer Disk Image（约 1–2 分钟），期间保持手机解锁。',
]

function platformLabel(platform: string) {
  return platform === 'android' ? 'Android' : platform === 'ios' ? 'iPhone' : platform
}

/** 桥结果成功型的 ok 为 boolean，不能靠 ok 窄化出错误型；按字面量读取 message。 */
function bridgeMessage(res: unknown): string {
  if (typeof res === 'object' && res !== null && 'message' in res) {
    const message = (res as { message: unknown }).message
    if (typeof message === 'string' && message) return message
  }
  return '操作未完成，请重试'
}

function deviceState(device: DeviceSummary): { kind: DotKind; label: string } {
  switch (device.state) {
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

function connectable(device: DeviceSummary) {
  return device.state !== 'offline' && device.state !== 'unknown'
}

function DeviceSwitch({ testid, checked, disabled, onChange, label }: {
  testid?: string
  checked: boolean
  disabled?: boolean
  onChange: () => void
  label: string
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      data-testid={testid}
      disabled={disabled}
      className={`device-switch${checked ? ' device-switch--on' : ''}`}
      onClick={onChange}
    >
      <span className="device-switch-knob" />
    </button>
  )
}

function DeviceModal({ open, onClose, title, testid, children }: {
  open: boolean
  onClose: () => void
  title: string
  testid?: string
  children: ReactNode
}) {
  const dialogRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    const focusable = () => Array.from(
      dialogRef.current?.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, [tabindex]') ?? [],
    ).filter((el) => el.tabIndex >= 0 && !el.matches(':disabled') && el.getClientRects().length > 0)
    const items = focusable()
    ;(items[0] ?? dialogRef.current)?.focus()
    const trap = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return
      const list = focusable()
      if (!list.length) return
      const first = list[0]
      const last = list[list.length - 1]
      const active = document.activeElement
      if (!dialogRef.current?.contains(active)) {
        event.preventDefault()
        first.focus()
        return
      }
      if (event.shiftKey && active === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    document.addEventListener('keydown', trap, true)
    return () => {
      window.removeEventListener('keydown', onKey)
      document.removeEventListener('keydown', trap, true)
    }
  }, [open, onClose])

  if (!open) return null
  return createPortal(
    <div className="device-modal-overlay" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div ref={dialogRef} role="dialog" aria-modal="true" aria-label={title} data-testid={testid} className="device-modal" tabIndex={-1}>
        <header className="device-modal-head">
          <h2 className="device-modal-title">{title}</h2>
          <button type="button" className="device-modal-close" aria-label="关闭" onClick={onClose}>
            <X aria-hidden="true" />
          </button>
        </header>
        <div className="device-modal-body">{children}</div>
      </div>
    </div>,
    document.body,
  )
}

function GuideSteps({ platform }: { platform: DevicePlatform }) {
  const steps = platform === 'android' ? ANDROID_STEPS : IOS_STEPS
  return (
    <div className="device-guide">
      <p className="device-guide-platform">{platform === 'android' ? 'Android' : 'iPhone（iOS）'}</p>
      <ol className="device-guide-steps">
        {steps.map((step, index) => (
          <li key={index} className="device-guide-step">
            <span className="device-guide-index">{index + 1}</span>
            <span>{step}</span>
          </li>
        ))}
      </ol>
      <p className="device-card-note">本指引仅说明手动准备步骤；本页不会自动安装运行时，也不会自动执行任何设备端设置命令。adb 授权与 iOS 开发者模式均由你手动完成。</p>
    </div>
  )
}

function LicenseBody({ license }: { license: DeviceLicenseResult | null }) {
  if (!license) return <p className="device-empty-text">当前环境不支持读取许可信息。</p>
  return (
    <div className="device-license">
      <p className="device-license-meta">{license.name} {license.version} · {license.license}</p>
      <a className="device-link" href={license.sourceUrl || PHONEBEAM_SOURCE_URL} target="_blank" rel="noopener noreferrer">源码仓库</a>
      <p className="device-card-note">OPS 未修改 PhoneBeam 代码；PhoneBeam 为第三方开源运行时（GPL-3.0-only，随 OPS 安装包分发），许可证义务随附。</p>
      <pre className="device-license-text">{license.text || '（许可证正文暂不可读）'}</pre>
    </div>
  )
}

export default function LocalDevices() {
  const desktop = isElectronDesktop(navigator.userAgent)
  const navigate = useNavigate()
  const [settings, setSettings] = useState<DeviceLocalSettings | null>(null)
  const [runtime, setRuntime] = useState<DeviceRuntimeStatusResult | null>(null)
  const [devices, setDevices] = useState<DeviceSummary[]>([])
  const [audit, setAudit] = useState<DeviceAuditEntry[]>([])
  const [license, setLicense] = useState<DeviceLicenseResult | null>(null)
  const [flagOff, setFlagOff] = useState(false)
  const [detecting, setDetecting] = useState(false)
  const [startingKey, setStartingKey] = useState('')
  const [guidePlatform, setGuidePlatform] = useState<DevicePlatform | null>(null)
  const [licenseOpen, setLicenseOpen] = useState(false)
  const [collapsed, setCollapsed] = useState<Record<CardKey, boolean>>({ env: false, runtime: false, devices: false, ai: true, audit: true })

  useEffect(() => {
    let alive = true
    void (async () => {
      const [settingsRes, runtimeRes, listRes, auditRes, capsRes] = await Promise.allSettled([
        deviceGetSettings(),
        deviceRuntimeStatus(false),
        deviceList(),
        deviceLocalAudit(),
        deviceApi.capabilities(),
      ])
      if (!alive) return
      const featureOff = capsRes.status === 'rejected' && deviceErrorCode(capsRes.reason) === 'agent_feature_unavailable'
      setFlagOff(featureOff)
      if (settingsRes.status === 'fulfilled' && settingsRes.value.ok) setSettings(settingsRes.value.settings)
      if (runtimeRes.status === 'fulfilled' && runtimeRes.value.ok) {
        setRuntime(runtimeRes.value)
        if (!featureOff) setDevices(runtimeRes.value.devices ?? [])
      }
      if (listRes.status === 'fulfilled' && listRes.value.ok && !featureOff) setDevices(listRes.value.devices ?? [])
      if (auditRes.status === 'fulfilled' && auditRes.value.ok) setAudit(auditRes.value.entries ?? [])
    })()
    return () => { alive = false }
  }, [])

  // §8.1 / §8.6：Web 端不显示入口；直接访问 URL 时给桌面端专属空态，不画假按钮。
  if (!desktop) {
    const canDownload = hasDesktopBridgeMethod('openUpdateDownload')
    return (
      <div className="local-devices-page" data-testid="local-devices-page">
        <div className="device-card device-empty-card">
          <div className="device-empty-icon" aria-hidden="true"><Smartphone /></div>
          <h1 className="device-empty-title">手机设备连接器仅在 OPS 桌面端可用。</h1>
          <p className="device-empty-text">浏览器端不支持连接手机投屏与反控；请下载并安装 OPS 桌面端后使用。</p>
          {canDownload && (
            <button type="button" className="device-btn device-btn--primary" onClick={() => void openDesktopUpdateDownload()}>
              下载桌面端
            </button>
          )}
        </div>
      </div>
    )
  }

  const refreshRuntime = async (force: boolean) => {
    const res = await deviceRuntimeStatus(force)
    if (res.ok) {
      setRuntime(res)
      if (!flagOff) setDevices(res.devices ?? [])
    }
  }

  const detect = async () => {
    setDetecting(true)
    try {
      await refreshRuntime(true)
      const listRes = await deviceList()
      if (listRes.ok && !flagOff) setDevices(listRes.devices ?? [])
    } finally {
      setDetecting(false)
    }
  }

  const refreshDevices = async () => {
    const listRes = await deviceList()
    if (listRes.ok && !flagOff) setDevices(listRes.devices ?? [])
    const runtimeRes = await deviceRuntimeStatus(false)
    if (runtimeRes.ok) setRuntime(runtimeRes)
  }

  const applySettings = async (patch: Partial<DeviceLocalSettings>) => {
    const res = await deviceSetSettings(patch)
    if (res.ok) setSettings(res.settings)
    else toast.error(bridgeMessage(res))
  }

  const pickExe = async () => {
    const res = await devicePickRuntimeExe()
    if (res.ok && res.path) await applySettings({ exePath: res.path })
    else if (!res.ok) toast.error(bridgeMessage(res))
  }

  const startSession = async (device: DeviceSummary) => {
    setStartingKey(device.deviceKey)
    const res = await deviceStartSession(device.deviceKey, { quality: settings?.quality })
    setStartingKey('')
    if (res.ok) navigate(`/agent/devices?device=${encodeURIComponent(device.deviceKey)}`)
    else toast.error(bridgeMessage(res))
  }

  const openLicense = async () => {
    const res = await deviceGetLicense()
    setLicense(res.ok ? res : null)
    setLicenseOpen(true)
  }

  const toggleCard = (key: CardKey) => setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }))

  const runtimeDot: DotKind = !runtime ? 'muted' : !runtime.runtime.ok ? 'danger' : runtime.runtime.versionSupported ? 'success' : 'confirm'
  const runtimeText = !runtime
    ? '正在检测 PhoneBeam 运行时…'
    : runtime.runtime.ok
      ? `${runtime.runtime.version || '0.1.17'} · 已随 OPS 安装（${runtime.runtime.license || 'GPL-3.0-only'}）`
      : '未找到随 OPS 安装的手机投屏运行时（PhoneBeam 0.1.17），可能被杀毒软件隔离'
  const adbText = !runtime ? '正在检测…' : runtime.android.ok ? `adb ${runtime.android.detail}` : '未检测到 adb：Android 投屏需要 Android Platform Tools。'
  const iosText = !runtime ? '正在检测…' : runtime.ios.ok ? '已安装（运行中）' : (runtime.ios.detail || '未检测到 Apple Mobile Device 服务。')
  const consentOn = settings?.aiConsent ?? false
  const enabledOn = settings?.enabled ?? false
  const qualityLabel = QUALITY_OPTIONS.find((option) => option.value === settings?.quality)?.label ?? '均衡'

  const summaries: Record<CardKey, string> = {
    env: runtimeText,
    runtime: `${enabledOn ? '已开启' : '已关闭'} · 画质 ${qualityLabel}`,
    devices: `${devices.length} 台设备`,
    ai: consentOn ? '已同意截图发送与 AI 操作' : '未同意 AI 操作',
    audit: `${audit.length} 条记录`,
  }

  return (
    <div className="local-devices-page" data-testid="local-devices-page">
      <header className="device-page-head">
        <div>
          <h1 className="device-page-title">手机设备</h1>
          <p className="device-page-desc">通过 USB 将 Android 或 iPhone 连接到这台电脑，在 OPS 内查看真实画面，并在你逐张确认的前提下交给 AI 操作。画面与指令只在本机流转。</p>
        </div>
        <button type="button" className="device-btn device-btn--secondary" onClick={() => void detect()} disabled={detecting}>
          {detecting ? '检测中…' : '重新检测'}
        </button>
      </header>

      <section className="device-card" data-testid="device-env-card">
        <button type="button" className="device-card-head" aria-expanded={!collapsed.env} onClick={() => toggleCard('env')}>
          <span className="device-card-title">环境自检</span>
          {collapsed.env && <span className="device-card-summary">{summaries.env}</span>}
          <ChevronDown className={`device-card-chevron${collapsed.env ? ' device-card-chevron--up' : ''}`} aria-hidden="true" />
        </button>
        {!collapsed.env && (
          <div className="device-card-body">
            <div className="device-check-row" data-testid="device-runtime-status">
              <span className={`device-dot device-dot--${runtimeDot}`} aria-hidden="true" />
              <div className="device-check-main">
                <span className="device-check-name">PhoneBeam 运行时</span>
                <span className="device-check-detail">{runtimeText}</span>
              </div>
              <div className="device-check-actions">
                <button type="button" className="device-btn device-btn--ghost" onClick={() => void openLicense()}>查看许可</button>
                <button type="button" className="device-btn device-btn--ghost" onClick={() => void pickExe()}>高级：覆盖运行时路径…</button>
                {settings?.exePath && (
                  <button type="button" className="device-btn device-btn--ghost" onClick={() => void applySettings({ exePath: '' })}>恢复默认</button>
                )}
              </div>
            </div>
            <div className="device-check-row" data-testid="device-adb-status">
              <span className={`device-dot device-dot--${runtime?.android.ok ? 'success' : 'confirm'}`} aria-hidden="true" />
              <div className="device-check-main">
                <span className="device-check-name">Android ADB</span>
                <span className="device-check-detail">{adbText}</span>
              </div>
              <div className="device-check-actions">
                <button type="button" className="device-btn device-btn--ghost" onClick={() => setGuidePlatform('android')}>查看安装指引</button>
              </div>
            </div>
            <div className="device-check-row" data-testid="device-ios-service-status">
              <span className={`device-dot device-dot--${runtime?.ios.ok ? 'success' : 'confirm'}`} aria-hidden="true" />
              <div className="device-check-main">
                <span className="device-check-name">Apple Mobile Device 服务</span>
                <span className="device-check-detail">{iosText}</span>
              </div>
            </div>
            <p className="device-card-note">
              PhoneBeam 为第三方开源运行时（GPL-3.0-only，随 OPS 分发），OPS 未修改其代码；
              <a className="device-link" href={PHONEBEAM_SOURCE_URL} target="_blank" rel="noopener noreferrer">源码仓库</a>
              <button type="button" className="device-btn device-btn--ghost device-btn--inline" onClick={() => void openLicense()}>许可证全文</button>
            </p>
          </div>
        )}
      </section>

      <section className="device-card" data-testid="device-runtime-card">
        <button type="button" className="device-card-head" aria-expanded={!collapsed.runtime} onClick={() => toggleCard('runtime')}>
          <span className="device-card-title">运行时与画质</span>
          {collapsed.runtime && <span className="device-card-summary">{summaries.runtime}</span>}
          <ChevronDown className={`device-card-chevron${collapsed.runtime ? ' device-card-chevron--up' : ''}`} aria-hidden="true" />
        </button>
        {!collapsed.runtime && (
          <div className="device-card-body">
            <div className="device-setting-row">
              <div className="device-setting-main">
                <span className="device-setting-name">自动发现已连接设备</span>
                <span className="device-setting-detail">运行时随 OPS 启动，发现新接入的手机后自动出现在设备列表。</span>
              </div>
              <DeviceSwitch
                testid="device-enabled-toggle"
                checked={enabledOn}
                disabled={flagOff}
                onChange={() => void applySettings({ enabled: !enabledOn })}
                label="自动发现已连接设备"
              />
            </div>
            <fieldset className="device-quality-group">
              <legend className="device-setting-name">默认画质</legend>
              <p className="device-setting-detail">仅 Android 生效；iPhone 画面受 Apple 开发者工具限制，默认 720p / 30fps。</p>
              <div className="device-quality-options">
                {QUALITY_OPTIONS.map((option) => (
                  <label key={option.value} className="device-radio">
                    <input
                      type="radio"
                      name="device-quality"
                      value={option.value}
                      data-testid={option.testid}
                      checked={settings?.quality === option.value}
                      disabled={flagOff}
                      onChange={() => void applySettings({ quality: option.value })}
                    />
                    <span className="device-radio-label">{option.label}</span>
                    <span className="device-radio-detail">{option.detail}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            {flagOff && <p className="device-notice" role="status">服务端未启用 device_connector（设备连接器尚未启用）。</p>}
          </div>
        )}
      </section>

      <section className="device-card" data-testid="device-devices-card">
        <button type="button" className="device-card-head" aria-expanded={!collapsed.devices} onClick={() => toggleCard('devices')}>
          <span className="device-card-title">已连接设备</span>
          {collapsed.devices && <span className="device-card-summary">{summaries.devices}</span>}
          <ChevronDown className={`device-card-chevron${collapsed.devices ? ' device-card-chevron--up' : ''}`} aria-hidden="true" />
        </button>
        {!collapsed.devices && (
          <div className="device-card-body">
            <div className="device-card-actions">
              <button type="button" className="device-btn device-btn--secondary" data-testid="device-refresh" onClick={() => void refreshDevices()} disabled={detecting}>
                <RefreshCw aria-hidden="true" /> 刷新
              </button>
            </div>
            {flagOff ? (
              <p className="device-notice" role="status">设备连接器尚未启用，暂不可发现或投屏手机。</p>
            ) : devices.length === 0 ? (
              <p className="device-empty-text">把手机用数据线连到电脑 → 解锁并在手机上允许调试 / 信任 → 点刷新。</p>
            ) : (
              <ul className="device-device-list">
                {devices.map((device) => {
                  const state = deviceState(device)
                  const key = device.maskedId
                  return (
                    <li key={device.deviceKey} className="device-device-row" data-testid={`device-row-${key}`}>
                      <span className={`device-dot device-dot--${state.kind}`} aria-hidden="true" />
                      <div className="device-device-main">
                        <span className="device-device-name">{device.name}</span>
                        <span className="device-device-sub">{platformLabel(device.platform)} · {key}</span>
                      </div>
                      <span className="device-device-state">{state.label}</span>
                      {connectable(device) ? (
                        <button
                          type="button"
                          className="device-btn device-btn--primary"
                          data-testid={`device-start-${key}`}
                          disabled={startingKey === device.deviceKey}
                          onClick={() => void startSession(device)}
                        >
                          {startingKey === device.deviceKey ? '启动中…' : '开始投屏'}
                        </button>
                      ) : (
                        <button type="button" className="device-btn device-btn--ghost" onClick={() => setGuidePlatform(device.platform)}>查看指引</button>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        )}
      </section>

      <section className="device-card" data-testid="device-ai-card">
        <button type="button" className="device-card-head" aria-expanded={!collapsed.ai} onClick={() => toggleCard('ai')}>
          <span className="device-card-title">AI 操作权限</span>
          {collapsed.ai && <span className="device-card-summary">{summaries.ai}</span>}
          <ChevronDown className={`device-card-chevron${collapsed.ai ? ' device-card-chevron--up' : ''}`} aria-hidden="true" />
        </button>
        {!collapsed.ai && (
          <div className="device-card-body">
            <div className="device-setting-row">
              <div className="device-setting-main">
                <span className="device-setting-name">允许在 AI 对话中使用手机</span>
                <span className="device-setting-detail">观察截图会发送给所选模型。</span>
              </div>
              <DeviceSwitch
                testid="device-ai-consent-toggle"
                checked={consentOn}
                disabled={flagOff}
                onChange={() => void applySettings({ aiConsent: !consentOn })}
                label="允许在 AI 对话中使用手机"
              />
            </div>
            <p className="device-card-note">每次点击、滑动、输入仍需你在对话中逐张确认；支付、密码、系统授权、发布等操作 AI 永远不会自动执行。</p>
            {flagOff && <p className="device-notice" role="status">服务端未启用 device_connector（设备连接器尚未启用）。</p>}
          </div>
        )}
      </section>

      <section className="device-card" data-testid="device-audit-card">
        <button type="button" className="device-card-head" aria-expanded={!collapsed.audit} onClick={() => toggleCard('audit')}>
          <span className="device-card-title">最近设备操作</span>
          {collapsed.audit && <span className="device-card-summary">{summaries.audit}</span>}
          <ChevronDown className={`device-card-chevron${collapsed.audit ? ' device-card-chevron--up' : ''}`} aria-hidden="true" />
        </button>
        {!collapsed.audit && (
          <div className="device-card-body">
            {audit.length === 0 ? (
              <p className="device-empty-text">暂无本机操作记录。</p>
            ) : (
              <div className="device-table-wrap">
                <table className="device-table">
                  <thead>
                    <tr><th>时间</th><th>设备</th><th>动作</th><th>结果</th></tr>
                  </thead>
                  <tbody>
                    {audit.map((entry, index) => (
                      <tr key={`${entry.time}-${index}`}>
                        <td className="device-table-time">{entry.time}</td>
                        <td>—</td>
                        <td>{entry.action}</td>
                        <td className={entry.success ? '' : 'device-table-fail'}>
                          {entry.success ? '成功' : `失败${entry.error_code ? ` · ${entry.error_code}` : ''}`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>

      <DeviceModal open={guidePlatform !== null} onClose={() => setGuidePlatform(null)} title="手机安装指引" testid="device-guide-modal">
        {guidePlatform !== null && <GuideSteps platform={guidePlatform} />}
      </DeviceModal>
      <DeviceModal open={licenseOpen} onClose={() => setLicenseOpen(false)} title="PhoneBeam 许可" testid="device-license-modal">
        <LicenseBody license={license} />
      </DeviceModal>
    </div>
  )
}
