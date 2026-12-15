import { useQuery, useQueryClient } from '@tanstack/react-query'
import { marked } from 'marked'
import { AlertTriangle, ArrowLeft, ArrowRight, CheckCircle2, FileText, Loader2, PenLine, RefreshCw, ShieldCheck, Sparkles, UserCheck } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { sendFeedback } from '@/components/refs'
import { Dialog } from '@/components/dialog'
import { aiError } from '@/lib/ai-error'
import { Badge, Button, Card, cn, HumanGate, Notice, PageLoading, platformFormatLabel, platformLabelOf, Textarea } from '@/components/ui'
import { formatDef } from '../../../shared/platform-registry'
import { ApiError, errorMessage, get, patch, post } from '@/lib/api'
import { assetHtml } from '@/lib/api-base'
import { htmlStats, renderWechat } from '@/lib/render'
import { useCanWrite, useMe } from '@/lib/session'
import type { CheckItem, CheckRun, ComicPanel, Section, Variant, Work } from '@/lib/types'
import { useWork, WorkHeaderAction } from './WorkLayout'

interface FixResp { item_id: string; sentence: string; section_id: string | null; variants: Variant[]; ai_call_id: string }

const catMeta: Record<CheckItem['category'], { label: string; tone: 'gray' | 'red' | 'blue' | 'gamboge' | 'ink' }> = {
  format: { label: '格式', tone: 'red' },
  sensitive: { label: '敏感词', tone: 'red' },
  fact: { label: '事实', tone: 'blue' },
  ai_disclosure: { label: 'AI 声明', tone: 'gamboge' },
  similarity: { label: '同质化', tone: 'ink' },
  ad_law: { label: '广告法', tone: 'ink' },
  stale: { label: '数据过期', tone: 'gamboge' },
  rewrite: { label: '改写度', tone: 'gamboge' },
}

const resolutionLabel: Record<string, string> = {
  verified: '已核实',
  modified: '已修改',
  kept: '已知悉，保留',
  acknowledged: '已知悉',
}

const options: Record<string, { value: string; label: string }[]> = {
  sensitive: [{ value: 'modified', label: '已修改' }, { value: 'kept', label: '已知悉，保留' }],
  fact: [{ value: 'verified', label: '已核实' }, { value: 'modified', label: '已修改' }],
  ai_disclosure: [{ value: 'acknowledged', label: '已知悉，发布时会声明' }],
  similarity: [{ value: 'acknowledged', label: '已知悉' }, { value: 'modified', label: '已修改' }],
  ad_law: [{ value: 'acknowledged', label: '已知悉' }, { value: 'modified', label: '已修改' }],
  stale: [{ value: 'verified', label: '已核实仍准确' }, { value: 'modified', label: '已换用新数据' }],
  rewrite: [{ value: 'acknowledged', label: '已知悉风险' }, { value: 'modified', label: '已修改后重查' }],
}

// DEV-CX12 / FR-CX-15：改写度检查项的三维明细与带理由的确认。
function RewriteDetail({ detail }: { detail: string }) {
  let dims: { dimension: string; state: string }[] = []
  let skeleton = false
  try {
    const parsed = JSON.parse(detail) as { dimensions?: { dimension: string; state: string }[]; skeleton_only?: boolean }
    dims = parsed.dimensions ?? []
    skeleton = !!parsed.skeleton_only
  } catch { /* detail 非法时按普通文本展示 */ }
  if (!dims.length) return <p className="mt-1 text-[12.5px] leading-relaxed text-mist-500">{detail}</p>
  const stateLabel: Record<string, string> = { same: '同源', different: '不同', unavailable: '无法判定' }
  const dimLabel: Record<string, string> = { expression: '表达', evidence: '案例证据', viewpoint: '核心观点' }
  return (
    <p className="ck-detail">
      {dims.map((d) => `${dimLabel[d.dimension] ?? d.dimension}：${stateLabel[d.state] ?? d.state}`).join(' · ')}
      {skeleton && ' · 仅参考骨架，需完整正文复核'}
      <span className="ck-detail-note">（风险提示，不构成原创或侵权证明；重跑需重新粘贴参考）</span>
    </p>
  )
}

