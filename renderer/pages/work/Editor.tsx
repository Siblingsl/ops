import { useQuery } from '@tanstack/react-query'
import { ArrowRight, BookOpenCheck, CheckCircle2, Circle, Layers, PanelRightOpen, PenLine, Plus, Stethoscope, Wand2, X } from 'lucide-react'
import { isValidElement, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { confirm, Dialog, Drawer } from '@/components/dialog'
import { InboxPanel } from '@/components/inbox-panel'
import { Badge, Button, Card, cn, Field, HumanGate, Input, Notice, platformFormatLabel, platformLabelOf, Textarea } from '@/components/ui'
import { formatDef } from '../../../shared/platform-registry'
import { aiError } from '@/lib/ai-error'
import { ApiError, del, errorMessage, get, patch, post, put, rawRequest, stream } from '@/lib/api'
import { runeLen } from '@/lib/format'
import { useCanWrite } from '@/lib/session'
import type { AIJob, Asset, LintHit, MaterialPreview, MaterialKind, SeriesContext, SeriesNeighbour, Work } from '@/lib/types'
import { usePrefs, useWorkCmd } from '@/lib/v3'
import CardEditor from './CardEditor'
import ComicEditor from './ComicEditor'
import { createSaveStatus, SaveStatus, SelectedSidebar } from './editor-state'
import { usePendingSections } from './editor-pending'
import { emitEditor, type EditorEvent, scrollToSection, type SidebarTab, useEditorEvents } from './editor-tools'
import { SectionBlock } from './section-block'
import { OutlineCard } from './editor-outline'
import { TitleCard } from './editor-title'
import { ImagesCard } from './editor-images'
import { WorkConflictDialog } from './section-save-dialogs'
import { BuildPanel } from './BuildPanel'
import { BeatsEditor } from './BeatsEditor'
import { VideoAssetsPanel } from './VideoAssetsPanel'
import ContentConversionPanel from './ContentConversionPanel'
import VideoDerivePanel from './VideoDerivePanel'
import { VisualPlanPanel } from './VisualPlanPanel'
import { registerWorkFlush, useRegisterFlush, useSaveCoordinator, WorkSaveProvider, type WorkSaveCoordinator } from './work-save'
import { activeCreationStep, creationSteps, creationProgress } from './work-progress'
import { useWork, WorkHeaderAction } from './WorkLayout'

const kindLabel: Record<MaterialKind, string> = { experience: '经历', opinion: '观点', case: '案例', data: '数据' }

type RenderFinding = { section_id: string; section_heading: string; line: number; column: number; syntax: string; severity: string; excerpt: string; reason: string; suggestion: string }
type RenderFix = { section_id: string; syntax: string; from: string; to: string; reason: string; line: number; column: number; offset: number; length: number }
type RenderReport = { basis_revision: number; input_hash: string; rules_version: string; issues: RenderFinding[]; converted: RenderFinding[]; warnings: RenderFinding[]; fix_suggestions?: RenderFix[]; total: number; truncated: boolean }

function isRenderReport(value: unknown): value is RenderReport {
  if (!value || typeof value !== 'object') return false
  const report = value as Partial<RenderReport>
  return Number.isInteger(report.basis_revision) && typeof report.input_hash === 'string' && typeof report.rules_version === 'string' &&
    Array.isArray(report.issues) && Array.isArray(report.converted) && Array.isArray(report.warnings) &&
    Number.isInteger(report.total) && typeof report.truncated === 'boolean'
}

function RenderSyntaxCheck({ work, setWork, coordinator }: { work: Work; setWork: (work: Work) => void; coordinator: WorkSaveCoordinator }) {
  const canWrite = useCanWrite()
  const [busy, setBusy] = useState(false)
  const busyRef = useRef(false)
  const [report, setReport] = useState<RenderReport | null>(null)
  const [error, setError] = useState('')
  const run = async () => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    setReport(null)
    try {
      await coordinator.flushAll()
      const current = await get<Work>(`/works/${work.id}`)
      setWork(current)
      const result = await post<RenderReport>(`/works/${work.id}/render-check`, { basis_revision: current.revision })
      if (!isRenderReport(result)) throw new Error('语法报告格式无效，请刷新后重试。')
      setReport(result)
    } catch (e) {
      if (e instanceof ApiError && e.code === 'render_unsupported_syntax' && isRenderReport(e.detail)) {
        setReport(e.detail)
      } else {
        setError(e instanceof ApiError && e.code === 'version_conflict' ? '作品在检查期间已修改，请刷新后重新检查。' : errorMessage(e))
      }
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }
  const jump = (finding: RenderFinding) => {
    const index = work.sections.findIndex(section => section.id === finding.section_id)
    if (index < 0) return
    scrollToSection(finding.section_id)
    window.setTimeout(() => emitEditor({ type: 'focus', sectionId: finding.section_id }), 250)
  }
  const applyFix = async (fix: RenderFix) => {
    if (busyRef.current || !canWrite) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      await coordinator.flushAll()
      const current = await get<Work>(`/works/${work.id}`)
      setWork(current)
      const section = current.sections.find(item => item.id === fix.section_id)
      if (!section) throw new Error('对应段落已不存在，请重新检查。')
      const { content_md: body } = section
      if (fix.offset < 0 || fix.length < 0 || fix.offset + fix.length > body.length || body.slice(fix.offset, fix.offset + fix.length) !== fix.from) {
        throw new Error('原文已变化，请重新检查后再采用。')
      }
      await patch(`/sections/${section.id}`, { content_md: body.slice(0, fix.offset) + fix.to + body.slice(fix.offset + fix.length), base_revision: section.revision })
      const refreshed = await get<Work>(`/works/${work.id}`)
      setWork(refreshed)
      try {
        const result = await post<RenderReport>(`/works/${work.id}/render-check`, { basis_revision: refreshed.revision })
        if (!isRenderReport(result)) throw new Error('语法报告格式无效，请刷新后重试。')
        setReport(result)
      } catch (e) {
        if (e instanceof ApiError && e.code === 'render_unsupported_syntax' && isRenderReport(e.detail)) setReport(e.detail)
        else throw e
      }
      toast.success('已采用此修复')
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }
  const findingList = (items: RenderFinding[], title: string) => items.length > 0 && (
    <div className="space-y-2">
      <h3 className="text-xs font-semibold text-mist-700">{title}（{items.length}）</h3>
      {items.map((finding, index) => {
        const sectionIndex = work.sections.findIndex(section => section.id === finding.section_id)
        const fix = report?.fix_suggestions?.find(item => item.section_id === finding.section_id && item.syntax === finding.syntax && item.line === finding.line && item.column === finding.column)
        return <div key={`${finding.section_id}:${finding.line}:${finding.column}:${finding.syntax}:${index}`} className="rounded-lg border border-mist-200 bg-white p-3 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-mist-800">{finding.section_heading || `第 ${sectionIndex + 1} 段`}</span>
            <span className="text-mist-500">第 {finding.line} 行，第 {finding.column} 列</span>
            {sectionIndex >= 0 && <Button size="sm" variant="ghost" onClick={() => jump(finding)}>定位到第 {sectionIndex + 1} 段</Button>}
            {fix && canWrite && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void applyFix(fix)}>采用此修复</Button>}
          </div>
          <p className="mt-1 text-mist-600">{finding.reason}</p>
          <p className="mt-1 font-mono text-mist-500">{finding.excerpt}</p>
          <p className="mt-1 text-mist-500">建议：{fix?.reason || finding.suggestion}</p>
        </div>
      })}
    </div>
  )
  return <div className="desktop-render-check w-full rounded-xl border border-mist-200 bg-mist-50/60 p-3">
    <div className="flex flex-wrap items-center gap-2">
      <Button size="sm" variant="secondary" loading={busy} disabled={busy} onClick={() => void run()}>运行排版检查</Button>
      <span className="text-xs text-mist-500">检查已保存的公众号正文，不会修改作品。</span>
    </div>
    {error && <Notice tone="red" className="mt-3">{error}</Notice>}
    {report && <div className="mt-3 space-y-3">
      {report.basis_revision !== work.revision && <Notice tone="gamboge">报告基于第 {report.basis_revision} 版，当前作品为第 {work.revision} 版；请重新检查。</Notice>}
      {report.issues.length > 0
        ? <Notice tone="red"><span>发现不能可靠排版的语法</span>（共 {report.total} 项）{report.truncated ? '，列表仅显示前 50 项。' : ''}</Notice>
        : <Notice tone="ink">未发现阻断语法（共 {report.total} 项转换或提醒）。</Notice>}
      {findingList(report.issues, '需要修正')}
      {findingList(report.converted, '渲染时会转换')}
      {findingList(report.warnings, '需要核对')}
      <p className="text-[11px] text-mist-400">规则 {report.rules_version} · 输入版本 {report.basis_revision} · {report.input_hash.slice(0, 12)}</p>
    </div>}
  </div>
}

// ---------- 核心观点（H-02） ----------

function SeriesStrip({ sc }: { sc: SeriesContext }) {
  const cell = (label: string, n: SeriesNeighbour | null) => (
    <div className="min-w-0 flex-1 rounded-lg bg-mist-50 px-3 py-2">
      <div className="text-[11px] text-mist-400">{label}</div>
      {n ? (
        <>
          <div className="truncate text-[12.5px] font-medium text-mist-800">
            {n.work_id ? <Link to={`/works/${n.work_id}`} className="hover:text-ink-700 hover:underline">《{n.title}》</Link> : `《${n.title}》`}
          </div>
          <p className="line-clamp-2 text-[12px] leading-snug text-mist-500">{n.viewpoint || '还没有观点'}</p>
        </>
      ) : <div className="text-[12px] text-mist-400">没有了</div>}
    </div>
  )
  return (
    <div className="desktop-series-strip mt-3 rounded-xl border border-mist-200 p-3">
      <div className="mb-2 flex items-center gap-2 text-[12.5px] text-mist-600">
        <Layers className="size-3.5 text-ink-500" />系列「{sc.name}」{sc.position > 0 && <span className="text-mist-400">第 {sc.position} / {sc.total} 篇</span>}
        <span className="ml-auto text-[11.5px] text-mist-400">起草时会参考上下篇观点，避免重复</span>
      </div>
      <div className="flex gap-2">{cell('上一篇', sc.prev)}{cell('下一篇', sc.next)}</div>
    </div>
  )
}

