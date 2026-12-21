import { useEffect, useState } from 'react'
import { Button, Card, Notice, Badge, Select, Textarea, Input } from '@/components/ui'
import { errorMessage, get, post, put } from '@/lib/api'
import type { Work } from '@/lib/types'
import {
  BEAT_TYPES,
  validateBeats,
  type BeatType,
  type VideoBeat,
} from '../../../shared/video-assets'
import '@/styles/video-assets.css'

const BEAT_TYPE_LABEL: Record<BeatType, string> = {
  hook: '钩子',
  context: '铺垫',
  core_point: '核心观点',
  demo: '演示',
  climax: '高潮',
  cta: '收束互动',
}

interface BeatPayload {
  position: number
  beat_type: BeatType
  chapter_title: string
  start_sec: number | null
  target_duration_sec: number | null
  spoken_script: string
  visual_cue: string
  on_screen_text: string
  interaction_cue: string
}

function toPayload(beat: VideoBeat, index: number): BeatPayload {
  return {
    position: index + 1,
    beat_type: beat.beat_type,
    chapter_title: beat.chapter_title,
    start_sec: beat.start_sec ?? null,
    target_duration_sec: beat.target_duration_sec ?? null,
    spoken_script: beat.spoken_script,
    visual_cue: beat.visual_cue,
    on_screen_text: beat.on_screen_text,
    interaction_cue: beat.interaction_cue,
  }
}

interface BeatsEditorProps {
  work: Work
  canWrite: boolean
}

