import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, CalendarDays, Check, ChevronDown, ChevronUp, Copy, Download, GitBranch, History, Layers, Lock, Maximize2, Minimize2, RotateCcw, Save, Star, Wand2 } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Link, NavLink, Outlet, useLocation, useNavigate, useOutletContext, useParams } from 'react-router-dom'
import { toast } from 'sonner'
import { DeriveDialog } from '@/components/derive'
import { PublishManifestPanel } from '@/components/publish-manifest'
import { confirm, Dialog, Drawer } from '@/components/dialog'
import { Badge, Button, cn, Field, Input, MoreMenu, Notice, PageLoading, platformFormatLabel, platformLabelOf, PlatformMark, Select, StatusBadge, Switch } from '@/components/ui'
import { formatDef } from '../../../shared/platform-registry'
import { FormOrchestrationDialog } from './FormOrchestration'
import { ApiError, del, errorMessage, get, patch, post } from '@/lib/api'
import { apiBase } from '@/lib/api-base'
import { fmtTime } from '@/lib/format'
import { isEnterWithoutComposition } from '@/lib/keyboard'
import { currentWorkQueryKey, rememberAccount, useCanWrite, useMe } from '@/lib/session'
import { DESKTOP_LEAVE_GUARD_REQUEST } from '@/lib/desktop-settings'
import type { CreationTemplate, Platform, PlatformWorkMirror, StarItem, Work, WorkspaceMember, WorkStatus } from '@/lib/types'
import { rememberRecent, useCustomTheme, usePrefs, useWorkCmd } from '@/lib/v3'
import { usePageVisible } from '@/lib/visibility'
import { emitEditor } from './editor-tools'
import { flushWork } from './work-save'
import { contentReady, creationSteps } from './work-progress'

export interface WorkCtx {
  work: Work
  setWork: (w: Work) => void
  patchWork: (p: Partial<Work> | ((w: Work) => Partial<Work>)) => void
  refresh: () => Promise<unknown>
  focus: boolean
  setFocus: (v: boolean) => void
  presence: Presence[]
  reportSection: (id: string | null) => void
  reportEditing: (id: string) => void
}
export const useWork = () => useOutletContext<WorkCtx>()

// ED-04/ED-03：作品当前状态对应的下一步。三个编辑器与预览页共用同一套判断。
export function nextStepFor(status: Work['status'], wechat: boolean): { to: string; label: string } | null {
  switch (status) {
    case 'drafting': return { to: 'check', label: '去检查' }
    case 'checking': return { to: 'check', label: '继续检查' }
    case 'ready': return { to: wechat ? 'push' : 'pack', label: wechat ? '去写入草稿箱' : '生成发布包' }
    case 'pushed': return { to: 'push', label: '去回填' }
    case 'packed': return { to: 'pack', label: '去回填' }
    case 'reviewing': return { to: 'check', label: '去审阅' }
    default: return null
  }
}

function markdownForWork(work: Work, origin: string) {
  const blocks = [`# ${work.title.trim() || '未命名作品'}`]
  if (work.platform === 'toutiao') {
    blocks.push(`> ${platformLabelOf(work.platform)} · ${platformFormatLabel(work.platform, work.content_format)}${formatDef(work.platform, work.content_format)?.workflow === 'dynamic' ? '；系统存档，内部名称与段落标题不作为发布正文' : ''}`)
  }
  for (const section of work.sections) {
    if (section.heading.trim()) blocks.push(`## ${section.heading.trim()}`)
    const body = section.content_md.replace(/(!\[[^\]]*\]\()\/api\/v1\/assets\/([^\s)]+)(\))/g,
      (_match, imageStart: string, path: string, close: string) => `${imageStart}${origin}/api/v1/assets/${path}${close}`)
    if (body.trim()) blocks.push(body)
  }
  return `${blocks.join('\n\n')}\n`
}

function changedMiddle(before: string, after: string) {
  const left = before.split(/\r?\n/)
  const right = after.split(/\r?\n/)
  let start = 0
  while (start < left.length && start < right.length && left[start] === right[start]) start++
  let leftEnd = left.length
  let rightEnd = right.length
  while (leftEnd > start && rightEnd > start && left[leftEnd - 1] === right[rightEnd - 1]) {
    leftEnd--
    rightEnd--
  }
  return { source: left.slice(start, leftEnd).join('\n'), local: right.slice(start, rightEnd).join('\n') }
}

