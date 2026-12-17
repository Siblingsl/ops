// DEV-DC02-R0（docs/45 §7.8 / §7.11）：手机设备连接器桌面桥类型化封装。
// 业务 UI 只经过本模块访问桌面桥：桌面端走 IPC 固定意图；Web 端 / 桥缺失 / 方法缺失时
// 统一收敛为 { ok:false, code:'desktop_only' }，绝不抛错、不伪造成功。写法仿 platform-bridge.ts。
import { getDesktopBridge } from './platform-bridge'
import type {
  DeviceBridgeError,
  DeviceInputAction,
  DeviceLocalAuditResult,
  DeviceLocalSettings,
  DeviceLocalSettingsResult,
  DeviceLicenseResult,
  DeviceListResult,
  DeviceRuntimeStatusResult,
  DeviceSessionEvent,
  DeviceSessionResult,
  DeviceSessionStartOpts,
  DeviceSessionStateResult,
} from './desktop-presentation'

const DEVICE_UNSUPPORTED_MESSAGE = '当前环境不支持此桌面客户端能力。'

/** 桥或方法缺失：统一 desktop_only 结果（与 §7.8 本地错误码表一致）。 */
function deviceUnsupported(): DeviceBridgeError {
  return { ok: false, code: 'desktop_only', message: DEVICE_UNSUPPORTED_MESSAGE }
}

type DeviceResult<T> = T | DeviceBridgeError

export function deviceGetSettings(): Promise<DeviceResult<DeviceLocalSettingsResult>> {
  const bridge = getDesktopBridge()
  if (!bridge?.deviceGetSettings) return Promise.resolve(deviceUnsupported())
  return bridge.deviceGetSettings()
}

export function deviceSetSettings(patch: Partial<DeviceLocalSettings>): Promise<DeviceResult<DeviceLocalSettingsResult>> {
  const bridge = getDesktopBridge()
  if (!bridge?.deviceSetSettings) return Promise.resolve(deviceUnsupported())
  return bridge.deviceSetSettings(patch)
}

export function deviceRuntimeStatus(force?: boolean): Promise<DeviceResult<DeviceRuntimeStatusResult>> {
  const bridge = getDesktopBridge()
  if (!bridge?.deviceRuntimeStatus) return Promise.resolve(deviceUnsupported())
  return bridge.deviceRuntimeStatus(force)
}

export function deviceList(): Promise<DeviceResult<DeviceListResult>> {
  const bridge = getDesktopBridge()
  if (!bridge?.deviceList) return Promise.resolve(deviceUnsupported())
  return bridge.deviceList()
}

export function deviceStartSession(deviceKey: string, opts?: DeviceSessionStartOpts): Promise<DeviceResult<DeviceSessionResult>> {
  const bridge = getDesktopBridge()
  if (!bridge?.deviceStartSession) return Promise.resolve(deviceUnsupported())
  return bridge.deviceStartSession(deviceKey, opts)
}

export function deviceReleaseSession(sessionId: string): Promise<DeviceResult<{ ok: boolean }>> {
  const bridge = getDesktopBridge()
  if (!bridge?.deviceReleaseSession) return Promise.resolve(deviceUnsupported())
  return bridge.deviceReleaseSession(sessionId)
}

export function deviceStopSession(sessionId: string): Promise<DeviceResult<{ ok: boolean }>> {
  const bridge = getDesktopBridge()
  if (!bridge?.deviceStopSession) return Promise.resolve(deviceUnsupported())
  return bridge.deviceStopSession(sessionId)
}

export function deviceSessionState(sessionId: string): Promise<DeviceResult<DeviceSessionStateResult>> {
  const bridge = getDesktopBridge()
  if (!bridge?.deviceSessionState) return Promise.resolve(deviceUnsupported())
  return bridge.deviceSessionState(sessionId)
}

export function deviceSendInput(sessionId: string, action: DeviceInputAction): Promise<DeviceResult<{ ok: boolean }>> {
  const bridge = getDesktopBridge()
  if (!bridge?.deviceSendInput) return Promise.resolve(deviceUnsupported())
  return bridge.deviceSendInput(sessionId, action)
}

/** 事件订阅：桥或方法缺失时返回可安全调用的空取消函数，绝不抛错。 */
export function deviceOnSessionEvent(listener: (event: DeviceSessionEvent) => void): () => void {
  const bridge = getDesktopBridge()
  if (!bridge?.deviceOnSessionEvent) return () => {}
  return bridge.deviceOnSessionEvent(listener)
}

export function deviceSaveScreenshot(sessionId: string): Promise<DeviceResult<{ ok: boolean; path?: string }>> {
  const bridge = getDesktopBridge()
  if (!bridge?.deviceSaveScreenshot) return Promise.resolve(deviceUnsupported())
  return bridge.deviceSaveScreenshot(sessionId)
}

export function devicePickRuntimeExe(): Promise<DeviceResult<{ ok: boolean; path?: string }>> {
  const bridge = getDesktopBridge()
  if (!bridge?.devicePickRuntimeExe) return Promise.resolve(deviceUnsupported())
  return bridge.devicePickRuntimeExe()
}

export function deviceLocalAudit(): Promise<DeviceResult<DeviceLocalAuditResult>> {
  const bridge = getDesktopBridge()
  if (!bridge?.deviceLocalAudit) return Promise.resolve(deviceUnsupported())
  return bridge.deviceLocalAudit()
}

export function deviceGetLicense(): Promise<DeviceResult<DeviceLicenseResult>> {
  const bridge = getDesktopBridge()
  if (!bridge?.deviceGetLicense) return Promise.resolve(deviceUnsupported())
  return bridge.deviceGetLicense()
}