function RewriteResolve({ item, disabled, onResolve }: {
  item: CheckItem
  disabled: boolean
  onResolve: (v: string | null, reason?: string) => void
}) {
  // 本地选中态：已知悉需要理由，提交时才发 PATCH；已修改直接提交（服务端要求编辑后重跑）。
  const [picked, setPicked] = useState<string | null>(item.resolution)
  const [reason, setReason] = useState(item.resolution_note || '')
  return (
    <div className="ck-rewrite-resolve" onClick={(e) => e.stopPropagation()}>
      <div className="ck-choices">
        {[{ value: 'acknowledged', label: '已知悉风险' }, { value: 'modified', label: '已修改后重查' }].map((o) => (
          <label key={o.value} className={cn('ck-choice', picked === o.value && 'active', disabled && 'disabled')}>
            <input type="radio" name={item.id} disabled={disabled} checked={picked === o.value}
              onChange={() => {
                setPicked(o.value)
                if (o.value === 'modified') onResolve('modified')
              }} />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
      {picked === 'acknowledged' && <>
        <Textarea rows={2} value={reason} disabled={disabled} maxLength={500}
          placeholder="说明原因（20..500 字），例如：该参考来自本人早前发布内容"
          onChange={(e) => setReason(e.target.value)} />
        <Button size="sm" variant="secondary" disabled={disabled || Array.from(reason.trim()).length < 20}
          onClick={() => onResolve('acknowledged', reason.trim())}>提交确认</Button>
      </>}
    </div>
  )
}

// CF-CX-05：检查页挂接最近一次 HTML 构建的产物渲染指纹（及失败码）；桌面长图失败只展示 error_code，不冒充平台视觉一致。
function BuildIntegrityNotice({ workId }: { workId: string }) {
  const q = useQuery({
    queryKey: ['check-build-integrity', workId],
    queryFn: async () => {
      const page = await get<{ items: Array<{ id: string; status: string; error_code: string | null }> }>(`/works/${workId}/builds?limit=1`)
      const latest = page.items[0]
      if (!latest) return null
      if (latest.status !== 'built') {
        return { status: latest.status, error_code: latest.error_code, fingerprint: '', section_id: '', occurrence: 0 }
      }
      const detail = await get<{
        status: string
        manifest?: Record<string, unknown>
        validation?: { section_id?: string; occurrence?: number; privacy?: unknown }
      }>(`/builds/${latest.id}`)
      const fp = typeof detail.manifest?.artifact_fingerprint === 'string' ? detail.manifest.artifact_fingerprint : ''
      const section_id = typeof detail.validation?.section_id === 'string' ? detail.validation.section_id : ''
      const occurrence = typeof detail.validation?.occurrence === 'number' ? detail.validation.occurrence : 0
      return { status: detail.status, error_code: null as string | null, fingerprint: fp, section_id, occurrence }
    },
  })
  const info = q.data
  if (!info) return null
  if (info.fingerprint) {
    return (
      <div data-testid="artifact-fingerprint" className="mb-4">
        <Notice tone="gray">
          产物渲染指纹：<code className="break-all text-[12px]">{info.fingerprint}</code>
          <span className="mt-1 block text-[12px] text-mist-400">仅表示规范化正文与图片证据序列一致，不证明平台视觉一致；长图像素以桌面捕获回执为准。</span>
        </Notice>
      </div>
    )
  }
  if (info.status === 'failed' && info.error_code) {
    const loc = [info.section_id && `段 ${info.section_id}`, info.occurrence > 0 && `第 ${info.occurrence} 张图`].filter(Boolean).join(' · ')
    return (
      <div data-testid="build-integrity-failure" className="mb-4">
        <Notice tone="gamboge" icon={<AlertTriangle className="size-4" />}>
          最近构建未通过（{info.error_code}）{loc ? ` · ${loc}` : ''}。排版语法失败可在编辑器「检查排版语法」查看行列定位；长图问题请回桌面构建面板重试。
        </Notice>
      </div>
    )
  }
  return null
}

function escapeRe(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** highlight wraps every occurrence of each term in the rendered HTML's text nodes. */
function highlight(html: string, marks: { text: string; id: string; kind: CheckItem['category'] }[], active: string | null) {
  if (!marks.length) return html
  const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html')
  const root = doc.body.firstElementChild!
  const re = new RegExp(marks.map((m) => escapeRe(m.text)).join('|'), 'g')
  const byText = new Map(marks.map((m) => [m.text, m]))
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  while (walker.nextNode()) nodes.push(walker.currentNode as Text)
  for (const node of nodes) {
    const text = node.data
    re.lastIndex = 0
    if (!re.test(text)) continue
    re.lastIndex = 0
    const frag = doc.createDocumentFragment()
    let last = 0
    for (const m of text.matchAll(re)) {
      frag.append(text.slice(last, m.index))
      const info = byText.get(m[0])!
      const el = doc.createElement('mark')
      el.className = cn('ck-mark', info.kind, info.id === active && 'active')
      el.dataset.item = info.id
      el.textContent = m[0]
      frag.append(el)
      last = m.index! + m[0].length
    }
    frag.append(text.slice(last))
    node.replaceWith(frag)
  }
  return root.innerHTML
}

function PanelView({ panel, items, active, onPick, onSaved, editable }: {
  panel: ComicPanel
  items: CheckItem[]
  active: string | null
  onPick: (id: string) => void
  onSaved: () => void
  editable: boolean
}) {
  const [editing, setEditing] = useState(false)
  const [narration, setNarration] = useState(panel.narration)
  const [dialogue, setDialogue] = useState(panel.dialogue)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    setNarration(panel.narration)
    setDialogue(panel.dialogue)
  }, [panel.narration, panel.dialogue])
  const body = [panel.narration, panel.dialogue].filter(Boolean).join('\n')
  const marks = items.filter((i) => i.matched_text).map((i) => ({ text: i.matched_text, id: i.id, kind: i.category }))
  const html = useMemo(() => highlight(marked.parse(body || '（无旁白/对白）', { async: false }) as string, marks, active), [body, marks, active])
  const save = async () => {
    setSaving(true)
    try {
      await patch(`/panels/${panel.id}`, { narration, dialogue })
      setEditing(false)
      onSaved()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <div id={`chk-${panel.id}`} className="ck-section ck-panel-section group scroll-mt-28">
      <div className="ck-section-head">
        <h3>第 {panel.position} 格</h3>
        {panel.scene && <span className="ck-section-note truncate">{panel.scene}</span>}
        {editable && !editing && (
          <button onClick={() => setEditing(true)} className="ck-edit-btn">
            <PenLine className="size-3" />修改这格
          </button>
        )}
      </div>
      {editing ? (
        <div className="space-y-2">
          <Textarea rows={3} value={narration} onChange={(e) => setNarration(e.target.value)} placeholder="旁白" />
          <Textarea rows={2} value={dialogue} onChange={(e) => setDialogue(e.target.value)} placeholder="对白" />
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => { setNarration(panel.narration); setDialogue(panel.dialogue); setEditing(false) }}>取消</Button>
            <Button size="sm" variant="primary" loading={saving} onClick={save}>保存并重新检查</Button>
          </div>
        </div>
      ) : (
        <div className="md ck-section-body" dangerouslySetInnerHTML={{ __html: html }}
          onClick={(e) => { const id = (e.target as HTMLElement).dataset?.item; if (id) onPick(id) }} />
      )}
      {!editing && (
        <div className="ck-section-meta">
          <span>第 {panel.position} 格</span>
          <span>旁白 + 对白</span>
        </div>
      )}
    </div>
  )
}

function SectionView({ section, index, items, active, onPick, onSaved, editable, editSignal }: {
  section: Section
  index: number
  items: CheckItem[]
  active: string | null
  onPick: (id: string) => void
  onSaved: () => void
  editable: boolean
  editSignal?: { text: string; n: number } | null
}) {
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState(section.content_md)
  const [saving, setSaving] = useState(false)
  const ta = useRef<HTMLTextAreaElement>(null)
  useEffect(() => setText(section.content_md), [section.content_md])
  // 就地修复（EX-H-01）：打开本段编辑并选中命中的文字。
  useEffect(() => {
    if (!editSignal || !editable) return
    setEditing(true)
    window.setTimeout(() => {
      const el = ta.current
      if (!el) return
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
      const i = editSignal.text ? el.value.indexOf(editSignal.text) : -1
      el.focus()
      if (i >= 0) el.setSelectionRange(i, i + editSignal.text.length)
    }, 50)
  }, [editSignal?.n]) // eslint-disable-line react-hooks/exhaustive-deps
  const marks = items.filter((i) => i.matched_text).map((i) => ({ text: i.matched_text, id: i.id, kind: i.category }))
  const html = useMemo(() => assetHtml(highlight(marked.parse(section.content_md, { async: false }) as string, marks, active)), [section.content_md, marks, active])
  const save = async () => {
    setSaving(true)
    try {
      await patch(`/sections/${section.id}`, { content_md: text, base_revision: section.revision })
      setEditing(false)
      onSaved()
    } catch (e) {
      toast.error(e instanceof ApiError && e.code === 'version_conflict' ? '这一段在别处被修改过，请刷新后再改' : errorMessage(e))
    } finally {
      setSaving(false)
    }
  }
  return (
    <div id={`chk-${section.id}`} className="ck-section group scroll-mt-28">
      <div className="ck-section-head">
        {section.heading && <h3>{section.heading}</h3>}
        {!section.heading && <span className="ck-section-note">第 {index + 1} 段</span>}
        {editable && !editing && (
          <button onClick={() => setEditing(true)} className="ck-edit-btn">
            <PenLine className="size-3" />修改这段
          </button>
        )}
      </div>
      {editing ? (
        <div>
          <Textarea ref={ta} rows={Math.min(16, Math.max(4, text.split('\n').length + 1))} value={text} onChange={(e) => setText(e.target.value)} className="font-mono text-[13px]" />
          <div className="mt-2 flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => { setText(section.content_md); setEditing(false) }}>取消</Button>
            <Button size="sm" variant="primary" loading={saving} onClick={save}>保存并重新检查</Button>
          </div>
        </div>
      ) : (
        <>
          <div className="md ck-section-body" dangerouslySetInnerHTML={{ __html: html }}
            onClick={(e) => { const id = (e.target as HTMLElement).dataset?.item; if (id) onPick(id) }} />
          <div className="ck-section-meta">
            <span>{Array.from(section.content_md || '').length} 字</span>
            <span>已保存</span>
            <span>第 {index + 1} 段</span>
          </div>
        </>
      )}
    </div>
  )
}

function ItemCard({ item, active, onPick, onResolve, disabled, workId, onEditInPlace, onApplyFix }: {
  item: CheckItem
  active: boolean
  onPick: () => void
  onResolve: (v: string | null) => void
  disabled: boolean
  workId: string
  onEditInPlace?: () => void
  onApplyFix?: (fix: FixResp, i: number) => Promise<void>
}) {
  const meta = catMeta[item.category]
  const isFormat = item.category === 'format'
  const done = isFormat ? item.passed : !!item.resolution
  const [fix, setFix] = useState<FixResp | null>(null)
  const [fixBusy, setFixBusy] = useState(false)
  const [applying, setApplying] = useState<number | null>(null)
  const canFix = !disabled && !done && !!item.location.section_id && ['sensitive', 'ad_law', 'fact'].includes(item.category)
  const suggest = async () => {
    setFixBusy(true)
    try {
      setFix(await post<FixResp>(`/check-items/${item.id}/fix-suggest`))
    } catch (e) {
      aiError(e, '建议改法', suggest)
    } finally {
      setFixBusy(false)
    }
  }
  // NW-D3：正文/大纲类格式项也要有可点的"去修改"。
  const fieldLink = item.location.field === 'title' || item.location.field === 'summary' ? '#step-title'
    : item.location.field === 'cover' || item.location.field === 'images' ? '#step-images'
      : item.location.field === 'sections' ? '' : ''
  const status = isFormat
    ? (item.passed ? '已通过' : '未通过')
    : item.resolution ? (resolutionLabel[item.resolution] ?? '已处理') : '待确认'
  return (
    <div data-testid={`check-item-${item.id}`}
      className={cn('ck-item', meta.tone, active && 'active', done && 'done')}>
      <button type="button" aria-label={`定位检查项：${item.message}`} onClick={onPick} className="ck-item-head">
        <span className={cn('ck-chip', meta.tone)}>{meta.label}</span>
        <span className="ck-cat">{item.location.label || '全文'}</span>
        <span className={cn('ck-status', done && 'done')}>{status}</span>
      </button>
      {item.message !== meta.label && <p className="ck-item-message">{item.message}</p>}
      {item.detail && item.category === 'rewrite' ? <RewriteDetail detail={item.detail} /> : item.detail && <p className="ck-detail">{isFormat && item.passed ? `规则：${item.detail}` : item.detail}</p>}
      {item.matched_text && item.category === 'fact' && <div className="ck-hit">命中：「{item.matched_text}」</div>}
      {item.location.material_support && <div className="ck-quote">关联素材引句：「{item.location.material_support.quote}」</div>}
      {item.location.label && <p className="ck-loc">位置：{item.location.label}{item.location.found === false && '（未在正文中定位到原文）'}</p>}
      {isFormat && !item.passed && (
        <div className="ck-fix">
          <PenLine className="size-3 shrink-0" />
          <span className="ck-fix-text">{item.matched_text ? `命中：${item.matched_text}` : '格式问题必须修改，不能保留。'}</span>
          {fieldLink && <Link to={`/works/${workId}${fieldLink}`} className="ck-link">去修改</Link>}
          {item.location.field === 'sections' && <Link to={`/works/${workId}#step-sections`} className="ck-link">去写正文</Link>}
        </div>
      )}
      {!disabled && !done && item.location.section_id && (onEditInPlace || canFix) && (
        <div className="ck-inline-actions" onClick={(e) => e.stopPropagation()}>
          {onEditInPlace && <Button size="sm" variant="ghost" icon={<PenLine className="size-3" />} onClick={onEditInPlace}>在原文中修改</Button>}
          {canFix && <Button size="sm" variant="ghost" icon={<Sparkles className="size-3" />} loading={fixBusy} onClick={suggest}>建议改法</Button>}
        </div>
      )}
      {fix && (
        <div className="ck-fix-panel" onClick={(e) => e.stopPropagation()}>
          <p className="ck-fix-origin">原句：{fix.sentence}</p>
          {fix.variants.map((v, i) => (
            <div key={i} className="ck-fix-option">
              <p className="ck-fix-option-text">{v.text}</p>
              {v.note && <p className="ck-fix-option-note">{v.note}</p>}
              <div className="ck-fix-option-foot">
                <Button size="sm" variant="primary" loading={applying === i} disabled={applying !== null} onClick={async () => {
                  setApplying(i)
                  try { await onApplyFix?.(fix, i); setFix(null) } finally { setApplying(null) }
                }}>用这个替换</Button>
              </div>
            </div>
          ))}
          <div className="ck-fix-panel-foot">
            <span>替换后会重新检查，这一项需要你再确认一次</span>
            <button type="button" onClick={() => { sendFeedback(fix.ai_call_id, { outcome: 'rejected' }); setFix(null) }}>收起</button>
          </div>
        </div>
      )}
      {!isFormat && item.category !== 'rewrite' && (
        <div className="ck-choices" onClick={(e) => e.stopPropagation()}>
          {options[item.category]?.map((o) => (
            <label key={o.value} className={cn('ck-choice', item.resolution === o.value && 'active', disabled && 'disabled')}>
              <input type={item.category === 'ai_disclosure' ? 'checkbox' : 'radio'} name={item.id} disabled={disabled}
                checked={item.resolution === o.value}
                onChange={(e) => onResolve(item.category === 'ai_disclosure' && !e.target.checked ? null : o.value)} />
              <span>{o.label}</span>
            </label>
          ))}
        </div>
      )}
      {!isFormat && item.category === 'rewrite' && <RewriteResolve item={item} disabled={disabled} onResolve={onResolve} />}
    </div>
  )
}

export default function Check() {
  const { work, setWork, refresh } = useWork()
  const canWrite = useCanWrite()
  const qc = useQueryClient()
  const nav = useNavigate()
  const [params, setParams] = useSearchParams()
  const [active, setActive] = useState<string | null>(null)
  const [starting, setStarting] = useState(false)
  const [completing, setCompleting] = useState(false)
  const [resolving, setResolving] = useState<string[]>([])
  const [approving, setApproving] = useState(false)
  // CK-03：退回修改需要填写原因；CK-06：退出检查需要一个明确的确认动作。
  const [returnOpen, setReturnOpen] = useState(false)
  const [returnNote, setReturnNote] = useState('')
  const [returning, setReturning] = useState(false)
  const [exiting, setExiting] = useState(false)
  const [factRetrying, setFactRetrying] = useState(false)
  const [editSignal, setEditSignal] = useState<{ sectionId: string; text: string; n: number } | null>(null)
  // CK-01：窄屏定位到正文后，提供一个明确的"回到检查项"出口。
  const [returnTo, setReturnTo] = useState<string | null>(null)
  const { data: me } = useMe()
  const editable = canWrite && !work.locked
  const key = ['check', work.id]
  const q = useQuery({
    queryKey: key,
    queryFn: () => get<{ run: CheckRun | null }>(`/works/${work.id}/checks/latest`),
    refetchInterval: (query) => (query.state.data?.run?.fact_status === 'pending' ? 1500 : false),
  })
  const run = q.data?.run ?? null
  const started = useRef(false)

  const start = async () => {
    setStarting(true)
    try {
      const body: Record<string, number> = {}
      if (work.platform === 'wechat_mp') {
        const fresh = await get<Work>(`/works/${work.id}`)
        const s = htmlStats(renderWechat(fresh.sections, fresh.theme, fresh.assets))
        body.html_chars = s.chars
        body.html_bytes = s.bytes
      }
      const r = await post<{ run: CheckRun }>(`/works/${work.id}/checks`, body)
      qc.setQueryData(key, r)
      await refresh()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setStarting(false)
    }
  }

  // NW-D1：打开检查页只读取已有结果，不再自动发起检查。
  // 只有显式深链 ?start=1（编辑器「去检查」）才自动开始，且空白作品不自动开始。
  useEffect(() => {
    if (q.isLoading || started.current || !canWrite || work.locked) return
    if (!params.get('start')) return
    started.current = true
    setParams({}, { replace: true })
    if (!work.sections.some((s) => s.content_md.trim())) return
    if (!run || run.stale || run.material_basis_stale) void start()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q.isLoading, canWrite])

  const resolve = async (item: CheckItem, v: string | null, reason?: string) => {
    setResolving((ids) => [...ids, item.id])
    qc.setQueryData<{ run: CheckRun | null }>(key, (old) => old?.run
      ? { run: { ...old.run, items: old.run.items.map((i) => (i.id === item.id ? { ...i, resolution: v } : i)) } }
      : old)
    try {
      const r = await patch<{ run: CheckRun }>(`/check-items/${item.id}`, { resolution: v, reason })
      const saved = r.run.items.find((i) => i.id === item.id)
      if (saved) qc.setQueryData<{ run: CheckRun | null }>(key, (old) => {
        if (!old?.run || old.run.id !== r.run.id) return old
        const items = old.run.items.map((i) => i.id === saved.id ? saved : i)
        return { run: { ...old.run, items, confirmed: items.filter((i) => i.category !== 'format' && !!i.resolution).length } }
      })
    } catch (e) {
      toast.error(errorMessage(e))
      q.refetch()
    } finally {
      setResolving((ids) => ids.filter((id) => id !== item.id))
    }
  }
  const complete = async () => {
    if (resolving.length > 0) return
    setCompleting(true)
    try {
      const w = await post<Work>(`/works/${work.id}/checks/complete`)
      setWork(w)
      q.refetch()
      toast.success(w.status === 'reviewing' ? '检查完成，已提交审阅' : '检查完成，作品可以发布了')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setCompleting(false)
    }
  }
  const approve = async () => {
    setApproving(true)
    try {
      setWork(await post<Work>(`/works/${work.id}/review/approve`))
      toast.success('审阅通过，可以写入草稿或生成发布包了')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setApproving(false)
    }
  }
  // CK-03：审阅人发现问题时能「退回修改」并说明原因，作品回到创作中，作者收到通知。
  const returnReview = async () => {
    const note = returnNote.trim()
    if (!note) {
      toast.error('请填写退回原因，作者要知道改什么')
      return
    }
    setReturning(true)
    try {
      const r = await post<{ work: string; comment_id: string }>(`/works/${work.id}/review/return`, { note })
      setReturnOpen(false)
      setReturnNote('')
      await refresh()
      q.refetch()
      toast.success('已退回修改，退回原因已作为评论留在作品里')
      if (r.comment_id) nav(`/works/${work.id}`)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setReturning(false)
    }
  }
  // CK-04：事实核查失败时能单独重试，不用重建整轮检查。
  const retryFact = async () => {
    setFactRetrying(true)
    try {
      await post(`/works/${work.id}/checks/fact-retry`)
      await q.refetch()
      toast.success('已重新发起事实核查，完成后会分别显示有素材支撑和待核实的句子')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setFactRetrying(false)
    }
  }
  // CK-06：检查中可以直接退出回「创作中」，这次检查记录留档，便于以后对照修改。
  const exitCheck = async () => {
    setExiting(true)
    try {
      setWork(await post<Work>(`/works/${work.id}/check/exit`))
      q.refetch()
      toast.success('已退出检查，作品回到创作中；这次检查结果保留为历史记录')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setExiting(false)
    }
  }
  // 逐项 AI 修复（EX-H-02）：只替换命中的一句，随后重新检查，该项需要重新确认（HC-18）。
  const applyFix = async (fix: FixResp, i: number) => {
    const fresh = await get<Work>(`/works/${work.id}`)
    const sec = fresh.sections.find((s) => s.id === fix.section_id)
    if (!sec || !sec.content_md.includes(fix.sentence)) {
      toast.info('原句已经改动过，请用「在原文中修改」手动处理')
      return
    }
    try {
      await patch(`/sections/${sec.id}`, { content_md: sec.content_md.replace(fix.sentence, fix.variants[i].text), base_revision: sec.revision })
      sendFeedback(fix.ai_call_id, { outcome: 'accepted', choice_index: i })
      await refresh()
      await start()
      toast.success('已替换并重新检查')
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  const pick = (id: string) => {
    setActive(id)
    const it = run?.items.find((x) => x.id === id)
    const sid = it?.location.section_id
    if (sid) {
      const el = document.getElementById(`chk-${sid}`)
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      el?.classList.remove('flash')
      void el?.offsetWidth
      el?.classList.add('flash')
      // CK-01：窄屏上下堆叠时不再把检查项本身滚进视口（否则正文又被顶出去），
      // 改为滚动到正文并保持检查项选中态，用户可点"回到检查项"回来。
      if (window.matchMedia('(min-width: 768px)').matches) {
        document.getElementById(`item-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
      } else {
        setReturnTo(id)
      }
      return
    }
    document.getElementById(`item-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }

  // XC-03：通知带 ?item=<检查项 id> 时，进页面就定位到那一条并高亮，不用用户自己找。
  const focusItem = params.get('item')
  const focused = useRef(false)
  useEffect(() => {
    if (!focusItem || focused.current || !run) return
    if (!run.items.some((i) => i.id === focusItem)) return
    focused.current = true
    pick(focusItem)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusItem, run])

  if (q.isLoading) return <PageLoading />
  if (q.isError) return (
    <div className="ck-page h-full overflow-y-auto scrollbar-thin">
      <div className="ck-wrap">
        <div className="ck-empty-card">
          <div className="ck-empty-state" data-testid="check-load-error">
            <div className="ck-empty-icon ck-empty-danger"><AlertTriangle className="size-5" /></div>
            <h2>检查结果加载失败</h2>
            <p>{errorMessage(q.error)}</p>
            <div className="ck-empty-actions">
              <Button size="sm" variant="primary" onClick={() => void q.refetch()}>重试</Button>
              <Link to={`/works/${work.id}`} className="ck-empty-link">返回创作</Link>
            </div>
            <p className="ck-empty-note">可能是网络中断，也可能是作品已被删除；检查结果不会丢失。</p>
          </div>
        </div>
      </div>
    </div>
  )
  // OPT-U02：检查项分级——格式问题拆成「未通过（阻断发布）」与「已通过（默认折叠）」；
  // 人工确认分组仍逐条保留，已确认项留在原位不瞬移，也不提供任何「全部确认」。
  const groups = (['format', 'sensitive', 'fact', 'stale', 'ai_disclosure', 'similarity', 'ad_law', 'rewrite'] as const)
    .map((c) => ({ c, items: (run?.items ?? []).filter((i) => i.category === c && (c !== 'format' || !i.passed)) }))
    .filter((g) => g.items.length)
  const formatFailed = run?.items.filter((i) => i.category === 'format' && !i.passed) ?? []
  const formatPassed = run?.items.filter((i) => i.category === 'format' && i.passed === true) ?? []
  // OPT-U02：必须处理 = 未通过的格式问题 + 还未逐条确认的人工项（run.total 只统计非格式项）。
  const mustHandle = formatFailed.length + (run ? run.total - run.confirmed : 0)
  const factPending = run?.fact_status === 'pending'
  const canComplete = !!run && !run.stale && !run.material_basis_stale && !factPending && run.blocking === 0 && run.confirmed === run.total
  // DEV-CX13-F：新标准可用提示——只提示不阻断、不清除人工确认、不自动迁移历史结论。
  const standardChanged = !!run?.standard_changed && !run.stale && !run.material_basis_stale
  // CK-07：按钮为什么是灰的，就地写清楚，不用用户自己数。
  const completeBlockedReason = !run ? ''
    : run.stale || run.material_basis_stale ? '作品内容已改动，检查结果已过期，请先「重新检查」。'
      : factPending ? 'AI 事实核查还在进行，完成后才能确认。'
        : run.blocking > 0 ? `还有 ${run.blocking} 项格式问题没改完。`
          : run.confirmed < run.total ? `还有 ${run.total - run.confirmed} 项没有逐条确认。`
            : ''
  const isDone = !!run?.completed_at && !run.stale && !run.material_basis_stale && ['ready', 'pushed', 'packed', 'published'].includes(work.status)
  const reviewing = work.status === 'reviewing'
  const canApprove = reviewing && (me?.role === 'owner' || (!!me?.user_id && me.user_id === work.reviewer_id && me.user_id !== work.assignee_id))
  // CK-06：只有检查中、且还能写的人才需要「退出检查」；审阅中应走退回。
  const canExitCheck = work.status === 'checking' && editable
  const wx = work.platform === 'wechat_mp'
  const comic = formatDef(work.platform, work.content_format)?.editor === 'comic'
  // OPT-U02 / Q-14：桌面形态的 .desktop-work-layout 是固定高度 + overflow: clip，
  // 检查页正文必须自己成为滚动出口（与 pack/preview/push 的 desktop-work-tab-outlet 一致），
  // 否则整页被裁在 820px，右列深处的勾选项永远不可能进入视口。
  const desktopPresentation = document.documentElement.dataset.presentation === 'ops-creative-desktop'
  const sectionItems = (sid: string) => (run?.items ?? []).filter((i) => i.location.section_id === sid && (i.category !== 'format' || !i.passed))
  const renderItem = (it: CheckItem) => (
      <div key={it.id} id={`item-${it.id}`}>
      <ItemCard item={it} active={active === it.id} onPick={() => pick(it.id)} onResolve={(v: string | null, r?: string) => { void resolve(it, v, r) }} disabled={!editable || run!.stale || run!.material_basis_stale || resolving.includes(it.id)} workId={work.id}
        onEditInPlace={!comic && it.location.section_id ? () => setEditSignal({ sectionId: it.location.section_id!, text: it.matched_text, n: Date.now() }) : undefined}
        onApplyFix={comic ? undefined : applyFix} />
    </div>
  )

  return (
    <div className={cn('ck-page',
      desktopPresentation && 'h-full overflow-y-auto scrollbar-thin')}>
      {(wx || (!run && !starting && editable) || !!run) && <WorkHeaderAction>
        <div className="flex items-center gap-2">
          {!run && !starting && editable && <Button className="check-main-action" size="sm" variant="primary" onClick={start} icon={<ShieldCheck className="size-4" />}>开始检查</Button>}
          {run && (reviewing && run.completed_at && !run.stale && !run.material_basis_stale
            ? canApprove ? <Button className="check-main-action" size="sm" variant="human" loading={approving} onClick={approve} icon={<UserCheck className="size-4" />}>审阅通过</Button> : null
            : isDone
              ? <Button className="check-main-action" size="sm" variant="primary" onClick={() => nav(`/works/${work.id}/${wx ? 'push' : 'pack'}`)}>{wx ? '去写入草稿箱' : '生成发布包'}<ArrowRight className="size-4" /></Button>
              : <Button className="check-main-action" size="sm" variant="human" disabled={!canComplete || !editable || resolving.length > 0} loading={completing} onClick={complete} icon={<ShieldCheck className="size-4" />}>确认完成检查</Button>)}
          {/* CK-06：检查中给一个显式出口，避免误点检查后作品一直卡在「检查中」。 */}
          {canExitCheck && <Button size="sm" variant="ghost" loading={exiting} onClick={() => void exitCheck()}>退出检查</Button>}
          {/* CK-03：审阅人能退回并说明原因，不再只有「通过」一条路。 */}
          {reviewing && run?.completed_at && !run.stale && !run.material_basis_stale && canApprove
            && <Button size="sm" variant="ghost" onClick={() => setReturnOpen(true)}>退回修改</Button>}
        </div>
      </WorkHeaderAction>}
      <div className="ck-wrap">
        <div className={cn('ck-head', !run && 'sr-only')}>
          <div className="ck-head-title">
            <div className="ck-kicker">发布前检查 · CHECK</div>
            <h1>发布前检查</h1>
            <p className="ck-target">目标：{platformLabelOf(work.platform)} · {work.account_name}</p>
          </div>
          <Link to={`/works/${work.id}`} className="ck-back">
            <ArrowLeft className="size-3.5" />返回创作
          </Link>
          {run && (
            <div className="ck-stats">
              <Stat label="已确认" value={`${run.confirmed} / ${run.total}`} ok={run.confirmed === run.total} />
              <Stat label="格式问题" value={String(run.blocking)} ok={run.blocking === 0} />
              <Stat label="事实核查" value={factPending ? '进行中' : run.fact_status === 'done' ? '已完成' : run.fact_status === 'failed' ? '需人工' : '—'} ok={run.fact_status === 'done'} />
              <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} loading={starting} disabled={!editable} onClick={start}>重新检查</Button>
              {wx && !comic && <Link to={`/works/${work.id}/preview`} className="ck-link">看排版</Link>}
              {run.completed_at && !run.stale && !run.material_basis_stale && (
                <Link to={`/works/${work.id}/check/report`} target="_blank" className="ck-link"><FileText className="size-3.5" />检查报告</Link>
              )}
            </div>
          )}
        </div>

      <BuildIntegrityNotice workId={work.id} />
      {run?.stale && !starting && editable && (
        <Notice tone="gamboge" className="mb-4">内容在检查后又修改过。<button className="cursor-pointer font-medium underline" onClick={start}>重新检查</button>，已确认且文字没变的项会保持确认。</Notice>
      )}
      {run?.material_basis_stale && !starting && (
        <Notice tone="gamboge" className="mb-4">
          素材正文、来源、有效期、归属范围或引用关系已变化，当前检查不能用于交付。
          {editable ? <><button className="cursor-pointer font-medium underline" onClick={start}>重新检查</button>后再继续。</> : '请联系有编辑权限的成员重新检查。'}
        </Notice>
      )}
      {!!run?.material_basis_unavailable && !starting && (
        <Notice tone="gamboge" className="mb-4">
          有 {run.material_basis_unavailable} 个素材引用已删除或不在当前作品可见范围内；事实核查不会读取这些素材内容。
          {editable ? <>请在<Link to={`/works/${work.id}`} className="font-medium underline">编辑器</Link>更正引用后重新检查。</> : '请联系有编辑权限的成员更正引用。'}
        </Notice>
      )}
      {/* 空态给出检查范围与入口：原来只有一句「还没有检查记录」，用户不知道要检查什么、该点哪里。 */}
      {!run && !starting && (
        <div className="ck-empty-card">
          <div className="ck-empty-state">
            <div className="ck-empty-icon"><ShieldCheck className="size-5" /></div>
            <h2>还没有检查记录</h2>
            <p>检查会逐条列出格式、事实与 AI 声明三类问题。格式问题必须改完；事实、敏感词和 AI 声明需要你逐条确认，没有「全部确认」。</p>
            <div className="ck-empty-actions">
              {editable && <Button size="sm" variant="primary" aria-label="开始检查（页面内）" onClick={start} icon={<ShieldCheck className="size-4" />}>开始检查</Button>}
              <Link to={`/works/${work.id}`} className="ck-empty-link">返回创作</Link>
            </div>
            <p className="ck-empty-note">
              {editable ? '检查会按当前作品修订和素材依据生成；改动后需要重新检查。' : canWrite ? '当前状态不能发起检查。' : '观察者只读：请联系有编辑权限的成员发起检查。'}
            </p>
          </div>
        </div>
      )}
      {starting && !run && (
        <div className="ck-empty-card">
          <div className="ck-empty-state">
            <div className="ck-empty-icon"><Loader2 className="size-5 animate-spin" /></div>
            <h2>正在检查…</h2>
            <p>正在读取正文、素材依据和发布标准，逐条生成格式、事实与 AI 声明检查项。</p>
            <div className="ck-progress"><i /></div>
          </div>
        </div>
      )}

      {run && (
        <div className="ck-grid grid items-start gap-6 lg:grid-cols-[1fr_420px]">
          <Card className="ck-doc min-w-0">
            <div className="ck-doc-kicker">{platformLabelOf(work.platform)} · {platformFormatLabel(work.platform, work.content_format)} · 第 {work.revision} 版</div>
            <h2>{work.title || '（未填写标题）'}</h2>
            {work.summary && <p className="ck-summary">{work.summary}</p>}
            <div className="ck-sections">
              {comic
                ? work.panels.map((p) => (
                  <PanelView key={p.id + p.updated_at} panel={p} items={sectionItems(p.id)} active={active} onPick={pick}
                    editable={editable} onSaved={async () => { await refresh(); await start() }} />
                ))
                : work.sections.map((s, i) => (
                  <SectionView key={s.id + s.revision} section={s} index={i} items={sectionItems(s.id)} active={active} onPick={pick}
                    editable={editable} onSaved={async () => { await refresh(); await start() }}
                    editSignal={editSignal?.sectionId === s.id ? editSignal : null} />
                ))}
            </div>
          </Card>

          {/* OPT-U02 / Q-14：桌面形态下检查页自身是滚动出口，右列改为随页面流动（固定 sticky 会在
              321px 高的出口里把列表下半段永久钉在视口外）；浏览器形态仍保留 sticky + 显式 max-h 内部滚动。 */}
          <aside className={cn('ck-panel scrollbar-thin',
            !desktopPresentation && 'lg:sticky lg:top-20 lg:max-h-[calc(100vh-6.5rem)] lg:overflow-y-auto')}>
            <div data-testid="check-priority-summary" className={cn('ck-summary-card', mustHandle === 0 && 'good')}>
              {mustHandle === 0 ? (
                <div className="ck-sum-main">
                  <CheckCircle2 className="size-3.5" />必检项已全部处理完成
                </div>
              ) : (
                <>
                  <div className="ck-sum-main"><span>必须处理</span><b>{mustHandle}</b><span>项</span></div>
                  <div className="ck-sum-sub">
                    <span>格式问题 <b>{formatFailed.length}</b></span>
                    <span>待逐条确认 <span className="font-medium tabular-nums text-mist-900">{run.total - run.confirmed}</span></span>
                  </div>
                </>
              )}
              {formatPassed.length > 0 && <div className="ck-sum-note">已通过格式规则 {formatPassed.length} 项（默认折叠）</div>}
            </div>
            {!canWrite && <Notice tone="gray">观察者只读：可查看检查结果，不能重新检查或确认。</Notice>}
            {canWrite && <PanelReviewCard workId={work.id} />}
            {factPending && (
              <Notice tone="ink" icon={<Loader2 className="size-4 animate-spin" />}>AI 正在区分有素材支撑和待核实的事实句子，完成后会分别显示。</Notice>
            )}
            {/* CK-04：事实核查失败时给出修复路径，并说明为什么「确认完成检查」还是灰的。 */}
            {run.fact_status === 'failed' && !factPending && (
              <Notice tone="red" icon={<AlertTriangle className="size-4" />}>
                事实核查没跑完（模型不可用或已超时），下面这些句子还没被 AI 标出来。你可以只重试事实核查，或人工通读后逐条确认。
                <div className="mt-2">
                  <Button size="sm" variant="secondary" loading={factRetrying} onClick={() => void retryFact()}>重试事实核查</Button>
                </div>
              </Notice>
            )}
            {groups.map((g) => (
              <div key={g.c} className="ck-group">
                <div className="ck-group-head">
                  {catMeta[g.c].label}
                  <span>
                    {g.c === 'format' ? `${g.items.length} 项未通过` : `${g.items.filter((i) => i.resolution).length} / ${g.items.length} 已处理`}
                  </span>
                </div>
                {g.c === 'fact' ? [
                  { label: '有素材支撑', items: g.items.filter((it) => !!it.location.material_support) },
                  { label: '待核实', items: g.items.filter((it) => !it.location.material_support) },
                ].filter((group) => group.items.length > 0).map((group) => (
                  <div key={group.label} data-testid={group.label === '有素材支撑' ? 'fact-subgroup-supported' : 'fact-subgroup-unverified'} className="ck-subgroup">
                    <div className="ck-subgroup-head">
                      {group.label}<span>{group.items.filter((it) => it.resolution).length} / {group.items.length} 已处理</span>
                    </div>
                    {group.items.map(renderItem)}
                  </div>
                )) : g.items.map(renderItem)}
              </div>
            ))}
            {formatPassed.length > 0 && (
              <details data-testid="check-passed-format-section" className="ck-passed">
                <summary>已通过的格式规则（{formatPassed.length} 项）</summary>
                <div className="ck-passed-list">{formatPassed.map(renderItem)}</div>
              </details>
            )}
            {/* OPT-U02：桌面形态下操作条随内容流，固定在右列底部会遮挡最后一项勾选。 */}
            <div className="ck-actions lg:static lg:pt-2">
              <div className="ck-actions-inner">
              {reviewing && run.completed_at && !run.stale && !run.material_basis_stale ? (
                <>
                  <Notice tone="gamboge" icon={<UserCheck className="size-4" />}>检查已完成，这篇作品需要审阅{work.review_round ? `（第 ${work.review_round} 轮）` : ''}。审阅通过前不能写入草稿或生成发布包。</Notice>
                  {canApprove ? (
                    <>
                      <HumanGate code="H-09">请通读正文和上面的检查记录，再在页头点击“审阅通过”；需要作者修改就点“退回修改”并写明原因。</HumanGate>
                      <div className="ck-review-bar">
                        <Button variant="human" loading={approving} onClick={() => void approve()}>审阅通过</Button>
                        <Button variant="ghost" onClick={() => setReturnOpen(true)}>退回修改</Button>
                      </div>
                    </>
                  ) : <p className="ck-action-note">已通知工作区所有者{work.reviewer_id ? '和指定的审阅人' : ''}审阅。</p>}
                </>
              ) : isDone ? (
                <>
                  <Notice tone="ink" icon={<CheckCircle2 className="size-4" />}>检查已完成，作品处于「{work.status === 'ready' ? '可发布' : '已进入下一步'}」状态。</Notice>
                  {/* CK-02：滚到底部就能直接进入下一步，不用回页头找按钮。 */}
                  <div>
                    <Button className="w-full" variant="primary" onClick={() => nav(`/works/${work.id}/${wx ? 'push' : 'pack'}`)}>
                      {wx ? '下一步：写入草稿箱' : '下一步：生成发布包'}<ArrowRight className="size-4" />
                    </Button>
                  </div>
                </>
              ) : (
                <>
                  {formatFailed.length > 0 && <Notice tone="red">还有 {formatFailed.length} 项格式问题，修改后重新检查。</Notice>}
                  <HumanGate code="H-04">每一条敏感词和事实都需要你单独确认，没有「全部确认」。</HumanGate>
                  {/* CK-07：禁用时就地说明还差什么，避免用户以为按钮坏了。 */}
                  {completeBlockedReason && (
                    <p className="ck-gate" data-testid="check-complete-blocked-reason">{completeBlockedReason}</p>
                  )}
                  {standardChanged && (
                    <p className="ck-action-note" data-testid="standard-changed-hint">
                      运营标准已有新版本可用；本次检查结论按启动时的标准冻结留档，不会被改写。
                    </p>
                  )}
                  {canExitCheck && (
                    <div className="ck-exit-line">
                      <Button variant="ghost" size="sm" loading={exiting} onClick={() => void exitCheck()}>先不检查了，退出回创作中</Button>
                      <p>退出只是离开检查状态，这次检查结果会留档；再次检查需要重新逐项确认。</p>
                    </div>
                  )}
                  <Button className="w-full" variant="human" aria-label="确认完成检查（底部）" disabled={!canComplete || !editable || resolving.length > 0} loading={completing} onClick={complete} icon={<ShieldCheck className="size-4" />}>确认完成检查</Button>
                </>
              )}
              </div>
            </div>
          </aside>
        </div>
      )}
      {/* CK-03：退回原因必须自己写，说明作者要改什么；退回后作品回到创作中。 */}
      <Dialog open={returnOpen} onClose={() => setReturnOpen(false)} title="退回修改"
        desc="退回后作品回到「创作中」，作者会收到通知，退回原因会作为评论留在作品里。"
        footer={<>
          <Button variant="ghost" onClick={() => setReturnOpen(false)}>取消</Button>
          <Button variant="human" loading={returning} disabled={!returnNote.trim()} onClick={() => void returnReview()}>确认退回</Button>
        </>}>
        <label className="block text-[13px] font-medium text-mist-700" htmlFor="ck-return-note">要作者改什么</label>
        <Textarea id="ck-return-note" autoFocus value={returnNote} maxLength={2000}
          onChange={(e) => setReturnNote(e.target.value)}
          placeholder="例如：第三段的数据来源需要补充；标题里“最好”属于绝对化用语，请改掉。"
          className="mt-1.5" rows={4} />
        <p className="mt-1 text-[11.5px] text-mist-500">{returnNote.length} / 2000 字</p>
      </Dialog>
      {/* CK-01：窄屏下定位到正文后，浮动按钮把用户带回刚看的检查项。 */}
      {returnTo && (
        <button type="button" onClick={() => {
          document.getElementById(`item-${returnTo}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
          setReturnTo(null)
        }}
          className="fixed bottom-24 left-1/2 z-30 -translate-x-1/2 rounded-full bg-ink-700 px-4 py-2 text-[12.5px] font-medium text-white shadow-pop md:hidden">
          回到检查项
        </button>
      )}
    </div>
    </div>
  )
}

function Stat({ label, value, ok }: { label: string; value: string; ok: boolean }) {
  return (
    <div className="ck-stat">
      <span>{label}</span>
      <b className={ok ? 'ok' : 'bad'}>{value}</b>
    </div>
  )
}

// REF41 C1：智囊团卡——默认五席并行审稿；冲突并列展示；失败席显示错误不伪造；
// 建议的采纳/忽略仅写入 summary.decisions，不改稿、不写 review_report。
type PanelReview = {
  id: string
  status: 'queued' | 'running' | 'partial' | 'done' | 'failed'
  audiences: string[]
  results: { audience: string; verdict: string; strengths: string[]; risks: string[]; questions: string[]; suggestions: string[]; failed?: boolean; error?: string }[]
  summary: { consensus?: string[]; conflicts?: { topic: string; views: string[] }[]; top_risks?: string[] }
}

function PanelReviewCard({ workId }: { workId: string }) {
  const query = useQuery({
    queryKey: ['panel-reviews', workId],
    queryFn: () => get<{ reviews: PanelReview[] }>(`/works/${workId}/panel-reviews`),
    refetchInterval: (query) => {
      const latest = query.state.data?.reviews?.[0]
      return latest && (latest.status === 'queued' || latest.status === 'running') ? 2000 : false
    },
  })
  const [starting, setStarting] = useState(false)
  const review = query.data?.reviews?.[0]
  const running = review?.status === 'queued' || review?.status === 'running'
  const start = async () => {
    setStarting(true)
    try {
      await post(`/works/${workId}/panel-review`, {})
      void query.refetch()
    } catch (error) {
      toast.error(errorMessage(error) || '智囊团发起失败')
    } finally {
      setStarting(false)
    }
  }
  const adopt = async (reviewID: string, item: string, action: 'adopt' | 'ignore') => {
    try {
      await post(`/works/${workId}/panel-reviews/${reviewID}/adopt`, { item, action })
      toast.success(action === 'adopt' ? '已记录采纳' : '已记录忽略')
      void query.refetch()
    } catch (error) {
      toast.error(errorMessage(error) || '记录失败')
    }
  }
  const statusLabel = { queued: '排队中', running: '进行中', partial: '部分完成', done: '已完成', failed: '全部失败' }[review?.status ?? 'done'] ?? ''
  return <div className="ck-panel-review" data-testid="panel-review-card">
    <div className="ck-pr-head">
      <span className="ck-pr-title"><Sparkles className="size-3" />智囊团</span>
      <h3 className="ck-pr-subtitle">五席受众并行审稿</h3>
      {review && <Badge tone={review.status === 'done' ? 'green' : review.status === 'failed' ? 'red' : 'gamboge'} data-testid="panel-review-status">{statusLabel}{review.status === 'partial' ? `（${review.results.filter((r) => !r.failed).length}/${review.results.length} 席）` : ''}</Badge>}
      <Button size="sm" variant="ghost" icon={<Sparkles className="size-3" />} loading={starting} disabled={!!running} onClick={start} data-testid="panel-review-start">
        {review ? '重新召集' : '召集智囊团'}
      </Button>
    </div>
    <p className="ck-pr-desc">五位受众并行审稿；意见只作参考，不自动改稿。</p>
    {review && <>
      {review.summary.conflicts?.length ? <div className="ck-panel-conflict" data-testid="panel-conflicts">
        <b>分歧（并列展示）</b>
        {review.summary.conflicts.map((conflict, index) => <div key={index}>
          <span>{conflict.topic}</span>
          {conflict.views.map((view, viewIndex) => <p key={viewIndex}>{view}</p>)}
        </div>)}
      </div> : null}
      <div className="ck-pr-list">
        {review.results.map((seat) => <div key={seat.audience} className={cn('ck-pr-item', seat.failed && 'failed')} data-testid={`panel-seat-${seat.audience}`}>
          <span className="ck-pr-seat">{seat.audience}{seat.failed && <Badge tone="red">失败</Badge>}</span>
          <div className="ck-pr-copy">
            {seat.failed ? <p className="ck-pr-error">{seat.error || '该席位调用失败，未生成意见。'}</p> : <>
              <p className="ck-pr-verdict">{seat.verdict}</p>
              {seat.suggestions.length > 0 && <div className="ck-pr-suggestions">
                {seat.suggestions.map((suggestion) => <div key={suggestion} className="ck-pr-suggestion">
                  <span>{suggestion}</span>
                  <span className="ck-pr-actions">
                    <button type="button" onClick={() => void adopt(review.id, suggestion, 'adopt')}>采纳</button>
                    <button type="button" onClick={() => void adopt(review.id, suggestion, 'ignore')}>忽略</button>
                  </span>
                </div>)}
              </div>}
            </>}
          </div>
        </div>)}
      </div>
    </>}
  </div>
}
