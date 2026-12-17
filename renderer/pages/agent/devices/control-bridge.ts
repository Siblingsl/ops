// DEV-DC02-R2（docs/45 §8.3.B / §8.3.F / §8.4 / §8.5 / §7.4.2）：
// 设备控制条纯函数：平台键显隐、主进程 WS 兜底动作映射。无 React 依赖，便于单测。
// P0 实测口径（DC00）：默认 iframe 显示，控制条/文本优先走主进程 deviceSendInput（WS）；
// component 模式仅作为将来内嵌组件可用时的可配置保留项，不作为默认依赖。
import type { DeviceInputAction, DevicePlatform } from '@/lib/desktop-presentation'
import {
  DEVICE_ANDROID_ONLY_KEYS,
  DEVICE_IOS_KEYS,
  type DeviceKeyName,
} from '@/lib/device-embed'

/** 控制条可下发的键位与辅助动作（§7.4.2 / §8.5）。 */
export type ControlKey =
  | 'home'
  | 'back'
  | 'recents'
  | 'power'
  | 'volume_up'
  | 'volume_down'
  | 'mute'
  | 'notifications'
  | 'quick_settings'
  | 'rotate'
  | 'keyboard'
  | 'wake'
  | 'paste'
  | 'text'
  | 'screenshot'
  | 'fullscreen'
  | 'keyframe'

export type ControlGroup = 'nav' | 'system' | 'aux'

export type ControlKeyMeta = {
  key: ControlKey
  label: string
  group: ControlGroup
  /** 是否为系统键（可映射 WS `{type:'key'}` 动作）。 */
  system: boolean
  /** Android 独占（iOS 隐藏：静音/旋转/通知栏/快捷设置）。 */
  androidOnly: boolean
  /** iOS 可见辅助键（唤醒/粘贴/键盘）。 */
  iosOnly: boolean
}

const NAV_KEYS: [ControlKey, string][] = [
  ['home', '主页'],
  ['back', '返回'],
  ['recents', '多任务'],
  ['power', '电源'],
]

const SYSTEM_KEYS: [ControlKey, string][] = [
  ['volume_up', '音量+'],
  ['volume_down', '音量-'],
  ['mute', '静音'],
  ['notifications', '通知栏'],
  ['quick_settings', '快捷设置'],
  ['rotate', '旋转'],
]

const AUX_KEYS: [ControlKey, string, boolean][] = [
  ['text', '文本', false],
  ['keyboard', '键盘', true],
  ['wake', '唤醒', true],
  ['paste', '粘贴', true],
  ['screenshot', '截图', false],
  ['fullscreen', '全屏', false],
  ['keyframe', '刷新画面', false],
]

const ANDROID_ONLY_SET = new Set<string>(DEVICE_ANDROID_ONLY_KEYS)
const IOS_ONLY_SET = new Set<string>(DEVICE_IOS_KEYS)

function buildMeta(key: ControlKey, label: string, group: ControlGroup, system: boolean): ControlKeyMeta {
  return {
    key,
    label,
    group,
    system,
    androidOnly: ANDROID_ONLY_SET.has(key),
    iosOnly: IOS_ONLY_SET.has(key),
  }
}

export const CONTROL_KEY_META: ControlKeyMeta[] = [
  ...NAV_KEYS.map(([key, label]) => buildMeta(key, label, 'nav', true)),
  ...SYSTEM_KEYS.map(([key, label]) => buildMeta(key, label, 'system', true)),
  ...AUX_KEYS.map(([key, label, system]) => buildMeta(key, label, 'aux', system)),
]

export const CONTROL_GROUP_ORDER: ControlGroup[] = ['nav', 'system', 'aux']

/** 按平台返回可见键位：iOS 隐藏 Android 独占键，仅展示 iOS 辅助键；其余系统键两端通用。 */
export function visibleControlKeys(platform: DevicePlatform): ControlKeyMeta[] {
  return CONTROL_KEY_META.filter((item) => {
    if (item.androidOnly && platform === 'ios') return false
    if (item.iosOnly && platform === 'android') return false
    return true
  })
}

/** 是否 Android 独占键（iOS 控制条应隐藏）。 */
export function isAndroidOnlyControlKey(key: string): boolean {
  return ANDROID_ONLY_SET.has(key)
}

/**
 * 后备方案：把系统键映射为主进程 WS 动作 `{type:'key', name}`。
 * 辅助动作（文本/截图/全屏/刷新画面）不走此映射，由组件 props 注入的回调处理。
 */
export function controlSystemAction(key: ControlKey): DeviceInputAction | null {
  const meta = CONTROL_KEY_META.find((item) => item.key === key)
  if (!meta || !meta.system) return null
  return { type: 'key', name: key as DeviceKeyName }
}
