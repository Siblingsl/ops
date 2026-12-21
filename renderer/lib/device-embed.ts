// DEV-DC02-R1（docs/45 §7.4 / §7.11.C / §10.4）：内嵌显示面运行时封装。
// 画面解码与显示完全交给 phonebeam 官方 `<phone-beam>`（Shadow DOM 封装）；本模块只负责：
// 1) 按 origin 去重动态加载 `${origin}/embed.js`——不 import 其源码、不复制进 renderer bundle；
// 2) 创建元素、挂 ws 属性与尺寸；
// 3) 白名单方法封装（key / tap / swipe / text / keyframe / status / send）。
// AI 调度与命令执行不进这里（归桌面 command-runner 与确认卡流程）。

import type { DeviceInputAction } from './desktop-presentation'

/** embed.js 加载超时：8s（§7.4.1）。 */
export const DEVICE_EMBED_SCRIPT_TIMEOUT_MS = 8_000

/** 文本输入上限：200 字（§8.10）。 */
export const DEVICE_TEXT_MAX_LENGTH = 200

/** §2.3 / §7.4.2：`<phone-beam>` 状态快照。 */
export type PhoneBeamConfig = Record<string, unknown>

export type PhoneBeamStats = {
  fps: number
  idle: boolean
  decoded: number
}

export type PhoneBeamStatus = {
  ready: boolean
  state: string
  fps: number
  idle: boolean
  decoded: number
  frames: number
  config: PhoneBeamConfig | null
  error: string | null
}

/** §2.3 键名白名单（15 个）；iOS 隐藏 mute/rotate/notifications/quick_settings，显示 keyboard/wake/paste。 */
export const DEVICE_KEY_NAMES = [
  'home',
  'back',
  'recents',
  'power',
  'volume_up',
  'volume_down',
  'mute',
  'enter',
  'delete',
  'rotate',
  'notifications',
  'quick_settings',
  'keyboard',
  'wake',
  'paste',
] as const

export type DeviceKeyName = (typeof DEVICE_KEY_NAMES)[number]

/** Android 独占键（iOS 隐藏；§7.4.2 / §2.3：iOS 不支持程序化旋转，无静音/通知栏/快捷设置）。 */
export const DEVICE_ANDROID_ONLY_KEYS = ['mute', 'rotate', 'notifications', 'quick_settings'] as const

/** iOS 可见辅助键（§7.4.2）；其余系统键由边缘手势 / 主页键映射。 */
export const DEVICE_IOS_KEYS = ['keyboard', 'wake', 'paste'] as const

/** 是否 Android 独占键（iOS 控制条应隐藏）。 */
export function isAndroidOnlyKey(name: string): boolean {
  return (DEVICE_ANDROID_ONLY_KEYS as readonly string[]).includes(name)
}

/** §7.8 后备方案 `deviceSendInput` 动作类型白名单（与主进程 WS 6 种消息一致）。 */
export const DEVICE_INPUT_ACTION_TYPES = ['tap', 'swipe', 'scroll', 'text', 'key', 'keyframe'] as const

export type DeviceInputActionType = (typeof DEVICE_INPUT_ACTION_TYPES)[number]

/** 官方 `<phone-beam>` 自定义元素（Shadow DOM；我们只调白名单方法，不穿透其内部 DOM）。 */
export interface PhoneBeamElement extends HTMLElement {
  status: PhoneBeamStatus
  key(name: DeviceKeyName): void
  tap(x: number, y: number): void
  swipe(x1: number, y1: number, x2: number, y2: number, ms?: number): void
  text(str: string): void
  keyframe(): void
  send(message: unknown): void
}

/** embed.js 加载失败错误码（§7.4.1 / §10.4）。 */
export class DeviceEmbedScriptError extends Error {
  readonly code: string

  constructor(code = 'embed_script_failed', message = '内嵌画面组件加载失败，请重新连接手机。') {
    super(message)
    this.name = 'DeviceEmbedScriptError'
    this.code = code
  }
}

// ---------------------------------------------------------------------------
// embed.js 脚本加载（按 origin 去重；同一 origin 只注入一次 `<script>`）
// ---------------------------------------------------------------------------

const embedScriptPromises = new Map<string, Promise<void>>()

/**
 * 按 `embedUrl` 的 origin 加载 `${origin}/embed.js`。
 * - onload resolve；onerror 或 8s 超时 reject（`embed_script_failed`）；
 * - 同一 origin 并发/重复调用复用同一份 Promise；失败后清缓存，允许下一次重试；
 * - 不把 embed.js 引入 renderer bundle、不 import 其源码（§7.4.1 / §10.4）。
 */
export function loadEmbedScript(embedUrl: string): Promise<void> {
  let origin: string
  try {
    origin = new URL(embedUrl).origin
  } catch {
    return Promise.reject(new DeviceEmbedScriptError('embed_script_failed'))
  }
  const cached = embedScriptPromises.get(origin)
  if (cached) return cached

  const promise = loadEmbedScriptFromOrigin(origin)
  embedScriptPromises.set(origin, promise)
  // 失败清缓存：下次重试可以重新注入（不把一次性失败钉死在模块级 Map 上）。
  promise.catch(() => embedScriptPromises.delete(origin))
  return promise
}