const W00_CSS = `
html.w00-page, body.w00-page-body { overflow: hidden; }
html.w00-page main { overflow-y: hidden; }
html[data-presentation='ops-creative-desktop'] .w00-work-layout.desktop-work-layout {
  height: calc(100% - 30px);
  max-height: calc(100% - 30px);
  margin: 14px 32px 16px;
  border: 0;
  border-radius: 0;
  background: var(--ops-surface);
  box-shadow: none;
}
html[data-presentation='ops-creative-desktop'] .w00-workbar.desktop-workbar {
  padding: 0;
  background: var(--ops-surface);
}
html[data-presentation='ops-creative-desktop'] .w00-work-layout .w00-workbar > .w00-page-head {
  display: block;
  width: 100%;
  height: auto !important;
  min-height: 0 !important;
  margin: 0 !important;
  padding: 21px 20px 0 !important;
}
.w00-head-main { min-width: 0; }
.w00-eyebrow {
  display: flex;
  min-height: 26px;
  align-items: center;
  gap: 6px;
  color: var(--ops-muted);
  font-size: 11px;
  font-weight: 500;
  line-height: 1.2;
}
.w00-eyebrow .w00-back { margin-left: -6px; border-radius: 7px; padding: 4px; color: var(--ops-soft-text); }
.w00-eyebrow .w00-back:hover { background: var(--ops-subtle); color: var(--ops-text); }
.w00-eyebrow-dot { width: 6px; height: 6px; border-radius: 999px; background: var(--ops-accent); }
.w00-eyebrow-sep { color: var(--ops-border); }
.w00-title-row { display: flex; min-width: 0; align-items: flex-start; gap: 16px; }
html[data-presentation='ops-creative-desktop'] .w00-work-layout .w00-title { min-width: 0; max-width: none !important; flex: 1 1 auto !important; }
html[data-presentation='ops-creative-desktop'] .w00-work-layout .w00-title > :first-child {
  max-width: 100%;
  font-size: 28px;
  font-weight: 700;
  letter-spacing: -0.035em;
  line-height: 1.22;
}
html[data-presentation='ops-creative-desktop'] .w00-work-layout .w00-title input { height: 38px; font-size: 28px; font-weight: 700; }
.w00-subtitle { display: block; margin-top: 3px; overflow: hidden; color: var(--ops-soft-text); font-size: 12px; line-height: 1.35; text-overflow: ellipsis; white-space: nowrap; }
html[data-presentation='ops-creative-desktop'] .w00-work-layout .w00-subtitle { display: block !important; }
.w00-meta { display: flex; flex: 0 0 auto; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 7px; padding-top: 3px; }
.w00-meta .w00-source { display: inline-flex; }
.w00-toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px; margin-top: 8px; padding: 8px 0 9px; border-top: 1px solid var(--ops-border); }
.w00-toolbar-left { display: flex; min-width: 0; align-items: center; gap: 8px; }
.w00-toolbar-left .work-template > span:first-child { display: none; }
.w00-toolbar-left .work-template select { height: 32px; width: 142px; border-radius: 8px; padding: 0 10px; font-size: 12px; font-weight: 600; }
.w00-toolbar-hint { color: var(--ops-soft-text); font-size: 11px; white-space: nowrap; }
.w00-toolbar-actions { display: flex; min-width: 0; flex: 0 1 auto; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 5px; margin-left: auto; }
.w00-toolbar-actions > button,
.w00-toolbar-actions > div > button,
.w00-toolbar-actions > div > a {
  height: 31px;
  min-height: 31px;
  border: 1px solid var(--ops-border);
  border-radius: 8px;
  padding: 0 9px;
  background: var(--ops-surface);
  color: var(--ops-muted);
  font-size: 11.5px;
  font-weight: 600;
  box-shadow: none;
}
.w00-toolbar-actions > button:hover,
.w00-toolbar-actions > div > button:hover,
.w00-toolbar-actions > div > a:hover { background: var(--ops-subtle); color: var(--ops-text); border-color: var(--ops-border); }
html[data-presentation='ops-creative-desktop'] .w00-toolbar-actions .desktop-work-plan { display: block; order: 0; }
html[data-presentation='ops-creative-desktop'] .w00-toolbar-actions .desktop-work-history { order: 1; }
html[data-presentation='ops-creative-desktop'] .w00-toolbar-actions .desktop-work-forms { order: 2; }
html[data-presentation='ops-creative-desktop'] .w00-toolbar-actions .desktop-work-derive { display: inline-flex; order: 3; }
html[data-presentation='ops-creative-desktop'] .w00-toolbar-actions .desktop-work-more { order: 4; }
html[data-presentation='ops-creative-desktop'] .w00-toolbar-actions .desktop-work-focus { order: 5; }
html[data-presentation='ops-creative-desktop'] .w00-toolbar-actions .desktop-work-next { order: 6; margin-left: 8px; }
html[data-presentation='ops-creative-desktop'] .w00-toolbar-actions .desktop-work-check { order: 7; margin-left: 8px; }
.w00-toolbar-actions .desktop-work-check {
  height: 33px;
  min-height: 33px;
  border-color: var(--ops-primary);
  border-radius: 9px;
  padding-inline: 13px;
  background: var(--ops-primary);
  color: var(--ops-primary-fg);
}
html[data-presentation='ops-creative-desktop'] .w00-flow { display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 6px 20px; border-top: 1px solid var(--ops-border); background: color-mix(in srgb, var(--ops-subtle) 36%, var(--ops-surface)); }
html[data-presentation='ops-creative-desktop'] .w00-flow-label { flex: 0 0 auto; color: var(--ops-soft-text); font-size: 11.5px; font-weight: 600; letter-spacing: .01em; }
html[data-presentation='ops-creative-desktop'] .w00-flow nav { display: flex; width: fit-content; min-width: 0; flex-wrap: wrap; align-items: center; gap: 2px; border-radius: 0; padding: 0; background: transparent; }
html[data-presentation='ops-creative-desktop'] .w00-flow nav a { height: 30px; gap: 6px; border-radius: 999px; padding: 0 10px; background: transparent; color: var(--ops-muted); font-size: 12.5px; font-weight: 550; }
html[data-presentation='ops-creative-desktop'] .w00-flow nav a:hover { background: var(--ops-surface); color: var(--ops-text); }
html[data-presentation='ops-creative-desktop'] .w00-flow nav a[aria-current='page'] { background: var(--ops-primary); color: var(--ops-primary-fg); box-shadow: none; font-weight: 650; }
html[data-presentation='ops-creative-desktop'] .w00-flow nav a > span:first-child { display: inline-flex; width: 17px; height: 17px; align-items: center; justify-content: center; border-radius: 999px; background: var(--ops-subtle); color: var(--ops-muted); font-size: 10px; font-weight: 800; }
html[data-presentation='ops-creative-desktop'] .w00-flow nav a[aria-current='page'] > span:first-child { background: rgb(255 255 255 / .22); color: var(--ops-on-strong); }
.w00-flow-note { margin-left: auto; color: var(--ops-soft-text); font-size: 11px; white-space: nowrap; }
html[data-presentation='ops-creative-desktop'] .w00-family { border-top: 1px solid var(--ops-border); background: color-mix(in srgb, var(--ops-subtle) 26%, var(--ops-surface)); padding: 0 20px; }
html[data-presentation='ops-creative-desktop'] .w00-family > button { height: 36px; }
.w00-publish { flex: 0 0 auto; padding: 0 20px 6px; }
.w00-publish [data-testid='publish-manifest-panel'] { border-top: 0; padding: 8px 0 0; }
html[data-presentation='ops-creative-desktop'] .w00-body { display: flex; flex: 1 1 auto; min-height: 0; flex-direction: column; overflow-y: auto; background: var(--ops-canvas); scrollbar-width: none; }
html[data-presentation='ops-creative-desktop'] .w00-body::-webkit-scrollbar { width: 0; height: 0; display: none; }
html[data-presentation='ops-creative-desktop'] .w00-outlet { flex: 0 0 clamp(460px, 62vh, 620px); height: clamp(460px, 62vh, 620px); min-height: 460px; padding: 12px 20px 18px; background: var(--ops-canvas); }
html[data-presentation='ops-creative-desktop'] .w00-body-focus .w00-outlet { flex: 1 1 auto; height: auto; min-height: 0; }
.w00-overview { display: grid; grid-template-columns: 196px minmax(0, 1fr); gap: 18px; align-items: start; padding: 0 20px; }
html[data-presentation='ops-creative-desktop'] .w00-outlet.w00-outlet-overview { flex: 0 0 auto; height: auto; min-height: 0; padding-top: 18px; padding-bottom: 24px; }
.w00-overview-rail { min-height: 0; padding: 20px 0 4px; }
.w00-overview-rail-title { display: flex; align-items: baseline; gap: 6px; margin: 0 0 10px 8px; color: var(--ops-text); font-size: 12px; font-weight: 650; }
.w00-overview-rail-title span { color: var(--ops-soft-text); font-size: 10.5px; font-weight: 400; }
.w00-overview-step { display: flex; width: 100%; align-items: center; gap: 7px; border-radius: 6px; padding: 6px 8px; color: var(--ops-muted); font-size: 11.5px; text-align: left; }
.w00-overview-step:hover { background: var(--ops-subtle); color: var(--ops-text); }
.w00-overview-step.active { background: var(--ops-accent-soft); color: var(--ops-accent); font-weight: 600; }
.w00-overview-step.done { color: var(--ops-muted); }
.w00-overview-step-dot { display: inline-flex; width: 16px; height: 16px; flex: 0 0 auto; align-items: center; justify-content: center; border-radius: 999px; background: transparent; color: var(--ops-soft-text); font-size: 9px; font-weight: 700; }
.w00-overview-step.done .w00-overview-step-dot { background: transparent; color: var(--ops-accent); }
.w00-overview-step.active .w00-overview-step-dot { background: var(--ops-accent-soft); color: var(--ops-accent); }
.w00-overview-step-extra { margin-left: auto; color: var(--ops-soft-text); font-size: 10px; }
.w00-overview-step.active .w00-overview-step-extra { color: var(--ops-accent); }
.w00-overview-group { margin: 18px 0 6px 8px; color: var(--ops-soft-text); font-size: 10.5px; }
.w00-overview-toc { display: flex; width: 100%; min-width: 0; align-items: flex-start; gap: 6px; border-radius: 5px; padding: 4px 8px; color: var(--ops-muted); font-size: 10.5px; text-align: left; }
.w00-overview-toc:hover { background: var(--ops-subtle); color: var(--ops-text); }
.w00-overview-toc-num { flex: 0 0 auto; color: var(--ops-soft-text); font-family: ui-monospace, monospace; font-size: 9.5px; line-height: 1.55; }
.w00-overview-toc-text { min-width: 0; line-height: 1.55; }
.w00-overview-props { display: grid; gap: 5px; margin-top: 20px; border-top: 1px solid var(--ops-border); padding: 10px 8px 0; }
.w00-overview-props button { display: flex; align-items: center; gap: 6px; color: var(--ops-muted); font-size: 11px; text-align: left; }
.w00-overview-props button:hover { color: var(--ops-accent-ink); }
.w00-overview-doc { min-width: 0; border-radius: 8px; background: var(--ops-surface); padding: 26px 32px 30px; }
.w00-overview-kicker { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 10px; color: var(--ops-soft-text); font-size: 11px; }
.w00-overview-format { border-radius: 4px; padding: 2px 6px; background: var(--ops-accent-soft); color: var(--ops-accent-ink); font-size: 10.5px; font-weight: 600; }
.w00-overview-title { margin: 0 0 9px; color: var(--ops-text); font-family: var(--font-serif, Georgia, serif); font-size: 22px; font-weight: 700; letter-spacing: -.02em; line-height: 1.45; }
.w00-overview-summary { margin: 0 0 16px; color: var(--ops-muted); font-size: 12.5px; line-height: 1.8; }
.w00-overview-viewpoint { margin: 14px 0 18px; border-radius: 4px; border-left: 2px solid var(--ops-primary); background: color-mix(in srgb, var(--ops-accent-soft) 70%, var(--ops-surface)); padding: 10px 12px; color: var(--ops-text); font-size: 12px; line-height: 1.8; }
.w00-overview-viewpoint b { color: var(--ops-accent-ink); font-size: 11px; }
.w00-overview-viewpoint p { margin: 4px 0 0; }
.w00-overview-section { margin-top: 20px; }
.w00-overview-section h3 { margin: 0 0 7px; color: var(--ops-text); font-size: 14px; font-weight: 650; }
.w00-overview-section p { margin: 0; color: var(--ops-text); font-size: 12.5px; line-height: 1.95; white-space: pre-wrap; }
.w00-overview-meta { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 7px; color: var(--ops-soft-text); font-size: 10.5px; }
.w00-overview-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 26px; border-top: 1px solid var(--ops-border); padding-top: 14px; }
.w00-overview-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.w00-overview-card { min-width: 0; border: 1px solid var(--ops-border); border-radius: 8px; background: var(--ops-surface); padding: 10px; }
.w00-overview-card-img { width: 100%; aspect-ratio: 3 / 4; border-radius: 5px; object-fit: cover; }
.w00-overview-card-placeholder { display: flex; aspect-ratio: 3 / 4; align-items: center; justify-content: center; border-radius: 5px; background: var(--ops-subtle); color: var(--ops-soft-text); font-size: 11px; }
.w00-overview-card-title { margin-top: 8px; color: var(--ops-text); font-size: 12px; font-weight: 650; }
.w00-overview-card-body { margin: 4px 0 0; color: var(--ops-muted); font-size: 11px; line-height: 1.7; }
.w00-overview-empty { border: 1px dashed var(--ops-border); border-radius: 8px; padding: 28px; color: var(--ops-soft-text); font-size: 12px; text-align: center; }
@media (max-width: 1020px) {
  .w00-overview { grid-template-columns: 176px minmax(0, 1fr); gap: 18px; padding: 0 20px; }
  .w00-overview-doc { padding: 22px 26px 24px; }
  .w00-overview-grid { grid-template-columns: 1fr; }
}
@media (max-width: 1180px) {
  .w00-toolbar-hint { display: none; }
  .w00-meta .w00-presence { display: none; }
  .w00-meta .w00-source { display: none; }
  .w00-flow-note { display: none; }
}
@media (max-width: 1020px) {
  html[data-presentation='ops-creative-desktop'] .w00-work-layout.desktop-work-layout { height: calc(100% - 26px); max-height: calc(100% - 26px); margin: 10px 16px 16px; }
  html[data-presentation='ops-creative-desktop'] .w00-workbar > .w00-page-head { padding: 18px 16px 0 !important; }
  html[data-presentation='ops-creative-desktop'] .w00-work-layout .w00-title > :first-child { font-size: 28px; }
  html[data-presentation='ops-creative-desktop'] .w00-work-layout .w00-title input { height: 36px; font-size: 28px; }
  .w00-title-row { gap: 10px; flex-wrap: wrap; }
  .w00-meta { gap: 5px; padding-top: 2px; }
  .w00-toolbar { margin-top: 6px; padding-top: 7px; }
  html[data-presentation='ops-creative-desktop'] .w00-flow { min-height: 40px; gap: 8px; padding-inline: 16px; }
  html[data-presentation='ops-creative-desktop'] .w00-flow nav { flex-wrap: nowrap; }
  html[data-presentation='ops-creative-desktop'] .w00-flow nav a { height: 28px; padding-inline: 8px; font-size: 11px; }
  html[data-presentation='ops-creative-desktop'] .w00-flow nav a > span:first-child { width: 15px; height: 15px; font-size: 9px; }
  .w00-publish { padding-inline: 16px; }
  .w00-publish [data-testid^='publish-platform-'] { padding-right: 54px; }
  .w00-outlet { padding: 10px 12px 14px; }
}
@media (max-width: 760px) {
  .w00-flow { overflow-x: auto; }
  .w00-flow nav { flex-wrap: nowrap; }
}
`