function ViewpointCard({ work, setWork, readOnly, loadMaterials = false, desktopPresentation = false, hidden = false }: { work: Work; setWork: (w: Work) => void; readOnly: boolean; loadMaterials?: boolean; desktopPresentation?: boolean; hidden?: boolean }) {
  const [text, setText] = useState(work.viewpoint)
  const [picking, setPicking] = useState(false)
  const [inbox, setInbox] = useState(false)
  const [matQ, setMatQ] = useState('')
  const { data: materials } = useQuery({
    queryKey: ['materials', work.account_id, ''],
    queryFn: () => get<MaterialPreview[]>(`/materials?account_id=${work.account_id}`),
    enabled: picking || loadMaterials,
  })
  const search = useQuery({
    queryKey: ['materials', work.account_id, 'search', matQ.trim()],
    queryFn: () => get<MaterialPreview[]>(`/materials?account_id=${work.account_id}&q=${encodeURIComponent(matQ.trim())}`),
    enabled: picking && !!matQ.trim(),
  })
  const seriesCtx = useQuery({
    queryKey: ['series-context', work.id],
    queryFn: () => get<SeriesContext | null>(`/works/${work.id}/series-context`),
    enabled: !!work.topic_id,
    staleTime: 60_000,
  })
  // NW-C1：本地输入以输入框为准。保存返回只在「服务端值 == 刚发送的值，且期间没有新输入」时回写，
  // 否则保留用户正在敲的字；dirty 也只在真正落库后清除。
  const textRef = useRef(work.viewpoint)
  const serverText = useRef(work.viewpoint)
  const dirty = useRef(false)
  const timer = useRef<number>()
  const flight = useRef<Promise<void> | null>(null)
  useEffect(() => {
    const previous = serverText.current
    serverText.current = work.viewpoint
    if (dirty.current) return
    if (textRef.current === previous) {
      textRef.current = work.viewpoint
      setText(work.viewpoint)
    }
  }, [work.viewpoint])
  const [conflict, setConflict] = useState<{ server: Work; mine: string } | null>(null)
  const persist = useCallback(async () => {
    const sent = textRef.current
    if (sent.trim() === serverText.current.trim()) { dirty.current = false; return }
    // NW-C5：带上 revision；冲突时不静默覆盖，交给用户选。
    try {
      const next = await patch<Work>(`/works/${work.id}`, { viewpoint: sent, base_revision: work.revision })
      serverText.current = next.viewpoint
      setWork(next)
      if (textRef.current === sent) {
        dirty.current = false
        if (next.viewpoint !== textRef.current) { textRef.current = next.viewpoint; setText(next.viewpoint) }
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === 'version_conflict') {
        setConflict({ server: (e.detail as { server: Work }).server, mine: sent })
        return
      }
      throw e
    }
  }, [setWork, work.id, work.revision])
  const save = useCallback(async () => {
    if (flight.current) await flight.current
    if (!dirty.current || textRef.current.trim() === serverText.current.trim()) { dirty.current = false; return }
    const p = persist().finally(() => { flight.current = null })
    flight.current = p
    await p
  }, [persist])
  const saveRef = useRef(save)
  saveRef.current = save
  const saveWithToast = useCallback(() => { void saveRef.current().catch((e) => toast.error(errorMessage(e))) }, [])
  useEffect(() => {
    if (!dirty.current) return
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => saveWithToast(), 800)
    return () => window.clearTimeout(timer.current)
  }, [text, saveWithToast])
  useEffect(() => () => { if (dirty.current) void saveRef.current().catch(() => {}) }, [])
  // NW-C3/NW-C4：跨步骤动作前需要拿到已落库的观点（最多等正在飞行的那次保存）。
  const flush = useCallback(async () => {
    for (let i = 0; i < 3; i++) {
      await saveRef.current()
      if (!dirty.current || textRef.current.trim() === serverText.current.trim()) return
    }
  }, [])
  useRegisterFlush('viewpoint', flush)
  // NW-C5：冲突时让用户选，不静默覆盖。
  const resolveConflict = async (keepMine: boolean) => {
    const c = conflict
    setConflict(null)
    if (!c) return
    if (!keepMine) {
      serverText.current = c.server.viewpoint
      textRef.current = c.server.viewpoint
      setText(c.server.viewpoint)
      dirty.current = false
      setWork(c.server)
      return
    }
    try {
      const next = await patch<Work>(`/works/${work.id}`, { viewpoint: c.mine, base_revision: c.server.revision })
      serverText.current = next.viewpoint
      textRef.current = next.viewpoint
      setText(next.viewpoint)
      dirty.current = false
      setWork(next)
    } catch (e) {
      if (e instanceof ApiError && e.code === 'version_conflict') setConflict({ server: (e.detail as { server: Work }).server, mine: c.mine })
      else toast.error(errorMessage(e))
    }
  }
  const [ids, setIds] = useState(work.material_ids)
  const [propertiesOpen, setPropertiesOpen] = useState(false)
  useEffect(() => setIds(work.material_ids), [work.material_ids])
  useEffect(() => {
    const toggle = () => setPropertiesOpen((open) => !open)
    window.addEventListener('ops:viewpoint-properties', toggle)
    return () => window.removeEventListener('ops:viewpoint-properties', toggle)
  }, [])
  const toggle = async (id: string) => {
    const next = ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]
    setIds(next)
    try {
      setWork(await patch<Work>(`/works/${work.id}`, { material_ids: next }))
    } catch (e) {
      setIds(work.material_ids)
      toast.error(errorMessage(e))
    }
  }
  const selected = (materials ?? []).filter((m) => ids.includes(m.id))
  const filtered = matQ.trim() ? [...new Map([
    ...(search.data ?? []),
    ...(materials ?? []).filter(m => kindLabel[m.kind].includes(matQ.trim())),
  ].map(m => [m.id, m] as const)).values()].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)) : materials ?? []
  const referenceControls = <>
    <div className="mb-2 flex items-center justify-between">
      <span className="text-[13px] font-medium text-mist-700">参考素材 <span className="font-normal text-mist-400">· AI 只会把这些当作事实来源</span></span>
      {!readOnly && <Button size="sm" variant="ghost" icon={<Plus className="size-3.5" />} onClick={() => { setMatQ(''); setPicking(true) }}>选择素材</Button>}
    </div>
    {selected.length === 0 ? (
      <p className="rounded-lg border border-dashed border-mist-200 px-3 py-3 text-[13px] text-mist-400">{ids.length ? `已关联 ${ids.length} 条素材，打开素材选择框可查看。` : '还没有选择素材。没有素材时，AI 遇到需要数据的地方会写成「【待核实：…】」让你补充。'}</p>
    ) : (
      <div className="flex flex-wrap gap-2">
        {selected.map((m) => (
          <span key={m.id} className="inline-flex max-w-full items-center gap-1.5 rounded-lg bg-mist-100 py-1 pl-2.5 pr-1 text-[12.5px] text-mist-700">
            <Badge tone="ink">{kindLabel[m.kind]}</Badge>
            <span className="max-w-64 truncate">{m.content}</span>
            {!readOnly && <button type="button" onClick={() => toggle(m.id)} className="cursor-pointer rounded p-0.5 text-mist-400 hover:bg-mist-200 hover:text-mist-700"><X className="size-3" /></button>}
          </span>
        ))}
      </div>
    )}
  </>
  return (
    <Card id="step-viewpoint" className={cn('scroll-mt-24 p-5', hidden && 'hidden')}>
      <div className="mb-3 flex items-center gap-2">
        <h2 className="font-display text-[17px] font-bold text-mist-900">核心观点</h2>
        <Badge tone="gamboge">H-02 必须由你来写</Badge>
      </div>
      {desktopPresentation ? (
        <>
          <div className="desktop-viewpoint-line">
            <div className="desktop-viewpoint-intro">
              <span>核心观点：</span>
              <Textarea rows={1} value={text} disabled={readOnly} onChange={(e) => { setText(e.target.value); textRef.current = e.target.value; dirty.current = true }} onBlur={saveWithToast}
                placeholder={work.topic_angle
                  ? `选题角度：${work.topic_angle}\n——这只是提示，请用你自己的话写下观点。`
                  : '用一两句话写下你自己的观点。AI 会围绕它组织大纲，不会替你决定立场。'}
                className="font-display text-[16px] leading-relaxed" />
            </div>
          </div>
          <div className="desktop-vp-foot"><span>800ms 自动保存 · 观点冲突由你选择保留哪版</span>{!readOnly && <button type="button" onClick={saveWithToast}>立即保存</button>}</div>
          <div className="desktop-viewpoint-context">
            {seriesCtx.data && <SeriesStrip sc={seriesCtx.data} />}
            <div className="desktop-ref-controls">{referenceControls}</div>
          </div>
          <Dialog open={propertiesOpen} onClose={() => setPropertiesOpen(false)} title="作品属性与关系" desc="系列上下文与参考素材会作为 AI 的事实来源；不会自动写入正文。" width="max-w-2xl">
                               <div className="space-y-4">{seriesCtx.data && <SeriesStrip sc={seriesCtx.data} />}{referenceControls}</div>

          </Dialog>
        </>
      ) : (
        <>
          <div>
            <Textarea rows={3} value={text} disabled={readOnly} onChange={(e) => { setText(e.target.value); textRef.current = e.target.value; dirty.current = true }} onBlur={saveWithToast}
              placeholder={work.topic_angle
                ? `选题角度：${work.topic_angle}\n——这只是提示，请用你自己的话写下观点。`
                : '用一两句话写下你自己的观点。AI 会围绕它组织大纲，不会替你决定立场。'}
              className="font-display text-[16px] leading-relaxed" />
          </div>
          {seriesCtx.data && <details open><summary className="hidden">系列关联</summary><SeriesStrip sc={seriesCtx.data} /></details>}
          <details className="mt-4" open>
            <summary className="hidden">参考素材{selected.length ? ` · ${selected.length} 条已选` : ''}</summary>
            <div className="mt-3">{referenceControls}</div>
          </details>
        </>
      )}
      <Dialog open={picking} onClose={() => setPicking(false)} title="选择参考素材" desc="只列出本账号和共享的素材。点芯片可快速取消。" width="max-w-xl"
        footer={<Button variant="primary" onClick={() => setPicking(false)}>完成{ids.length ? `（已选 ${ids.length}）` : ''}</Button>}>
        <Input value={matQ} onChange={(e) => setMatQ(e.target.value)} placeholder="搜索素材内容、来源或类型…" className="mb-3" />
        {matQ.trim() && search.isFetching && <p className="mb-2 text-sm text-mist-400">正在搜索…</p>}
        {search.isError && <Notice tone="red">{errorMessage(search.error)}<Button size="sm" onClick={() => void search.refetch()}>重试</Button></Notice>}
        <div className="scrollbar-thin max-h-[50vh] space-y-2 overflow-y-auto">
          {(materials ?? []).length === 0 && <div className="space-y-3 py-8 text-center text-sm text-mist-400">
            <p>素材库是空的，可以先添加经历、观点、案例和数据。</p>
            <div className="flex justify-center gap-4">
              <Link className="text-ink-600 underline" to={`/a/${work.account_id}/materials`}>去素材库添加</Link>
              <button type="button" className="cursor-pointer text-ink-600 underline" onClick={() => { setPicking(false); setInbox(true) }}>从收件箱整理</button>
            </div>
          </div>}
          {(materials ?? []).length > 0 && filtered.length === 0 && <p className="py-6 text-center text-sm text-mist-400">没有匹配「{matQ}」的素材。</p>}
          {filtered.map((m) => (
            <label key={m.id} className={cn('flex cursor-pointer items-start gap-3 rounded-lg border p-3 transition', ids.includes(m.id) ? 'border-ink-300 bg-ink-50/50' : 'border-mist-200 hover:border-mist-300')}>
              <input type="checkbox" className="mt-1 accent-ink-600" checked={ids.includes(m.id)} onChange={() => toggle(m.id)} />
              <div className="min-w-0">
                <div className="flex items-center gap-2"><Badge tone="ink">{kindLabel[m.kind]}</Badge>{m.shared && <Badge>共享</Badge>}</div>
                <p className="mt-1 text-[13px] leading-relaxed text-mist-700">{m.content}</p>
                {m.source && <p className="mt-0.5 text-xs text-mist-400">来源：{m.source}</p>}
              </div>
            </label>
          ))}
        </div>
      </Dialog>
      <Drawer open={inbox} onClose={() => setInbox(false)} title="从收件箱整理" desc="逐条确认素材，可选择同时关联到当前作品。">
        <InboxPanel accountId={work.account_id} work={work} onLinked={setWork} />
      </Drawer>
      {/* NW-C5：观点冲突对话框——另一处已改过这篇作品时，由用户决定保留哪一版。 */}
      <Dialog open={!!conflict} onClose={() => setConflict(null)} title="核心观点已在其他地方修改过" desc="可能是另一个标签页、设备或同事。请选择保留哪个版本。" width="max-w-2xl"
        footer={<><Button onClick={() => void resolveConflict(false)}>使用另一处的版本</Button><Button variant="primary" onClick={() => void resolveConflict(true)}>保留我现在的版本</Button></>}>
        <div className="grid gap-4 md:grid-cols-2">
          <div><div className="mb-2 text-sm font-medium">另一处保存的</div><div className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-lg bg-mist-50 p-3 text-sm">{conflict?.server.viewpoint || '（空）'}</div></div>
          <div><div className="mb-2 text-sm font-medium">我现在的</div><div className="max-h-64 overflow-y-auto whitespace-pre-wrap rounded-lg bg-ink-50/60 p-3 text-sm">{conflict?.mine || '（空）'}</div></div>
        </div>
      </Dialog>
    </Card>
  )
}

