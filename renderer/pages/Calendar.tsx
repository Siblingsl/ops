import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { CalendarDays, ChevronLeft, ChevronRight, FileText, Info, Lightbulb, X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { Dialog } from '@/components/dialog'
import { Button, Card, cn, Empty, FormatBadge, Notice, PageHeader, PageLoading, PageState, PlatformMark, Select, StatusBadge, Tabs, platformLabelOf, platformFormatLabel } from '@/components/ui'
import { errorMessage, get, patch } from '@/lib/api'
import { useAccounts, useCanWrite, useCurrentAccount, useMe } from '@/lib/session'
import type { CalendarItem, TopicPage, WorkListItem, WorkStatus } from '@/lib/types'
import './calendar/calendar-p05.css'

const pad = (n: number) => String(n).padStart(2, '0')
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const WEEK = ['一', '二', '三', '四', '五', '六', '日']
// P05 §6-3 禁紫：第 5 色原 #7a5af5（紫罗兰）换成同明度青蓝 #6FCBDD（HSL 190° / L 65%），
// 调色板色相均需避开 260–300，由 tests/p05-calendar-palette.test.mjs 固化为断言。
const ACCOUNT_COLORS = ['#3b6fd8', '#d9822b', '#2f9e74', '#b8478f', '#6FCBDD', '#c2410c', '#0e7490', '#65a30d']

const mondayOf = (d: Date) => { const m = new Date(d.getFullYear(), d.getMonth(), d.getDate()); m.setDate(m.getDate() - ((m.getDay() + 6) % 7)); return m }

type Phase = 'writing' | 'ready' | 'published'
const phaseOf = (it: CalendarItem): Phase => {
  if (it.date_kind === 'published' || it.status === 'published') return 'published'
  if (['ready', 'pushed', 'packed'].includes(it.status)) return 'ready'
  return 'writing'
}
const phaseClass: Record<Phase, string> = {
  writing: 'bg-gamboge-50 text-gamboge-700',
  ready: 'bg-ink-50 text-ink-800',
  published: 'bg-success/10 text-success',
}

// OP-02：日历作品按状态直达当前步骤；计划日期只是提醒，不触发自动发布。
function nextWorkAction(it: CalendarItem): { to: string; label: string } {
  if (it.date_kind === 'published' || it.status === 'published') {
    return { to: `/a/${it.account_id}/review?work=${it.id}`, label: '去复盘' }
  }
  if (it.status === 'pushed') return { to: `/works/${it.id}/push#backfill`, label: '去回填' }
  if (it.status === 'packed') return { to: `/works/${it.id}/pack#backfill`, label: '去回填' }
  if (it.status === 'ready') return it.platform === 'wechat_mp'
    ? { to: `/works/${it.id}/push`, label: '写入草稿' }
    : { to: `/works/${it.id}/pack`, label: '准备发布包' }
  if (it.status === 'checking' || it.status === 'reviewing') return { to: `/works/${it.id}/check`, label: '继续检查' }
  return { to: `/works/${it.id}`, label: '继续创作' }
}

/** Calendar (EX-B-02): 计划发布日 only. Dates are reminders for people; nothing is ever pushed or published on a date (HC-16). */
export default function CalendarPage() {
  const desktopPresentation = document.documentElement.dataset.presentation === 'ops-creative-desktop'
  const acc = useCurrentAccount()
  const roleCanWrite = useCanWrite()
  const { data: me } = useMe()
  // P05 §6-1：viewer 只读。me 尚未加载时也按只读处理，避免首帧误开排期弹窗。
  const canWrite = Boolean(me) && roleCanWrite
  const accountsQ = useAccounts()
  const accounts = accountsQ.data
  const [view, setView] = useState<'month' | 'week'>('month')
  const [anchor, setAnchor] = useState(() => new Date())
  const [scope, setScope] = useState<'account' | 'all'>('account')
  const [side, setSide] = useState<'works' | 'topics'>('works')
  const [scheduleOpen, setScheduleOpen] = useState(false)
  const [scheduleSelection, setScheduleSelection] = useState('')
  const [scheduleDate, setScheduleDate] = useState(iso(new Date()))
  const [dragOver, setDragOver] = useState('')
  const month = new Date(anchor.getFullYear(), anchor.getMonth(), 1)
  const grid = useMemo(() => {
    const start = view === 'week' ? mondayOf(anchor) : mondayOf(new Date(anchor.getFullYear(), anchor.getMonth(), 1))
    const monthCellCount = Math.ceil((((new Date(anchor.getFullYear(), anchor.getMonth(), 1).getDay() + 6) % 7) + new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0).getDate()) / 7) * 7
    return Array.from({ length: view === 'week' ? 7 : monthCellCount }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d })
  }, [anchor, view])
  const from = iso(grid[0])
  const to = iso(grid[grid.length - 1])
  const cal = useQuery({
    queryKey: ['calendar', from, to, scope, acc?.id],
    queryFn: () => get<{ items: CalendarItem[] }>(`/calendar?from=${from}&to=${to}${scope === 'account' && acc ? `&account_id=${acc.id}` : ''}`),
    enabled: !!acc,
  })
  const works = useQuery({
    queryKey: ['works', acc?.id, ''],
    queryFn: () => get<WorkListItem[]>(`/accounts/${acc!.id}/works?q=`),
    enabled: !!acc,
  })
  const topics = useInfiniteQuery({
    queryKey: ['topics', acc?.id, 'calendar'],
    queryFn: ({ pageParam }) => get<TopicPage>(`/accounts/${acc!.id}/topics?limit=50${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`),
    initialPageParam: '' as string,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: !!acc,
  })
  const pageHeader = <PageHeader title="内容日历" desc={desktopPresentation ? '计划是提醒，发布仍由你在平台完成。' : '把作品和选题拖到某一天，设为「计划发布日」。到日子只会提醒你，发布永远由你在平台后台完成。'}
    action={desktopPresentation
      ? <label className="desktop-calendar-scope-label"><span>账号范围</span><Select aria-label="日历账号范围" className="desktop-calendar-scope" value={scope} onChange={(e) => setScope(e.target.value as typeof scope)}><option value="account">当前账号</option><option value="all">全部账号</option></Select></label>
      : <Tabs value={scope} onChange={setScope} items={[{ value: 'account', label: '当前账号' }, { value: 'all', label: '全部账号' }]} />} />
  // E-02（docs/46 §6 E-02 UE-02-1）：账号列表已加载、无错误且工作区信息就绪时，
  // 无账号渲染引导空态并提供「去添加账号」入口；空态不挂载月网格交互。
  const showEmptyAccounts = (accounts ?? []).length === 0 && !accountsQ.isLoading && !accountsQ.isError && Boolean(me)
  if (!acc) {
    if (showEmptyAccounts) return (
      <div className="animate-fade-in desktop-calendar-page">
        {pageHeader}
        <div className="desktop-calendar-state-wrap mx-auto max-w-2xl px-6 py-16">
          <div data-testid="calendar-empty-accounts">
            <Empty icon={<CalendarDays className="size-5" />} title="还没有可用账号，添加账号后即可安排内容日历"
              action={<Link to="/settings/accounts"><Button size="sm">去添加账号</Button></Link>} />
          </div>
        </div>
      </div>
    )
    return <PageLoading />
  }
  // XC-04：日历请求失败要给"加载失败 + 重试"，不能显示成空白日历。
  if (cal.isError || works.isError || topics.isError) {
    return <div className="animate-fade-in desktop-calendar-page">
      {pageHeader}
      <div className="mx-auto max-w-2xl px-6 py-16 desktop-calendar-state-wrap"><PageState loading={false}
        error={cal.error ?? works.error ?? topics.error}
        onRetry={() => { void cal.refetch(); void works.refetch(); void topics.refetch() }} /></div>
    </div>
  }
  const colorOf = (accountId: string) => {
    const i = (accounts ?? []).findIndex((a) => a.id === accountId)
    return ACCOUNT_COLORS[(i < 0 ? 0 : i) % ACCOUNT_COLORS.length]
  }
  const byDate = new Map<string, CalendarItem[]>()
  for (const it of cal.data?.items ?? []) byDate.set(it.date, [...(byDate.get(it.date) ?? []), it])
  const unplanned = (works.data ?? []).filter((w) => !w.planned_date && ['drafting', 'checking', 'reviewing', 'ready'].includes(w.status))
  const topicList = topics.data?.pages.flatMap((page) => page.items) ?? []
  const unplannedTopics = topicList.filter((t) => !t.planned_date && !t.work_id && t.status !== 'dropped')
  const scheduleOptions = side === 'works'
    ? unplanned.map((w) => ({ id: w.id, title: w.title || '未命名作品' }))
    : unplannedTopics.map((t) => ({ id: t.id, title: t.title }))
  const today = iso(new Date())
  const shownAccounts = [...new Map((cal.data?.items ?? []).map((it) => [it.account_id, it.account_name])).entries()]

  const setDate = async (kind: 'work' | 'topic', id: string, date: string) => {
    if (!canWrite) {
      toast.info('只读成员不能修改计划发布日')
      return false
    }
    try {
      await patch(kind === 'work' ? `/works/${id}` : `/topics/${id}`, { planned_date: date })
      void cal.refetch()
      void (kind === 'work' ? works.refetch() : topics.refetch())
      toast.success(date ? `计划发布日已设为 ${date}` : '已取消计划发布日', { description: '到日子只会在工作台提醒你，不会自动发布。' })
      return true
    } catch (e) {
      toast.error(errorMessage(e))
      return false
    }
  }
  const openSchedule = () => {
    if (!canWrite) {
      toast.info('只读成员不能修改计划发布日')
      return
    }
    setScheduleSelection(scheduleOptions[0]?.id ?? '')
    setScheduleDate(iso(new Date()))
    setScheduleOpen(true)
  }
  const saveSchedule = async () => {
    if (!canWrite || !scheduleSelection || !scheduleDate) return
    const saved = await setDate(side === 'works' ? 'work' : 'topic', scheduleSelection, scheduleDate)
    if (saved) setScheduleOpen(false)
  }
  const onDrop = (date: string, e: React.DragEvent) => {
    e.preventDefault()
    setDragOver('')
    const raw = e.dataTransfer.getData('text/ops-plan')
    if (!raw || !canWrite) return
    let payload: { kind?: unknown; id?: unknown }
    try {
      payload = JSON.parse(raw) as { kind?: unknown; id?: unknown }
    } catch {
      // 外部拖拽内容不可信；坏 JSON 直接忽略，不能把异常抛到页面。
      return
    }
    if ((payload.kind !== 'work' && payload.kind !== 'topic') || typeof payload.id !== 'string' || !payload.id) return
    void setDate(payload.kind, payload.id, date)
  }
  const dragStart = (kind: string, id: string) => (e: React.DragEvent) => e.dataTransfer.setData('text/ops-plan', JSON.stringify({ kind, id }))
  const shift = (n: number) => setAnchor(view === 'week'
    ? new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate() + n * 7)
    : new Date(anchor.getFullYear(), anchor.getMonth() + n, 1))
  const label = view === 'week'
    ? `${grid[0].getMonth() + 1} 月 ${grid[0].getDate()} 日 – ${grid[6].getMonth() + 1} 月 ${grid[6].getDate()} 日`
    : `${month.getFullYear()} 年 ${month.getMonth() + 1} 月`
  const perCell = view === 'week' ? 30 : 4

  const isLoadingCalendar = cal.isLoading && !cal.data
  const isEmptyMonth = !isLoadingCalendar && (cal.data?.items.length ?? 0) === 0

  return (
    <div className="animate-fade-in desktop-calendar-page">
      {pageHeader}
      {desktopPresentation && isLoadingCalendar ? (
        <div className="calendar-loading-card desktop-calendar-loading" aria-busy="true">
          <div className="calendar-loading-head">
            <div><div className="calendar-loading-title" /><div className="calendar-loading-sub" /></div>
            <div className="calendar-loading-title calendar-loading-date" />
          </div>
          <div className="calendar-loading-grid">
            {Array.from({ length: 35 }, (_, i) => (
              <div className="calendar-loading-cell" key={i}>
                <div className="calendar-loading-line date" />
                <div className="calendar-loading-line" />
                <div className="calendar-loading-line short" />
              </div>
            ))}
          </div>
        </div>
      ) : (
        <>
      {desktopPresentation && isEmptyMonth && (
        <div className="calendar-empty-note show desktop-calendar-empty-note">
          <CalendarDays className="size-4 shrink-0" />
          <span>{view === 'month' ? '这个月还没有计划发布日。点任意日期，或从下方未排期作品开始。' : '这个周还没有计划发布日。点任意日期，或从下方未排期作品开始。'}</span>
        </div>
      )}
      <div className="grid gap-5 xl:grid-cols-[1fr_280px] desktop-calendar-layout" data-testid="desktop-calendar-layout">
        <div className="desktop-calendar-main">
          <div className="flex flex-wrap items-center justify-between gap-2 desktop-calendar-toolbar" data-testid="desktop-calendar-toolbar">
            <div className="calendar-nav flex items-center gap-1">
              <Button size="sm" variant="ghost" className="desktop-calendar-nav-button calendar-nav-btn" aria-label="上一页" icon={<ChevronLeft className="size-4" />} onClick={() => shift(-1)} />
              <span className="font-display calendar-label text-[16px] font-semibold text-mist-900">{label}</span>
              <Button size="sm" variant="ghost" className="desktop-calendar-nav-button calendar-nav-btn" aria-label="下一页" icon={<ChevronRight className="size-4" />} onClick={() => shift(1)} />
            </div>
            <div className="calendar-toolbar-right flex items-center gap-2">
              <Button size="sm" variant="ghost" className="calendar-today-btn" onClick={() => setAnchor(new Date())}>{view === 'week' ? '回到本周' : '回到本月'}</Button>
              <Tabs value={view} onChange={setView} className="desktop-calendar-view-tabs calendar-view-tabs" items={[{ value: 'month', label: '月' }, { value: 'week', label: '周' }]} />
            </div>
          </div>
          <Card className="overflow-hidden desktop-calendar-card calendar-card" data-testid="desktop-calendar-card">
          <div key={view} className="animate-fade-in desktop-calendar-days calendar-days" data-testid="desktop-calendar-days">
            <div className="grid grid-cols-7 bg-mist-50/60 text-center text-[11.5px] text-mist-400 desktop-calendar-weekdays calendar-weekdays" data-testid="desktop-calendar-weekdays">
              {WEEK.map((w, i) => <div key={w} className="calendar-weekday py-1.5">周{w}{view === 'week' && ` · ${grid[i].getDate()}`}</div>)}
            </div>
            <div className="grid grid-cols-7 desktop-calendar-month-grid calendar-grid" data-testid="desktop-calendar-month-grid">
              {grid.map((d) => {
                const k = iso(d)
                const items = byDate.get(k) ?? []
                const other = view === 'month' && d.getMonth() !== month.getMonth()
                return (
                  <div key={k}
                    data-date={k}
                    role={desktopPresentation && canWrite ? 'button' : undefined}
                    tabIndex={desktopPresentation && canWrite ? 0 : undefined}
                    onClick={(e) => {
                      if (!desktopPresentation || (e.target as HTMLElement).closest('a,button')) return
                      if (!canWrite) {
                        toast.info('只读成员不能修改计划发布日')
                        return
                      }
                      setScheduleDate(k)
                      setSide('works')
                      setScheduleSelection(unplanned[0]?.id ?? '')
                      setScheduleOpen(true)
                    }}
                    onDragOver={(e) => { if (canWrite) { e.preventDefault(); setDragOver(k) } }}
                    onDragLeave={() => setDragOver((v) => (v === k ? '' : v))}
                    onDrop={(e) => onDrop(k, e)}
                    className={cn('calendar-day border-b border-r border-mist-100 p-1.5 transition-colors', view === 'week' ? 'week-cell min-h-[420px]' : 'min-h-[92px] sm:min-h-[110px]',
                      other && 'other-month bg-mist-50/50', k === today && 'today', dragOver === k && 'drag-over bg-ink-50 ring-2 ring-inset ring-ink-300')}>
                    {view === 'month' && (
                      <div className="calendar-date">
                        <span className={cn('flex size-6 items-center justify-center rounded-full text-[12px] tabular-nums calendar-date-num',
                          k === today ? 'bg-ink-600 font-bold text-white' : other ? 'text-mist-300' : 'text-mist-600')}>{d.getDate()}</span>
                      </div>
                    )}
                    {view === 'week' && k === today && <div className="calendar-week-today-line mb-1 h-0.5 rounded bg-ink-500" />}
                    <div className="calendar-events space-y-1">
                      {items.slice(0, perCell).map((it) => {
                        const action = it.kind === 'work'
                          ? nextWorkAction(it)
                          : { to: `/a/${it.account_id}/topics?focus=${it.id}`, label: '查看选题' }
                        const phase = phaseOf(it)
                        const itemTitle = `${platformLabelOf(it.platform)} · ${it.content_format ? platformFormatLabel(it.platform,it.content_format) : '选题'} · ${it.account_name} · ${it.title || '未命名'}${it.date_kind === 'published' ? '（已发布）' : '（计划）'} · 下一步：${action.label}`
                        return <div key={it.kind + it.id} className="calendar-event-row flex min-w-0 items-center gap-0.5">
                          <Link to={action.to} draggable={canWrite && it.date_kind === 'planned'} onDragStart={dragStart(it.kind, it.id)}
                            title={itemTitle} aria-label={`${it.title || '未命名'}；下一步：${action.label}`}
                            style={scope === 'all' ? { borderLeft: `4px solid ${colorOf(it.account_id)}` } : undefined}
                            className={cn('calendar-event flex min-w-0 flex-1 flex-col gap-0.5 rounded px-1 py-0.5 leading-tight', phase, it.kind === 'topic' ? 'topic' : '', scope === 'all' && 'scope-all',
                              view === 'week' ? 'text-[12px]' : 'text-[11.5px]',
                              it.kind === 'topic' ? 'border border-dashed border-gamboge-300 text-gamboge-700' : phaseClass[phase])}>
                            <span className="calendar-event-title flex min-w-0 items-center gap-1">
                              {scope === 'all' && <span className="calendar-platform"><PlatformMark platform={it.platform} size="sm" /></span>}
                              {it.kind === 'topic' && <Lightbulb className="calendar-topic-icon size-3 shrink-0" />}
                              {it.content_format && <span className="shrink-0"><FormatBadge platform={it.platform} format={it.content_format} /></span>}
                              <span className={cn('title-text', view === 'week' ? 'min-w-0 line-clamp-2' : 'min-w-0 truncate')}>{it.title || '未命名'}</span>
                            </span>
                            <span className="calendar-event-next truncate pl-1 text-[10px] opacity-75">下一步：{action.label}</span>
                          </Link>
                          {canWrite && it.date_kind === 'planned' && <button type="button"
                            aria-label={`清除《${it.title || '未命名作品'}》的计划发布日`} title="清除计划发布日"
                            onClick={(e) => { e.stopPropagation(); void setDate(it.kind, it.id, '') }}
                            className="calendar-clear shrink-0 rounded p-0.5 text-mist-400 hover:bg-white hover:text-danger">
                            <X className="size-3" />
                          </button>}
                        </div>
                      })}
                      {items.length > perCell && <div className="calendar-more px-1 text-[11px] text-mist-400">还有 {items.length - perCell} 项</div>}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
          </Card>
        </div>
        <div className="space-y-4 desktop-calendar-side">
          <Card className="desktop-calendar-unplanned calendar-unplanned p-4" data-testid="desktop-calendar-unplanned">
            {desktopPresentation ? (
              <>
                <div className="desktop-calendar-unplanned-heading calendar-unplanned-head">
                  <h2>未排期的作品与选题</h2>
                  <Button size="sm" variant="ghost" className="calendar-unplanned-cta" onClick={openSchedule} disabled={!canWrite}>选择日期排期</Button>
                </div>
                <p className="calendar-unplanned-count">共 {unplanned.length} 篇作品、{unplannedTopics.length} 条选题未排期</p>
                {unplanned[0] ? (
                  <div className="desktop-calendar-unplanned-meta calendar-unplanned-meta" draggable={canWrite} onDragStart={dragStart('work', unplanned[0].id)}>
                    <FileText className="size-4 shrink-0" />
                    <Link to={`/works/${unplanned[0].id}`} className="desktop-calendar-unplanned-title calendar-unplanned-title">{unplanned[0].title || '未命名作品'}</Link>
                    <StatusBadge status={unplanned[0].status as WorkStatus} />
                    <span>可拖动到日期；也可点「选择日期排期」。</span>
                  </div>
                ) : unplannedTopics[0] ? (
                  <div className="desktop-calendar-unplanned-meta calendar-unplanned-meta" draggable={canWrite} onDragStart={dragStart('topic', unplannedTopics[0].id)}>
                    <Lightbulb className="size-4 shrink-0" />
                    <Link to={`/a/${acc.id}/topics?focus=${unplannedTopics[0].id}`} className="desktop-calendar-unplanned-title calendar-unplanned-title">{unplannedTopics[0].title}</Link>
                    <span>{unplannedTopics[0].status === 'adopted' ? '已采用' : '待定'}</span>
                    <span>可拖动到日期；也可点「选择日期排期」。</span>
                  </div>
                ) : <p className="desktop-calendar-unplanned-empty calendar-unplanned-empty">没有待排期的作品或选题</p>}
                {(unplanned.length + unplannedTopics.length) > 1 && (
                  <p className="calendar-unplanned-count">还有 {unplanned.length + unplannedTopics.length - 1} 项，可在弹窗中查看并逐项设置。</p>
                )}
              </>
            ) : (
              <>
                <div className="mb-2 flex items-center gap-2 text-[13.5px] font-semibold text-mist-900"><CalendarDays className="size-4 text-ink-600" />未排期</div>
                <Tabs value={side} onChange={setSide} className="mb-2" items={[{ value: 'works', label: `作品 ${unplanned.length}` }, { value: 'topics', label: `选题 ${unplannedTopics.length}` }]} />
                <p className="mb-3 text-[12px] text-mist-500">拖到日历上的某一天，或直接选日期。</p>
                <div key={side} className="animate-fade-in">
                  {side === 'works' ? (
                    unplanned.length === 0 ? <p className="py-4 text-center text-[12.5px] text-mist-400">作品都排好了</p> : (
                      <ul className="space-y-1.5">
                        {unplanned.slice(0, 20).map((w) => (
                          <li key={w.id} draggable={canWrite} onDragStart={dragStart('work', w.id)}
                            className="rounded-lg border border-mist-200 bg-white px-2.5 py-2 text-[12.5px] hover:border-ink-200">
                            <div className="flex items-center gap-2">
                              <Link to={`/works/${w.id}`} className="min-w-0 flex-1 truncate font-medium text-mist-800 hover:text-ink-700">{w.title || '未命名作品'}</Link>
                              <StatusBadge status={w.status as WorkStatus} />
                            </div>
                            {canWrite && <input type="date" aria-label="计划发布日" className="mt-1.5 w-full rounded border border-mist-200 px-1.5 py-0.5 text-[12px] text-mist-600" onChange={(e) => e.target.value && setDate('work', w.id, e.target.value)} />}
                          </li>
                        ))}
                      </ul>
                    )
                  ) : unplannedTopics.length === 0 ? (
                    <p className="py-4 text-center text-[12.5px] text-mist-400">没有待排期的选题，<Link to={`/a/${acc.id}/topics`} className="text-ink-700 hover:underline">去选题池</Link></p>
                  ) : (
                    <ul className="space-y-1.5">
                      {unplannedTopics.slice(0, 20).map((t) => (
                        <li key={t.id} draggable={canWrite} onDragStart={dragStart('topic', t.id)}
                          className="rounded-lg border border-dashed border-gamboge-300 bg-white px-2.5 py-2 text-[12.5px] hover:border-gamboge-400">
                          <div className="flex items-center gap-2">
                            <Lightbulb className="size-3.5 shrink-0 text-gamboge-500" />
                            <Link to={`/a/${acc.id}/topics?focus=${t.id}`} className="min-w-0 flex-1 truncate font-medium text-mist-800 hover:text-ink-700">{t.title}</Link>
                            <span className="shrink-0 text-[11px] text-mist-400">{t.status === 'adopted' ? '已采用' : '待定'}</span>
                          </div>
                          {canWrite && <input type="date" aria-label="计划发布日" className="mt-1.5 w-full rounded border border-mist-200 px-1.5 py-0.5 text-[12px] text-mist-600" onChange={(e) => e.target.value && setDate('topic', t.id, e.target.value)} />}
                        </li>
                      ))}
                      {topics.hasNextPage && <li className="pt-2"><Button size="sm" variant="ghost" loading={topics.isFetchingNextPage} onClick={() => void topics.fetchNextPage()}>加载更多选题</Button></li>}
                    </ul>
                  )}
                </div>
              </>
            )}
          </Card>
          {desktopPresentation && (
            <div className="calendar-legend desktop-calendar-legend">
              <span className="calendar-legend-item"><i className="calendar-legend-dot writing" />创作中</span>
              <span className="calendar-legend-item"><i className="calendar-legend-dot ready" />可发布 / 已推送 / 发布包</span>
              <span className="calendar-legend-item"><i className="calendar-legend-dot published" />已发布</span>
              <span className="calendar-legend-item"><i className="calendar-legend-dot topic" />计划中的选题</span>
              <span className="calendar-legend-note">计划发布日只是提醒；到日子只会在工作台出现，系统不会自动写入草稿、推送或发布。</span>
            </div>
          )}
          {desktopPresentation && scope === 'all' && shownAccounts.length > 0 && (
            <div className="calendar-account-legend show desktop-calendar-account-legend">
              <strong>账号颜色</strong>
              {shownAccounts.map(([id, name]) => (
                <span key={id} className="calendar-account-item"><i className="calendar-account-dot" style={{ background: colorOf(id) }} />{name}</span>
              ))}
            </div>
          )}
          {!desktopPresentation && <Notice icon={<Info className="size-4" />}>
            <b>计划发布日</b>只是给人看的提醒：到日子会出现在工作台「现在最值得做的」里。系统不会在这一天自动写入草稿、推送或发布。
          </Notice>}
          {!desktopPresentation && <div className="flex flex-wrap gap-3 px-1 text-[11.5px] text-mist-500">
            <span className="flex items-center gap-1"><span className="size-2.5 rounded bg-gamboge-100" />创作中</span>
            <span className="flex items-center gap-1"><span className="size-2.5 rounded bg-ink-100" />可发布</span>
            <span className="flex items-center gap-1"><span className="size-2.5 rounded bg-success/20" />已发布</span>
            <span className="flex items-center gap-1"><span className="size-2.5 rounded border border-dashed border-gamboge-400" />计划中的选题</span>
          </div>}
          {!desktopPresentation && scope === 'all' && shownAccounts.length > 0 && (
            <div className="flex flex-wrap gap-3 px-1 text-[11.5px] text-mist-500">
              {shownAccounts.map(([id, name]) => (
                <span key={id} className="flex items-center gap-1"><span className="size-2.5 rounded-full" style={{ background: colorOf(id) }} />{name}</span>
              ))}
            </div>
          )}
        </div>
      </div>
        </>
      )}
      {desktopPresentation && (
        <Dialog open={scheduleOpen} onClose={() => setScheduleOpen(false)} title="计划发布日" desc="日期只用于提醒，不自动推送或发布。" width="max-w-[440px]" className="calendar-schedule-dialog"
          footer={<><Button variant="ghost" onClick={() => setScheduleOpen(false)}>取消</Button><Button variant="primary" onClick={() => void saveSchedule()} disabled={!canWrite || !scheduleSelection || !scheduleDate}>保存排期</Button></>}>
          <div className="space-y-4 calendar-schedule-body">
            <Tabs value={side} onChange={(next) => {
              setSide(next)
              const options = next === 'works' ? unplanned : unplannedTopics
              setScheduleSelection(options[0]?.id ?? '')
            }} className="calendar-schedule-tabs" items={[{ value: 'works', label: `作品 ${unplanned.length}` }, { value: 'topics', label: `选题 ${unplannedTopics.length}` }]} />
            {scheduleOptions.length > 0 ? (
              <label className="block space-y-1.5 text-[12px] text-mist-600 calendar-schedule-field">
                <span>选择{side === 'works' ? '作品' : '选题'}</span>
                <Select aria-label={`选择${side === 'works' ? '作品' : '选题'}`} className="calendar-schedule-select" value={scheduleSelection} onChange={(e) => setScheduleSelection(e.target.value)}>
                  {scheduleOptions.map((option) => <option key={option.id} value={option.id}>{option.title}</option>)}
                </Select>
              </label>
            ) : <p className="calendar-schedule-empty">没有待排期的{side === 'works' ? '作品' : '选题'}</p>}
            {scheduleSelection && <p className="calendar-schedule-selected">已选：{scheduleOptions.find((option) => option.id === scheduleSelection)?.title}</p>}
            <label className="block space-y-1.5 text-[12px] text-mist-600 calendar-schedule-field">
              <span>选择日期</span>
              <input type="date" aria-label="计划发布日" value={scheduleDate} onChange={(e) => setScheduleDate(e.target.value)} className="calendar-schedule-date w-full rounded-lg border border-mist-200 px-3 py-2 text-[13px] text-mist-800" />
            </label>
            <div className="calendar-schedule-note">
              <Info className="size-3.5 shrink-0" />
              <span><strong>只是计划：</strong>到日子会出现在工作台提醒里，发布仍由你在平台后台完成。</span>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  )
}
