// D-01 / UD-01-1：视频媒体资产与时间码分镜共享类型与纯函数。
// 云端只存轻量结构化事实；大视频实体留在本机（storage_mode=desktop_local），
// 仅登记哈希/规格/本机加密路径索引，大文件不经过服务端。
// 本文件为新增独立模块，不改动 shared/types.ts / shared/api.ts 既有导出契约。

export type MediaAssetRole =
  | 'primary_video'
  | 'cover_landscape'
  | 'cover_portrait'
  | 'cover_ab_variant'
  | 'subtitle_track'
  | 'audio_temp'

export type StorageMode = 'desktop_local' | 'cloud_asset' | 'inline_text'

export type BeatType = 'hook' | 'context' | 'core_point' | 'demo' | 'climax' | 'cta'

export type BeatOrigin = 'human' | 'ai'

export type CoverRatio = '3:4' | '16:9'

export const MEDIA_ASSET_ROLES: readonly MediaAssetRole[] = [
  'primary_video',
  'cover_landscape',
  'cover_portrait',
  'cover_ab_variant',
  'subtitle_track',
  'audio_temp',
]

export const BEAT_TYPES: readonly BeatType[] = ['hook', 'context', 'core_point', 'demo', 'climax', 'cta']

export interface MediaSpecIssue {
  field: string
  message: string
}

// 服务端预检结果：客户端自报的 passed 不被采信，服务端按注册表规格重算。
export interface MediaSpecCheck {
  checked: boolean
  passed: boolean
  issues: MediaSpecIssue[]
  source: 'registry' | 'generic' | 'unavailable'
}

export interface SafeAreaOcclusion {
  id: string
  label: string
  // 归一化到 0..1，相对封面宽/高。
  x: number
  y: number
  width: number
  height: number
}

export interface CoverSafeArea {
  ratio: CoverRatio
  // 安全区矩形（归一化 0..1）：关键画面与文字不要越出此范围。
  x: number
  y: number
  width: number
  height: number
  occlusions: SafeAreaOcclusion[]
}

export interface MediaAsset {
  id: string
  workspace_id: string
  work_id: string
  role: MediaAssetRole
  language_code: string
  storage_mode: StorageMode
  cloud_asset_id?: string | null
  origin_device_id?: string | null
  local_path_hash?: string | null
  file_name: string
  mime: string
  container?: string | null
  video_codec?: string | null
  audio_codec?: string | null
  file_bytes?: number | null
  sha256?: string | null
  duration_ms?: number | null
  width?: number | null
  height?: number | null
  fps?: number | null
  bitrate_kbps?: number | null
  keyframe_asset_ids: string[]
  subtitle_content?: string | null
  spec_check: MediaSpecCheck
  cover_safe_area?: CoverSafeArea | null
  revision: number
  created_at: string
  updated_at: string
}

export interface VideoBeat {
  id: string
  work_id: string
  position: number
  beat_type: BeatType
  chapter_title: string
  start_sec?: number | null
  target_duration_sec?: number | null
  spoken_script: string
  visual_cue: string
  on_screen_text: string
  interaction_cue: string
  origin: BeatOrigin
  revision: number
  created_at: string
  updated_at: string
}

const RATIO_TOLERANCE = 0.04

function ratioValue(width?: number | null, height?: number | null): number | null {
  if (!width || !height || width <= 0 || height <= 0) return null
  return width / height
}

function near(a: number, b: number): boolean {
  return Math.abs(a - b) / b <= RATIO_TOLERANCE
}

// 由像素尺寸归一化到常见封面/视频比例键；无法识别返回 'unknown'。
export function aspectRatioKey(width?: number | null, height?: number | null): string {
  const r = ratioValue(width, height)
  if (r === null) return 'unknown'
  const candidates: Array<[string, number]> = [
    ['16:9', 16 / 9],
    ['9:16', 9 / 16],
    ['3:4', 3 / 4],
    ['4:3', 4 / 3],
    ['1:1', 1],
  ]
  for (const [key, ref] of candidates) {
    if (near(r, ref)) return key
  }
  return 'unknown'
}

interface SafeAreaPreset {
  area: { x: number; y: number; width: number; height: number }
  occlusions: SafeAreaOcclusion[]
}

