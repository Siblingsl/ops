import { useQuery } from '@tanstack/react-query'
import { marked } from 'marked'
import { AlertTriangle, ArrowRight, BookOpenCheck, Check, FileText, History, Info, LayoutPanelLeft, Loader2, Lock, RefreshCw, Square } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { confirm, Dialog } from '@/components/dialog'
import { RefsNote } from '@/components/refs'
import { type EditorHandle, PlainEditor, RichEditor } from '@/components/section-editor'
import { Button, cn, FormatBadge, platformFormatLabel, platformLabelOf } from '@/components/ui'
import { formatDef } from '../../../shared/platform-registry'
import { aiError } from '@/lib/ai-error'
import { ApiError, errorMessage, get, patch, post, stream } from '@/lib/api'
import { assetHtml } from '@/lib/api-base'
import { type AIRefs, parseTopics, runeLen } from '@/lib/format'
import { useCanWrite } from '@/lib/session'
import type { Section, Work } from '@/lib/types'
import { RevisionsDialog } from './editor-tools'
import { useWork, WorkHeaderAction } from './WorkLayout'
import { type AIConflict, SectionConflictDialog } from './section-save-dialogs'
import { useSectionSave } from './use-section-save'

interface SourceChange { source_id: string; heading: string; changed: boolean; deleted: boolean; old_content: string; new_content: string }
interface SourceDiffItem { section_id: string; changed: boolean; sources: SourceChange[] }
interface TopicSug { text: string; reason: string; source: 'history' | 'ai' }

function sentences(s: string): string[] {
  return s.match(/[^。！？!?\n]+[。！？!?]?|\n/g)?.filter((x) => x.trim()) ?? []
}

/** diffSentences is a sentence-level LCS diff, enough to show what changed in a source paragraph. */
function diffSentences(a: string, b: string): { t: string; k: 'same' | 'add' | 'del' }[] {
  const x = sentences(a)
  const y = sentences(b)
  const dp = Array.from({ length: x.length + 1 }, () => new Array<number>(y.length + 1).fill(0))
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const out: { t: string; k: 'same' | 'add' | 'del' }[] = []
  let i = 0
  let j = 0
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) { out.push({ t: x[i], k: 'same' }); i++; j++ }
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ t: x[i++], k: 'del' })
    else out.push({ t: y[j++], k: 'add' })
  }
  while (i < x.length) out.push({ t: x[i++], k: 'del' })
  while (j < y.length) out.push({ t: y[j++], k: 'add' })
  return out
}

function DiffText({ change }: { change: SourceChange }) {
  if (change.deleted) return <span className="cmp-diff-empty">对应的源段落已删除。</span>
  if (!change.old_content) return <span className="cmp-diff-empty">找不到改写时的源段版本，以下为最新源段：{change.new_content}</span>
  return <>{diffSentences(change.old_content, change.new_content).map((d, i) => (
    <span key={i} className={cn(d.k === 'add' && 'cmp-diff-add', d.k === 'del' && 'cmp-diff-del')}>{d.t}</span>
  ))}</>
}

function EmptyStateCard({ icon, title, desc, actions, testId, tone = 'accent' }: { icon: React.ReactNode; title: string; desc: React.ReactNode; actions: React.ReactNode; testId: string; tone?: 'accent' | 'danger' }) {
  return (
    <div className="cmp-empty-card" data-testid={testId}>
      <div className={cn('cmp-empty-icon', tone === 'danger' && 'danger')}>{icon}</div>
      <h2>{title}</h2>
      <p>{desc}</p>
      <div className="cmp-empty-actions">{actions}</div>
    </div>
  )
}