function loadEmbedScriptFromOrigin(origin: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const doc = typeof document !== 'undefined' ? document : undefined
    if (!doc) {
      reject(new DeviceEmbedScriptError('embed_script_failed'))
      return
    }

    const script = doc.createElement('script')
    script.src = `${origin}/embed.js`
    script.async = true

    let settled = false
    const timer = globalThis.setTimeout(() => {
      if (settled) return
      settled = true
      reject(new DeviceEmbedScriptError('embed_script_failed'))
    }, DEVICE_EMBED_SCRIPT_TIMEOUT_MS)

    const finish = (ok: boolean) => {
      if (settled) return
      settled = true
      globalThis.clearTimeout(timer)
      if (ok) resolve()
      else reject(new DeviceEmbedScriptError('embed_script_failed'))
    }

    script.onload = () => finish(true)
    script.onerror = () => finish(false)
    doc.head.appendChild(script)
  })
}

// ---------------------------------------------------------------------------
// 元素创建与白名单方法封装
// ---------------------------------------------------------------------------

/** 坐标归一化到 0..1，保留 4 位小数（§8.5）。 */
function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.round(Math.min(1, Math.max(0, value)) * 10_000) / 10_000
}

/** 时长 clamp 120–1500ms（§8.5）。 */
function clampDuration(ms: number): number {
  if (!Number.isFinite(ms)) return 300
  return Math.min(1_500, Math.max(120, Math.round(ms)))
}

/**
 * 创建 `<phone-beam>` 元素：显式挂本次会话 `ws` 属性（避免与其它会话串线），
 * 尺寸 100% 铺满宿主容器，display block。用 document.createElement 而非 JSX 自定义标签，
 * 规避 React 版本对自定义元素属性/事件绑定差异（§7.4.2）。
 */
export function createPhoneBeamElement(wsUrl: string): PhoneBeamElement {
  const el = document.createElement('phone-beam') as PhoneBeamElement
  el.setAttribute('ws', wsUrl)
  el.style.width = '100%'
  el.style.height = '100%'
  el.style.display = 'block'
  return el
}

/** 键名是否在白名单内。 */
export function isDeviceKeyName(name: string): name is DeviceKeyName {
  return (DEVICE_KEY_NAMES as readonly string[]).includes(name)
}

/** 后备方案动作类型是否在白名单内（§7.8 / §10.4）。 */
export function isValidDeviceInputAction(action: Pick<DeviceInputAction, 'type'>): boolean {
  return (DEVICE_INPUT_ACTION_TYPES as readonly string[]).includes(action.type)
}

/** 按键：白名单校验后调 `el.key(name)`；非法键名返回 false 且不下发。 */
export function phoneBeamKey(el: PhoneBeamElement, name: string): boolean {
  if (!isDeviceKeyName(name)) return false
  el.key(name)
  return true
}

/** 点按：归一化坐标后调 `el.tap(x, y)`。 */
export function phoneBeamTap(el: PhoneBeamElement, x: number, y: number): void {
  el.tap(clamp01(x), clamp01(y))
}

/** 滑动：归一化坐标、时长 clamp 后调 `el.swipe(x1, y1, x2, y2, ms)`。 */
export function phoneBeamSwipe(
  el: PhoneBeamElement,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  ms: number,
): void {
  el.swipe(clamp01(x1), clamp01(y1), clamp01(x2), clamp01(y2), clampDuration(ms))
}

/** 文本：截断到 200 字后调 `el.text(str)`。 */
export function phoneBeamText(el: PhoneBeamElement, text: string): void {
  el.text(clipDeviceText(text))
}

/** 刷新关键帧（卡顿时手动恢复）：调 `el.keyframe()`。 */
export function phoneBeamKeyframe(el: PhoneBeamElement): void {
  el.keyframe()
}

// ---------------------------------------------------------------------------
// 文本输入辅助（§8.10：上限 200、空串禁用、IME 组合态不提交）
// ---------------------------------------------------------------------------

/** 截断到 200 字。 */
export function clipDeviceText(text: string): string {
  return text.slice(0, DEVICE_TEXT_MAX_LENGTH)
}

/**
 * 是否可提交：IME 组合态（compositionstart..end）不提交；
 * 去空白后为空或超过 200 字禁用发送；非 ASCII（中文/emoji/全角标点等）拒绝提交
 * （E-13R UE-13-1：上游 HID 仅 US ASCII，非 ASCII 不会落字，须人工粘贴到手机）。
 */
export function isDeviceTextSubmittable(text: string, composing: boolean): boolean {
  if (composing) return false
  const trimmed = text.trim()
  if (trimmed.length === 0 || trimmed.length > DEVICE_TEXT_MAX_LENGTH) return false
  return isDeviceASCIIOnly(trimmed)
}

/** 是否全部为 ASCII（码位 ≤ 0x7F）。设备文本输入仅 ASCII 可用。 */
export function isDeviceASCIIOnly(text: string): boolean {
  for (const ch of text) {
    if (ch.codePointAt(0)! > 0x7f) return false
  }
  return true
}
