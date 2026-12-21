import { useCallback, useEffect, useState } from 'react'
import { ArrowLeftRight, Clapperboard, ListVideo, LineChart } from 'lucide-react'
import { del, errorMessage, get, post } from '@/lib/api'
import { Badge, Button, Notice, Spinner, platformFormatLabel, platformLabelOf } from '@/components/ui'
import type { Work } from '@/lib/types'
import type {
  DeriveTargetsView,
  SliceCandidate,
  SliceListResponse,
  SliceRecord,
  TopicReviewResult,
} from '../../../shared/video-derive'
import type { VideoBeat } from '../../../shared/video-assets'
import '@/styles/video-derive.css'

interface VideoDerivePanelProps {
  work: Work
  canWrite: boolean
}

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00'
  const total = Math.round(sec)
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

export default function VideoDerivePanel({ work, canWrite }: VideoDerivePanelProps) {
  const [targets, setTargets] = useState<DeriveTargetsView | null>(null)
  const [targetsLoading, setTargetsLoading] = useState(false)
  const [targetsError, setTargetsError] = useState('')

  const [scriptText, setScriptText] = useState('')
  const [proposedBeats, setProposedBeats] = useState<VideoBeat[]>([])
  const [scriptDraft, setScriptDraft] = useState('')
  const [scriptBusy, setScriptBusy] = useState(false)
  const [scriptError, setScriptError] = useState('')

  const [candidates, setCandidates] = useState<SliceCandidate[]>([])
  const [savedSlices, setSavedSlices] = useState<SliceRecord[]>([])
  const [selected, setSelected] = useState<Record<number, boolean>>({})
  const [slicesLoading, setSlicesLoading] = useState(false)
  const [slicesError, setSlicesError] = useState('')
  const [sliceBusy, setSliceBusy] = useState(false)

  const [review, setReview] = useState<TopicReviewResult | null>(null)
  const [reviewLoading, setReviewLoading] = useState(false)
  const [reviewError, setReviewError] = useState('')

  const workId = work.id

  const loadTargets = useCallback(async () => {
    setTargetsLoading(true)
    setTargetsError('')
    try {
      const view = await get<DeriveTargetsView>(`/works/${workId}/derive-targets`)
      setTargets(view)
    } catch (e) {
      setTargetsError(errorMessage(e))
    } finally {
      setTargetsLoading(false)
    }
  }, [workId])

  const loadSlices = useCallback(async () => {
    setSlicesLoading(true)
    setSlicesError('')
    try {
      const [preview, list] = await Promise.all([
        get<{ candidates: SliceCandidate[] }>(`/works/${workId}/slice-lists/preview`),
        get<SliceListResponse>(`/works/${workId}/slice-lists`),
      ])
      setCandidates(preview.candidates)
      setSavedSlices(list.slices)
    } catch (e) {
      setSlicesError(errorMessage(e))
    } finally {
      setSlicesLoading(false)
    }
  }, [workId])

  const loadReview = useCallback(async () => {
    setReviewLoading(true)
    setReviewError('')
    try {
      const result = await get<TopicReviewResult>(`/works/${workId}/topic-review`)
      setReview(result)
    } catch (e) {
      setReviewError(errorMessage(e))
    } finally {
      setReviewLoading(false)
    }
  }, [workId])

  useEffect(() => {
    void loadTargets()
    void loadSlices()
    void loadReview()
  }, [loadTargets, loadSlices, loadReview])

  const parseScript = async () => {
    if (!scriptText.trim()) {
      setScriptError('请先粘贴口播稿文本')
      return
    }
    setScriptBusy(true)
    setScriptError('')
    setProposedBeats([])
    setScriptDraft('')
    try {
      const out = await post<{ beats: VideoBeat[]; draft?: boolean }>(`/works/${workId}/script-preview`, {
        script: scriptText,
      })
      setProposedBeats(out.beats ?? [])
      setScriptDraft(out.draft ? '候选 beats 为预览，确认后仍走既有分镜保存流程' : '')
    } catch (e) {
      setScriptError(errorMessage(e))
    } finally {
      setScriptBusy(false)
    }
  }

  const generateScriptFromBeats = async () => {
    setScriptBusy(true)
    setScriptError('')
    try {
      const beatsResp = await get<{ beats: VideoBeat[] }>(`/works/${workId}/beats`)
      const out = await post<{ script: string }>(`/works/${workId}/script-preview`, {
        beats: beatsResp.beats ?? [],
      })
      setScriptText(out.script ?? '')
      setProposedBeats([])
    } catch (e) {
      setScriptError(errorMessage(e))
    } finally {
      setScriptBusy(false)
    }
  }

  const toggleCandidate = (position: number) => {
    setSelected((prev) => ({ ...prev, [position]: !prev[position] }))
  }

  const saveSelectedSlices = async () => {
    const chosen = candidates.filter((c) => selected[c.position])
    if (chosen.length === 0) return
    setSliceBusy(true)
    setSlicesError('')
    try {
      const saved = await post<{ slices: SliceRecord[] }>(`/works/${workId}/slice-lists`, {
        slices: chosen.map((c) => ({
          start_sec: c.start_sec,
          end_sec: c.end_sec,
          title: c.title,
          hook_text: c.hook_text,
          subtitle_suggestion: c.subtitle_suggestion,
        })),
      })
      setSavedSlices(saved.slices)
      setSelected({})
      void loadSlices()
    } catch (e) {
      setSlicesError(errorMessage(e))
    } finally {
      setSliceBusy(false)
    }
  }

  const deleteSlice = async (id: string) => {
    setSliceBusy(true)
    setSlicesError('')
    try {
      await del(`/works/${workId}/slice-lists/${id}`)
      setSavedSlices((prev) => prev.filter((s) => s.id !== id))
    } catch (e) {
      setSlicesError(errorMessage(e))
    } finally {
      setSliceBusy(false)
    }
  }

  const selectedCount = candidates.filter((c) => selected[c.position]).length

  return (
    <section className="vd-panel" data-testid="video-derive-panel" aria-label="视频跨平台派生">
      <header className="vd-head">
        <div>
          <h3>视频跨平台派生</h3>
          <p>按当前作品给出跨平台/跨形态派生建议、分镜脚本互转、切片候选与同题复盘；全部逐篇确认，不批量生成、不自动发布。</p>
        </div>
      </header>

      <div className="vd-section">
        <div className="vd-section-head">
          <ArrowLeftRight className="size-4" />
          <h4>派生目标建议</h4>
          {targetsLoading && <Spinner />}
        </div>
        {targetsError && <Notice tone="red">{targetsError}</Notice>}
        {targets && targets.targets.length === 0 && <p className="vd-muted">当前形态暂无跨平台派生建议。</p>}
        {targets && (
          <div className="vd-targets">
            {targets.targets.map((t) => (
              <div key={`${t.platform}:${t.format}`} className={`vd-target ${t.planned ? 'is-planned' : ''}`}>
                <span className="vd-target-label">{platformLabelOf(t.platform)} · {platformFormatLabel(t.platform, t.format)}</span>
                {t.planned && <Badge tone="gamboge">未开放，不可建作品</Badge>}
                {!t.planned && t.available && <Badge tone="gray">可派生</Badge>}
                {!t.available && !t.planned && <Badge tone="gray">未开放</Badge>}
              </div>
            ))}
          </div>
        )}
        {targets?.note && <p className="vd-note">{targets.note}</p>}
      </div>

      <div className="vd-section">
        <div className="vd-section-head">
          <Clapperboard className="size-4" />
          <h4>分镜脚本互转（预览，不落库）</h4>
          {scriptBusy && <Spinner />}
        </div>
        {scriptError && <Notice tone="red">{scriptError}</Notice>}
        <textarea
          className="vd-script-input"
          rows={8}
          placeholder="粘贴口播稿或分镜脚本（章节标题行可用 ## 00:00 章节名；正文行用 - 口播：/ - 画面：/ - 花字：/ - 互动：）"
          value={scriptText}
          onChange={(e) => setScriptText(e.target.value)}
        />
        <div className="vd-actions">
          <Button size="sm" variant="ghost" onClick={parseScript} disabled={scriptBusy}>
            解析为候选 beats
          </Button>
          <Button size="sm" variant="ghost" onClick={generateScriptFromBeats} disabled={scriptBusy}>
            由当前分镜生成口播稿
          </Button>
        </div>
        {scriptDraft && <p className="vd-muted">{scriptDraft}</p>}
        {proposedBeats.length > 0 && (
          <ul className="vd-beats">
            {proposedBeats.map((b) => (
              <li key={b.id || b.position}>
                <Badge tone="gray">{b.beat_type}</Badge>
                <span className="vd-beat-title">{b.chapter_title || `第 ${b.position} 拍`}</span>
                <span className="vd-muted">{b.spoken_script}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="vd-section">
        <div className="vd-section-head">
          <ListVideo className="size-4" />
          <h4>切片候选清单</h4>
          {slicesLoading && <Spinner />}
        </div>
        {slicesError && <Notice tone="red">{slicesError}</Notice>}
        {candidates.length === 0 && savedSlices.length === 0 && (
          <p className="vd-muted">暂无可预览的切片候选；先在分镜中补充时间码与口播文案。</p>
        )}
        {candidates.length > 0 && (
          <ul className="vd-candidates">
            {candidates.map((c) => (
              <li key={c.position} className="vd-candidate">
                <label className="vd-check">
                  <input
                    type="checkbox"
                    checked={!!selected[c.position]}
                    onChange={() => toggleCandidate(c.position)}
                    disabled={!canWrite || sliceBusy}
                  />
                  <span className="vd-candidate-time">{formatTime(c.start_sec)}–{formatTime(c.end_sec)}</span>
                  <span className="vd-candidate-title">{c.title}</span>
                  <span className="vd-muted">{c.hook_text}</span>
                </label>
              </li>
            ))}
          </ul>
        )}
        {canWrite && candidates.length > 0 && (
          <div className="vd-actions">
            <Button size="sm" onClick={saveSelectedSlices} disabled={sliceBusy || selectedCount === 0}>
              保存选中切片（{selectedCount}）
            </Button>
          </div>
        )}
        {savedSlices.length > 0 && (
          <ul className="vd-saved">
            {savedSlices.map((s) => (
              <li key={s.id} className="vd-saved-item">
                <span className="vd-candidate-time">{formatTime(s.start_sec)}–{formatTime(s.end_sec)}</span>
                <span className="vd-candidate-title">{s.title}</span>
                <span className="vd-muted">{s.hook_text}</span>
                {canWrite && (
                  <Button size="sm" variant="ghost" onClick={() => deleteSlice(s.id)} disabled={sliceBusy}>
                    删除
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="vd-section">
        <div className="vd-section-head">
          <LineChart className="size-4" />
          <h4>同题横向复盘（只读）</h4>
          {reviewLoading && <Spinner />}
        </div>
        {reviewError && <Notice tone="red">{reviewError}</Notice>}
        {review && (
          <>
            <div className="vd-summary">
              {Object.entries(review.summary).map(([k, v]) => (
                <Badge key={k} tone="gray">{k}: {String(v)}</Badge>
              ))}
            </div>
            <table className="vd-review-table">
              <thead>
                <tr>
                  <th>作品</th>
                  <th>平台</th>
                  <th>形态</th>
                  <th>阅读</th>
                  <th>互动</th>
                  <th>完播率(bp)</th>
                </tr>
              </thead>
              <tbody>
                {review.works.map((w) => (
                  <tr key={w.work_id}>
                    <td>{w.title}</td>
                    <td>{w.platform_label}</td>
                    <td>{w.format_label}</td>
                    <td>{w.reads ?? '—'}</td>
                    <td>{w.interactions}</td>
                    <td>{w.completion_rate_bp ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </section>
  )
}
