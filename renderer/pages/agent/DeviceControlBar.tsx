// DEV-DC02-R2（docs/45 §8.3.B / §8.3.F / §8.5 / §8.10）：手机底部控制条（设备工作台与设备坞复用）。
// 状态条 + 分组按钮；平台显隐与 WS 兜底动作映射在 control-bridge.ts（纯函数）。
// AI 占用（lease active & scope act）时禁用按钮并由 DeviceScreen 遮罩拦截人手指针；
// 不依赖 `<phone-beam>` 元素方法才可用——后备方案下按键/文本/刷新走主进程 deviceSendInput（WS）。
import {
  Bell,
  Camera,
  ClipboardPaste,
  House,
  Keyboard,
  LayoutGrid,
  Maximize2,
  Power,
  RefreshCw,
  RotateCw,
  SlidersHorizontal,
  Sun,
  Undo2,
  Volume1,
  Volume2,
  VolumeX,
  type LucideIcon,
} from 'lucide-react'
import type { DevicePlatform } from '@/lib/desktop-presentation'
import type { DeviceKeyName } from '@/lib/device-embed'
import {
  CONTROL_GROUP_ORDER,
  visibleControlKeys,
  type ControlKey,
  type ControlKeyMeta,
} from './devices/control-bridge'
import '@/styles/device-workspace.css'

const CONTROL_ICONS: Record<ControlKey, LucideIcon> = {
  home: House,
  back: Undo2,
  recents: LayoutGrid,
  power: Power,
  volume_up: Volume2,
  volume_down: Volume1,
  mute: VolumeX,
  notifications: Bell,
  quick_settings: SlidersHorizontal,
  rotate: RotateCw,
  keyboard: Keyboard,
  wake: Sun,
  paste: ClipboardPaste,
  text: Keyboard,
  screenshot: Camera,
  fullscreen: Maximize2,
  keyframe: RefreshCw,
}

/** 状态条：phase 取 §8.3.C 七态或会话连接态；颜色走 Studio v7 token。 */
export type DeviceControlBarStatus = {
  phase: string
  label: string
  detail: string
  colorToken: string
}

export type DeviceControlBarProps = {
  platform: DevicePlatform
  /** AI 占用时禁用全部按钮（遮罩由 DeviceScreen 渲染）。 */
  disabled?: boolean
  status?: DeviceControlBarStatus | null
  onKey: (name: DeviceKeyName) => void
  onText: () => void
  onKeyframe: () => void
  onScreenshot: () => void
  onFullscreen: () => void
}

export function DeviceControlBar({
  platform,
  disabled = false,
  status = null,
  onKey,
  onText,
  onKeyframe,
  onScreenshot,
  onFullscreen,
}: DeviceControlBarProps) {
  const keys = visibleControlKeys(platform)
  const groups = CONTROL_GROUP_ORDER.map((group) => keys.filter((item) => item.group === group)).filter(
    (group) => group.length > 0,
  )

  const fire = (item: ControlKeyMeta) => {
    if (disabled) return
    if (item.system) onKey(item.key as DeviceKeyName)
    else if (item.key === 'text') onText()
    else if (item.key === 'screenshot') onScreenshot()
    else if (item.key === 'fullscreen') onFullscreen()
    else if (item.key === 'keyframe') onKeyframe()
  }

  return (
    <div className="device-control-bar-wrap" data-testid="device-control-bar">
      {status && (
        <div className="device-control-status" role="status" style={{ color: `var(${status.colorToken})` }}>
          <span data-testid="device-control-state" data-phase={status.phase}>
            {status.label}
          </span>
          <span data-testid="device-control-detail">{status.detail}</span>
        </div>
      )}
      <div className="device-control-bar">
        {groups.map((group, groupIndex) => (
          <div className="device-control-group" key={group[0].group}>
            {groupIndex > 0 && <span className="device-control-divider" aria-hidden="true" />}
            {group.map((item) => {
              const Icon = CONTROL_ICONS[item.key]
              const title = item.key === 'power' ? '将打开电源菜单' : item.label
              return (
                <button
                  key={item.key}
                  type="button"
                  className="device-control-btn"
                  data-testid={`device-control-${item.key}`}
                  aria-label={item.label}
                  title={title}
                  disabled={disabled}
                  onClick={() => fire(item)}
                >
                  <Icon size={16} aria-hidden="true" />
                </button>
              )
            })}
          </div>
        ))}
      </div>
    </div>
  )
}