// ---------- 口述 / 要点扩写 ----------

function DesktopOutlineSummary({ work, onOpen, readOnly }: { work: Work; onOpen: () => void; readOnly: boolean }) {
  const confirmed = Boolean(work.outline_confirmed_at)
  return (
    <div id="step-outline" className="desktop-outline-summary scroll-mt-24" data-testid="outline-summary">
      <b className="inline-flex items-center gap-1.5"><Layers className="size-3.5" />大纲</b>
      <Badge tone={confirmed ? 'green' : 'gamboge'}>{confirmed ? '已确认 H-03' : '待确认 H-03'}</Badge>
      <div className="desktop-outline-items">
        {work.outline.slice(0, 5).map((item, index) => (
          <span key={`${index}-${item.heading}`}>{index + 1}. {item.heading || `第 ${index + 1} 段`}</span>
        ))}
        {work.outline.length === 0 && <span>还没有大纲，先写观点再搭结构</span>}
      </div>
      {!readOnly && <Button size="sm" variant="secondary" onClick={onOpen}>{confirmed ? '修改大纲' : '写大纲并确认'}</Button>}
    </div>
  )
}

function OrganizeNotesCard({ work, setWork, readOnly, desktopPresentation = false }: { work: Work; setWork: (w: Work) => void; readOnly: boolean; desktopPresentation?: boolean }) {
  const [open, setOpen] = useState(false)
  const [notes, setNotes] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [applying, setApplying] = useState(false)
  const abort = useRef<AbortController | null>(null)
  useEffect(() => {
    if (!desktopPresentation) return
    const open = () => setOpen(true)
    window.addEventListener('ops:organize-notes', open)
    return () => window.removeEventListener('ops:organize-notes', open)
  }, [desktopPresentation])
  const run = async () => {
    if (!notes.trim()) return
    setBusy(true)
    setText('')
    abort.current = new AbortController()
    try {
      const done = await stream<{ text: string }>(`/works/${work.id}/organize-notes`, { notes }, {
        signal: abort.current.signal,
        onDelta: (d) => setText((t) => t + d),
      })
      if (done?.text) setText(done.text)
    } catch (e) {
      aiError(e, '整理笔记', run)
    } finally {
      setBusy(false)
    }
  }
  const apply = async () => {
    if (!text.trim()) return
    if (!(await confirm({ title: '用整理结果覆盖当前正文？', desc: '会按小标题重建大纲与段落，并写入 AI 初稿。现有段落会被替换。', confirmText: '写入正文' }))) return
    setApplying(true)
    try {
      setWork(await post<Work>(`/works/${work.id}/organize-notes/apply`, { markdown: text }))
      toast.success('已写入正文')
      setOpen(false)
      setNotes('')
      setText('')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setApplying(false)
    }
  }
  if (readOnly) return null
  const dialog = <Dialog open={open} onClose={() => { abort.current?.abort(); setOpen(false) }} title="要点整理成稿" desc="只组织你提供的内容；缺数据处会标【待核实】。" width="max-w-2xl"
    footer={<>
      <Button variant="ghost" onClick={() => { abort.current?.abort(); setOpen(false) }}>取消</Button>
      {!text ? <Button variant="primary" loading={busy} disabled={!notes.trim()} onClick={run}>生成初稿</Button>
        : <Button variant="primary" loading={applying} onClick={apply}>写入正文</Button>}
    </>}>
    <div className="space-y-4">
      <Field label="要点或口述转写"><Textarea rows={6} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="每行一条要点，或粘贴语音转写全文" disabled={busy || !!text} /></Field>
      {(busy || text) && (
        <div className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-lg border border-mist-200 bg-mist-50/60 p-3 text-[13.5px] leading-relaxed text-mist-800">
          {text || <span className="text-mist-400">整理中…</span>}
        </div>
      )}
      {text && !busy && <Button size="sm" variant="ghost" onClick={() => { setText('') }}>重新生成</Button>}
    </div>
  </Dialog>
  if (desktopPresentation) return dialog
  return (
    <>
      <Card className="flex items-center gap-3 p-4">
        <div className="min-w-0 flex-1">
          <div className="text-[14px] font-semibold text-mist-800">口述 / 要点扩写</div>
          <p className="text-[12.5px] text-mist-500">粘贴要点或语音转写，AI 只整理不扩写事实。</p>
        </div>
        <Button size="sm" variant="secondary" icon={<Wand2 className="size-3.5" />} onClick={() => setOpen(true)}>开始整理</Button>
      </Card>
      {dialog}
    </>
  )
}

// ---------- 快写模式 / 结构化深写模式（OPT-U02） ----------

type WritingMode = 'quick' | 'structured'

/** OPT-U02（D-232）：非深写编辑器（小红书 / 微头条 / 简报等）默认快写；公众号长图文默认结构化深写。只影响空稿首屏引导。 */
function defaultWritingMode(work: Work): WritingMode {
  const d = formatDef(work.platform, work.content_format)
  if (!d) return work.platform === 'xhs' ? 'quick' : 'structured'
  return d.editor !== 'full' || work.content_format === 'briefing' ? 'quick' : 'structured'
}

/** OPT-U02：快写写入正文后仍没有观点时，用用户要点的首句兜底（清理空白、最多 120 字符）。 */
function quickViewpointFromNotes(notes: string) {
  const first = notes.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? ''
  const cleaned = first.replace(/^[-*·•\d.、\s]+/, '').replace(/\s+/g, ' ').trim()
  const sentence = (cleaned.split(/[。！？!?；;]/)[0] ?? '').trim()
  return Array.from(sentence || cleaned).slice(0, 120).join('')
}

/**
 * OPT-U02：空稿首屏双模式切换。快写直接复用既有的合法链路
 * `POST /works/{id}/organize-notes`（流式预览）→ `POST /works/{id}/organize-notes/apply`（一步重建大纲并写入段落），
 * 不新增任何带 draft/batch 的路由，也不绕过 H-02/H-03 的既有校验。
 */