// 双封面安全区预设（docs/44 §3.3）：3:4 竖版推荐流 + 16:9 横版转发卡片。
// 数值为设计提醒，标注平台常见遮挡带；不保证平台端不裁切。
const SAFE_AREA_PRESETS: Record<CoverRatio, SafeAreaPreset> = {
  '3:4': {
    area: { x: 0.06, y: 0.06, width: 0.87, height: 0.78 },
    occlusions: [
      { id: 'right-rail', label: '右侧互动栏', x: 0.93, y: 0.2, width: 0.07, height: 0.6 },
      { id: 'bottom-title', label: '左下角短标题区', x: 0, y: 0.84, width: 0.78, height: 0.16 },
    ],
  },
  '16:9': {
    area: { x: 0.1, y: 0.08, width: 0.8, height: 0.8 },
    occlusions: [
      { id: 'bottom-left', label: '左下角播放/弹幕角标', x: 0.02, y: 0.86, width: 0.18, height: 0.12 },
      { id: 'bottom-right', label: '右下角时长角标', x: 0.8, y: 0.86, width: 0.18, height: 0.12 },
    ],
  },
}

export function coverSafeArea(ratio: CoverRatio): CoverSafeArea {
  const preset = SAFE_AREA_PRESETS[ratio]
  return { ratio, ...preset.area, occlusions: preset.occlusions }
}

// 分镜本地/共享校验：位置从 1 连续、类型合法、时间码递增、时长非负。
// 返回问题列表；空数组表示通过。服务端 PUT 与前端编辑器共用同一套口径。
export function validateBeats(beats: Array<Partial<VideoBeat>>): MediaSpecIssue[] {
  const issues: MediaSpecIssue[] = []
  if (beats.length === 0) return issues
  let prevStart: number | null = null
  for (let i = 0; i < beats.length; i += 1) {
    const b = beats[i]
    const label = `第 ${i + 1} 拍`
    if (typeof b.position !== 'number' || b.position !== i + 1) {
      issues.push({ field: `position[${i}]`, message: `${label}位置必须从 1 连续编号` })
    }
    if (!BEAT_TYPES.includes(b.beat_type as BeatType)) {
      issues.push({ field: `beat_type[${i}]`, message: `${label}节拍类型不合法` })
    }
    if (b.start_sec != null && (typeof b.start_sec !== 'number' || b.start_sec < 0)) {
      issues.push({ field: `start_sec[${i}]`, message: `${label}开始时间不能为负` })
    }
    if (b.target_duration_sec != null && (typeof b.target_duration_sec !== 'number' || b.target_duration_sec < 0)) {
      issues.push({ field: `target_duration_sec[${i}]`, message: `${label}目标时长不能为负` })
    }
    if (b.start_sec != null && prevStart != null && b.start_sec < prevStart) {
      issues.push({ field: `start_sec[${i}]`, message: `${label}时间码必须递增` })
    }
    if (b.start_sec != null) prevStart = b.start_sec
  }
  return issues
}

export interface SrtCue {
  index: number
  startSec: number
  endSec: number
  text: string
}

function parseTimeStamp(ts: string): number | null {
  const m = ts.trim().match(/^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/)
  if (!m) return null
  const [, h, min, sec, ms] = m
  return Number(h) * 3600 + Number(min) * 60 + Number(sec) + Number(ms.padEnd(3, '0')) / 1000
}

// 解析 SRT/VTT 文本为cue列表；无法解析时返回空数组（调用方按空处理，不伪造时间轴）。
export function parseSrt(srt: string): SrtCue[] {
  if (!srt || !srt.trim()) return []
  const blocks = srt.replace(/\r/g, '').split(/\n\n+/)
  const cues: SrtCue[] = []
  for (const block of blocks) {
    const lines = block.split('\n').filter((l) => l.trim() !== '')
    if (lines.length === 0) continue
    let idx = cues.length + 1
    let timeLine = lines[0]
    if (/^\d+$/.test(lines[0].trim())) {
      idx = Number(lines[0].trim())
      timeLine = lines[1] ?? ''
    }
    const tm = timeLine.match(/(\S+)\s*-->\s*(\S+)/)
    if (!tm) continue
    const start = parseTimeStamp(tm[1])
    const end = parseTimeStamp(tm[2])
    if (start === null || end === null) continue
    const text = lines.slice(timeLine === lines[0] ? 1 : 2).join(' ').trim()
    cues.push({ index: idx, startSec: start, endSec: end, text })
  }
  return cues
}
