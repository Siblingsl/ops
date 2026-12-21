// C-06 UC-06-2：Bilibili 节拍标记纯逻辑（复用 D-01 beats 类型契约与校验口径）。
//
// 在既有 VideoBeat 之上叠加 B站专属标记：
//   * danmaku_slot 弹幕互动位：反常识对比/悬念猜测/梗槽点，引导观众发弹幕；
//   * triple_wake 三连唤醒位：放在核心干货交付完成的高峰节拍，不在开头 10 秒内；
//   * airdrop 空降坐标：章节时间码，汇总为 B站分段看点/简介空降列表。
//
// 本文件不直接改 BeatsEditor/Editor.tsx；面板组件消费这些纯函数。
// 类型口径与 shared/video-assets.ts 的 VideoBeat / validateBeats 保持一致；
// 该模块在 node --test 下不参与打包解析，故在此以本地结构镜像 D-01 契约。

export type BilibiliBeatMarker = 'danmaku_slot' | 'triple_wake' | 'airdrop'

export const BILIBILI_BEAT_MARKERS: readonly BilibiliBeatMarker[] = [
  'danmaku_slot',
  'triple_wake',
  'airdrop',
]

export const BILIBILI_MARKER_LABEL: Record<BilibiliBeatMarker, string> = {
  danmaku_slot: '弹幕互动位',
  triple_wake: '三连唤醒位',
  airdrop: '空降坐标',
}

// D-01 节拍类型全集（与 shared/video-assets.ts BEAT_TYPES 一致）。
export const BEAT_TYPES = ['hook', 'context', 'core_point', 'demo', 'climax', 'cta'] as const
export type BeatType = (typeof BEAT_TYPES)[number]

// 三连唤醒位不得压在开头 10 秒（docs/44 §4.2 ②：高峰节拍在干货交付之后）。
export const TRIPLE_WAKE_MIN_SEC = 10

export interface BilibiliBeatInput {
  id?: string
  work_id?: string
  position?: number
  beat_type?: BeatType
  chapter_title?: string
  start_sec?: number | null
  target_duration_sec?: number | null
  spoken_script?: string
  visual_cue?: string
  on_screen_text?: string
  interaction_cue?: string
  origin?: 'human' | 'ai'
  bilibili_markers?: BilibiliBeatMarker[]
}

export interface BilibiliBeat {
  id: string
  work_id: string
  position: number
  beat_type: BeatType
  chapter_title: string
  start_sec: number | null
  target_duration_sec: number | null
  spoken_script: string
  visual_cue: string
  on_screen_text: string
  interaction_cue: string
  origin: 'human' | 'ai'
  bilibili_markers: BilibiliBeatMarker[]
}

export interface MediaSpecIssue {
  field: string
  message: string
}

// annotateBilibiliBeat 为节拍附加 B站标记；去重、过滤非法标记。
export function annotateBilibiliBeat(
  beat: BilibiliBeatInput,
  markers: BilibiliBeatMarker[]
): BilibiliBeatInput & { bilibili_markers: BilibiliBeatMarker[] } {
  const seen = new Set<BilibiliBeatMarker>()
  const out: BilibiliBeatMarker[] = []
  for (const marker of markers) {
    if (!BILIBILI_BEAT_MARKERS.includes(marker)) continue
    if (seen.has(marker)) continue
    seen.add(marker)
    out.push(marker)
  }
  return { ...beat, bilibili_markers: out }
}

// validateBilibiliBeats 在 D-01 通用节拍校验口径（位置连续、类型合法、时间码非负递增）
// 之上叠加 B站标记规则。
export function validateBilibiliBeats(beats: BilibiliBeatInput[]): MediaSpecIssue[] {
  const issues: MediaSpecIssue[] = []
  let prevStart: number | null = null

  for (let i = 0; i < beats.length; i += 1) {
    const beat = beats[i]
    const label = `第 ${i + 1} 拍`

    if (typeof beat.position !== 'number' || beat.position !== i + 1) {
      issues.push({ field: `position[${i}]`, message: `${label}位置必须从 1 连续编号` })
    }
    if (!BEAT_TYPES.includes(beat.beat_type as BeatType)) {
      issues.push({ field: `beat_type[${i}]`, message: `${label}节拍类型不合法` })
    }
    if (beat.start_sec != null && (typeof beat.start_sec !== 'number' || beat.start_sec < 0)) {
      issues.push({ field: `start_sec[${i}]`, message: `${label}开始时间不能为负` })
    }
    if (beat.target_duration_sec != null && (typeof beat.target_duration_sec !== 'number' || beat.target_duration_sec < 0)) {
      issues.push({ field: `target_duration_sec[${i}]`, message: `${label}目标时长不能为负` })
    }
    if (beat.start_sec != null && prevStart != null && beat.start_sec < prevStart) {
      issues.push({ field: `start_sec[${i}]`, message: `${label}时间码必须递增` })
    }
    if (beat.start_sec != null) prevStart = beat.start_sec

    const markers = beat.bilibili_markers ?? []
    for (const marker of markers) {
      if (!BILIBILI_BEAT_MARKERS.includes(marker)) {
        issues.push({ field: `bilibili_markers[${i}]`, message: `未知标记 ${marker}` })
      }
    }
    if (
      markers.includes('triple_wake') &&
      typeof beat.start_sec === 'number' &&
      beat.start_sec != null &&
      beat.start_sec < TRIPLE_WAKE_MIN_SEC
    ) {
      issues.push({ field: `start_sec[${i}]`, message: '三连唤醒位不得放在开头 10 秒内' })
    }
  }
  return issues
}

export interface AirdropChapter {
  start_sec: number
  title: string
}

// airdropChapters 汇总带章节标题与时间码的节拍，按时间升序输出分段看点/空降坐标。
export function airdropChapters(beats: BilibiliBeatInput[]): AirdropChapter[] {
  const out: AirdropChapter[] = []
  for (const beat of beats) {
    const title = typeof beat.chapter_title === 'string' ? beat.chapter_title.trim() : ''
    if (typeof beat.start_sec !== 'number' || beat.start_sec == null || title === '') continue
    out.push({ start_sec: beat.start_sec, title })
  }
  return out.sort((a, b) => a.start_sec - b.start_sec)
}

// formatAirdropStamp 把秒格式化为 mm:ss 空降时间码。
export function formatAirdropStamp(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00'
  const minutes = Math.floor(sec / 60)
  const seconds = Math.floor(sec % 60)
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
}
