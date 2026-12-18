// DEV-DC05-R5（docs/45 §8.3.E / §5.2③ / §5.2④-2 / §8.8）：设备选择弹窗。
// 设备来源 = 本机 deviceList() 与服务端 GET /agent/devices，按 (platform, maskedId === short_id)
// 匹配，只列在线；首次 aiConsent=false 必须勾选知情框才可授权，勾选后写本地 aiConsent=true。
// 由 target_request 触发时，取消/Esc 调 dismiss；手动打开无 requestId，只关闭弹窗。
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  deviceApi,
  deviceErrorHint,
  type DeviceGrantView,
  type DeviceView,
} from '@/lib/device-api'
import {
  deviceGetSettings,
  deviceList,
  deviceSetSettings,
} from '@/lib/device-bridge'
import type { DeviceSummary } from '@/lib/desktop-presentation'
import '@/styles/device-card.css'

type PickerDevice = {
  deviceId: string
  shortId: string
  platform: string
  name: string
  status: string
}

type Scope = 'act' | 'observe'

export function DevicePicker({
  open,
  conversationId,
  runId,
  requestId,
  preselectShortId,
  onClose,
  onGranted,
}: {
  open: boolean
  conversationId: string
  runId?: string
  requestId?: string
  preselectShortId?: string
  onClose: () => void
  onGranted: (grant: DeviceGrantView) => void
}) {
  const [devices, setDevices] = useState<PickerDevice[]>([])
  const [selected, setSelected] = useState('')
  const [scope, setScope] = useState<Scope>('act')
  const [consentChecked, setConsentChecked] = useState(false)
  const [consentLocked, setConsentLocked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const panelRef = useRef<HTMLDivElement>(null)
  const requestIdRef = useRef('')
  const consentPendingRef = useRef<Promise<unknown> | null>(null)
  const consentJustCheckedRef = useRef(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    let local: DeviceSummary[] = []
    try {
      const result = await deviceList()
      if (result.ok) local = result.devices
    } catch {
      local = []
    }
    let server: DeviceView[] = []
    try {
      const result = await deviceApi.listDevices()
      server = result.devices
    } catch (e) {
      setError(deviceErrorHint(e))
    }
    const merged: PickerDevice[] = []
    for (const item of server) {
      const localMatch = local.find((d) => d.platform === item.platform && d.maskedId === item.short_id)
      const online = item.online && item.desktop_online && (localMatch ? localMatch.state === 'device' : true)
      if (online) {
        merged.push({
          deviceId: item.id,
          shortId: item.short_id,
          platform: item.platform,
          name: item.name,
          status: localMatch?.state ?? '',
        })
      }
    }
    for (const item of local) {
      const matched = server.some((s) => s.platform === item.platform && s.short_id === item.maskedId)
      if (!matched && item.state === 'device') {
        merged.push({
          deviceId: '',
          shortId: item.maskedId,
          platform: item.platform,
          name: item.name,
          status: item.state,
        })
      }
    }
    setDevices(merged)
    const pre = preselectShortId && merged.some((d) => d.shortId === preselectShortId)
      ? preselectShortId
      : merged[0]?.shortId ?? ''
    setSelected(pre)
    setLoading(false)
  }, [preselectShortId])

  // 弹窗打开时读取本地知情同意状态；关闭时复位。
  useEffect(() => {
    if (!open) {
      setDevices([])
      setSelected('')
      setScope('act')
      setConsentChecked(false)
      setConsentLocked(false)
      setBusy(false)
      setError('')
      return
    }
    void load()
    void (async () => {
      const result = await deviceGetSettings()
      const consented = result.ok ? result.settings.aiConsent : false
      setConsentChecked(consented)
      setConsentLocked(consented)
    })()
  }, [open, load])

  // 初始焦点落在面板首个可选项（§8.8 焦点陷阱 + Esc 关闭）。
  useEffect(() => {
    if (!open) return
    const timer = window.setTimeout(() => {
      const target = panelRef.current?.querySelector<HTMLElement>('[role="radio"], button')
      target?.focus()
    }, 0)
    return () => window.clearTimeout(timer)
  }, [open, devices])

  const close = useCallback(async () => {
    // 仅由 target_request 触发时才 dismiss；手动打开无 requestId，只关闭弹窗。
    if (requestId) {
      try {
        await deviceApi.dismissTargetRequest(requestId)
      } catch {
        // 幂等：取消失败不阻塞关闭。
      }
    }
    onClose()
  }, [requestId, onClose])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        void close()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, close])

  const onConsentChange = (checked: boolean) => {
    setConsentChecked(checked)
    if (checked && !consentLocked) {
      consentJustCheckedRef.current = true
      consentPendingRef.current = deviceSetSettings({ aiConsent: true }).catch(() => undefined)
    }
  }

  const target = devices.find((d) => d.shortId === selected)
  const canSubmit = !!target && !!target.deviceId && consentChecked && !busy && !!conversationId

  const submit = async () => {
    if (!canSubmit || !target) return
    setBusy(true)
    setError('')
    try {
      // 首次勾选知情：等设置落盘并立即触发一次同步，避免服务端仍读到旧的 ai_consent=false 而 403。
      if (consentPendingRef.current) {
        await consentPendingRef.current
        consentPendingRef.current = null
      }
      if (consentJustCheckedRef.current) {
        consentJustCheckedRef.current = false
        try {
          await deviceList()
        } catch {
          // 同步失败仍继续创建租约，由服务端返回明确错误。
        }
      }
      if (!requestIdRef.current) requestIdRef.current = crypto.randomUUID()
      const grant = await deviceApi.createGrant(conversationId, {
        device_id: target.deviceId,
        scope,
        ...(runId ? { run_id: runId } : {}),
        request_id: requestIdRef.current,
      })
      onGranted(grant.grant)
    } catch (e) {
      setError(deviceErrorHint(e))
    } finally {
      setBusy(false)
    }
  }

  if (!open) return null

  return <div className="device-picker-overlay" onClick={() => void close()}>
    <div
      ref={panelRef}
      className="device-picker-panel"
      role="dialog"
      aria-modal="true"
      aria-label="选择要交给 AI 的手机"
      data-testid="device-picker"
      onClick={(event) => event.stopPropagation()}
    >
      <h2 className="device-picker-title">选择要交给 AI 的手机</h2>
      <p className="device-picker-desc">请先在手机上解锁并打开要操作的页面。</p>

      {loading && <p className="device-picker-desc">正在读取已连接的手机…</p>}

      {!loading && devices.length > 0 && (
        <div className="device-picker-list" role="radiogroup" aria-label="可选择的手机">
          {devices.map((item) => {
            const active = item.shortId === selected
            return <button
              key={item.shortId}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={!item.deviceId}
              className="device-picker-row"
              data-testid={`device-picker-row-${item.shortId}`}
              onClick={() => setSelected(item.shortId)}
            >
              <span className="device-picker-row-name">
                <span>{item.name}</span>
                <span className="device-picker-row-meta">{item.platform} · {item.shortId}</span>
              </span>
              {item.deviceId
                ? <span className="device-picker-row-status">已连接</span>
                : <span className="device-picker-row-meta">尚未同步到服务端</span>}
            </button>
          })}
        </div>
      )}

      {!loading && devices.length === 0 && (
        <div className="device-picker-empty">
          <span>暂无已连接的手机。</span>
          <Link to="/settings/local/devices">去设置查看连接指引</Link>
        </div>
      )}

      <fieldset className="device-picker-scope" disabled={busy}>
        <legend className="device-picker-scope-label">权限范围</legend>
        <div className="device-picker-scope-options">
          <button
            type="button"
            aria-pressed={scope === 'act'}
            className="device-picker-scope-option"
            data-testid="device-picker-scope-act"
            onClick={() => setScope('act')}
          >
            <span>允许操作</span>
            <span className="device-picker-scope-hint">每步仍需我在对话里逐张确认</span>
          </button>
          <button
            type="button"
            aria-pressed={scope === 'observe'}
            className="device-picker-scope-option"
            data-testid="device-picker-scope-observe"
            onClick={() => setScope('observe')}
          >
            <span>仅观察</span>
            <span className="device-picker-scope-hint">只读取截图，不点击/不输入</span>
          </button>
        </div>
      </fieldset>

      <label className="device-picker-consent">
        <input
          type="checkbox"
          checked={consentChecked}
          disabled={consentLocked || busy}
          data-testid="device-picker-consent"
          onChange={(event) => onConsentChange(event.target.checked)}
        />
        <span>我了解：AI 会看到手机当前画面，截图会发送给所选模型；支付、密码、系统授权、发布等操作我会自行处理。</span>
      </label>

      {error && <div className="device-picker-error" role="alert">{error}</div>}

      <footer className="device-picker-foot">
        <span className="device-picker-foot-spacer" />
        <button
          type="button"
          className="device-action-card-btn device-action-card-btn-secondary"
          data-testid="device-picker-cancel"
          disabled={busy}
          onClick={() => void close()}
        >
          取消
        </button>
        <button
          type="button"
          className="device-action-card-btn device-action-card-btn-primary"
          data-testid="device-picker-submit"
          disabled={!canSubmit}
          onClick={() => void submit()}
        >
          {busy ? '授权中…' : '授权'}
        </button>
      </footer>
    </div>
  </div>
}