function QuickDraftModeCard({ work, setWork }: { work: Work; setWork: (w: Work) => void }) {
  const [mode, setMode] = useState<WritingMode>(() => defaultWritingMode(work))
  const [notes, setNotes] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [applying, setApplying] = useState(false)
  const abort = useRef<AbortController | null>(null)
  useEffect(() => () => abort.current?.abort(), [])
  const run = async () => {
    if (busy || !notes.trim()) return
    setBusy(true)
    setText('')
    abort.current = new AbortController()
    try {
      const done = await stream<{ text: string }>(`/works/${work.id}/organize-notes`, { notes }, {
        signal: abort.current.signal,
        onDelta: (d) => setText((t) => t + d),
      })
      if (done?.text) setText(done.text)
    } catch (e) {
      aiError(e, '快写生成', run)
    } finally {
      setBusy(false)
      abort.current = null
    }
  }
  const apply = async () => {
    if (!text.trim() || applying) return
    // 首次空稿直接写入（2 次点击出成稿）；已有段落默认覆盖，仍要用户确认。
    if (work.sections.length > 0 && !(await confirm({ title: '用整理结果覆盖当前正文？', desc: '会按小标题重建大纲与段落，并写入 AI 初稿。现有段落会被替换。', confirmText: '写入正文' }))) return
    setApplying(true)
    try {
      const applied = await post<Work>(`/works/${work.id}/organize-notes/apply`, { markdown: text })
      setWork(applied)
      if (!applied.viewpoint.trim()) {
        const quickViewpoint = quickViewpointFromNotes(notes)
        if (quickViewpoint) {
          try {
            setWork(await patch<Work>(`/works/${work.id}`, { viewpoint: quickViewpoint, base_revision: applied.revision }))
          } catch { /* 观点兜底失败静默降级，已写入的正文不受影响 */ }
        }
      }
      toast.success('已生成大纲并写入正文，现在可逐段修改或生成标题')
      setText('')
      setNotes('')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setApplying(false)
    }
  }
  const modeButton = (m: WritingMode) => (
    <button key={m} type="button" aria-pressed={mode === m}
      data-testid={m === 'quick' ? 'writing-mode-quick' : 'writing-mode-structured'}
      onClick={() => setMode(m)}
      className={cn('cursor-pointer rounded-lg border px-2.5 py-1 text-[12.5px] transition',
        mode === m ? 'border-ink-400 bg-ink-50 font-medium text-ink-800' : 'border-mist-200 text-mist-500 hover:border-mist-300 hover:text-mist-700')}>
      {m === 'quick' ? '⚡ 快写模式' : '📐 结构化深写模式'}
    </button>
  )
  return <Card className="p-4" data-testid="editor-writing-mode">
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-[13px] font-medium text-mist-700">这篇怎么开始</span>
      <Badge tone="ink">双模式</Badge>
      <div role="group" aria-label="写作模式" className="flex flex-wrap items-center gap-1.5">
        {modeButton('quick')}
        {modeButton('structured')}
      </div>
      <span className="ml-auto text-[11.5px] text-mist-400">{mode === 'quick' ? '一句话想法，两步出整篇初稿' : '先定观点，再逐段打磨'}</span>
    </div>
    {mode === 'quick' ? (
      <div className="mt-3 space-y-3">
        <Field label="要点、想法或参考文章" hint="一句话想法、每行一条要点，或直接粘贴参考文章；AI 只整理你给的内容，缺数据处标【待核实】。">
          <Textarea rows={5} value={notes} onChange={(e) => setNotes(e.target.value)} disabled={busy || applying}
            placeholder="例如：想把「每天写 300 字」这件事坚持 30 天，最难的其实不是写，而是开始前的那 5 分钟。" />
        </Field>
        {(busy || text) && (
          <div className="scrollbar-thin max-h-72 overflow-y-auto whitespace-pre-wrap rounded-lg border border-mist-200 bg-mist-50/60 p-3 text-[13.5px] leading-relaxed text-mist-800">
            {text || <span className="text-mist-400">快写中…</span>}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {busy
            ? <Button size="sm" variant="ghost" onClick={() => abort.current?.abort()}>停止生成</Button>
            : text
              ? <>
                <Button size="sm" variant="ghost" disabled={applying} onClick={() => { setText(''); void run() }}>重新生成</Button>
                <Button size="sm" variant="primary" loading={applying} onClick={() => void apply()}>确认并写入正文</Button>
              </>
              : <Button size="sm" variant="primary" disabled={!notes.trim()} icon={<Wand2 className="size-3.5" />} onClick={() => void run()}>一键生成完整初稿</Button>}
          <span className="text-[11.5px] text-mist-400">生成后你还可以逐段修改；写入前不会改动作品。</span>
        </div>
      </div>
    ) : (
      <div className="mt-2">
        <p className="text-[12.5px] leading-relaxed text-mist-500">先写核心观点 → 生成/手写大纲 → 确认大纲 → 逐段精修。下面的观点与大纲入口保持原样。</p>
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => {
            document.getElementById('step-viewpoint')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
            document.querySelector<HTMLTextAreaElement>('[data-testid="viewpoint-input"]')?.focus()
          }}>先写核心观点</Button>
          <Button size="sm" variant="ghost" onClick={() => emitEditor({ type: 'outline' })}>去写大纲</Button>
          <span className="ml-auto text-[11px] text-mist-400">结构化模式不生成批量初稿</span>
        </div>
      </div>
    )}
  </Card>
}

// ---------- 页面 ----------

/** W01 图文卡片形态：左侧卡片步骤 + 中间纸面，和长文编辑器共用同一套桌面外壳。 */
function CardPostEditor({ work, setWork, coordinator }: { work: Work; setWork: (w: Work) => void; coordinator: WorkSaveCoordinator }) {
  const nav = useNavigate()
  const canWrite = useCanWrite()
  const readOnly = work.locked || !canWrite
  const cards = work.cards ?? []
  const images = cards.filter((card) => !!card.image_url).length
  const totalChars = work.sections.reduce((sum, section) => sum + runeLen(section.content_md), 0)
  const steps = [
    { id: 'step-viewpoint', label: '核心观点', done: !!work.viewpoint.trim() },
    { id: 'step-outline', label: '大纲确认', done: !!work.outline_confirmed_at },
    { id: 'step-cards', label: '卡片清单', done: work.sections.length > 0 },
    { id: 'cards-images', label: '逐卡配图', done: work.sections.length > 0 && images === work.sections.length },
    { id: 'submit-check', label: '提交检查', done: work.status !== 'drafting' },
  ]
  const doneCount = steps.filter((step) => step.done).length
  const activeId = work.sections.length > 0 && images < work.sections.length ? 'cards-images' : (!steps[4].done ? 'submit-check' : 'cards-images')
  const go = (id: string) => {
    if (id === 'submit-check') {
      nav(`/works/${work.id}/check`)
      return
    }
    if (id === 'cards-images') {
      document.getElementById('step-cards')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
      return
    }
    document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }
  return (
    <div className="desktop-editor-layout desktop-editor-no-tools">
      <aside className="desktop-editor-steps desktop-card-steps" data-testid="desktop-card-steps">
        <div className="desktop-steps-heading"><span>卡片步骤</span><span className="desktop-steps-count">{doneCount}/{steps.length}</span></div>
        <ol className="mt-1 space-y-0.5">
          {steps.map((step) => (
            <li key={step.id}>
              <a href={`#${step.id}`} data-done={step.done ? '1' : undefined} data-active={step.id === activeId ? '1' : undefined}
                onClick={(e) => { e.preventDefault(); go(step.id) }}
                className={cn('desktop-step-item flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[13.5px] transition',
                  step.id === activeId ? 'bg-ink-50 font-medium text-ink-800' : 'text-mist-600 hover:bg-mist-100 hover:text-mist-900')}>
                {step.done ? <CheckCircle2 className="size-4 text-ink-500" /> : <Circle className={cn('size-4', step.id === activeId ? 'text-ink-400' : 'text-mist-400')} />}
                <span className="flex-1">{step.label}</span>
              </a>
            </li>
          ))}
        </ol>
        <div className="desktop-steps-group text-[11px] font-semibold tracking-wider text-mist-400">卡片目录</div>
        <ol className="mt-1 space-y-0.5">
          {work.sections.map((section, index) => (
            <li key={section.id}>
              <button type="button" onClick={() => document.getElementById(`card-${section.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })}
                className="flex w-full cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-left text-[11px] leading-relaxed text-mist-600 transition hover:bg-mist-100 hover:text-mist-900">
                <span className="shrink-0 font-mono text-[10px] text-mist-400">{String(index + 1).padStart(2, '0')}</span>
                <span className="line-clamp-2 min-w-0">{section.heading || `卡 ${index + 1}`}</span>
              </button>
            </li>
          ))}
        </ol>
        <div className="desktop-reading-meta text-[11.5px] text-mist-500">
          <div className="flex items-baseline justify-between gap-2"><span>卡片规格</span><span>{cards.length}/{work.sections.length}</span></div>
          <div className="flex items-baseline justify-between gap-2"><span>已有配图</span><span>{images}</span></div>
          <div className="flex items-baseline justify-between gap-2"><span>小红书标题</span><span>{runeLen(work.title)}/20 字</span></div>
        </div>
        {!readOnly && <button type="button" className="desktop-next-empty desktop-card-submit" onClick={() => nav(`/works/${work.id}/check`)}>提交检查<ArrowRight className="size-3.5" /></button>}
      </aside>
      <div className="desktop-editor-content">
        <article className="desktop-editor-paper desktop-card-editor-paper space-y-5">
          <div className="desktop-editor-document-meta">
            <span className="desktop-paper-format">{platformLabelOf(work.platform)}·{platformFormatLabel(work.platform, work.content_format)}</span>
            <span>{work.sections.length} 张卡片<span className="desktop-paper-sep">·</span>{totalChars} 字</span>
            {work.outline_confirmed_at && <Badge tone="green" className="desktop-paper-ai">H-03 已确认</Badge>}
          </div>
          <TitleCard work={work} setWork={setWork} readOnly={readOnly} desktopPresentation coordinator={coordinator} />
          <ViewpointCard work={work} setWork={setWork} readOnly={readOnly} />
          <OutlineCard work={work} setWork={setWork} readOnly={readOnly} />
          <CardEditor />
        </article>
      </div>
    </div>
  )
}

export default function Editor() {
  const { work, setWork } = useWork()
  const saveCoordinator = useSaveCoordinator()
  const editor = formatDef(work.platform, work.content_format)?.editor
  if (editor === 'comic') return <ComicEditor />
  if (editor === 'card') return <WorkSaveProvider value={saveCoordinator}><CardPostEditor work={work} setWork={setWork} coordinator={saveCoordinator} /></WorkSaveProvider>
  return <ArticleEditor key={work.id} coordinator={saveCoordinator} />
}

const SIDEBAR_KEY = 'ops.editor.sidebar'
const SIDEBAR_WIDE_QUERY = '(min-width: 1280px)'

/** LazyMount renders a light placeholder until the block comes near the viewport, then keeps it mounted (4.5). */
function sameElementProps(a: React.ReactElement, b: React.ReactElement) {
  if (a.type !== b.type || a.key !== b.key) return false
  const previous = a.props as Record<string, unknown>
  const next = b.props as Record<string, unknown>
  const keys = Object.keys(previous)
  return keys.length === Object.keys(next).length && keys.every(key => Object.is(previous[key], next[key]))
}

// ED-16：段落内容被别处修改后，section prop 必须算"变了"，否则子组件拿旧正文判断"原文在哪"。
function sameSectionProps(a: React.ReactElement, b: React.ReactElement) {
  if (a.type !== b.type || a.key !== b.key) return false
  if ((a.props as { section?: { revision?: number } }).section?.revision !== (b.props as { section?: { revision?: number } }).section?.revision) return false
  return sameElementProps(a, b)
}

const LazyMount = memo(function LazyMount({ id, enabled, children, preview }: { id: string; enabled: boolean; children: React.ReactNode; preview: string }) {
  const [shown, setShown] = useState(!enabled)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (shown || !ref.current) return
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setShown(true) }, { rootMargin: '800px 0px' })
    io.observe(ref.current)
    const show = (e: Event) => {
      const d = (e as CustomEvent<EditorEvent>).detail
      if (d && 'sectionId' in d && d.sectionId === id) setShown(true)
    }
    window.addEventListener('ops:editor', show)
    return () => { io.disconnect(); window.removeEventListener('ops:editor', show) }
  }, [shown, id])
  if (shown) return <>{children}</>
  return (
    <div ref={ref} id={`sec-${id}`} className="min-h-[160px] rounded-xl border border-mist-200/80 bg-white px-5 py-4 text-[14px] leading-relaxed text-mist-400 shadow-card">
      <p className="line-clamp-4 whitespace-pre-wrap">{preview || '（空段落）'}</p>
    </div>
  )
}, (previous, next) => previous.id === next.id && previous.enabled === next.enabled && previous.preview === next.preview &&
  (isValidElement(previous.children) && isValidElement(next.children)
    ? sameSectionProps(previous.children, next.children)
    : previous.children === next.children))

function ArticleEditor({ coordinator }: { coordinator: WorkSaveCoordinator }) {
  const [orderConflict, setOrderConflict] = useState<{ server: Work; mine: Work; ids: string[] } | null>(null)
  const [outlineOpen, setOutlineOpen] = useState(false)
  const { work, setWork, patchWork, refresh, focus, presence, reportSection, reportEditing } = useWork()
  const nav = useNavigate()
  const route = useLocation()
  const canWrite = useCanWrite()
  const prefs = usePrefs()
  const readOnly = work.locked || !canWrite
  const saveStatus = useMemo(createSaveStatus, [])
  // NW-C4：把编辑器的 flushAll 暴露给 WorkLayout（复制/导出在父级触发）。
  useEffect(() => registerWorkFlush(work.id, coordinator.flushAll), [coordinator.flushAll, work.id])
  const positionKey = `ops.editor.position.${work.id}`
  const [position] = useState<{ sectionId?: string; tab?: SidebarTab }>(() => {
    try {
      const value = JSON.parse(localStorage.getItem(positionKey) || '{}')
      const tabs: SidebarTab[] = ['materials', 'copilot', 'polish', 'naturalize', 'readthrough', 'pending', 'comments', 'activity']
      return { sectionId: typeof value?.sectionId === 'string' ? value.sectionId : undefined, tab: tabs.includes(value?.tab) ? value.tab : undefined }
    } catch { return {} }
  })
  const [activeId, setActiveId] = useState<string | null>(null)
  const [resumedSection, setResumedSection] = useState<number | null>(null)
  const selection = useRef('')
  const currentWork = useRef(work)
  currentWork.current = work
  const sectionWork = useMemo(() => ({ id: work.id, platform: work.platform, outline_confirmed_at: work.outline_confirmed_at, account_id: work.account_id, title: work.title }), [work.id, work.platform, work.outline_confirmed_at, work.account_id, work.title])
  const memberCache = useRef(new Map<string, { here: string[]; editing: string[] }>())
  const memberKey = JSON.stringify(presence.map(p => [p.section_id, p.username, !!p.editing]))
  const members = useMemo(() => {
    const grouped = new Map<string, { here: string[]; editing: string[] }>()
    for (const p of presence) {
      if (!p.section_id) continue
      const group = grouped.get(p.section_id) ?? { here: [], editing: [] }
      group.here.push(p.username)
      if (p.editing) group.editing.push(p.username)
      grouped.set(p.section_id, group)
    }
    for (const [id, group] of grouped) {
      const prev = memberCache.current.get(id)
      if (prev && JSON.stringify(prev) === JSON.stringify(group)) grouped.set(id, prev)
    }
    memberCache.current = grouped
    return grouped
  }, [memberKey])
  const fromMention = new URLSearchParams(location.search).has('comment')
  const [sidebar, setSidebar] = useState(() => fromMention || localStorage.getItem(SIDEBAR_KEY) !== '0')
  const [narrowSidebar, setNarrowSidebar] = useState(false)
  const [wide, setWide] = useState(() => window.matchMedia(SIDEBAR_WIDE_QUERY).matches)
  // NW-B3：还没有段落时，素材推荐页只能显示"点一下任意段落"；默认切到副驾驶。
  // 这个默认值只是首屏提示，不写进 position，否则作品后来有了段落也会一直被钉在副驾驶。
  const [sideTab, setSideTab] = useState<SidebarTab>(() => {
    if (fromMention) return 'comments'
    if (position.tab) return position.tab
    return work.sections.length > 0 ? 'materials' : 'copilot'
  })
  const [sideTabPicked, setSideTabPicked] = useState(false)
  const [materialsOpened, setMaterialsOpened] = useState(false)
  const selectSideTab = (tab: SidebarTab) => {
    setSideTab(tab)
    setSideTabPicked(true)
    if (tab === 'materials') setMaterialsOpened(true)
  }
  const lintCounts = useRef<Record<string, number>>({})
  const resumeJobs = useQuery({
    queryKey: ['work-jobs', work.id],
    queryFn: () => get<AIJob[]>(`/ai-jobs?status=active&work_id=${work.id}`),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    select: (list) => Object.fromEntries(list.filter((j) => j.task_type === 'section_draft' && j.section_id).map((j) => [j.section_id!, j.id])),
  })
  const onSave = saveStatus.report
  const onLint = useCallback((id: string, n: number) => { lintCounts.current[id] = n }, [])
  const setWorkStable = setWork
  useEffect(() => {
    const media = window.matchMedia(SIDEBAR_WIDE_QUERY)
    const change = () => {
      setWide(media.matches)
      if (media.matches) setNarrowSidebar(false)
    }
    media.addEventListener('change', change)
    return () => media.removeEventListener('change', change)
  }, [])
  useEffect(() => {
    // 只有用户真正切过 tab 才记住选择；默认值（首屏提示）不落库。
    if (!sideTabPicked) return
    try { localStorage.setItem(positionKey, JSON.stringify({ sectionId: activeId ?? position.sectionId, tab: sideTab })) } catch {}
  }, [positionKey, activeId, sideTab, position.sectionId, sideTabPicked])
  useEffect(() => {
    setResumedSection(null)
    if (route.hash) {
      const t = window.setTimeout(() => document.getElementById(route.hash.slice(1).replace(/^section-/, 'sec-'))?.scrollIntoView({ behavior: 'smooth' }), 300)
      return () => window.clearTimeout(t)
    }
    const index = work.sections.findIndex(s => s.id === (activeId ?? position.sectionId))
    if (index < 0 || !work.outline_confirmed_at) return
    setActiveId(work.sections[index].id)
    setResumedSection(index + 1)
    const t = window.setTimeout(() => scrollToSection(work.sections[index].id), 300)
    return () => window.clearTimeout(t)
  }, [route.hash])
  const toggleSidebar = (v: boolean) => {
    if (wide) {
      setSidebar(v)
      localStorage.setItem(SIDEBAR_KEY, v ? '1' : '0')
    } else setNarrowSidebar(v)
    if (v && sideTab === 'materials') setMaterialsOpened(true)
  }
  useEditorEvents((e) => {
    if (e.type === 'sidebar') selectSideTab(e.tab)
    if (e.type === 'comment') setSideTab('comments')
    if (e.type === 'sidebar' || e.type === 'comment') toggleSidebar(true)
    if (e.type === 'outline') setOutlineOpen(true)
  })
  const onActive = useCallback((id: string, sel: string) => {
    setActiveId(id)
    selection.current = sel
    emitEditor({ type: 'selection', text: sel })
    reportSection(id)
  }, [reportSection])

  const upload = useCallback(async (f: File): Promise<Asset | null> => {
    const fd = new FormData()
    fd.append('file', f)
    try {
      const res = await rawRequest('POST', `/works/${work.id}/assets`, fd)
      const a = (await res.json()) as Asset
      patchWork((w) => ({ assets: [...w.assets, a] }))
      return a
    } catch (e) {
      toast.error(`${f.name}：${errorMessage(e)}`)
      return null
    }
  }, [work.id, patchWork])
  // FR-CX-11：粘贴/拖拽入库按本作品 sha256 去重；复用时不重复加入图片列表。
  const uploadPasted = useCallback(async (f: File): Promise<Asset | null> => {
    const fd = new FormData()
    fd.append('file', f)
    try {
      const res = await rawRequest('POST', `/works/${work.id}/assets?dedupe=sha256`, fd)
      const a = (await res.json()) as Asset
      patchWork((w) => (w.assets.some((item) => item.id === a.id) ? {} : { assets: [...w.assets, a] }))
      return a
    } catch (e) {
      toast.error(`${f.name}：${errorMessage(e)}`)
      return null
    }
  }, [work.id, patchWork])
  const addSection = async () => {
    try {
      setWork(await post<Work>(`/works/${work.id}/sections`, { heading: '' }))
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  const moveSection = useCallback(async (id: string, d: number) => {
    const before = currentWork.current
    const sections = [...before.sections]
    const i = sections.findIndex(s => s.id === id)
    const j = i + d
    ;[sections[i], sections[j]] = [sections[j], sections[i]]
    setWork({ ...before, sections })
    try {
      setWork(await put<Work>(`/works/${before.id}/sections/order`, { ids: sections.map((s) => s.id), base_revision: before.revision }))
    } catch (e) {
      setWork(before)
      if (e instanceof ApiError && e.code === 'version_conflict') setOrderConflict({ server: (e.detail as { server: Work }).server, mine: { ...before, sections }, ids: sections.map(s => s.id) })
      else toast.error(errorMessage(e))
    }
  }, [setWork])
  // 删除不再二次确认，改为可撤销（4.3 撤销体系）。
  const removeSection = useCallback(async (id: string) => {
    const n = currentWork.current.sections.findIndex((x) => x.id === id) + 1
    try {
      setWork(await del<Work>(`/sections/${id}`))
      toast(`已删除第 ${n} 段`, {
        duration: 10_000,
        action: {
          label: '撤销',
          onClick: async () => {
            try {
              setWork(await post<Work>(`/sections/${id}/restore`))
            } catch (e) {
              toast.error(errorMessage(e))
            }
          },
        },
      })
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }, [setWork])
  const drafted = work.sections.filter((s) => s.content_md.trim()).length
  const emptySections = work.sections.filter((s) => !s.content_md.trim())
  const allDrafted = !readOnly && !!work.outline_confirmed_at && work.sections.length > 0 && emptySections.length === 0
  const totalChars = work.sections.reduce((n, s) => n + runeLen(s.content_md.replace(/[#>*_`[\]()!-]/g, '')), 0)
  const target = work.target_chars ?? 0
  const pendingAll = usePendingSections(work.sections)
  const toutiao = work.platform === 'toutiao'
  const internalNameOnly = formatDef(work.platform, work.content_format)?.workflow === 'dynamic'
  // NW-B4：微头条不发布标题，内部名称不应成为第 4 步的完成条件。
  const titleDone = internalNameOnly || !!work.title.trim()
  const imagesDone = work.platform === 'wechat_mp' ? !!work.cover_asset_id : toutiao || work.assets.length > 0
  // ED-05：步骤定义与当前项判定收敛到 work-progress.ts，页头流程条共用同一判定。
  const steps = creationSteps(work, internalNameOnly)
  const activeStep = activeCreationStep(steps)
  const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  const jumpNextEmpty = (afterId?: string, focusDraft = false) => {
    const go = (id: string) => {
      scrollTo(`sec-${id}`)
      if (focusDraft) {
        // 首次事件唤醒 LazyMount，渲染后再次把焦点交给单段按钮。
        emitEditor({ type: 'focus-draft', sectionId: id })
        window.setTimeout(() => emitEditor({ type: 'focus-draft', sectionId: id }), 100)
      }
    }
    const list = work.sections
    const isEmpty = (s: (typeof list)[number]) => s.id !== afterId && !s.content_md.trim()
    const last = list[list.length - 1]
    if (!afterId && prefs.write_ending_first && last && isEmpty(last) && list.length > 1) {
      go(last.id)
      return true
    }
    const start = afterId ? list.findIndex((s) => s.id === afterId) + 1 : 0
    const next = list.slice(Math.max(0, start)).find(isEmpty) ?? list.find(isEmpty)
    if (next) {
      go(next.id)
      return true
    }
    return false
  }
  const onOutlineConfirmed = () => {
    window.setTimeout(() => scrollTo('step-sections'), 80)
  }
  const draftedAction = useRef<(sectionId: string) => void>(() => {})
  draftedAction.current = (sectionId: string) => {
    if (!prefs.auto_jump_next_empty) return
    window.setTimeout(() => {
      if (jumpNextEmpty(sectionId, true)) toast.message('已聚焦下一段起草按钮，按 Ctrl/⌘+Enter 起草这一段')
    }, 120)
  }
  const onDrafted = useCallback((id: string) => draftedAction.current(id), [])
  // F8：跳到下一处待核实并打开处理面板（EX-E-04）。
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key !== 'F8' || readOnly) return
      e.preventDefault()
      if (!pendingAll.length) return toast.message('没有待核实的地方了')
      const cur = work.sections.findIndex((s) => s.id === activeId)
      const next = pendingAll.find(({ s }) => work.sections.indexOf(s) > cur) ?? pendingAll[0]
      scrollToSection(next.s.id)
      emitEditor({ type: 'open-pending', sectionId: next.s.id, index: next.p.index })
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  })
  const gotoSection = (id: string) => {
    scrollToSection(id)
    window.setTimeout(() => emitEditor({ type: 'focus', sectionId: id }), 250)
  }
  useWorkCmd((c) => c.cmd === 'goto' && gotoSection(c.sectionId))
  const saveVersion = async () => {
    const wait: Promise<unknown>[] = []
    emitEditor({ type: 'flush', wait })
    try {
      await coordinator.flushAll()
      await Promise.all(wait)
      await post(`/works/${work.id}/versions`)
      toast.success('已保存，并留了一个手动版本')
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  // 编辑器快捷键（10 文档 9.1）：Ctrl+S 保存版本、Ctrl+J 副驾驶、Alt+↑/↓ 切段、Alt+N 下一段空稿。
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const mod = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey
      if (mod && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (!readOnly) void saveVersion()
        return
      }
      if (mod && e.key.toLowerCase() === 'j') {
        e.preventDefault()
        if (wide ? showSidebar && sideTab === 'copilot' : narrowSidebar && sideTab === 'copilot') toggleSidebar(false)
        else {
          setSideTab('copilot')
          setSideTabPicked(true)
          toggleSidebar(true)
        }
        return
      }
      if (!e.altKey || e.ctrlKey || e.metaKey || !work.sections.length) return
      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault()
        const cur = work.sections.findIndex((s) => s.id === activeId)
        const next = cur < 0 ? 0 : Math.min(work.sections.length - 1, Math.max(0, cur + (e.key === 'ArrowUp' ? -1 : 1)))
        gotoSection(work.sections[next].id)
      } else if (e.key.toLowerCase() === 'n' || e.code === 'KeyN') {
        e.preventDefault()
        const list = work.sections
        const start = list.findIndex((s) => s.id === activeId) + 1
        const next = list.slice(start).find((s) => !s.content_md.trim()) ?? list.find((s) => s.id !== activeId && !s.content_md.trim())
        if (next) gotoSection(next.id)
        else toast.message('没有空段落了')
      }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  })
  // 检查前预检（EX-H-03）：只提醒，可以继续。先把观点/标题的本地缓冲落库，避免检查读到旧内容。
  const toCheck = async () => {
    try {
      await coordinator.flushAll()
    } catch (e) {
      toast.error(errorMessage(e))
      return
    }
    let lintTotal = Object.values(lintCounts.current).reduce((a, b) => a + b, 0)
    const body = work.sections.map((s) => s.content_md).join('\n\n')
    if (body.trim()) {
      try {
        const r = await post<{ hits: LintHit[] }>(`/works/${work.id}/lint`, { text: body })
        lintTotal = r.hits.filter((h) => h.category !== 'pending').length
      } catch { /* 预检失败不拦提交 */ }
    }
    const parts: string[] = []
    if (pendingAll.length) parts.push(`${pendingAll.length} 处待核实`)
    if (lintTotal) parts.push(`${lintTotal} 处敏感词或极限词提示`)
    if (parts.length && !(await confirm({ title: `还有 ${parts.join('、')}`, desc: '建议先处理再提交检查；也可以继续，检查页会逐项列出。', confirmText: '继续提交检查', cancelText: '先去处理' }))) {
      if (pendingAll.length) emitEditor({ type: 'sidebar', tab: 'pending' })
      return
    }
    nav(`/works/${work.id}/check?start=1`)
  }
  const remainHints: string[] = []
  if (work.outline_confirmed_at && emptySections.length > 0) remainHints.push(`还差 ${emptySections.length} 段未起草`)
  if (pendingAll.length > 0) remainHints.push(`${pendingAll.length} 处待核实（F8 逐个处理）`)
  if (work.outline_confirmed_at && drafted > 0 && !titleDone) remainHints.push('标题未定')
  if (work.outline_confirmed_at && drafted > 0 && !imagesDone) {
    remainHints.push(work.platform === 'wechat_mp' ? '封面未设' : '图片未加')
  }
  const activeIdx = work.sections.findIndex((s) => s.id === activeId)
  const active = activeIdx >= 0 ? work.sections[activeIdx] : null
  const showSidebar = sidebar && !focus
  const desktopPresentation = document.documentElement.dataset.presentation === 'ops-creative-desktop'
  const isBlankStart = !work.outline_confirmed_at && work.sections.length === 0

  return (
    <WorkSaveProvider value={coordinator}>
    <div
      className={cn('mx-auto flex w-full gap-6 px-4 py-6 sm:px-6 sm:py-8 xl:gap-8', focus ? 'max-w-[860px]' : showSidebar ? 'max-w-[1600px]' : 'max-w-[1280px] 2xl:max-w-[1480px]', desktopPresentation && 'desktop-editor-layout', desktopPresentation && !showSidebar && 'desktop-editor-no-tools', desktopPresentation && focus && 'desktop-editor-focus')}
      data-testid={desktopPresentation ? 'desktop-editor-layout' : undefined}
    >
      {!readOnly && <WorkHeaderAction>
        <Button className="desktop-work-check" size="sm" variant="primary" onClick={toCheck} disabled={drafted === 0} icon={desktopPresentation ? <ArrowRight className="size-4" /> : <PenLine className="size-4" />}>
          {desktopPresentation ? '去检查' : work.platform === 'wechat_mp' ? '排版并检查' : '提交检查'}
        </Button>
      </WorkHeaderAction>}
      {!focus && (
        <aside className={cn('sticky top-24 hidden h-fit w-52 shrink-0 lg:block', desktopPresentation && 'desktop-editor-steps')}
          data-testid={desktopPresentation ? 'desktop-editor-steps' : undefined}>
          <div className="desktop-steps-heading" title="这是内容进度；内容写完后，页头流程条会接着显示发布进度">
            <span>创作步骤</span>
            <span className="desktop-steps-count" data-testid="creation-progress">
              {creationProgress(steps).done}/{creationProgress(steps).total}
            </span>
          </div>
          <ol className="space-y-0.5">
            {steps.map((s) => (
              <li key={s.id}>
                <a href={`#${s.id}`} onClick={(e) => { e.preventDefault(); if (desktopPresentation && s.id === 'step-outline') setOutlineOpen(true); else scrollTo(s.id) }}
                  data-done={s.done ? '1' : undefined} data-active={s.id === activeStep ? '1' : undefined}
                  className={cn(
                    'desktop-step-item flex items-center gap-2.5 rounded-md px-2 py-1.5 text-[13.5px] transition',
                    s.id === activeStep ? 'bg-ink-50 font-medium text-ink-800' : 'text-mist-600 hover:bg-mist-100 hover:text-mist-900',
                  )}>
                  {s.done ? <CheckCircle2 className="size-4 text-ink-500" /> : <Circle className={cn('size-4', s.id === activeStep ? 'text-ink-400' : 'text-mist-400')} />}
                  <span className="flex-1">{s.label}</span>
                  {s.extra && <span className="font-mono text-xs text-mist-400">{s.extra}</span>}
                </a>
              </li>
            ))}
          </ol>
          {work.sections.length > 0 && <>
            <div className="desktop-steps-group text-[11px] font-semibold tracking-wider text-mist-400">文档目录</div>
            <ol className="mt-1 space-y-0.5">
              {work.sections.map((section, index) => (
                <li key={section.id}>
                  <button type="button" onClick={() => { setActiveId(section.id); scrollTo(`sec-${section.id}`) }}
                    className="flex w-full cursor-pointer items-start gap-2 rounded-md px-2 py-1.5 text-left text-[11px] leading-relaxed text-mist-600 transition hover:bg-mist-100 hover:text-mist-900">
                    <span className="shrink-0 font-mono text-[10px] text-mist-400">{String(index + 1).padStart(2, '0')}</span>
                    <span className="line-clamp-2 min-w-0">{section.heading || `第 ${index + 1} 段`}</span>
                  </button>
                </li>
              ))}
            </ol>
          </>}
          {work.sections.length === 0 && <>
            <div className="desktop-steps-group text-[11px] font-semibold tracking-wider text-mist-400">文档目录</div>
            <p className="desktop-toc-empty px-2 py-1 text-[10.5px] leading-relaxed text-mist-400">大纲确认后逐段起草</p>
          </>}
          <div className="desktop-editor-properties-nav">
            <button type="button" onClick={() => window.dispatchEvent(new Event('ops:viewpoint-properties'))}>作品属性与关系</button>
            <button type="button" onClick={() => window.dispatchEvent(new Event('ops:title-properties'))}>标题、摘要与配图</button>
          </div>
          <div className="desktop-steps-group desktop-reading-meta text-[11.5px] text-mist-500">
            {/* 字数已经在编辑器底部条常驻显示，这里只说「读完要多久」和「离目标还差多少」。 */}
            <div className="flex items-baseline justify-between gap-2">
              <span>阅读时长</span>
              <span>约 {Math.max(1, Math.ceil(totalChars / 400))} 分钟</span>
            </div>
            {target > 0 && <div className="mt-1 flex items-baseline justify-between gap-2">
              <span>目标字数</span>
              <span>{totalChars} / {target}</span>
            </div>}
            {target > 0 && (
              <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-mist-100">
                <div className={cn('h-full rounded-full transition-all', totalChars >= target ? 'bg-ink-500' : 'bg-gamboge-400')} style={{ width: `${Math.min(100, (totalChars / target) * 100)}%` }} />
              </div>
            )}
            {target > 0 && <div className="mt-1 text-[10.5px]">剩余约 {Math.max(0, target - totalChars)} 字</div>}
            {remainHints.length > 0 && (
              <ul className="desktop-remain-list mt-1.5 space-y-1 text-[10.5px] leading-relaxed text-mist-500">
                {remainHints.map((h) => <li key={h}>· {h}</li>)}
              </ul>
            )}
          </div>
          {!readOnly && emptySections.length > 0 && work.outline_confirmed_at && (
            <Button size="sm" variant="secondary" className="desktop-next-empty mt-2.5 w-full" onClick={() => jumpNextEmpty()}>下一段空稿</Button>
          )}
          {!readOnly && work.sections.length === 0 && (
            <Button size="sm" variant="secondary" className="desktop-next-empty mt-2.5 w-full" onClick={() => void addSection()}>下一段空稿<ArrowRight className="size-3.5" /></Button>
          )}
          {allDrafted && (
            <div className="mt-2.5 rounded-lg border border-ink-100 bg-ink-50/60 p-2.5 text-[12px] text-ink-800">
              <div className="font-medium">全文已起草，进入修改阶段</div>
              <div className="mt-0.5 text-mist-500">先通读看衔接，再体检挑表达问题。</div>
              <div className="mt-2 flex gap-1.5">
                <Button size="sm" variant="secondary" className="flex-1" icon={<BookOpenCheck className="size-3.5" />} onClick={() => emitEditor({ type: 'sidebar', tab: 'readthrough' })}>通读整篇</Button>
                <Button size="sm" variant="ghost" className="flex-1" icon={<Stethoscope className="size-3.5" />} onClick={() => emitEditor({ type: 'sidebar', tab: 'polish' })}>表达体检</Button>
              </div>
            </div>
          )}        </aside>
      )}

      <div className={cn('min-w-0 flex-1 space-y-5', desktopPresentation && 'desktop-editor-content')}
        data-testid={desktopPresentation ? 'desktop-editor-content' : undefined}>
        {resumedSection !== null && !desktopPresentation && <Notice tone="ink" className="fixed bottom-6 left-1/2 z-40 -translate-x-1/2 shadow-pop"><div className="flex items-center gap-3">
          <span>已回到上次编辑的第 {resumedSection} 段</span>
          <Button size="sm" variant="ghost" className="ml-auto" aria-label="关闭位置提示" onClick={() => setResumedSection(null)} icon={<X className="size-3.5" />} />
        </div></Notice>}
        {focus && (
          <div className="flex items-center gap-3 text-[12px] text-mist-500">
            <span>专注模式 · F11 退出</span>
            {!work.outline_confirmed_at && !readOnly && <Button size="sm" variant="human" onClick={() => setOutlineOpen(true)}>确认大纲后起草</Button>}
            {/* NW-C5：专注模式看不到左栏，保存状态要在这里也可见。 */}
            <SaveStatus store={saveStatus} />
            <span className="ml-auto">{totalChars} 字{target ? ` / ${target}` : ''}</span>
            {target > 0 && <div className="h-1 w-32 overflow-hidden rounded-full bg-mist-100"><div className="h-full bg-ink-500" style={{ width: `${Math.min(100, (totalChars / target) * 100)}%` }} /></div>}
          </div>
        )}
        {!focus && !desktopPresentation && <OrganizeNotesCard work={work} setWork={setWorkStable} readOnly={readOnly} />}
        {!focus && desktopPresentation && <OrganizeNotesCard work={work} setWork={setWorkStable} readOnly={readOnly} desktopPresentation />}
        {/* OPT-U02：空稿首屏显式化双模式；观点卡、大纲入口与 H-03 闸门一律保留在下方。 */}
        {!focus && !readOnly && isBlankStart && !desktopPresentation && <QuickDraftModeCard work={work} setWork={setWorkStable} />}
        <article className={desktopPresentation ? cn('desktop-editor-paper space-y-5', isBlankStart && 'desktop-editor-blank') : 'contents'}>
        {resumedSection !== null && desktopPresentation && <div className="desktop-resume-notice" data-testid="resume-notice">
          <span>已回到上次编辑的第 {resumedSection} 段 · 上次页签：{{ materials: '素材', copilot: '副驾驶', pending: '待核实', readthrough: '通读', polish: '体检', naturalize: '去AI腔', comments: '批注', activity: '动态' }[sideTab] ?? '素材'}</span>
          <button type="button" aria-label="关闭位置提示" onClick={() => setResumedSection(null)}>×</button>
        </div>}
        {!focus && !readOnly && isBlankStart && desktopPresentation && (
          <div className="desktop-empty-start">
            <div className="desktop-empty-start-head">
              <span className="desktop-paper-format">空稿</span>
              <strong>还没有段落</strong>
              <span>可先写观点，也可从大纲开始</span>
            </div>
            <QuickDraftModeCard work={work} setWork={setWorkStable} />
          </div>
        )}
        {!focus && desktopPresentation && !isBlankStart && <div className="desktop-editor-document-meta">
          <span className="desktop-paper-format">{platformLabelOf(work.platform)}·{platformFormatLabel(work.platform, work.content_format)}</span>
          <span>第 {work.revision} 版<span className="desktop-paper-sep">·</span>约 {Math.max(1, Math.ceil(totalChars / 400))} 分钟阅读</span>
          {!readOnly && <Badge tone="green" className="desktop-paper-ai">AI 初稿 · 可编辑</Badge>}
        </div>}
        {desktopPresentation && !isBlankStart && <TitleCard work={work} setWork={setWorkStable} readOnly={readOnly} desktopPresentation hidden={focus} coordinator={coordinator} />}
        {desktopPresentation && isBlankStart && (
          <HumanGate code="H-02" action={!readOnly ? <Button size="sm" variant="secondary" onClick={() => {
            document.getElementById('step-viewpoint')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
            document.querySelector<HTMLTextAreaElement>('[data-testid="viewpoint-input"]')?.focus()
          }}>写核心观点</Button> : undefined}>
            观点卡为空时不能生成大纲或起草；可以先把一句话写进下面。
          </HumanGate>
        )}
        <ViewpointCard work={work} setWork={setWorkStable} readOnly={readOnly} desktopPresentation={desktopPresentation} loadMaterials={materialsOpened && showSidebar && sideTab === 'materials'} hidden={focus} />
        {desktopPresentation && <DesktopOutlineSummary work={work} onOpen={() => setOutlineOpen(true)} readOnly={readOnly} />}
        {desktopPresentation && isBlankStart && (
          <HumanGate code="H-03" className="desktop-empty-h03" action={!readOnly ? <Button size="sm" variant="human" onClick={() => setOutlineOpen(true)}>去写大纲</Button> : undefined}>
            确认大纲后才能逐段起稿；确认动作由你完成，系统不会自动替你确认。
          </HumanGate>
        )}
        {!desktopPresentation && <OutlineCard work={work} setWork={setWorkStable} readOnly={readOnly} onConfirmed={onOutlineConfirmed} hidden={focus} />}
        <section id="step-sections" className="scroll-mt-24 space-y-4">
          <div className={cn('desktop-section-heading-row flex flex-wrap items-center gap-2 pt-2', desktopPresentation && isBlankStart && 'hidden')}>
            <h2 className="font-display text-[17px] font-bold text-mist-900">正文</h2>
            <span className="text-xs text-mist-400">{drafted}/{work.sections.length} 段已起草 · 没有批量起草</span>
            {!readOnly && emptySections.length > 0 && work.outline_confirmed_at && (
              <Button size="sm" variant="ghost" className="ml-auto" onClick={() => jumpNextEmpty()}>跳到下一段空稿（{emptySections.length}）</Button>
            )}
            {allDrafted && (
              <Button size="sm" variant="ghost" className="ml-auto" icon={<BookOpenCheck className="size-3.5" />} onClick={() => emitEditor({ type: 'sidebar', tab: 'readthrough' })}>全文已起草，去通读</Button>
            )}
          </div>
          {canWrite && work.platform === 'wechat_mp' && <RenderSyntaxCheck work={work} setWork={setWorkStable} coordinator={coordinator} />}
          {!work.outline_confirmed_at && !(desktopPresentation && isBlankStart) ? (
            <HumanGate code="H-03" action={!readOnly ? <Button size="sm" variant="human" onClick={() => desktopPresentation ? setOutlineOpen(true) : scrollTo('step-outline')}>{work.outline.length ? '去确认大纲' : '去写大纲'}</Button> : undefined}>
              {isBlankStart && desktopPresentation ? '确认大纲后才能逐段起稿；确认动作由你完成，系统不会自动替你确认。' : '确认大纲后，这里会按大纲生成段落块，然后你可以逐段起草和修改。'}
            </HumanGate>
          ) : (
            <>
              {work.sections.map((s, i) => (
                <LazyMount key={s.id} id={s.id} enabled={work.sections.length > 30 && i > 3} preview={s.content_md}>
                <SectionBlock key={s.id} section={s} index={i} total={work.sections.length} work={sectionWork} prefs={prefs} patchWork={patchWork} setWork={setWorkStable}
                  refresh={refresh} readOnly={readOnly} dim={focus && activeIdx >= 0 && Math.abs(i - activeIdx) > 1}
                  desktopPresentation={desktopPresentation}
                  active={desktopPresentation && (activeId === s.id || (!activeId && i === 0))}
                  othersHere={members.get(s.id)?.here}
                  othersEditing={members.get(s.id)?.editing} onEditing={reportEditing}
                  onSave={onSave} onMove={moveSection} onRemove={removeSection} onUploadImage={upload} onPasteImage={uploadPasted} onDrafted={onDrafted}
                  onActive={onActive} onLint={onLint} resumeJob={resumeJobs.data?.[s.id]} />
                </LazyMount>
              ))}
              {!readOnly && (
                <button type="button" onClick={addSection} className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border-2 border-dashed border-mist-200 py-3 text-[13px] text-mist-500 transition hover:border-ink-300 hover:text-ink-600">
                  <Plus className="size-4" />新增段落
                </button>
              )}
            </>
          )}
        </section>
        {!desktopPresentation && <TitleCard work={work} setWork={setWorkStable} readOnly={readOnly} hidden={focus} coordinator={coordinator} />}
        <ImagesCard work={work} setWork={setWorkStable} readOnly={readOnly} upload={upload} hidden={focus} />
        {work.platform === 'xhs' && <VisualPlanPanel work={work} canWrite={!readOnly} />}
        {formatDef(work.platform, work.content_format)?.family === 'video' && (
          <>
            {/* UINT-W3：D-01 视频形态下的「媒体资产 / 分镜」面板壳（视频形态当前为 planned，可达后生效）。 */}
            <VideoAssetsPanel work={work} canWrite={!readOnly} />
            <BeatsEditor work={work} canWrite={!readOnly} />
          </>
        )}
        <ContentConversionPanel work={work} canWrite={!readOnly} />
        {/* UINT-W6 接线：D-05 视频形态跨平台派生（派生建议 / 脚本互转预览 / 切片清单 / 同题复盘只读）。 */}
        <VideoDerivePanel work={work} canWrite={!readOnly} />
        {work.platform === 'wechat_mp' && desktopPresentation && <div className="desktop-paper-build"><BuildPanel work={work} coordinator={coordinator} setWork={setWorkStable} canWrite={!readOnly} /></div>}
        {desktopPresentation && <div className="desktop-paper-foot">作品末页 · 每个段落独立保存 · 上次保存 {new Date(work.updated_at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</div>}
        </article>
        {work.platform === 'wechat_mp' && !desktopPresentation && <BuildPanel work={work} coordinator={coordinator} setWork={setWorkStable} canWrite={!readOnly} />}
        {work.locked && <Notice tone="gray">作品已发布，当前为只读模式。</Notice>}
      </div>

      {showSidebar && (
        <aside className={cn('sticky top-20 hidden h-[calc(100vh-6.5rem)] w-[320px] shrink-0 overflow-hidden rounded-xl border border-mist-200 bg-white shadow-card xl:block 2xl:w-[360px]', desktopPresentation && 'desktop-editor-tools')}
          data-testid={desktopPresentation ? 'desktop-editor-tools' : undefined}>
          <SelectedSidebar work={work} setWork={setWorkStable} active={active} selectionRef={selection} tab={sideTab} onTab={selectSideTab} onClose={() => toggleSidebar(false)} />
        </aside>
      )}
      {desktopPresentation && canWrite && <footer className="desktop-editor-bottom" data-testid="desktop-editor-bottom">
        <span>{totalChars} 字 · {work.sections.length} 个段落</span>
        <span className="desktop-editor-bottom-meta">
          <SaveStatus store={saveStatus} compact />
          <button type="button" onClick={() => toggleSidebar(!sidebar)}>作品工具</button>
        </span>
      </footer>}
      {desktopPresentation && <Dialog open={outlineOpen} onClose={() => setOutlineOpen(false)} title={work.outline_confirmed_at ? '已确认大纲' : '生成与确认大纲'} desc={work.outline_confirmed_at ? '大纲由你确认；修改后，段落内容仍逐项编辑。' : '先生成或手动编写大纲，确认后才能逐段起稿。'} width="max-w-3xl">
        <OutlineCard work={work} setWork={setWorkStable} readOnly={readOnly} onConfirmed={() => setOutlineOpen(false)} />
      </Dialog>}
      {!focus && !showSidebar && (
        <button type="button" onClick={() => toggleSidebar(true)} title="打开助手侧栏：素材推荐、副驾驶、体检、待核实、批注、动态"
          className="fixed right-4 top-1/2 z-20 hidden -translate-y-1/2 cursor-pointer flex-col items-center gap-1 rounded-xl border border-mist-200 bg-white px-2 py-3 text-[11px] text-mist-500 shadow-pop transition hover:text-ink-700 xl:flex">
          <PanelRightOpen className="size-4" />助手
          {pendingAll.length > 0 && <span className="rounded-full bg-gamboge-400 px-1 text-[10px] font-bold text-mist-900">{pendingAll.length}</span>}
        </button>
      )}
      {!focus && (
        <button type="button" onClick={() => toggleSidebar(true)} aria-label="打开助手工具"
          className="fixed right-4 top-1/2 z-20 flex -translate-y-1/2 cursor-pointer flex-col items-center gap-1 rounded-xl border border-mist-200 bg-white px-2 py-3 text-[11px] text-mist-500 shadow-pop transition hover:text-ink-700 xl:hidden">
          <PanelRightOpen className="size-4" />助手
          {pendingAll.length > 0 && <span className="rounded-full bg-gamboge-400 px-1 text-[10px] font-bold text-mist-900">{pendingAll.length}</span>}
        </button>
      )}
      <Drawer open={!wide && narrowSidebar && !focus} onClose={() => toggleSidebar(false)} title="作品工具" desc="素材、修改与协作工具">
        <div className="-mx-6 -my-5 h-full">
          <SelectedSidebar work={work} setWork={setWorkStable} active={active} selectionRef={selection} tab={sideTab} onTab={selectSideTab} onClose={() => toggleSidebar(false)} />
        </div>
      </Drawer>
      {orderConflict && <WorkConflictDialog server={orderConflict.server} mine={orderConflict.mine} onClose={() => setOrderConflict(null)} onResolve={async keepMine => {
        if (!keepMine) { setWork(orderConflict.server); setOrderConflict(null); return }
        try { setWork(await put<Work>(`/works/${work.id}/sections/order`, { ids: orderConflict.ids, base_revision: orderConflict.server.revision })); setOrderConflict(null) }
        catch (e) {
          if (e instanceof ApiError && e.code === 'version_conflict') setOrderConflict({ ...orderConflict, server: (e.detail as { server: Work }).server })
          else toast.error(errorMessage(e))
        }
      }} />}
    </div>
    </WorkSaveProvider>
  )
}