export function WorkHeaderAction({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<HTMLElement | null>(null)
  useEffect(() => { setTarget(document.getElementById('work-header-action-target')) }, [])
  return target ? createPortal(children, target) : null
}

interface Presence { user_id: string; username: string; section_id: string | null; editing: boolean; at: string }

/** PlanPopover holds fields that never count as content edits: 计划发布日, 目标字数, 负责人, 审阅 (H-09). */
function PlanPopover({ work, onSaved }: { work: Work; onSaved: (w: Work) => void }) {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const canWrite = useCanWrite()
  const members = useQuery({ queryKey: ['members'], queryFn: () => get<WorkspaceMember[]>('/workspaces/current/members'), enabled: open })
  useEffect(() => {
    const h = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false)
    document.addEventListener('mousedown', h)
    return () => document.removeEventListener('mousedown', h)
  }, [])
  const save = async (p: Record<string, unknown>) => {
    try {
      onSaved(await patch<Work>(`/works/${work.id}`, p))
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  const assignee = members.data?.find((m) => m.user_id === work.assignee_id)
  return (
    <div ref={ref} className="desktop-work-plan relative">
      <Button size="sm" variant="ghost" icon={<CalendarDays className="size-4" />} onClick={() => setOpen((v) => !v)}>
        <span className="hidden xl:inline">{work.planned_date ? `计划 ${work.planned_date.slice(5)}` : '计划'}</span>
      </Button>
      {open && (
        <div className="absolute right-0 top-full z-30 mt-1 w-72 animate-fade-in space-y-3 rounded-xl border border-mist-200 bg-white p-4 shadow-pop">
          <Field label="计划发布日" hint="只用于提醒和日历，不会自动发布">
            <Input type="date" disabled={!canWrite} value={work.planned_date ?? ''} onChange={(e) => save({ planned_date: e.target.value })} />
          </Field>
          <Field label="目标字数" hint="编辑器里会显示进度">
            <Input type="number" min={0} step={100} disabled={!canWrite} defaultValue={work.target_chars ?? ''} placeholder="不设"
              onBlur={(e) => { const v = Number(e.target.value || 0); if (v !== (work.target_chars ?? 0)) void save({ target_chars: v }) }} />
          </Field>
          <Field label="负责人">
            <Select disabled={!canWrite} value={work.assignee_id ?? ''} onChange={(e) => save({ assignee_id: e.target.value })}>
              <option value="">未指定</option>
              {(members.data ?? []).filter((m) => m.status === 'active').map((m) => <option key={m.user_id} value={m.user_id}>{m.username}</option>)}
              {work.assignee_id && !assignee && <option value={work.assignee_id}>当前负责人</option>}
            </Select>
          </Field>
          <label className="flex items-start gap-2 text-[13px] text-mist-700">
            <Switch label="发布前需要审阅" checked={!!work.review_required} disabled={!canWrite} onChange={(v) => save({ review_required: v })} />
            <span>发布前需要审阅<span className="block text-[11.5px] text-mist-400">检查确认后进入「待审阅」，由所有者或指定的审阅人审阅通过后才能写入草稿或生成发布包（H-09）。</span></span>
          </label>
          {work.review_required && (
            <Field label="审阅人" hint="负责人不能审阅自己负责的作品；不指定时由所有者审阅">
              <Select disabled={!canWrite} value={work.reviewer_id ?? ''} onChange={(e) => save({ reviewer_id: e.target.value })}>
                <option value="">所有者</option>
                {(members.data ?? []).filter((m) => m.status === 'active' && m.role !== 'viewer' && m.user_id !== work.assignee_id)
                  .map((m) => <option key={m.user_id} value={m.user_id}>{m.username}</option>)}
                {work.reviewer_id && !members.data?.some((m) => m.user_id === work.reviewer_id) && <option value={work.reviewer_id}>当前审阅人</option>}
              </Select>
            </Field>
          )}
        </div>
      )}
    </div>
  )
}

/** TemplateSwitch 只切换后续 AI 生成用的模板，不改已写段落（18 §3.4 / T-101-7）。 */
function TemplateSwitch({ work, onSaved }: { work: Work; onSaved: (w: Work) => void }) {
  const canWrite = useCanWrite()
  const templates = useQuery({
    queryKey: ['creation-templates', work.platform, work.content_format],
    queryFn: () => get<CreationTemplate[]>(`/creation-templates?platform=${work.platform}&content_format=${work.content_format}`),
    staleTime: 60_000,
  })
  const list = templates.data ?? []
  const current = work.template_id ? list.find((t) => t.id === work.template_id) : undefined
  const pick = async (id: string) => {
    if (!id || id === work.template_id) return
    try {
      onSaved(await patch<Work>(`/works/${work.id}`, { template_id: id }))
      toast.success('已切换模板，只影响后续生成，不改已写段落')
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  return (
    <div className="work-template flex shrink-0 items-center gap-1" title="切换模板只影响后续 AI 生成，不改已写段落">
      <span className="hidden text-[11.5px] text-mist-500 xl:inline">模板</span>
      <Select aria-label="切换创作模板" className="h-8 w-[118px] text-[12.5px]" disabled={!canWrite || work.locked}
        value={work.template_id ?? ''} onChange={(e) => void pick(e.target.value)}>
        <option value="">通用写法</option>
        {list.map((t) => <option key={t.id} value={t.id}>{t.name}{t.builtin ? '（内置）' : ''}</option>)}
        {work.template_id && !current && <option value={work.template_id}>当前模板</option>}
      </Select>
    </div>
  )
}

interface FamilyMember { id: string; source_id: string | null; title: string; status: WorkStatus; platform: Platform; account: string; depth: number; needs_sync: boolean }
const FAMILY_KEY = 'ops.family.collapsed'

/** FamilyStrip shows the root work and every derived version (any depth) side by side at the top of the work (EX-F-04). */
function FamilyStrip({ work, desktop = false }: { work: Work; desktop?: boolean }) {
  const related = !!work.source || work.derived.length > 0
  const [collapsed, setCollapsed] = useState(() => {
    const saved = localStorage.getItem(FAMILY_KEY)
    return saved ? saved === '1' : desktop
  })
  const fam = useQuery({
    queryKey: ['work', work.id, 'family', work.revision],
    queryFn: () => get<FamilyMember[]>(`/works/${work.id}/family`),
    enabled: related,
    staleTime: 30_000,
  })
  const list = fam.data ?? []
  if (!related || list.length < 2) return null
  const toggle = () => {
    localStorage.setItem(FAMILY_KEY, collapsed ? '0' : '1')
    setCollapsed(!collapsed)
  }
  return (
    <div className={cn('border-t border-mist-100 bg-mist-50/60 px-5 py-2', desktop && 'w00-family')}>
      <button type="button" aria-expanded={!collapsed} aria-controls="work-family-content" onClick={toggle} className="flex cursor-pointer items-center gap-1.5 text-[12px] text-mist-500 hover:text-mist-800">
        <Layers className="size-3.5" />版本族 · {list.length} 个版本
        {list.some((m) => m.needs_sync) && <Badge tone="gamboge">有版本需要同步</Badge>}
        {collapsed ? <ChevronDown className="size-3.5" /> : <ChevronUp className="size-3.5" />}
      </button>
      <div id="work-family-content" aria-hidden={collapsed} className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${collapsed ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100'}`}>
        <div className="min-h-0 overflow-hidden">
          <ul className="scrollbar-thin mt-2 flex gap-2 overflow-x-auto pb-1">
          {list.map((m) => (
            <li key={m.id} className="w-52 shrink-0">
              <Link to={`/works/${m.id}`} tabIndex={collapsed ? -1 : undefined}
                className={cn('block rounded-lg border bg-white p-2.5 text-[12.5px] transition hover:border-ink-300', m.id === work.id ? 'border-ink-400 ring-1 ring-ink-200' : 'border-mist-200')}>
                <div className="flex items-center gap-1.5">
                  <PlatformMark platform={m.platform} />
                  <span className="truncate text-mist-500">{m.account}</span>
                  {m.depth === 0 ? <Badge tone="gray" className="ml-auto">源</Badge> : m.depth > 1 && <span className="ml-auto text-[10.5px] text-mist-400">第 {m.depth} 层</span>}
                </div>
                <div className="mt-1 truncate font-medium text-mist-800">{m.title || '未命名'}</div>
                <div className="mt-1.5 flex items-center gap-1.5">
                  <StatusBadge status={m.status} />
                  {m.needs_sync && <Badge tone="gamboge">需要同步</Badge>}
                  {m.id === work.id && <span className="ml-auto text-[11px] text-ink-600">当前</span>}
                </div>
              </Link>
            </li>
          ))}
          </ul>
        </div>
      </div>
    </div>
  )
}

const reasonLabel: Record<string, string> = { auto: '自动保存', ai: 'AI 生成', manual: '手动保存', check: '提交检查', restore: '恢复版本' }

interface VersionRestorePreview {
  supported: boolean
  legacy_text_only: boolean
  reason?: string
  current_revision: number
  changed_fields: string[]
  missing_dependencies: string[]
  requires_h03: boolean
  preserved_additional_assets: number
}

function Versions({ work, open, onClose, onRestored }: { work: Work; open: boolean; onClose: () => void; onRestored: (w: Work) => void }) {
  const { data, refetch } = useQuery({
    queryKey: ['versions', work.id],
    queryFn: () => get<{ version_no: number; reason: string; title: string | null; created_at: string }[]>(`/works/${work.id}/versions`),
    enabled: open,
  })
  const [preview, setPreview] = useState<{ no: number; snap: any; restore: VersionRestorePreview } | null>(null)
  const show = async (no: number) => {
    try {
      const wait: Promise<unknown>[] = []
      emitEditor({ type: 'flush', wait })
      await Promise.all(wait)
      const r = await get<{ snapshot: any; restore_preview: VersionRestorePreview }>(`/works/${work.id}/versions/${no}`)
      setPreview({ no, snap: r.snapshot, restore: r.restore_preview })
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  const restore = async (no: number) => {
    if (!preview?.restore.supported) return
    const scope = preview.restore.legacy_text_only ? '当时保存的长文标题、摘要、观点、大纲和段落' : preview.restore.changed_fields.join('、') || '已保存的作品结构'
    const desc = `当前未提交的段落已先保存。系统会先保存当前版本，再恢复：${scope}。发布事实和账号配置不会回放；正文变化后需要重新检查和审阅。${preview.restore.requires_h03 ? '大纲语义已变化，恢复后需要重新确认 H-03。' : '大纲语义未变化，现有 H-03 确认保留。'}`
    if (!(await confirm({ title: `恢复到版本 ${no}？`, desc, confirmText: '恢复' }))) return
    try {
      const w = await post<Work>(`/works/${work.id}/versions/${no}/restore`, { base_revision: preview.restore.current_revision })
      onRestored(w)
      toast.success(`已恢复到版本 ${no}`)
      setPreview(null)
      refetch()
    } catch (e) {
      if (e instanceof ApiError && e.code === 'version_conflict') {
        await show(no)
        toast.error('作品已被修改，已更新预览；请重新核对差异后再恢复')
        return
      }
      toast.error(errorMessage(e))
    }
  }
  const saveNow = async () => {
    await post(`/works/${work.id}/versions`)
    refetch()
    toast.success('已保存一个版本')
  }
  return (
    <Drawer open={open} onClose={onClose} title="版本历史" desc="每次 AI 生成、手动保存和提交检查都会形成版本；编辑时每 10 分钟最多自动保存一个。" width="w-[560px]"
      footer={<Button onClick={saveNow} icon={<Save className="size-4" />}>保存当前版本</Button>}>
      {preview ? (
        <div className="animate-fade-in">
          <div className="mb-4 flex items-center justify-between">
            <Button size="sm" variant="ghost" onClick={() => setPreview(null)} icon={<ArrowLeft className="size-4" />}>返回列表</Button>
            <Button size="sm" variant="primary" disabled={work.locked || !preview.restore.supported} onClick={() => restore(preview.no)} icon={<RotateCcw className="size-3.5" />}>恢复这个版本</Button>
          </div>
          {preview.restore.legacy_text_only && <Notice tone="gamboge" className="mb-3">这是旧版文字快照，只恢复当时保存的文字字段；图片、主题和其他未保存字段保持当前值。</Notice>}
          {!preview.restore.supported && <Notice tone="red" className="mb-3">
            <div>{preview.restore.reason || '此版本当前不能安全恢复。'}</div>
            {preview.restore.missing_dependencies.length > 0 && <ul className="mt-1 list-disc pl-5">{preview.restore.missing_dependencies.map((item) => <li key={item}>{item}</li>)}</ul>}
          </Notice>}
          {preview.restore.supported && <div className="mb-3 space-y-2">
            <Notice tone="ink">与当前稿不同：{preview.restore.changed_fields.length ? preview.restore.changed_fields.join('、') : '没有可见字段差异'}。</Notice>
            <Notice tone={preview.restore.requires_h03 ? 'gamboge' : 'gray'}>{preview.restore.requires_h03 ? '大纲语义变化，恢复后需重新确认 H-03。' : '大纲语义未变化，保留当前 H-03 确认。'}</Notice>
            {preview.restore.preserved_additional_assets > 0 && <Notice tone="gray">快照后新增的 {preview.restore.preserved_additional_assets} 张作品图片会保留在历史图片之后。</Notice>}
          </div>}
          <h3 className="font-display text-xl font-bold">{preview.snap.title || '未命名'}</h3>
          {preview.snap.viewpoint && <p className="mt-2 rounded-lg bg-mist-50 p-3 text-[13px] text-mist-600">观点：{preview.snap.viewpoint}</p>}
          {!preview.restore.legacy_text_only && <div className="mt-3 flex flex-wrap gap-2 text-xs text-mist-500">
            <Badge tone="gray">{preview.snap.content_format}</Badge>
            <Badge tone="gray">{preview.snap.cards?.length ?? 0} 张卡片</Badge>
            <Badge tone="gray">{preview.snap.panels?.length ?? 0} 个分格</Badge>
            <Badge tone="gray">{preview.snap.assets?.length ?? 0} 张作品图片</Badge>
          </div>}
          <div className="mt-4 space-y-4">
            {preview.snap.sections?.map((s: { heading: string; content_md: string }, i: number) => (
              <div key={i}>
                {s.heading && <div className="mb-1 font-semibold text-mist-800">{s.heading}</div>}
                <p className="whitespace-pre-wrap text-[13.5px] leading-relaxed text-mist-600">{s.content_md || '（空）'}</p>
              </div>
            ))}
          </div>
          {preview.snap.panels?.length > 0 && <div className="mt-4 space-y-2 border-t border-mist-100 pt-4">
            <h4 className="text-sm font-semibold text-mist-800">漫画分格与气泡</h4>
            {preview.snap.panels.map((panel: { id: string; scene: string; dialogue: string; bubbles?: { text: string }[] }, i: number) => <div key={panel.id} className="rounded-lg bg-mist-50 p-3 text-[13px]">
              <div className="font-medium">第 {i + 1} 格{panel.scene ? ` · ${panel.scene}` : ''}</div>
              {panel.dialogue && <div className="mt-1">{panel.dialogue}</div>}
              {!!panel.bubbles?.length && <div className="mt-1 text-mist-500">气泡：{panel.bubbles.map((bubble) => bubble.text).join(' / ')}</div>}
            </div>)}
          </div>}
        </div>
      ) : (
        <ul className="space-y-1">
          {data?.map((v) => (
            <li key={v.version_no}>
              <button onClick={() => show(v.version_no)} className="flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-left hover:bg-mist-50">
                <span className="w-10 font-mono text-xs text-mist-400">v{v.version_no}</span>
                <span className="min-w-0 flex-1 truncate text-[13.5px] text-mist-800">{v.title || '未命名'}</span>
                <Badge tone={v.reason === 'ai' ? 'ink' : v.reason === 'check' ? 'gamboge' : 'gray'}>{reasonLabel[v.reason]}</Badge>
                <span className="w-28 text-right text-xs text-mist-400">{fmtTime(v.created_at)}</span>
              </button>
            </li>
          ))}
          {data?.length === 0 && <p className="py-10 text-center text-sm text-mist-400">还没有版本</p>}
        </ul>
      )}
    </Drawer>
  )
}

export default function WorkLayout() {
  const location = useLocation()
  const nav = useNavigate()
  const desktopPresentation = document.documentElement.dataset.presentation === 'ops-creative-desktop'
  useEffect(() => {
    if (!desktopPresentation) return
    document.documentElement.classList.add('w00-page')
    document.body.classList.add('w00-page-body')
    return () => {
      document.documentElement.classList.remove('w00-page')
      document.body.classList.remove('w00-page-body')
    }
  }, [desktopPresentation])
  const [copying, setCopying] = useState(false)
  const [exporting, setExporting] = useState(false)
  // NW-B6：页头重命名（空标题也可直接命名）。
  const [renaming, setRenaming] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const visible = usePageVisible()
  const { workId } = useParams()
  const qc = useQueryClient()
  const { data: me } = useMe()
  const canWrite = useCanWrite()
  const workKey = useMemo(() => currentWorkQueryKey(workId ?? '', me?.user_id ?? me?.username ?? '', me?.workspace.id ?? ''),
    [workId, me?.user_id, me?.username, me?.workspace.id])
  const q = useQuery({
    queryKey: workKey,
    queryFn: () => get<Work>(`/works/${workId}`),
    enabled: !!workId && !!me?.workspace.id,
    staleTime: 30_000,
  })
  const platformSource = useQuery({
    queryKey: ['platform-work-mirror', q.data?.account_id, q.data?.platform_source_mirror_id],
    queryFn: async () => (await get<{ work: PlatformWorkMirror }>(`/accounts/${q.data!.account_id}/platform-works/${q.data!.platform_source_mirror_id}`)).work,
    enabled: !!q.data?.platform_source_mirror_id,
    staleTime: 30_000,
  })
  const setWork = useCallback((w: Work) => {
    qc.setQueryData(workKey, w)
    qc.setQueryData(['work', workId], w)
  }, [qc, workId, workKey])
  const patchWork = useCallback((p: Partial<Work> | ((w: Work) => Partial<Work>)) =>
    {
      const update = (w: Work | undefined) => w ? { ...w, ...(typeof p === 'function' ? p(w) : p) } : w
      qc.setQueryData<Work>(workKey, update)
      qc.setQueryData<Work>(['work', workId], update)
    }, [qc, workId, workKey])
  const refresh = useCallback(() => q.refetch(), [q.refetch])
  const [versions, setVersions] = useState(false)
  const [readonlyHelp, setReadonlyHelp] = useState(false)
  const [derive, setDerive] = useState(false)
  const [forms, setForms] = useState(false)
  const [platformSourceDiffOpen, setPlatformSourceDiffOpen] = useState(false)
  const prefs = usePrefs()
  const [focus, setFocusState] = useState(prefs.focus_default)
  const [presence, setPresence] = useState<Presence[]>([])
  const sectionRef = useRef<string | null>(null)
  useCustomTheme(q.data?.account_id)
  const stars = useQuery({ queryKey: ['stars'], queryFn: () => get<StarItem[]>('/stars'), staleTime: 60_000 })
  const starred = (stars.data ?? []).some((s) => s.object_type === 'work' && s.object_id === workId)
  useEffect(() => {
    if (q.data) {
      rememberAccount(q.data.account_id, me?.user_id ?? me?.username, me?.workspace.id)
      rememberRecent({ type: 'work', title: q.data.title || '未命名作品', link: `/works/${q.data.id}` })
    }
  }, [q.data?.id, q.data?.title, me?.user_id, me?.workspace.id])
  const setFocus = useCallback((v: boolean) => {
    setFocusState(v)
    window.dispatchEvent(new CustomEvent('ops:focus', { detail: v }))
  }, [])
  // GL-08：桌面退出与页面离开共用作品保存协调器，任一保存失败都阻止离开。
  useEffect(() => {
    const onLeaveGuard = (event: Event) => {
      if ((event as CustomEvent<{ draftOnly?: boolean }>).detail?.draftOnly) return
      if (!workId) return
      const detail = (event as CustomEvent<{ register?: (check: () => Promise<boolean> | boolean) => void }>).detail
      if (typeof detail?.register !== 'function') return
      detail.register(async () => {
        const pending: Promise<unknown>[] = []
        emitEditor({ type: 'flush', wait: pending })
        try {
          await Promise.all([...pending, flushWork(workId)])
          return true
        } catch (error) {
          toast.error(`保存未完成，已取消离开：${errorMessage(error)}`)
          return false
        }
      })
    }
    window.addEventListener(DESKTOP_LEAVE_GUARD_REQUEST, onLeaveGuard)
    return () => window.removeEventListener(DESKTOP_LEAVE_GUARD_REQUEST, onLeaveGuard)
  }, [workId])
  useEffect(() => {
    window.dispatchEvent(new CustomEvent('ops:focus', { detail: focus }))
    return () => { window.dispatchEvent(new CustomEvent('ops:focus', { detail: false })) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (e.key === 'F11' || ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'f')) {
        e.preventDefault()
        setFocus(!focus)
      }
    }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [focus, setFocus])
  useWorkCmd((c) => {
    if (c.cmd === 'versions') setVersions(true)
    if (c.cmd === 'derive') setDerive(true)
    if (c.cmd === 'focus') setFocus(!focus)
  })
  // Presence (S3 协同提示): heartbeat every 20s; the server forgets entries after 30s.
  useEffect(() => {
    if (!workId || !visible) return
    let alive = true
    const beat = () => {
      if (document.hidden) return
      void post<Presence[]>(`/works/${workId}/presence`, { section_id: sectionRef.current }).then((l) => alive && setPresence(l)).catch(() => undefined)
      // ED-16：别人改了这段时，本地缓存 30 秒内不会更新，建议卡会拿旧正文判断"原文在哪"，
      // 然后被静默覆盖。心跳时顺带拉一次正文，别处改动就能及时反映到编辑器。
      void qc.invalidateQueries({ queryKey: workKey })
      void qc.invalidateQueries({ queryKey: ['work', workId] })
    }
    void beat()
    const t = window.setInterval(beat, 20_000)
    return () => {
      alive = false
      window.clearInterval(t)
      if (!document.hidden) void post(`/works/${workId}/presence`, { leave: true }).catch(() => undefined)
    }
  }, [workId, visible, qc, workKey])
  const reportSection = useCallback((id: string | null) => {
    if (sectionRef.current === id) return
    sectionRef.current = id
    if (document.hidden) return
    void post<Presence[]>(`/works/${workId}/presence`, { section_id: id }).then(setPresence).catch(() => undefined)
  }, [workId])
  const editedAt = useRef(0)
  const reportEditing = useCallback((id: string) => {
    if (document.hidden) return
    if (sectionRef.current === id && Date.now() - editedAt.current < 10_000) return
    sectionRef.current = id
    editedAt.current = Date.now()
    void post<Presence[]>(`/works/${workId}/presence`, { section_id: id, editing: true }).then(setPresence).catch(() => undefined)
  }, [workId])
  if (q.isLoading) return <PageLoading variant="editor" />
  if (q.isError || !q.data) {
    // NW-A3：只有 404 才是"不存在或已删除"；网络/5xx 给重试，不误导用户重建。
    const notFound = q.error instanceof ApiError && q.error.status === 404
    if (notFound) {
      return <div className="work-notfound">
        <h1>作品不存在或已被删除</h1>
        <p>这个作品可能已被删除，或链接不属于当前工作区。请返回作品库；反复刷新不会恢复数据，也不会重试不存在的资源。</p>
        <div className="work-notfound-actions">
          <Link to="/" className="work-notfound-primary">返回作品列表</Link>
          <button type="button" onClick={() => {
            void navigator.clipboard.writeText(window.location.href).then(() => toast.success('当前链接已复制')).catch(() => toast.error('复制失败，请手动复制浏览器地址'))
          }}>复制当前链接</button>
        </div>
        <code>HTTP 404 · work_not_found</code>
      </div>
    }
    return <div className="p-10"><Notice tone="red">
      {q.error ? errorMessage(q.error) : '作品加载失败，请检查网络后重试'}
      <Button size="sm" className="ml-3" onClick={() => void q.refetch()}>重试</Button>
    </Notice></div>
  }
  const work = q.data
  const duplicate = async () => {
    if (copying) return
    setCopying(true)
    try {
      const wait: Promise<unknown>[] = []
      emitEditor({ type: 'flush', wait })
      // NW-C4：段落由事件 flush，观点/标题由编辑器注册的协调器 flush。
      await Promise.all([Promise.all(wait), flushWork(work.id)])
      const copied = await post<Work>(`/works/${work.id}/duplicate`)
      void qc.invalidateQueries({ queryKey: ['works', work.account_id] })
      nav(`/works/${copied.id}`)
    } catch (e) { toast.error(errorMessage(e)) } finally { setCopying(false) }
  }
  const exportMarkdown = async () => {
    if (exporting) return
    setExporting(true)
    try {
      const wait: Promise<unknown>[] = []
      emitEditor({ type: 'flush', wait })
      await Promise.all([Promise.all(wait), flushWork(work.id)])
      const current = await get<Work>(`/works/${work.id}`)
      // D-153：跨源部署时图片要指向 API 域名，而不是前端页面域名。
      const assetOrigin = apiBase() || window.location.origin
      const url = URL.createObjectURL(new Blob([markdownForWork(current, assetOrigin)], { type: 'text/markdown;charset=utf-8' }))
      const link = document.createElement('a')
      const filename = (current.title.trim() || '未命名作品').replace(/[\\/:*?"<>|]/g, '_').replace(/[. ]+$/, '') || '未命名作品'
      link.href = url
      link.download = `${filename}.md`
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 4000)
      toast.success('已开始下载')
    } catch (e) { toast.error(errorMessage(e)) } finally { setExporting(false) }
  }
  const ctx: WorkCtx = { work, setWork, patchWork, refresh, focus, setFocus, presence, reportSection, reportEditing }
  const saveTitle = async () => {
    const next = titleDraft.trim()
    if (next === work.title) { setRenaming(false); return }
    try {
      setWork(await patch<Work>(`/works/${work.id}`, { title: next, base_revision: work.revision }))
      void qc.invalidateQueries({ queryKey: ['works', work.account_id] })
      toast.success(next ? '标题已更新' : '已清空标题')
      setRenaming(false)
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  const wx = work.platform === 'wechat_mp'
  const todos = work.post_push_todos ?? []
  const todosDone = todos.filter((t) => t.done).length
  const order = ['drafting', 'checking', 'reviewing', 'ready', 'pushed', 'packed', 'published']
  const toggleStar = async () => {
    try {
      if (starred) await del(`/stars/work/${work.id}`)
      else await post('/stars', { object_type: 'work', object_id: work.id })
      void stars.refetch()
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  const reached = (s: string) => order.indexOf(work.status) >= order.indexOf(s)
  const formatInfo = formatDef(work.platform, work.content_format)
  const comic = formatInfo?.editor === 'comic'
  const platformSourceChanged = !!platformSource.data && work.platform_source_content_revision != null
    && platformSource.data.content_revision > work.platform_source_content_revision
  const platformSourceLocalBody = work.sections.map((section) => section.content_md).filter(Boolean).join('\n\n')
  const platformSourceDiff = platformSourceChanged && work.revision > 1 && platformSource.data
    ? changedMiddle(platformSource.data.body_text, platformSourceLocalBody)
    : null
  // D-048：图文卡片与漫画同为图片消息流程，不提供对照改写与排版预览。
  const imageMsg = comic || formatInfo?.editor === 'card'
  // ED-05：流程条第一项的完成条件与编辑器左栏「创作步骤」同一判定，两套进度不矛盾。
  const creationReady = contentReady(creationSteps(work, formatInfo?.workflow === 'dynamic'))
  const overviewPath = location.pathname.endsWith('/overview')
  // W01 v1.4：编辑器页只保留「发布进度」条，发布分区面板属于 W00 概览/检查页；编辑器不再常驻占 218px。
  const editorPath = /^\/works\/[^/]+$/.test(location.pathname)
  // W02 v1.2：对照页有自己的页面导语与双栏摘要，不再显示版本族条与发布分区；
  // 源稿更新也改用页面内私有 sourceNew 提示，避免公共黄条与对照区语义冲突。
  const comparePath = /\/compare$/.test(location.pathname)
  const steps = [
    { to: overviewPath ? `/works/${work.id}/overview` : '', label: comic ? '漫画' : imageMsg ? '卡片' : '创作', end: true, done: creationReady },
    ...(work.source && !imageMsg ? [{ to: 'compare', label: '对照改写', end: false, done: false }] : []),
    ...(!imageMsg && wx ? [{ to: 'preview', label: '排版预览', end: false, done: false }] : []),
    { to: 'check', label: '发布前检查', end: false, done: reached('ready') },
    wx ? { to: 'push', label: imageMsg ? '图片草稿' : '写入草稿', end: false, done: reached('pushed') } : { to: 'pack', label: '发布包', end: false, done: reached('packed') },
  ]
  const unlock = async () => {
    try {
      await post(`/works/${work.id}/unlock`, {})
    } catch (e) {
      if (e instanceof ApiError && e.code === 'confirm_required') {
        if (await confirm({ title: '解锁编辑已发布的作品？', desc: e.message, confirmText: '解锁' })) {
          setWork(await post<Work>(`/works/${work.id}/unlock`, { confirm: true }))
        }
      } else toast.error(errorMessage(e))
    }
  }
  const subtitle = `${work.account_name} · ${platformLabelOf(work.platform)} · ${platformFormatLabel(work.platform, work.content_format)}`
  const revisionSubtitle = `第 ${work.revision} 版 · ${work.sections.length} 个段落 · 上次保存 ${fmtTime(work.updated_at)}`
  const titleControl = renaming ? (
    <input autoFocus value={titleDraft} maxLength={64} aria-label="作品标题"
      onChange={(e) => setTitleDraft(e.target.value)}
      onBlur={() => void saveTitle()}
      onKeyDown={(e) => {
        if (isEnterWithoutComposition(e.nativeEvent)) { e.preventDefault(); void saveTitle() }
        if (e.key === 'Escape') { setRenaming(false); setTitleDraft(work.title) }
      }}
      className="w00-title-input w-full rounded border border-ink-300 px-1.5 py-0.5 text-[14.5px] font-semibold text-mist-900 outline-none" />
  ) : (
    <button type="button" disabled={!canWrite || work.locked} onClick={() => { setTitleDraft(work.title); setRenaming(true) }}
      title={work.title ? `${work.title}${canWrite && !work.locked ? '（点击修改标题）' : ''}` : undefined}
      className={cn('w00-title-button block max-w-full truncate text-left text-[14.5px] font-semibold text-mist-900', canWrite && !work.locked && 'cursor-pointer rounded px-1 hover:bg-mist-100')}>
      {work.title || <span className="text-mist-400">未命名作品 · 点击命名</span>}
    </button>
  )
  const metaNodes = (
    <>
      <span className="shrink-0"><StatusBadge status={work.status} /></span>
      {editorPath && desktopPresentation && <span className="w00-saved-pill shrink-0">已保存 {new Date(work.updated_at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>}
      {todos.length > 0 && todosDone < todos.length && (
        <Link to={`/works/${work.id}/${wx ? 'push' : 'pack'}`} title="在平台后台还要完成的事项"
          className="hidden shrink-0 rounded-full bg-gamboge-50 px-2 py-0.5 text-[11.5px] text-gamboge-700 hover:bg-gamboge-100 sm:inline">
          待办 {todosDone}/{todos.length}
        </Link>
      )}
      {work.source && (
        <Link to={`/works/${work.source.id}`} className="w00-source hidden min-w-0 max-w-[220px] shrink items-center gap-1 truncate text-xs text-ink-600 hover:underline 2xl:inline-flex">
          <GitBranch className="size-3" />{work.source.deleted ? '源作品已删除' : `源：${work.source.title || '未命名'}`}
        </Link>
      )}
      <button type="button" onClick={toggleStar} title={starred ? '取消收藏' : '收藏'} className={cn('shrink-0 cursor-pointer rounded p-1', starred ? 'text-gamboge-500' : 'text-mist-300 hover:text-gamboge-500')}>
        <Star className="size-4" fill={starred ? 'currentColor' : 'none'} />
      </button>
      {presence.length > 0 && (
        <div className="w00-presence hidden shrink-0 items-center gap-1 md:flex" title={presence.map((p) => `${p.username} 正在查看`).join('\n')}>
          <div className="flex -space-x-1.5">
            {presence.slice(0, 3).map((p) => (
              <span key={p.user_id} className="flex size-6 items-center justify-center rounded-full border-2 border-white bg-gamboge-400 text-[10px] font-bold text-mist-900">{p.username[0]?.toUpperCase()}</span>
            ))}
          </div>
          <span className="text-[11.5px] text-mist-500">{presence.length === 1 ? `${presence[0].username} 也在这里` : `${presence.length} 人也在这里`}</span>
        </div>
      )}
    </>
  )
  const templateSwitch = <TemplateSwitch work={work} onSaved={setWork} />
  const actionNodes = (
    <>
      <div id="work-header-action-target" data-testid="work-next-action" className="desktop-work-next mr-1 flex shrink-0 items-center" />
      <PlanPopover work={work} onSaved={setWork} />
      <Button className="desktop-work-history" size="sm" variant="ghost" aria-label="打开版本历史" icon={<History className="size-4" />} onClick={() => setVersions(true)}><span className="hidden xl:inline">版本</span></Button>
      {canWrite && <Button className="desktop-work-forms" size="sm" variant="ghost" aria-label="一稿多形态" data-testid="work-forms" icon={<Layers className="size-4" />} onClick={() => setForms(true)}><span className="hidden xl:inline">多形态</span></Button>}
      {canWrite && <Button className="desktop-work-derive" size="sm" variant="ghost" icon={<GitBranch className="size-4" />} onClick={() => setDerive(true)}><span className="hidden xl:inline">派生</span></Button>}
      {canWrite && <MoreMenu className="desktop-work-more" items={[
        ...(location.pathname === `/works/${work.id}` ? [{ label: '口述 / 要点扩写', icon: <Wand2 />, onClick: () => window.dispatchEvent(new Event('ops:organize-notes')) }] : []),
        ...(location.pathname === `/works/${work.id}` ? [
          // 空稿纸面按 v1.4 设计不渲染标题卡；标题生成入口只在有正文时出现，避免点击无反馈。
          ...(!(desktopPresentation && work.sections.length === 0 && !work.outline_confirmed_at)
            ? [{ label: '生成标题候选', icon: <Wand2 />, onClick: () => window.dispatchEvent(new Event('ops:generate-titles')) }]
            : []),
        ] : []),
        { label: '一稿多形态', icon: <Layers />, onClick: () => setForms(true) },
        { label: '复制为新草稿', icon: <Copy />, loading: copying, onClick: () => void duplicate() },
        ...(location.pathname === `/works/${work.id}` ? [{ label: '导出 Markdown', icon: <Download />, loading: exporting, onClick: () => void exportMarkdown() }] : []),
      ]} />}
      <Button className="desktop-work-focus" size="sm" variant="ghost" title="专注模式（F11）" icon={focus ? <Minimize2 className="size-4" /> : <Maximize2 className="size-4" />} onClick={() => setFocus(!focus)} />
      {location.pathname.endsWith('/overview') && <Button className="desktop-work-check" size="sm" variant="primary" onClick={() => nav(`/works/${work.id}/check`)}>去检查<ArrowRight className="ml-1 size-3.5" /></Button>}
    </>
  )
  return (
    <div className={cn('flex min-h-full flex-col', desktopPresentation && 'desktop-work-layout w00-work-layout')} data-testid={desktopPresentation ? 'desktop-work-layout' : undefined}>
      {desktopPresentation && <style>{W00_CSS}</style>}
      <header className={cn('work-header sticky top-0 z-20 border-b border-mist-200/80 bg-white/90 backdrop-blur', desktopPresentation && 'desktop-workbar w00-workbar')}>
        {desktopPresentation ? (
          <div className="w00-page-head">
            <div className="w00-head-main">
              <div className="w00-eyebrow">
                <Link to={`/a/${work.account_id}/works`} className="w00-back" title="返回作品列表"><ArrowLeft className="size-4" /></Link>
                <PlatformMark platform={work.platform} size="sm" />
                <span className="w00-eyebrow-dot" />
                <span className="truncate">{work.account_name}</span>
                <span className="w00-eyebrow-sep">/</span>
                <span className="w00-eyebrow-format truncate">{platformLabelOf(work.platform)} · {platformFormatLabel(work.platform, work.content_format)}</span>
              </div>
              <div className="w00-title-row">
                <div className="desktop-work-title w00-title">
                  {titleControl}
                  <div className="w00-subtitle" title={revisionSubtitle}>{revisionSubtitle}</div>
                </div>
                <div className="w00-meta">{metaNodes}</div>
              </div>
            </div>
            <div className="w00-toolbar">
              <div className="w00-toolbar-left">
                {templateSwitch}
                <span className="w00-toolbar-hint">模板影响标题、摘要与配图默认</span>
              </div>
              <div className={cn('work-header-actions w00-toolbar-actions', !focus && 'lg:ml-0')}>{actionNodes}</div>
            </div>
          </div>
        ) : (
          <div className="flex h-14 items-center gap-3 px-5">
            <Link to={`/a/${work.account_id}/works`} className="rounded-md p-1.5 text-mist-400 hover:bg-mist-100 hover:text-mist-700" title="返回作品列表">
              <ArrowLeft className="size-4" />
            </Link>
            <PlatformMark platform={work.platform} size="sm" />
            <div className="desktop-work-title min-w-0">
              {titleControl}
              <div className="truncate text-[11.5px] text-mist-500" title={subtitle}>{subtitle}</div>
            </div>
            {metaNodes}
            <div className={cn('work-header-actions ml-auto flex shrink-0 items-center gap-1', !focus && 'lg:ml-0')}>
              {templateSwitch}
              {actionNodes}
            </div>
          </div>
        )}
        {!focus && <div className="desktop-workbar-flow w00-flow">
          {/* ED-05：这是「发布进度」，只随状态机推进；内容进度看左栏「创作步骤」。
              第一项（创作）的完成条件与左栏同一判定（contentReady），两套进度不会互相矛盾。 */}
          <div className="desktop-workbar-flow-label w00-flow-label">发布进度</div>
          <nav aria-label="发布进度">
            {steps.map((s, i) => (
              <NavLink key={s.to} to={s.to} end={s.end}
                className={({ isActive }) => cn('flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[13px] transition',
                  isActive ? 'bg-ink-600 font-medium text-white' : 'text-mist-500 hover:bg-mist-100 hover:text-mist-800')}>
                {({ isActive }) => <>
                  <span className={cn('flex size-4 items-center justify-center rounded-full text-[10px] font-bold',
                    isActive ? 'bg-white/25' : s.done ? 'bg-ink-100 text-ink-700' : 'bg-mist-200 text-mist-500')}>
                    {s.done && !isActive ? <Check className="size-2.5" /> : i + 1}
                  </span>
                  {s.label}
                </>}
              </NavLink>
            ))}
          </nav>
          <span className="w00-flow-note">与左栏共用「创作」完成判定 · 点步骤可跳转</span>
        </div>}
        {!focus && !comparePath && <FamilyStrip work={work} desktop={desktopPresentation} />}
        {!canWrite && (
          <div className="desktop-readonly-banner" data-testid="desktop-readonly-banner">
            <Lock className="size-4" />
            <span><b>你正在以观察者身份查看：</b>可以阅读、评论和导出，但不能修改作品。</span>
            <button type="button" onClick={() => setReadonlyHelp(true)}>查看权限说明</button>
          </div>
        )}
        {work.locked && (
          <div className="flex items-center gap-3 border-t border-emerald-100 bg-emerald-50 px-5 py-2 text-[13px] text-emerald-800">
            <Lock className="size-4" />已发布的作品默认只读。修改不会同步到平台。
            {canWrite && <Button size="sm" variant="secondary" className="ml-auto" onClick={unlock}>解锁编辑</Button>}
          </div>
        )}
        {work.source_updated && !comparePath && (
          <div className="border-t border-gamboge-100 bg-gamboge-50 px-5 py-2 text-[13px] text-gamboge-700">
            {comic
              ? '源稿已更新。衍生漫画不会自动同步，请在漫画编辑器中核对并改写旁白、对白。'
              : '源稿已更新。衍生作品不会自动重新改写，可以在「对照改写」中对需要的段落重新改写。'}
          </div>
        )}
        {platformSourceChanged && work.revision > 1 && (
          <div className="flex flex-wrap items-center gap-3 border-t border-gamboge-100 bg-gamboge-50 px-5 py-2 text-[13px] text-gamboge-800">
            平台来源内容和本地草稿都已修改；系统不会自动合并。
            <Button size="sm" variant="secondary" className="ml-auto" disabled={platformSource.isLoading || !platformSourceDiff}
              onClick={() => setPlatformSourceDiffOpen(true)}>查看差异</Button>
          </div>
        )}
        {work.draft_maybe_published && (
          <div className="flex items-center gap-3 border-t border-gamboge-100 bg-gamboge-50 px-5 py-2 text-[13px] text-gamboge-800">
            草稿可能已从公众号草稿箱消失（或许已发表）。系统不会自动改状态。
            <Button size="sm" variant="secondary" className="ml-auto" onClick={async () => {
              try {
                const r = await post<{ maybe_published: boolean; message: string }>(`/works/${work.id}/wechat/sync-draft`)
                toast.message(r.message)
                await q.refetch()
              } catch (e) { toast.error(errorMessage(e)) }
            }}>重新同步</Button>
            <Link to={`/works/${work.id}/push`} className="text-[13px] font-medium underline">去回填</Link>
          </div>
        )}
        {work.human_edit_ratio != null && (
          <div className="border-t border-mist-100 bg-mist-50/80 px-5 py-1.5 text-[12px] text-mist-500">
            人工修改比例约 {Math.round(work.human_edit_ratio * 100)}%（相对 AI 初稿，仅自查参考）
          </div>
        )}
      </header>
      {/* REF41 P3：发布分区（含回读面板）放在 sticky header 之外。桌面形态的
          desktop-work-layout 是固定高度 + overflow: clip，面板留在 header 内会被
          底部 26px 状态栏裁掉“改为手动/重新填写”按钮（P4 加入能力块后撑高）。 */}
      <div className={cn('contents', desktopPresentation && 'w00-body', desktopPresentation && focus && 'w00-body-focus')}>
        {!focus && !editorPath && !comparePath && (desktopPresentation
          ? <div className="w00-publish"><PublishManifestPanel work={work} compact /></div>
          : <PublishManifestPanel work={work} />)}
        <div key={location.pathname} className={cn('min-h-0 flex-1 animate-fade-in', desktopPresentation && 'w00-outlet', desktopPresentation && location.pathname.endsWith('/overview') && 'w00-outlet-overview', desktopPresentation && ['pack', 'preview', 'push'].some((tab) => location.pathname.endsWith('/' + tab)) && 'desktop-work-tab-outlet')}>
          {/* 作品页没有可见 h1（标题在可编辑控件里），补一个只给读屏用的页面标题。 */}
          <h1 className="sr-only">{work.title || '未命名作品'} · {platformLabelOf(work.platform)} · {platformFormatLabel(work.platform, work.content_format)}</h1>
          <Outlet context={ctx} />
        </div>
      </div>
      <Versions work={work} open={versions} onClose={() => setVersions(false)} onRestored={setWork} />
      {readonlyHelp && <Dialog open onClose={() => setReadonlyHelp(false)} title="观察者权限">
        <p className="text-[13px] leading-7 text-mist-600">观察者可以阅读作品、发表评论和导出内容，但不能编辑段落、生成内容、检查确认、派生、复制或推送。需要编辑权限时，请联系工作区所有者调整成员角色。</p>
      </Dialog>}
      {forms && <FormOrchestrationDialog open onClose={() => setForms(false)} work={work} onDerive={() => setDerive(true)} />}
      {derive && <DeriveDialog open onClose={() => setDerive(false)} workId={work.id} platform={work.platform} format={work.content_format} />}
      {platformSourceDiffOpen && platformSource.data && platformSourceDiff && <Dialog open onClose={() => setPlatformSourceDiffOpen(false)}
        title="平台来源与本地草稿差异" desc={`来源正文修订 ${work.platform_source_content_revision} → ${platformSource.data.content_revision}。以下只展示差异片段，不会自动写入本地作品。`} width="max-w-5xl">
        <div className="grid gap-4 md:grid-cols-2">
          <section className="min-w-0">
            <h3 className="mb-2 text-sm font-semibold text-mist-800">平台当前内容：移除或变更部分</h3>
            <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-mist-200 bg-mist-50 p-4 font-sans text-[13px] leading-6">{platformSourceDiff.source || '（此处没有待移除的文字）'}</pre>
          </section>
          <section className="min-w-0">
            <h3 className="mb-2 text-sm font-semibold text-mist-800">本地草稿：新增或变更部分</h3>
            <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-mist-200 bg-white p-4 font-sans text-[13px] leading-6">{platformSourceDiff.local || '（此处没有新增的文字）'}</pre>
          </section>
        </div>
      </Dialog>}
    </div>
  )
}