function TopicSuggest({ workId, current, disabled, onAdd }: { workId: string; current: string[]; disabled: boolean; onAdd: (tag: string) => void }) {
  const [open, setOpen] = useState(false)
  const [data, setData] = useState<{ history: TopicSug[]; ai: TopicSug[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const handler = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [])
  const openPopover = async () => {
    if (open) { setOpen(false); return }
    setOpen(true)
    if (data || busy) return
    setBusy(true)
    try {
      setData(await post<{ history: TopicSug[]; ai: TopicSug[] }>(`/works/${workId}/tag-suggest`))
    } catch (e) {
      toast.error(errorMessage(e))
      setOpen(false)
    } finally {
      setBusy(false)
    }
  }
  const has = (tag: string) => current.includes(tag.replace(/^#/, ''))
  const candidates = [...(data?.history ?? []).map((item) => ({ ...item, label: '常用' })), ...(data?.ai ?? []).map((item) => ({ ...item, label: '相关' }))].slice(0, 4)
  return (
    <div className="cmp-topic-wrap" ref={ref}>
      <button type="button" className="cmp-topic-recommend" disabled={disabled} onClick={() => void openPopover()}>
        {open ? '收起推荐' : busy ? '读取中…' : '推荐'}
      </button>
      {open && (
        <div className="cmp-tag-pop" data-testid="cmp-topic-suggest">
          <div className="cmp-tag-head"><b>话题推荐</b><span>点击加入，可再手改</span></div>
          {busy && <p className="cmp-tag-empty">正在读取本账号历史与正文…</p>}
          {!busy && candidates.length === 0 && <p className="cmp-tag-empty">暂时没有推荐。</p>}
          {!busy && candidates.map((item) => (
            <button key={`${item.source}-${item.text}`} type="button" disabled={disabled || has(item.text)} onClick={() => { onAdd(item.text.replace(/^#/, '')); setOpen(false) }}>
              <span>{item.text.startsWith('#') ? item.text : `#${item.text}`}</span><em>{item.label}</em>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

const originLabel: Record<Section['origin'], string> = { ai: 'AI 初稿', human: '人工', mixed: '人工 + AI 整理' }

function DerivedSection({ section, index, work, active, onFocus, patchWork, refresh, changed, readonly, onRewritten, onLength }: {
  section: Section
  index: number
  work: Work
  active: boolean
  onFocus: () => void
  patchWork: (p: Partial<Work> | ((w: Work) => Partial<Work>)) => void
  refresh: () => Promise<unknown>
  changed?: boolean
  readonly: boolean
  onRewritten?: () => void
  onLength: (id: string, text: string) => void
}) {
  const xhs = work.platform === 'xhs'
  const disabled = readonly || work.locked
  const editor = useRef<EditorHandle>(null)
  const [streaming, setStreaming] = useState<string | null>(null)
  const [len, setLen] = useState(runeLen(section.content_md))
  const [saving, setSaving] = useState(0)
  const [pending, setPending] = useState(false)
  const [refs, setRefs] = useState<AIRefs | null>(null)
  const [refOpen, setRefOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [aiConflict, setAIConflict] = useState<AIConflict | null>(null)
  const [aiApplying, setAIApplying] = useState(false)
  const abort = useRef<AbortController | null>(null)
  const { content, resetKey, dirty, applied, conflict, heading, setConflict, persist, schedule, flush, resolveConflict, load, origin } = useSectionSave({
    section, index, patchWork, onSave: delta => {
      setSaving(value => Math.max(0, value + delta))
      if (delta < 0) setPending(false)
    }, onLoaded: text => { setLen(runeLen(text)); onLength(section.id, text) },
  })
  const onChange = (md: string) => {
    content.current = md
    dirty.current = true
    setPending(true)
    setLen(runeLen(md))
    onLength(section.id, md)
    schedule()
  }
  const rewrite = async () => {
    if (disabled) return
    if (content.current.trim() && !(await confirm({ title: '重新生成本段？', desc: `当前「第 ${String(index + 1).padStart(2, '0')} 段」内容会被新的生成结果替换。替换前的内容会先写入版本历史，可在「版本历史」找回；不会改动源稿。`, confirmText: '继续生成' }))) return
    if (!(await flush())) return
    abort.current = new AbortController()
    const before = content.current
    setStreaming('')
    try {
      const r = await stream<{ result: Section; refs: AIRefs; ai_call_id?: string | null }>(`/sections/${section.id}/rewrite`, {}, {
        signal: abort.current.signal,
        onDelta: (t) => setStreaming((value) => (value ?? '') + t),
      })
      setRefs(r.refs)
      // AI 生成期间用户继续编辑时，服务端可能还没拿到手改稿：不能在本地静默覆盖。
      if (dirty.current && content.current.trim() !== before.trim() && content.current.trim() !== r.result.content_md.trim()) {
        setAIConflict({ server: r.result, candidate: r.result.content_md, ai_call_id: r.ai_call_id ?? null, refs: r.refs })
        await refresh()
        onRewritten?.()
        return
      }
      setRefOpen(true)
      load(r.result)
      refresh()
      onRewritten?.()
    } catch (e) {
      if (e instanceof ApiError && e.code === 'version_conflict') {
        const detail = e.detail as AIConflict
        const manual = content.current
        load(detail.server)
        content.current = manual
        editor.current?.setMarkdown(manual)
        setLen(runeLen(manual))
        onLength(section.id, manual)
        setRefs(detail.refs ?? null)
        setAIConflict(detail)
        await refresh()
      } else aiError(e, '改写本段', rewrite)
    } finally {
      setStreaming(null)
    }
  }
  const keepManual = async () => {
    if (!aiConflict) return
    setAIApplying(true)
    try {
      const value = aiConflict
      const manual = content.current
      load(value.server)
      content.current = manual
      editor.current?.setMarkdown(manual)
      setLen(runeLen(manual))
      onLength(section.id, manual)
      if (await persist()) { setAIConflict(null); await refresh(); onRewritten?.() }
    } finally {
      setAIApplying(false)
    }
  }
  const applyAI = async () => {
    if (!aiConflict) return
    setAIApplying(true)
    try {
      const value = aiConflict
      load(value.server)
      applied.current = { kind: 'draft', ai_call_id: value.ai_call_id, ...(value.source_revisions ? { source_revisions: value.source_revisions } : {}) }
      content.current = value.candidate
      editor.current?.setMarkdown(value.candidate)
      setLen(runeLen(value.candidate))
      onLength(section.id, value.candidate)
      if (await persist()) { setAIConflict(null); await refresh(); onRewritten?.() }
    } finally {
      setAIApplying(false)
    }
  }
  const Editor = xhs ? PlainEditor : RichEditor
  const saveLabel = pending || saving > 0 ? '保存中…' : '自动保存'
  return (
    <div onFocusCapture={onFocus} onClick={onFocus}
      className={cn('cmp-derived', active && 'active')} data-testid={`cmp-derived-${index}`}>
      <SectionConflictDialog server={conflict} heading={heading} content={content.current} onClose={() => setConflict(null)} onResolve={resolveConflict} />
      {aiConflict && (
        <div className="cmp-ai-conflict" data-testid="cmp-ai-conflict">
          <div>
            <span className="cmp-chip warn">需要选择</span>
            <b>AI 生成完成时，这段已被修改</b>
            <p>系统没有自动覆盖人工修改。保留当前内容，或确认使用 AI 新版本；两者只能选一个。</p>
          </div>
          <div className="cmp-ai-versions">
            <div><span>当前人工版本</span><p>{content.current || '（空）'}</p></div>
            <div><span>AI 新版本</span><p>{aiConflict.candidate || '（空）'}</p></div>
          </div>
          <div className="cmp-ai-actions">
            <Button size="sm" variant="secondary" disabled={aiApplying} onClick={() => void keepManual()}>保留当前内容</Button>
            <Button size="sm" variant="primary" loading={aiApplying} onClick={() => void applyAI()}>使用 AI 新版本</Button>
          </div>
        </div>
      )}
      <div className="cmp-derived-head">
        <h3>{section.heading || section.key_point || `第 ${index + 1} 段`}</h3>
        <span className="cmp-char">{len} 字</span>
      </div>
      {streaming !== null && (
        <div className="cmp-stream" data-testid={`cmp-stream-${index}`}>
          {streaming ? streaming : <span className="cmp-stream-loading"><Loader2 className="size-3.5 animate-spin" />按目标账号的定位和风格改写中…</span>}
        </div>
      )}
      <div className="cmp-editor-shell">
        <Editor ref={editor} value={content.current} resetKey={resetKey} onChange={onChange} editable={!disabled} />
      </div>
      {streaming !== null ? (
        <>
          <div className="cmp-derived-foot">
            <span className="cmp-chip ink">AI 正在重新改写</span>
            <span className="cmp-ai">读取源段与当前上下文</span>
            <Button size="sm" variant="outline" className="cmp-foot-btn" icon={<Square className="size-3" />} onClick={() => abort.current?.abort()}>停止生成</Button>
          </div>
          <div className="cmp-progress"><i style={{ width: '64%' }} /></div>
        </>
      ) : (
        <>
          <div className="cmp-derived-foot">
            <span className="cmp-ai">{originLabel[origin] ?? 'AI 初稿'} + 人工修改 · {saveLabel}</span>
            <Button size="sm" variant="ghost" className="cmp-foot-btn" icon={<RefreshCw className="size-3" />} disabled={disabled || section.source_section_ids.length === 0} onClick={rewrite}>
              {changed ? '按新源段重新改写本段' : '重新生成本段'}
            </Button>
            <Button size="sm" variant="ghost" className="cmp-foot-btn" icon={<BookOpenCheck className="size-3" />} onClick={() => setRefOpen((value) => !value)}>参考注记</Button>
            <Button size="sm" variant="ghost" className="cmp-foot-btn" icon={<History className="size-3" />} onClick={() => setHistoryOpen(true)}>版本历史</Button>
          </div>
          {refOpen && (
            <div className="cmp-refs" data-testid={`cmp-refs-${index}`}>
              <div className="cmp-refs-head"><b>本段参考</b><span>只读 · 不随正文保存</span></div>
              <div className="cmp-ref-row"><span>源段</span><b>{section.source_section_ids.length ? `第 ${String(index + 1).padStart(2, '0')} 段 · ${section.source_section_ids.length} 段映射` : '无源段映射'}</b><em className={section.source_section_ids.length ? '' : 'bad'}>{section.source_section_ids.length ? '已读取' : '不可用'}</em></div>
              <div className="cmp-ref-row"><span>素材</span><b>{section.material_ids.length ? `${section.material_ids.length} 个已绑定素材` : '本段未绑定素材'}</b><em>{section.material_ids.length ? '已读取' : '无素材'}</em></div>
              <div className="cmp-ref-row"><span>观点</span><b>{work.viewpoint || '作品未设置核心观点'}</b><em className={work.viewpoint ? '' : 'bad'}>{work.viewpoint ? '已读取' : '未设置'}</em></div>
              {refs && <RefsNote refs={refs} className="cmp-refs-note" />}
              <span className="cmp-refs-meta">{refs ? '以上为本次生成实际使用的参考项。' : '重新生成本段后会记录实际提示词参考项。'}</span>
            </div>
          )}
          {historyOpen && <RevisionsDialog section={section} workId={work.id} readOnly={disabled} onClose={() => setHistoryOpen(false)} onRestored={() => { void refresh() }} />}
        </>
      )}
    </div>
  )
}

export default function Compare() {
  const { work, setWork, patchWork, refresh } = useWork()
  const nav = useNavigate()
  const canWrite = useCanWrite()
  const readonly = !canWrite
  const disabled = readonly || work.locked
  const [active, setActive] = useState<string | null>(work.sections[0]?.id ?? null)
  const [liveBodies, setLiveBodies] = useState<Record<string, string>>({})
  const [diffOpen, setDiffOpen] = useState(false)
  const src = useQuery({ queryKey: ['work', work.source?.id], queryFn: () => get<Work>(`/works/${work.source!.id}`), enabled: !!work.source && !work.source.deleted, retry: false })
  const diff = useQuery({ queryKey: ['source-diff', work.id], queryFn: () => get<SourceDiffItem[]>(`/works/${work.id}/source-diff`), enabled: !!work.source && !work.source.deleted && formatDef(work.platform, work.content_format)?.editor !== 'comic', retry: false })
  const diffBy = new Map((diff.data ?? []).map((d) => [d.section_id, d]))
  const [topics, setTopics] = useState(work.topics.map((t) => '#' + t).join(' '))
  const [title, setTitle] = useState(work.title)
  const [fieldSaving, setFieldSaving] = useState(false)
  const [fieldConflict, setFieldConflictState] = useState<{ server: Work; body: Record<string, unknown> } | null>(null)
  const fieldConflictRef = useRef<{ server: Work; body: Record<string, unknown> } | null>(null)
  const latestWork = useRef(work)
  const fieldSaveChain = useRef<Promise<boolean>>(Promise.resolve(true))
  const setFieldConflict = (value: { server: Work; body: Record<string, unknown> } | null) => {
    fieldConflictRef.current = value
    setFieldConflictState(value)
  }
  useEffect(() => {
    setTitle(work.title)
    setTopics(work.topics.map((t) => '#' + t).join(' '))
    setActive(work.sections[0]?.id ?? null)
    setLiveBodies({})
  }, [work.id])
  if (!work.source) return (
    <div className="cmp-page" data-testid="cmp-page">
      <EmptyStateCard testId="cmp-no-source" icon={<FileText className="size-5" />} title="这篇作品不是派生作品"
        desc="没有可对照的原稿。从已有作品派生新版本后，这里会逐段显示源稿与本作品的差异，并支持单独重写某一段。"
        actions={<><Button size="sm" variant="primary" onClick={() => nav(`/works/${work.id}`)}>返回创作</Button><Button size="sm" variant="secondary" onClick={() => nav(`/a/${work.account_id}/works`)}>去作品列表</Button></>} />
    </div>
  )
  if (formatDef(work.platform, work.content_format)?.editor === 'comic') return (
    <div className="cmp-page" data-testid="cmp-page">
      <EmptyStateCard testId="cmp-comic" icon={<LayoutPanelLeft className="size-5" />} title="漫画派生作品不使用段落对照"
        desc="漫画在漫画编辑器中核对旁白、对白与分镜；源稿更新时回到漫画编辑器处理，不在这里逐段改写。"
        actions={<><Button size="sm" variant="primary" onClick={() => nav(`/works/${work.id}`)}>打开漫画编辑器</Button><Button size="sm" variant="secondary" onClick={() => nav(`/works/${work.id}`)}>返回作品</Button></>} />
    </div>
  )
  const sourceRef = work.source
  const sourceNotFound = src.isError && src.error instanceof ApiError && src.error.status === 404
  const sourceMissing = sourceRef.deleted || sourceNotFound
  const fatalSourceError = src.isError && !sourceNotFound
  const fatalDiffError = diff.isError && !sourceMissing
  const retry = () => { void src.refetch(); void diff.refetch() }
  if (!sourceMissing && !fatalSourceError && !fatalDiffError && (src.isLoading || diff.isLoading)) return (
    <div className="cmp-page" data-testid="cmp-page">
      <div className="cmp-empty-card" data-testid="cmp-loading">
        <div className="cmp-empty-icon accent"><RefreshCw className="size-5" /></div>
        <h2>正在读取源稿与派生段落…</h2>
        <p>对照页会逐段读取源稿和本作品的最新修订。</p>
        <div className="cmp-progress cmp-progress-center"><i style={{ width: '58%' }} /></div>
      </div>
    </div>
  )
  if (fatalSourceError || fatalDiffError) return (
    <div className="cmp-page" data-testid="cmp-page">
      <EmptyStateCard testId="cmp-error" tone="danger" icon={<AlertTriangle className="size-5" />} title="对照数据加载失败"
        desc="源稿或派生段落没有返回。可能是网络中断，也可能是源稿已被删除。"
        actions={<><Button size="sm" variant="primary" icon={<RefreshCw className="size-3.5" />} onClick={retry}>重试</Button><Button size="sm" variant="secondary" onClick={() => nav(`/works/${work.id}`)}>返回作品</Button></>} />
    </div>
  )
  const srcWork = src.data
  const srcById = new Map(srcWork?.sections.map((s) => [s.id, s]) ?? [])
  const activeSrc = new Set(work.sections.find((s) => s.id === active)?.source_section_ids ?? [])
  const xhs = work.platform === 'xhs'
  const toutiao = work.platform === 'toutiao'
  const internalName = formatDef(work.platform, work.content_format)?.workflow === 'dynamic'
  const titleLabel = internalName ? '发布标题 · 微头条' : toutiao ? '发布标题' : '标题'
  const titleLimit = xhs ? 20 : toutiao ? 0 : 32
  const titleCount = titleLimit ? `${runeLen(title)} / ${titleLimit}` : `${runeLen(title)} 字`
  const bodyOf = (section: Section) => liveBodies[section.id] ?? section.content_md
  const bodyReady = work.sections.length > 0 && work.sections.every((section) => bodyOf(section).trim() !== '')
  const total = work.sections.reduce((sum, section) => sum + runeLen(bodyOf(section)), 0)
  const changedItems = (diff.data ?? []).filter((item) => item.changed)
  const changedCount = changedItems.length
  const sourceUpdated = work.source_updated && !sourceMissing
  const syncText = changedCount ? `${changedCount} 段源段已修改` : sourceUpdated ? '源稿已更新' : '与源稿同步'
  const syncTone = changedCount || sourceUpdated ? 'warn' : 'green'
  const sourceTitle = sourceMissing ? '源作品已删除' : srcWork?.title || sourceRef.title || '未命名源稿'
  const sourceAccount = srcWork?.account_name || sourceRef.account_name || '源账号不可读取'
  const sourceFormat = srcWork ? `${platformLabelOf(srcWork.platform)} · ${platformFormatLabel(srcWork.platform, srcWork.content_format)}` : platformLabelOf(sourceRef.platform)
  const sourceRevision = srcWork ? `源稿第 ${srcWork.revision} 版` : '源稿不可读取'
  const sourceSections = srcWork?.sections.length ?? work.sections.length
  latestWork.current = work
  const updateBody = (id: string, text: string) => setLiveBodies((value) => value[id] === text ? value : { ...value, [id]: text })
  // ED-02：标题/话题原来只在 blur 保存，"去检查"可能读到旧值。改为 blur 保存 + 跳转前显式 flush。
  const saveField = (body: Record<string, unknown>, base?: number): Promise<boolean> => {
    if (disabled) return Promise.resolve(false)
    const run = async (): Promise<boolean> => {
      if (fieldConflictRef.current) return false
      setFieldSaving(true)
      try {
        const value = await patch<Work>(`/works/${work.id}`, { ...body, base_revision: base ?? latestWork.current.revision })
        latestWork.current = value
        setWork(value)
        setFieldConflict(null)
        return true
      } catch (e) {
        if (e instanceof ApiError && e.code === 'version_conflict') setFieldConflict({ server: (e.detail as { server: Work }).server, body })
        else toast.error(errorMessage(e))
        return false
      } finally {
        setFieldSaving(false)
      }
    }
    fieldSaveChain.current = fieldSaveChain.current.then(run, run).then((value) => value, () => false)
    return fieldSaveChain.current
  }
  // ED-02：把尚未落库的标题/话题先写回服务端，全部成功才允许离开本页。
  const flushFields = async (): Promise<boolean> => {
    const body: Record<string, unknown> = {}
    if (title !== work.title) body.title = title
    const topicList = parseTopics(topics)
    if (topicList.join(' ') !== work.topics.join(' ')) body.topics = topicList
    if (Object.keys(body).length === 0) return true
    return saveField(body)
  }
  const goCheck = async () => {
    if (disabled) { toast.error(readonly ? '观察者只读，不能执行检查' : '作品已锁定，不能执行检查'); return }
    if (!(await flushFields())) { toast.error('标题/话题还有未保存的修改，请先处理冲突再继续'); return }
    nav(bodyReady ? `/works/${work.id}/check` : xhs ? `/works/${work.id}#step-images` : `/works/${work.id}`)
  }
  const goLabel = bodyReady ? '去检查' : '继续编辑'
  return (
    <div className="cmp-page" data-testid="cmp-page">
      <WorkHeaderAction>
        <Button className="desktop-work-check" size="sm" variant="primary" disabled={disabled} onClick={goCheck}>{goLabel}<ArrowRight className="ml-1 size-3.5" /></Button>
      </WorkHeaderAction>
      <Dialog open={!!fieldConflict} onClose={() => setFieldConflict(null)} title="标题与话题已在后台更新"
        desc="你正在编辑标题或话题时，另一个窗口保存了新的版本。系统不会静默覆盖，请选择保留哪一版。" width="max-w-[500px]"
        footer={<><Button size="sm" variant="secondary" disabled={fieldSaving} onClick={() => {
          if (!fieldConflict) return
          setWork(fieldConflict.server)
          setTitle(fieldConflict.server.title)
          setTopics(fieldConflict.server.topics.map((t) => '#' + t).join(' '))
          setFieldConflict(null)
        }}>使用后台版本</Button><Button size="sm" variant="primary" loading={fieldSaving} onClick={() => {
          if (!fieldConflict) return
          const conflict = fieldConflict
          setFieldConflict(null)
          void saveField(conflict.body, conflict.server.revision)
        }}>保留我的修改</Button></>}>
        <div className="cmp-version-pair" data-testid="cmp-work-conflict">
          <div><span>当前窗口</span><b>{title}</b><p>{topics || '（无话题）'}</p></div>
          <div><span>后台已保存</span><b>{fieldConflict?.server.title || '（空）'} · 修订 {fieldConflict?.server.revision ?? 0}</b><p>{fieldConflict?.server.topics.map((t) => '#' + t).join(' ') || '（无话题）'}</p></div>
        </div>
      </Dialog>
      <div className="cmp-lead">
        <div>
          <span className="cmp-kicker">原文对照 · COMPARE</span>
          <h1>对照改写</h1>
          <p>源稿只读，左侧点选段落；右侧逐段编辑与重新生成，保存后才会写入派生作品。</p>
        </div>
        <div className="cmp-lead-actions">
          <Button size="sm" variant="secondary" onClick={() => nav(`/works/${work.id}`)}>返回创作</Button>
          <Button size="sm" variant="primary" disabled={disabled} onClick={goCheck}>{goLabel}<ArrowRight className="size-3.5" /></Button>
        </div>
      </div>
      <div className="cmp-head" data-testid="cmp-head">
        <div className="cmp-side source" data-testid="cmp-source-card">
          <div className="cmp-side-label">
            <FileText className="size-3.5" />
            <span>源作品（只读）</span>
            {sourceMissing && <span className="cmp-chip warn">已删除</span>}
          </div>
          <h2>{sourceTitle}</h2>
          <div className="cmp-src-meta"><span>{sourceAccount} · {sourceFormat}</span><span>{sourceRevision}</span><span>{sourceSections} 段</span></div>
          <div className="cmp-side-foot"><span className="cmp-chip">源稿只读</span><span className="cmp-meta">{sourceMissing ? '不能继续采用已删除源稿' : '不会自动覆盖派生内容'}</span></div>
        </div>
        <div className="cmp-side derived" data-testid="cmp-derived-card">
          <div className="cmp-side-label">
            <FileText className="size-3.5" />
            <span>衍生作品（可编辑）</span>
            <span className="cmp-chip ink">当前作品</span>
          </div>
          <div className="cmp-title-line"><span>{titleLabel}</span><span className="cmp-title-count">{titleCount}</span></div>
          <div className="cmp-title-row">
            <input className="cmp-title-input" value={title} disabled={disabled} placeholder="未命名作品" aria-label="作品标题"
              onChange={(e) => setTitle(e.target.value)} onBlur={() => { if (title !== work.title) void saveField({ title }) }} />
            <span className="cmp-save-hint"><Check aria-hidden className="size-3.5" />{fieldSaving ? '保存中…' : '自动保存'}</span>
          </div>
          {internalName && <div className="cmp-internal"><Info className="size-3" /> 内部名称：{work.title || '未命名作品'} · 只用于识别作品，不写入微头条正文</div>}
          {toutiao && !internalName && <div className="cmp-internal"><Info className="size-3" /> 发布标题上限待真实账号实测（V-025）；内部名称不进入正文</div>}
          <div className="cmp-src-meta"><span>{work.account_name} · {platformLabelOf(work.platform)} · <FormatBadge platform={work.platform} format={work.content_format} /></span><span>第 {work.revision} 版</span><span>{work.sections.length} 段</span></div>
          <div className="cmp-side-foot">
            <span className={cn('cmp-chip', syncTone)}>{syncText}</span>
            {changedCount > 0 && <button type="button" className="cmp-link" onClick={() => setDiffOpen((value) => !value)}>{diffOpen ? '收起差异' : '查看差异'}</button>}
          </div>
        </div>
      </div>
      {sourceUpdated && (
        <div className="cmp-notice warn" data-testid="cmp-source-updated">
          <RefreshCw className="size-3.5" />
          <span>源稿已更新至第 {srcWork?.revision ?? '新'} 版。系统不会自动覆盖派生内容；需要逐段核对并重新生成有变化的段落。</span>
          {changedCount > 0 && <button type="button" className="cmp-link" onClick={() => setDiffOpen(true)}>查看差异</button>}
        </div>
      )}
      {sourceMissing && !sourceUpdated && <div className="cmp-notice warn"><AlertTriangle className="size-3.5" /><span>源作品已删除，只能查看和编辑衍生作品；不能再采用已删除的源稿。</span></div>}
      {diffOpen && changedItems.length > 0 && (
        <div className="cmp-diff-pop" data-testid="cmp-diff-pop">
          <h3>源段差异 · {changedItems.length} 段</h3>
          {changedItems.map((item) => {
            const section = work.sections.find((value) => value.id === item.section_id)
            return (
              <div className="cmp-diff-line" key={item.section_id}>
                <b>{section?.heading || '未命名段落'}：</b>
                {item.sources.filter((source) => source.changed).map((source, index) => <span key={source.source_id}>{index > 0 && '；'}<DiffText change={source} /></span>)}
              </div>
            )
          })}
        </div>
      )}
      <div className="cmp-toolbar">
        <span className="cmp-legend">
          <span><i className="cmp-swatch gamboge" />源段已修改</span>
          <span><i className="cmp-swatch accent" />当前编辑段</span>
          <span>点击左侧段落可定位右侧对应段</span>
        </span>
        <span className="cmp-toolbar-note"><Lock className="size-3" /> 源稿始终只读</span>
      </div>
      <div className="cmp-list" data-testid="cmp-list">
        {work.sections.map((section, index) => {
          const sources = section.source_section_ids.map((id) => srcById.get(id)).filter(Boolean) as Section[]
          const item = diffBy.get(section.id)
          const on = active === section.id
          return (
            <div key={section.id} className="cmp-row" data-testid={`cmp-row-${index}`}>
              <div onClick={() => setActive(section.id)}
                className={cn('cmp-source-cell', (on || sources.some((source) => activeSrc.has(source.id))) && 'active')} data-testid={`cmp-source-cell-${index}`}>
                <span className="cmp-index">源 {String(index + 1).padStart(2, '0')}</span>
                {sources.length === 0 ? <p className="cmp-source-empty">（对应的源段落已删除）</p> : sources.map((source) => (
                  <div key={source.id} className="cmp-source-block">
                    {source.heading && <h3>{source.heading}</h3>}
                    <div className="cmp-source-body md" dangerouslySetInnerHTML={{ __html: assetHtml(marked.parse(source.content_md, { async: false }) as string) }} />
                  </div>
                ))}
                {item?.changed && (
                  <div className="cmp-diff-note"><AlertTriangle className="size-3" /> 源段已修改，当前派生文字不会自动覆盖
                    <button type="button" className="cmp-link" onClick={() => setDiffOpen(true)}>查看差异</button>
                  </div>
                )}
              </div>
              <DerivedSection section={section} index={index} work={work} active={on} onFocus={() => setActive(section.id)} patchWork={patchWork} refresh={refresh}
                changed={item?.changed} readonly={readonly} onRewritten={() => void diff.refetch()} onLength={updateBody} />
            </div>
          )
        })}
      </div>
      <div className="cmp-sticky" data-testid="cmp-sticky">
        {(xhs || toutiao) && (
          <div className="cmp-topic">
            <span className="cmp-meta">话题</span>
            <input className="cmp-topic-input" value={topics} disabled={disabled} placeholder="#话题1 #话题2"
              onChange={(e) => setTopics(e.target.value)}
              onBlur={() => {
                const list = parseTopics(topics)
                if (list.join(' ') !== work.topics.join(' ')) void saveField({ topics: list })
              }} />
            <TopicSuggest workId={work.id} current={parseTopics(topics)} disabled={disabled} onAdd={(tag) => {
              const list = [...parseTopics(topics), tag]
              setTopics(list.map((value) => '#' + value).join(' '))
              void saveField({ topics: list })
            }} />
          </div>
        )}
        <span className="cmp-total">正文 <b>{total}</b> 字<span className="cmp-total-note"> · {toutiao ? '平台上限待实测 V-025' : xhs ? '上限待核实 V-012，建议 1000 字以内' : '公众号上限按排版后统计'}</span></span>
        <span className={cn('cmp-chip', syncTone)}>{syncText}</span>
      </div>
    </div>
  )
}