export function BeatsEditor({ work, canWrite }: BeatsEditorProps) {
  const [saved, setSaved] = useState<VideoBeat[]>([])
  const [draft, setDraft] = useState<VideoBeat[] | null>(null)
  const [subtitle, setSubtitle] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const load = async () => {
    try {
      const result = await get<{ beats: VideoBeat[] }>(`/works/${work.id}/beats`)
      setSaved(result.beats)
    } catch (reason) {
      setError(errorMessage(reason))
    }
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [work.id])

  const working = draft ?? saved
  const issues = validateBeats(working)
  const hasViewpoint = work.viewpoint.trim().length > 0

  const generate = async () => {
    if (!canWrite || busy || !hasViewpoint) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await post<{ beats: VideoBeat[]; draft: boolean }>(`/works/${work.id}/beats/generate`, {})
      setDraft(result.beats)
      setNotice('AI 草稿仅作计划，确认后才会写入作品分镜。')
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  const fromSubtitle = async () => {
    if (!canWrite || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const result = await post<{ beats: VideoBeat[]; draft: boolean }>(`/works/${work.id}/beats/from-subtitle`, { subtitle })
      setDraft(result.beats)
      setSubtitle('')
      setNotice('字幕反推草稿仅作计划，确认后才会写入作品分镜。')
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  const persist = async (beats: VideoBeat[]) => {
    if (!canWrite || busy || issues.length > 0) return
    setBusy(true)
    setError('')
    try {
      const result = await put<{ beats: VideoBeat[] }>(`/works/${work.id}/beats`, { beats: beats.map(toPayload) })
      setSaved(result.beats)
      setDraft(null)
      setNotice('分镜已保存。')
    } catch (reason) {
      setError(errorMessage(reason))
    } finally {
      setBusy(false)
    }
  }

  const patchBeat = (index: number, change: Partial<VideoBeat>) => {
    const apply = (list: VideoBeat[]) => list.map((beat, i) => (i === index ? { ...beat, ...change } : beat))
    if (draft) setDraft(apply(draft))
    else setSaved(apply(saved))
  }

  const active = draft ?? saved

  return (
    <section id="video-beats" className="va-panel" data-testid="beats-editor">
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-start gap-3 border-b border-mist-100 p-4">
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-[15px] font-bold text-mist-900">时间码分镜</h2>
            <p className="mt-1 text-[12px] leading-relaxed text-mist-500">
              钩子 → 铺垫 → 核心观点 → 演示 → 高潮 → 收束互动；AI 与字幕反推只产出草稿，人工确认后才落库。
            </p>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" disabled={!canWrite || busy || !hasViewpoint} loading={busy} onClick={() => void generate()}>
              AI 生成草稿
            </Button>
          </div>
        </div>

        {!hasViewpoint && (
          <div className="px-4 pt-3">
            <Notice tone="gamboge">先在作品里写下你自己的核心观点，AI 才能围绕你的观点生成分镜；缺少观点时不会调用模型。</Notice>
          </div>
        )}
        {notice && <div className="px-4 pt-3"><Notice tone="ink">{notice}</Notice></div>}
        {error && <div className="px-4 pt-3"><Notice tone="red">{error}</Notice></div>}

        <div className="space-y-3 p-4">
          <details className="rounded-lg border border-mist-100 p-3">
            <summary className="cursor-pointer text-[12px] font-medium text-mist-700">从 SRT/VTT 字幕反推分镜</summary>
            <div className="mt-3 space-y-2">
              <Textarea
                rows={5}
                value={subtitle}
                disabled={!canWrite || busy}
                onChange={(event) => setSubtitle(event.target.value)}
                placeholder="粘贴 SRT/VTT 字幕文本，按时间码拆分为节拍草稿。"
              />
              <Button size="sm" variant="outline" disabled={!canWrite || busy || subtitle.trim() === ''} onClick={() => void fromSubtitle()}>
                解析字幕草稿
              </Button>
            </div>
          </details>

          {issues.length > 0 && (
            <Notice tone="red">
              {issues.map((issue) => issue.message).join('；')}
            </Notice>
          )}

          {active.length === 0 ? (
            <p className="text-xs text-mist-400">暂无分镜；可 AI 生成草稿、从字幕反推，或直接保存第一拍。</p>
          ) : (
            active.map((beat, index) => (
              <div key={`${beat.id || 'draft'}-${index}`} className="va-beat" data-testid={`beat-${index + 1}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="ink">{index + 1} · {BEAT_TYPE_LABEL[beat.beat_type]}</Badge>
                  {beat.origin === 'ai' && <Badge tone="gamboge">AI 草稿</Badge>}
                  <Select
                    aria-label="节拍类型"
                    className="ml-auto h-8"
                    disabled={!canWrite}
                    value={beat.beat_type}
                    onChange={(event) => patchBeat(index, { beat_type: event.target.value as BeatType })}
                  >
                    {BEAT_TYPES.map((type) => (
                      <option key={type} value={type}>{BEAT_TYPE_LABEL[type]}</option>
                    ))}
                  </Select>
                </div>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  <Input
                    aria-label="章节标题"
                    maxLength={120}
                    value={beat.chapter_title}
                    disabled={!canWrite}
                    onChange={(event) => patchBeat(index, { chapter_title: event.target.value })}
                    placeholder="章节标题"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <Input
                      aria-label="开始时间（秒）"
                      type="number"
                      min={0}
                      step={0.1}
                      value={beat.start_sec ?? ''}
                      disabled={!canWrite}
                      onChange={(event) => patchBeat(index, { start_sec: event.target.value === '' ? null : Number(event.target.value) })}
                      placeholder="开始秒"
                    />
                    <Input
                      aria-label="目标时长（秒）"
                      type="number"
                      min={0}
                      step={0.1}
                      value={beat.target_duration_sec ?? ''}
                      disabled={!canWrite}
                      onChange={(event) => patchBeat(index, { target_duration_sec: event.target.value === '' ? null : Number(event.target.value) })}
                      placeholder="时长秒"
                    />
                  </div>
                </div>
                <Textarea
                  rows={2}
                  maxLength={2000}
                  className="mt-2"
                  value={beat.spoken_script}
                  disabled={!canWrite}
                  onChange={(event) => patchBeat(index, { spoken_script: event.target.value })}
                  placeholder="口播台词"
                />
                <div className="mt-2 grid gap-2 sm:grid-cols-3">
                  <Input
                    aria-label="画面提示"
                    value={beat.visual_cue}
                    disabled={!canWrite}
                    onChange={(event) => patchBeat(index, { visual_cue: event.target.value })}
                    placeholder="画面提示"
                  />
                  <Input
                    aria-label="屏幕字幕"
                    value={beat.on_screen_text}
                    disabled={!canWrite}
                    onChange={(event) => patchBeat(index, { on_screen_text: event.target.value })}
                    placeholder="屏幕字幕"
                  />
                  <Input
                    aria-label="互动提示"
                    value={beat.interaction_cue}
                    disabled={!canWrite}
                    onChange={(event) => patchBeat(index, { interaction_cue: event.target.value })}
                    placeholder="互动提示"
                  />
                </div>
              </div>
            ))
          )}

          {canWrite && active.length > 0 && (
            <div className="flex justify-end gap-2">
              {draft && <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>丢弃草稿</Button>}
              <Button size="sm" variant="primary" disabled={busy || issues.length > 0} loading={busy} onClick={() => void persist(active)}>
                {draft ? '采用草稿并保存' : '保存分镜修改'}
              </Button>
            </div>
          )}
        </div>
      </Card>
    </section>
  )
}
