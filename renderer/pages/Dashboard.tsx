import { openCreateWork } from '@/components/create-work-panel'
import { DemoImportRow, DemoModeBanner, OnboardingStepsCard } from '@/components/demo-onboarding'
import { FirstValueGuide } from '@/components/first-value-guide'
import { openQuickCollect } from '@/components/quick-collect'
import { DailyPanel } from './ops/Daily'
import HotPanel from './ops/Hot'
import { useQuery } from '@tanstack/react-query'
import { ArrowRight, BookOpenCheck, Bot, CalendarDays, Check, CheckCircle2, ChevronDown, Circle, ClipboardCheck, Compass, Cpu, FilePen, HeartPulse, KeyRound, Lightbulb, PenLine, Send, Shield, TrendingUp, UploadCloud } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Button, Card, cn, platformFormatDefs, platformFormatLabel, PageHeader, PageState, StatusBadge, statusMeta, Badge } from '@/components/ui'
import { get } from '@/lib/api'
import { fmtNum, relTime } from '@/lib/format'
import { useAgentBootstrap } from '@/lib/agent'
import { useCanWrite, useCurrentAccount } from '@/lib/session'
import { currentAccountSettingsPath } from '@/lib/desktop-settings'
import type { Account, AILimit, ContentFormat, DailyResult, HealthItem, NextAction, WorkStatus } from '@/lib/types'
import { usePrefetchWork, useRecentWorks } from '@/lib/v3'

interface Todo { work_id: string; title: string; status: WorkStatus; kind: string; hint: string; at: string; node?: number; content_format?: ContentFormat }
// DB-04：真实发布/计划日期按星期返回，前端不再按数量顺序点亮圆点。
interface RhythmDay { date: string; published: number; planned: number }
interface Rhythm { week_start?: string; published: number; planned: number; past_avg?: number; days?: RhythmDay[] }
interface Dash {
  account: Account
  counts: Partial<Record<WorkStatus, number>>
  todos: Todo[]
  pending_topics: number
  today_push: number
  daily_limit: number
  tokens_today: number
  ai_limit: AILimit
  setup: { ai: boolean; profile: boolean; samples: boolean; credential: boolean }
}

const groups: { kinds: string[]; title: string; icon: React.ReactNode; empty: string }[] = [
  { kinds: ['publish'], title: '待回填', icon: <UploadCloud className="size-4" />, empty: '没有等待回填的作品' },
  { kinds: ['push', 'pack'], title: '可发布', icon: <Send className="size-4" />, empty: '检查确认后的作品会出现在这里' },
  { kinds: ['write', 'check'], title: '进行中', icon: <FilePen className="size-4" />, empty: '还没有进行中的作品' },
  { kinds: ['metric'], title: '复盘提醒', icon: <TrendingUp className="size-4" />, empty: '发布满 1、3、7 天时提醒你录入数据' },
]

function todoLink(t: Todo, accountId: string, platform: Account['platform']) {
  switch (t.kind) {
    case 'check': return `/works/${t.work_id}/check`
    case 'push': return `/works/${t.work_id}/${platform === 'wechat_mp' ? 'push' : 'pack'}`
    case 'pack': return `/works/${t.work_id}/pack`
    case 'publish': return `/works/${t.work_id}/${platform === 'wechat_mp' && t.status !== 'packed' ? 'push' : 'pack'}`
    case 'metric': return `/a/${accountId}/review?work=${t.work_id}${t.node ? `&node=${t.node}` : ''}`
    default: return `/works/${t.work_id}`
  }
}

// DB-01：按钮文案按 kind 变化，不再一律"继续这篇作品"。
function todoAction(t: Todo, accountId: string, platform: Account['platform']) {
  const to = todoLink(t, accountId, platform)
  switch (t.kind) {
    case 'write': return { to, label: '继续写作', stage: '创作中' }
    case 'check': return { to, label: '去继续检查', stage: '检查中' }
    case 'publish': return { to, label: '去回填链接', stage: '待回填' }
    case 'push':
    case 'pack': return { to, label: '去发布', stage: '可发布' }
    case 'metric': return { to, label: '去录数据', stage: '复盘提醒' }
    default: return { to, label: '打开这篇作品', stage: statusMeta[t.status as WorkStatus]?.label ?? '' }
  }
}

export function useCreateWork(accountId?: string, platform?: Account['platform']) {
  // NW-A4：所有入口只打开同一个创建面板；真正创建收敛到 CreateWorkPanel + 一个 HTTP 契约。
  return async (title = '', contentFormat?: ContentFormat) => {
    if (!accountId) return
    openCreateWork({ accountId, platform, title, format: contentFormat })
  }
}

function Stat({ label, value, sub, icon, to }: { label: string; value: React.ReactNode; sub?: React.ReactNode; icon: React.ReactNode; to?: string }) {
  const body = (
    <Card className={cn('p-4 transition', to && 'hover:border-mist-300 hover:shadow-pop')}>
      <div className="flex items-center justify-between text-mist-400">
        <span className="text-xs font-medium text-mist-500">{label}</span>
        <span className="[&>svg]:size-4">{icon}</span>
      </div>
      <div className="mt-2 font-display text-3xl font-bold leading-none tabular-nums text-mist-900">{value}</div>
      {sub && <div className="mt-1.5 text-xs text-mist-500">{sub}</div>}
    </Card>
  )
  return to ? <Link to={to}>{body}</Link> : body
}

// DB-03：把待办分组的 kind 映射到作品列表的状态筛选参数，让"查看全部"落到同一批作品上。
function groupStatus(kinds: string[]) {
  if (kinds.includes('publish') || kinds.includes('push') || kinds.includes('pack')) return 'out'
  if (kinds.includes('check')) return 'checking'
  if (kinds.includes('write')) return 'drafting'
  if (kinds.includes('metric')) return 'published'
  return 'all'
}

// DEV-A106（13 文档）：今日智能简报——AI 解读昨日数据与今日重点，每账号每天一条。
function BriefCard({ accountId }: { accountId: string }) {
  const [collapsed, setCollapsed] = useState(false)
  const q = useQuery({
    queryKey: ['brief', accountId],
    queryFn: () => get<{ brief: { items: string[] } | null; preparing?: boolean }>(`/accounts/${accountId}/brief`),
  })
  const items = q.data?.brief?.items ?? []
  if (!items.length) return null
  return (
    <Card className="p-5">
      <div className="flex items-center gap-2">
        <TrendingUp className="size-4 text-ink-600" />
        <h3 className="text-base font-semibold text-mist-900">今日智能简报</h3>
        <span className="text-xs text-mist-400">AI 解读，数字来自已录入的数据</span>
        <button type="button" aria-expanded={!collapsed} aria-controls="dashboard-brief-content" className="ml-auto cursor-pointer text-xs text-mist-400 hover:text-mist-600" onClick={() => setCollapsed(!collapsed)}>
          {collapsed ? '展开' : '收起'}
        </button>
      </div>
      <div id="dashboard-brief-content" aria-hidden={collapsed} className={`grid transition-[grid-template-rows,opacity] duration-200 ease-out ${collapsed ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100'}`}>
        <div className="min-h-0 overflow-hidden">
          <ul className="mt-2 space-y-1 text-sm text-mist-600">
          {items.map((it, i) => (
            <li key={i} className="flex gap-1.5"><span className="text-ink-500">·</span><span>{it}</span></li>
          ))}
          </ul>
        </div>
      </div>
      <Link to={`/a/${accountId}/ops`} className="mt-2 inline-block text-xs text-ink-600 hover:underline">去运营页处理今日推荐 →</Link>
    </Card>
  )
}

// DEV-UX02（D-052 第 2 条）：首屏只有一条按规则排好序的主线，每一项直接打开对应的下一步；不调用模型，不批量处理。
// DB-05：右栏摘要与主线列表共用同一个数据源和排序，避免两套「今天做什么」。
function useMainLine(accountId: string, hideSetup: boolean) {
  const { data: all, isLoading } = useQuery({ queryKey: ['next-actions', accountId, 'main'], queryFn: () => get<NextAction[]>(`/accounts/${accountId}/next-actions?limit=8`), staleTime: 30_000 })
  return { items: (all ?? []).filter((a) => !(hideSetup && a.kind === 'setup')), isLoading }
}

function MainLine({ accountId, hideSetup, panelID, onCreate }: { accountId: string; hideSetup: boolean; panelID?: string; onCreate?: () => void }) {
  const { items: data, isLoading } = useMainLine(accountId, hideSetup)
  if (isLoading) return null
  const [first, ...rest] = data
  return (
    <Card id={panelID} className="mb-6 overflow-hidden border-ink-100">
      <div className="flex items-center gap-2 border-b border-ink-100 bg-ink-50/50 px-5 py-3">
        <Compass className="size-4 text-ink-600" />
        <h3 className="text-base font-semibold text-mist-900">今天的主线</h3>
        <span className="text-xs text-mist-400">从第 1 项开始，逐项处理即可</span>
      </div>
      {!first ? (
        <div className="flex flex-wrap items-center gap-3 px-5 py-5">
          <CheckCircle2 className="size-5 shrink-0 text-success" />
          <span className="min-w-0 flex-1 truncate text-sm text-mist-700">主线已处理完，可新建一篇作品，或从选题池挑个题目。</span>
          {onCreate && <Button size="sm" variant="secondary" icon={<PenLine className="size-3.5" />} onClick={onCreate}>新建作品</Button>}
          <Link to={`/a/${accountId}/topics`} className="text-xs font-medium text-ink-700 hover:underline">去选题池</Link>
        </div>
      ) : (
        <>
          <Link to={first.link} className="group flex items-center gap-4 px-5 py-4 transition hover:bg-ink-50/40">
            <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-ink-600 text-sm font-bold text-white">1</span>
            <span className="min-w-0 flex-1 text-base font-medium text-mist-900 group-hover:text-ink-800">{first.text}</span>
            <span className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-ink-600 px-3.5 text-sm font-medium text-white group-hover:bg-ink-700">{first.action}<ArrowRight className="size-3.5" /></span>
          </Link>
          {rest.length > 0 && (
            <ul className="divide-y divide-mist-100 border-t border-mist-100">
              {rest.map((a, i) => (
                <li key={a.kind + (a.work_id ?? '') + i}>
                  <Link to={a.link} className="group flex items-center gap-3 px-5 py-2.5 transition hover:bg-mist-50">
                    <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-mist-100 text-xs font-bold text-mist-500">{i + 2}</span>
                    <span className="min-w-0 flex-1 text-sm text-mist-700 group-hover:text-ink-700">{a.text}</span>
                    <span className="shrink-0 rounded-full border border-mist-200 px-2.5 py-0.5 text-xs text-mist-600 group-hover:border-ink-300 group-hover:text-ink-700">{a.action}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  )
}

function HealthAndRhythm({ accountId }: { accountId: string }) {
  const health = useQuery({ queryKey: ['health', accountId], queryFn: () => get<{ score: number; items: HealthItem[] }>(`/accounts/${accountId}/health`), staleTime: 60_000 })
  const rhythm = useQuery({ queryKey: ['rhythm', accountId], queryFn: () => get<{ week_start: string; published: number; planned: number; past_avg: number }>(`/accounts/${accountId}/rhythm`), staleTime: 60_000 })
  return (
    <div className="mb-8 grid gap-4 lg:grid-cols-3">
      <Card className="p-5 lg:col-span-2">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <HeartPulse className="size-4 text-ink-600" />
            <h3 className="text-base font-semibold text-mist-900">AI 对这个账号的了解程度</h3>
          </div>
          {health.data && <span className="font-display text-2xl font-bold tabular-nums text-mist-900">{health.data.score}<span className="text-sm text-mist-400"> / 100</span></span>}
        </div>
        <div className="mt-3 grid gap-x-6 gap-y-2.5 sm:grid-cols-2">
          {(health.data?.items ?? []).map((it) => (
            <Link key={it.key} to={it.link} className="group block">
              <div className="flex items-center justify-between text-xs">
                <span className="text-mist-700 group-hover:text-ink-700">{it.label}</span>
                <span className="tabular-nums text-mist-400">{it.score}/{it.max}</span>
              </div>
              <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-mist-100">
                <div className={cn('h-full rounded-full', it.score >= it.max ? 'bg-success' : 'bg-ink-500')} style={{ width: `${Math.round((it.score / it.max) * 100)}%` }} />
              </div>
              {it.hint && <p className="mt-0.5 text-xs text-mist-400">{it.hint}</p>}
            </Link>
          ))}
        </div>
      </Card>
      <Card className="p-5">
        <div className="flex items-center gap-2">
          <CalendarDays className="size-4 text-ink-600" />
          <h3 className="text-base font-semibold text-mist-900">本周节奏</h3>
        </div>
        {rhythm.data && (
          <>
            <div className="mt-3 flex items-end gap-6">
              <div><div className="font-display text-3xl font-bold tabular-nums text-mist-900">{rhythm.data.published}</div><div className="text-xs text-mist-500">本周已发布</div></div>
              <div><div className="font-display text-3xl font-bold tabular-nums text-mist-500">{rhythm.data.planned}</div><div className="text-xs text-mist-500">本周计划</div></div>
            </div>
            <p className="mt-3 text-xs leading-relaxed text-mist-500">
              过去 4 周平均每周 {rhythm.data.past_avg.toFixed(1)} 篇。
              {rhythm.data.published < rhythm.data.past_avg ? '本周略慢于平时，可以去日历排一下计划发布日。' : '节奏不错，保持住。'}
            </p>
            <Link to={`/a/${accountId}/calendar`} className="mt-2 inline-flex items-center gap-1 text-xs text-ink-700 hover:underline">打开内容日历 <ArrowRight className="size-3.5" /></Link>
          </>
        )}
      </Card>
    </div>
  )
}

const P02_CSS = `
  html[data-presentation='ops-creative-desktop'] #root main.desktop-workspace-main:has(.p02-dashboard) { scrollbar-width: none; -ms-overflow-style: none; }
  html[data-presentation='ops-creative-desktop'] #root main.desktop-workspace-main:has(.p02-dashboard)::-webkit-scrollbar { width: 0; height: 0; }
  html[data-presentation='ops-creative-desktop'] #root main.desktop-workspace-main .desktop-page-frame:has(> .desktop-dashboard.p02-dashboard) {
    padding: 18px 22px 40px;
  }
  html[data-presentation='ops-creative-desktop'] .desktop-dashboard.creative-page.p02-dashboard {
    padding: 0;
  }
  .desktop-dashboard.p02-dashboard {
    /* 配色还原：深蓝墨色邀请卡（与修复前桌面盘一致，配色随浅色/深色/暖陶三套切换）。 */
    --p02-ballast-bg: linear-gradient(155deg, #1A243B 0%, #111828 100%);
    --p02-ballast-fg: #F5F7FC;
    --p02-ballast-muted: rgba(245, 247, 252, 0.72);
    /* 深色邀请卡上的白色按钮：恒定浅底深字，不随主题翻转。 */
    --p02-ballast-cta-bg: #FFFFFF;
    --p02-ballast-cta-fg: #141A26;
    color: var(--ops-text);
    font-size: 13px;
  }
  :root[data-theme='dark'] .desktop-dashboard.p02-dashboard {
    --p02-ballast-bg: linear-gradient(155deg, #23355A 0%, #192642 100%);
    --p02-ballast-fg: #F2F5FC;
    --p02-ballast-muted: rgba(242, 245, 252, 0.72);
  }
  :root[data-palette='atelier'] .desktop-dashboard.p02-dashboard {
    --p02-ballast-bg: linear-gradient(155deg, #2D2621 0%, #1D1815 100%);
  }
  .p02-dashboard .creative-welcome {
    display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between;
    gap: 10px 16px; margin-bottom: 16px;
  }
  .p02-dashboard .welcome-title-row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .p02-dashboard .creative-welcome h1 {
    margin: 0; color: var(--ops-text); font-size: 22px; font-weight: 700;
    letter-spacing: 0; line-height: 1.45;
  }
  .p02-dashboard .welcome-sub { margin: 4px 0 0; color: var(--ops-muted); font-size: 13px; }
  .p02-dashboard .welcome-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
  .p02-dashboard .date-pill {
    display: inline-flex; align-items: center; gap: 6px; height: 33px;
    padding: 0 11px; border-radius: 8px; background: var(--ops-surface);
    border: 1px solid var(--ops-border); color: var(--ops-muted);
    font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap;
  }
  .p02-dashboard .button.p02-primary {
    min-height: 33px; border-radius: 8px; padding: 0 13px;
    border-color: var(--ops-primary); background: var(--ops-primary);
    color: var(--ops-primary-fg); font-size: 12px; box-shadow: none;
  }
  .p02-dashboard .button.p02-primary:hover { background: var(--ops-primary-hover); border-color: var(--ops-primary-hover); }
  .p02-dashboard .p02-badge {
    display: inline-flex; align-items: center; gap: 4px; height: 21px;
    padding: 0 7px; border-radius: 6px; font-size: 12px; font-weight: 600;
    white-space: nowrap;
  }
  .p02-dashboard .p02-badge-confirm { background: var(--ops-confirm-soft); color: var(--ops-confirm); }
  .p02-dashboard .p02-badge-platform[data-platform='wechat_mp'] { background: var(--ops-success-soft); color: var(--ops-success); }
  .p02-dashboard .p02-badge-platform[data-platform='xhs'] { background: var(--ops-danger-soft); color: var(--ops-danger); }
  .p02-dashboard .p02-badge-platform[data-platform='toutiao'] { background: var(--ops-subtle); color: var(--ops-muted); }
  .p02-dashboard .creative-main-grid {
    display: grid; grid-template-columns: minmax(0, 8fr) minmax(240px, 4fr);
    gap: 16px; align-items: start;
  }
  .p02-dashboard .creative-left,
  .p02-dashboard .creative-right {
    display: flex; flex-direction: column; gap: 14px; min-width: 0;
  }
  .p02-dashboard .creative-right { position: static; }
  .p02-dashboard .creation-feature {
    position: relative; display: flex; flex-wrap: wrap; align-items: center;
    justify-content: space-between; gap: 16px; min-height: 0; overflow: visible;
    border: 1px solid color-mix(in srgb, var(--ops-accent) 14%, transparent);
    border-radius: 16px; padding: 18px 20px; background: var(--ops-hero);
    color: var(--ops-hero-text); box-shadow: var(--shadow-card);
  }
  .p02-dashboard .feature-copy { flex: 1 1 300px; min-width: 0; position: relative; z-index: 1; }
  .p02-dashboard .feature-kicker {
    display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
    margin: 0 0 8px; color: var(--ops-accent); font-size: 12px; font-weight: 600;
  }
  .p02-dashboard .feature-readonly { color: var(--ops-muted); font-size: 12px; font-weight: 500; }
  .p02-dashboard.is-readonly #desktop-daily-recommendations button,
  .p02-dashboard.is-readonly .desktop-dashboard-panels button { display: none; }
  .p02-dashboard .creation-feature h2 {
    display: block; max-width: none; overflow: visible; margin: 0 0 6px;
    color: var(--ops-hero-text); font-size: 16px; font-weight: 700;
    letter-spacing: 0; line-height: 1.45; -webkit-line-clamp: unset;
  }
  .p02-dashboard .creation-feature p {
    max-width: none; margin: 0 0 14px; color: var(--ops-hero-muted);
    font-size: 13px; line-height: 1.55;
  }
  .p02-dashboard .feature-footer { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 14px; margin-top: 0; }
  .p02-dashboard .feature-footer .button { min-height: 33px; border-radius: 8px; padding: 0 13px; font-size: 12px; }
  .p02-dashboard .feature-footer small { color: var(--ops-hero-muted); font-size: 12px; }
  .p02-dashboard .feature-meter {
    width: 176px; flex-shrink: 0; background: var(--ops-surface);
    border: 1px solid var(--ops-border); border-radius: 12px; padding: 12px 14px;
    box-shadow: var(--shadow-card);
  }
  .p02-dashboard .feature-meter-label { margin-bottom: 4px; color: var(--ops-muted); font-size: 12px; font-weight: 600; }
  .p02-dashboard .feature-meter-val { margin-bottom: 8px; color: var(--ops-text); font-size: 16px; font-weight: 700; font-variant-numeric: tabular-nums; }
  .p02-dashboard .meter-bar { height: 6px; overflow: hidden; border-radius: 999px; background: var(--ops-subtle); }
  .p02-dashboard .meter-bar > i { display: block; height: 100%; border-radius: 999px; background: var(--ops-accent); }
  .p02-dashboard .feature-meter-hint { margin-top: 6px; color: var(--ops-muted); font-size: 12px; line-height: 1.45; }
  .p02-dashboard .journey-row { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; margin-top: 0; }
  .p02-dashboard .journey-card {
    position: relative; display: flex; flex-direction: column; align-items: stretch;
    gap: 6px; min-height: 0; padding: 13px 14px; border: 1px solid transparent;
    border-radius: 12px; background: var(--ops-surface); color: var(--ops-text);
    box-shadow: var(--shadow-card); text-align: left; text-decoration: none;
    font-family: inherit; transition: border-color 0.14s ease, transform 0.12s ease;
  }
  .p02-dashboard .journey-card:hover { border-color: var(--ops-border); transform: translateY(-1px); box-shadow: var(--shadow-card); }
  .p02-dashboard .journey-top { display: flex; align-items: center; justify-content: space-between; width: 100%; }
  .p02-dashboard .journey-ico { display: flex; width: 30px; height: 30px; align-items: center; justify-content: center; border-radius: 8px; }
  .p02-dashboard .journey-ico svg { width: 15px; height: 15px; }
  .p02-dashboard .journey-ico-accent { background: var(--ops-accent-soft); color: var(--ops-accent); }
  .p02-dashboard .journey-ico-confirm { background: var(--ops-confirm-soft); color: var(--ops-confirm); }
  .p02-dashboard .journey-ico-success { background: var(--ops-success-soft); color: var(--ops-success); }
  .p02-dashboard .button.p02-ghost {
    min-height: 33px; border-radius: 8px; padding: 0 13px;
    border-color: var(--ops-border); background: var(--ops-surface);
    color: var(--ops-text); font-size: 12px; box-shadow: none;
  }
  .p02-dashboard .button.p02-ghost:hover { border-color: var(--ops-accent); background: var(--ops-subtle); }
  .p02-dashboard .journey-val { color: var(--ops-text); font-size: 16px; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.1; }
  .p02-dashboard .journey-val small { margin-left: 2px; color: var(--ops-muted); font-size: 12px; font-weight: 500; }
  .p02-dashboard .journey-title { color: var(--ops-muted); font-size: 12px; font-weight: 600; }
  .p02-dashboard .creative-section { margin-top: 0; }
  .p02-dashboard .section-box { display: flex; flex-direction: column; gap: 8px; }
  .p02-dashboard .section-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
  .p02-dashboard .section-head h3 { margin: 0; color: var(--ops-text); font-size: 14px; font-weight: 700; }
  .p02-dashboard .section-desc { margin: 0; color: var(--ops-muted); font-size: 12px; line-height: 1.5; }
  .p02-dashboard .text-link {
    display: inline-flex; align-items: center; gap: 4px; border: 0; padding: 0;
    background: transparent; color: var(--ops-accent); font: inherit; font-size: 12px;
    font-weight: 500; text-decoration: none; cursor: pointer;
  }
  .p02-dashboard .text-link:hover { text-decoration: underline; }
  .p02-dashboard .text-link svg { width: 14px; height: 14px; }
  .p02-dashboard .pending-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
  .p02-dashboard .pending-card {
    display: flex; min-width: 0; align-items: center; gap: 10px;
    padding: 11px 12px; border: 1px solid var(--ops-border); border-radius: 12px;
    background: var(--ops-surface); color: var(--ops-text); box-shadow: var(--shadow-card);
    text-align: left; text-decoration: none; font-family: inherit;
  }
  .p02-dashboard .pending-card:hover { border-color: var(--ops-accent); background: var(--ops-surface); }
  .p02-dashboard .pending-ico {
    display: flex; width: 30px; height: 30px; flex-shrink: 0; align-items: center; justify-content: center;
    border-radius: 999px; background: var(--ops-confirm-soft); color: var(--ops-confirm);
  }
  .p02-dashboard .pending-ico svg { width: 15px; height: 15px; }
  .p02-dashboard .pending-meta { min-width: 0; flex: 1; }
  .p02-dashboard .pending-meta strong { display: block; overflow: hidden; color: var(--ops-text); font-size: 12px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
  .p02-dashboard .pending-meta span { display: block; margin-top: 2px; overflow: hidden; color: var(--ops-muted); font-size: 12px; text-overflow: ellipsis; white-space: nowrap; }
  .p02-dashboard .pending-arrow { width: 14px; height: 14px; flex-shrink: 0; color: var(--ops-muted); }
  .p02-dashboard .p02-more-hint { margin: 2px 0 0; color: var(--ops-muted); font-size: 12px; }
  .p02-dashboard .p02-more-hint a { color: var(--ops-accent); text-decoration: none; }
  .p02-dashboard .recent-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
  .p02-dashboard .recent-tile {
    display: flex; min-width: 0; flex-direction: column; gap: 8px;
    padding: 12px; border: 1px solid transparent; border-radius: 12px;
    background: var(--ops-surface); color: var(--ops-text); box-shadow: var(--shadow-card);
    text-align: left; text-decoration: none; font-family: inherit;
  }
  .p02-dashboard .recent-tile:hover { border-color: var(--ops-border); transform: none; box-shadow: var(--shadow-card); }
  .p02-dashboard .tile-thumb {
    display: flex; height: 44px; flex-direction: column; justify-content: center; gap: 5px;
    border-radius: 8px; background: var(--ops-subtle); padding: 8px 10px;
  }
  .p02-dashboard .tile-thumb i { display: block; height: 4px; border-radius: 6px; background: var(--ops-border); }
  .p02-dashboard .tile-thumb i:first-child { width: 65%; background: var(--ops-accent-soft); }
  .p02-dashboard .tile-thumb i:last-child { width: 42%; }
  .p02-dashboard .recent-tag {
    display: inline-flex; width: fit-content; align-items: center; height: 19px;
    border-radius: 6px; padding: 0 5px; background: var(--ops-accent-soft);
    color: var(--ops-accent-ink); font-size: 12px; font-weight: 600;
  }
  .p02-dashboard .recent-tile h4 { margin: 0; overflow: hidden; color: var(--ops-text); font-size: 13px; font-weight: 600; text-overflow: ellipsis; white-space: nowrap; }
  .p02-dashboard .tile-foot { display: flex; justify-content: space-between; gap: 8px; color: var(--ops-muted); font-size: 12px; }
  .p02-dashboard .tile-foot span:last-child { color: var(--ops-muted); }
  .p02-dashboard .desktop-recent-empty {
    border: 1px solid var(--ops-border); border-radius: 12px; padding: 14px 16px;
    background: var(--ops-surface); box-shadow: var(--shadow-card);
    color: var(--ops-muted); font-size: 12px; text-align: left;
  }
  .p02-dashboard .desktop-recent-empty a { margin-left: 6px; color: var(--ops-accent); text-decoration: none; }
  .p02-dashboard .inspiration-strip { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; margin-top: 0; }
  .p02-dashboard .insp-card {
    display: flex; align-items: flex-start; gap: 11px; padding: 13px 14px;
    border: 0; border-radius: 12px; background: var(--ops-surface); box-shadow: var(--shadow-card);
  }
  .p02-dashboard .insp-ico {
    display: flex; width: 32px; height: 32px; flex-shrink: 0; align-items: center; justify-content: center;
    border-radius: 8px; background: var(--ops-accent-soft); color: var(--ops-accent);
  }
  .p02-dashboard .insp-ico svg { width: 16px; height: 16px; }
  .p02-dashboard .insp-ico-confirm { background: var(--ops-confirm-soft); color: var(--ops-confirm); }
  .p02-dashboard .insp-copy { min-width: 0; flex: 1; }
  .p02-dashboard .insp-copy strong { display: block; margin-bottom: 3px; color: var(--ops-text); font-size: 13px; }
  .p02-dashboard .insp-copy p { margin: 0 0 8px; color: var(--ops-muted); font-size: 12px; line-height: 1.45; }
  .p02-dashboard .insp-links { display: flex; flex-wrap: wrap; gap: 8px 12px; }
  .p02-dashboard .today-panel {
    padding: 15px 16px; border: 1px solid var(--ops-border); border-radius: 16px;
    background: var(--ops-surface); box-shadow: var(--shadow-card);
  }
  .p02-dashboard .today-panel .section-head { margin: 0; }
  .p02-dashboard .today-panel .section-head h3 { font-size: 14px; }
  .p02-dashboard .today-count { color: var(--ops-muted); font-size: 12px; font-variant-numeric: tabular-nums; }
  .p02-dashboard .today-item {
    display: flex; width: 100%; align-items: flex-start; gap: 9px;
    margin-top: 10px; padding: 10px 11px; border: 1px solid transparent;
    border-radius: 8px; background: var(--ops-subtle); color: var(--ops-text);
    text-align: left; text-decoration: none; font-family: inherit; cursor: pointer;
  }
  .p02-dashboard .today-item:hover { border-color: var(--ops-accent); }
  .p02-dashboard .today-dot { width: 8px; height: 8px; flex-shrink: 0; margin-top: 5px; border-radius: 999px; background: var(--ops-accent); }
  .p02-dashboard .today-item strong { display: block; color: var(--ops-text); font-size: 12px; font-weight: 600; }
  .p02-dashboard .today-item small { display: block; margin-top: 2px; color: var(--ops-muted); font-size: 12px; }
  .p02-dashboard .today-more { margin-top: 8px; }
  .p02-dashboard .week-block { margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--ops-border); }
  .p02-dashboard .week-title { margin: 0 0 8px; color: var(--ops-muted); font-size: 12px; font-weight: 600; }
  .p02-dashboard .week-line { display: flex; align-items: center; gap: 10px; }
  .p02-dashboard .week-count { flex-shrink: 0; color: var(--ops-muted); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
  .p02-dashboard .week-empty { flex: 1; margin: 0; color: var(--ops-muted); font-size: 12px; }
  .p02-dashboard .week-dots { flex: 1; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; margin: 0; text-align: center; }
  .p02-dashboard .week-dots .w-day { display: flex; flex-direction: column; align-items: center; gap: 4px; color: var(--ops-muted); font-size: 12px; text-align: center; }
  .p02-dashboard .week-dots .w-day i {
    display: flex; width: 24px; height: 24px; align-items: center; justify-content: center;
    border: 1px solid var(--ops-border); border-radius: 999px; background: var(--ops-canvas);
    color: var(--ops-muted); font-size: 12px; font-style: normal; font-weight: 700;
  }
  .p02-dashboard .week-dots .w-day.done i { border-color: var(--ops-success); background: var(--ops-success); color: var(--ops-on-strong); }
  .p02-dashboard .week-dots .w-day.planned i { border-color: var(--ops-accent); background: var(--ops-accent-soft); color: var(--ops-accent); }
  .p02-dashboard .assistant-invite {
    margin-top: 0; padding: 14px 16px; border-radius: 12px;
    background: var(--p02-ballast-bg); color: var(--p02-ballast-fg);
    box-shadow: var(--shadow-card);
  }
  .p02-dashboard .assistant-invite .ballast-top { display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px; }
  .p02-dashboard .assistant-invite .assistant-icon {
    display: flex; width: 30px; height: 30px; align-items: center; justify-content: center;
    margin: 0; border-radius: 8px; background: rgba(255,255,255,0.14); color: var(--p02-ballast-fg);
  }
  .p02-dashboard .assistant-invite .assistant-icon svg { width: 16px; height: 16px; }
  .p02-dashboard .assistant-invite h3 { margin: 0 0 6px; color: var(--p02-ballast-fg); font-size: 14px; font-weight: 600; }
  .p02-dashboard .assistant-invite p { margin: 0 0 12px; color: var(--p02-ballast-muted); font-size: 12px; line-height: 1.55; }
  .p02-dashboard .assistant-invite .ballast-cta {
    display: inline-flex; align-items: center; gap: 6px; padding: 6px 12px;
    border: 0; border-radius: 8px;
    background: var(--p02-ballast-cta-bg); color: var(--p02-ballast-cta-fg);
    font-size: 12px; font-weight: 500; text-decoration: none;
  }
  .p02-dashboard .assistant-invite .ballast-cta:hover { opacity: 0.92; }
  .p02-dashboard .creative-usage {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 11px 14px; border: 1px solid var(--ops-border); border-radius: 12px;
    background: var(--ops-surface); box-shadow: var(--shadow-card); color: var(--ops-muted); font-size: 12px;
  }
  .p02-dashboard .creative-usage strong { margin-left: 4px; color: var(--ops-text); font-size: 12px; font-weight: 700; font-variant-numeric: tabular-nums; }
  .p02-dashboard .creative-footer {
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
    gap: 8px 14px; margin-top: 14px; padding: 12px 0 0;
    border-top: 1px solid var(--ops-border); color: var(--ops-muted); font-size: 12px;
  }
  .p02-dashboard .creative-footer .footer-actions { display: flex; flex-wrap: wrap; gap: 10px 14px; }
  .p02-dashboard .desktop-home-extras {
    margin-top: 14px; overflow: hidden; border: 1px solid transparent;
    border-radius: 16px; background: var(--ops-surface); box-shadow: var(--shadow-card);
  }
  .p02-dashboard .desktop-home-extras > summary {
    display: flex; align-items: center; justify-content: space-between; gap: 8px;
    padding: 12px 16px; border: 0; color: var(--ops-text); font-size: 13px; font-weight: 600;
    cursor: pointer; list-style: none;
  }
  .p02-dashboard .desktop-home-extras > summary:hover { background: var(--ops-subtle); }
  .p02-dashboard .desktop-home-extras > summary svg { width: 14px; height: 14px; color: var(--ops-muted); }
  .p02-dashboard .p02-extras-state { color: var(--ops-muted); font-size: 12px; font-weight: 400; }
  .p02-dashboard .desktop-home-extra-content {
    display: flex; flex-direction: column; gap: 16px; padding: 0 16px 16px;
    border-top: 1px solid var(--ops-border);
  }
  .p02-dashboard .desktop-home-extra-actions { display: flex; justify-content: flex-end; gap: 8px; padding-top: 12px; }
  .p02-dashboard .desktop-home-extra-content > .rounded-xl,
  .p02-dashboard .desktop-home-extra-content .desktop-dashboard-panels > .rounded-xl,
  .p02-dashboard .p02-two-col > .rounded-xl,
  .p02-dashboard .p02-two-col > div > .rounded-xl {
    margin-bottom: 0; border: 1px solid var(--ops-border); border-radius: 12px;
    background: var(--ops-surface); box-shadow: none; overflow: hidden;
  }
  .p02-dashboard [data-testid="demo-mode-banner"] { margin-bottom: 14px; }
  .p02-dashboard [data-testid="onboarding-3-steps"] { margin-bottom: 16px; border-radius: 16px; box-shadow: var(--shadow-card); }
  .p02-dashboard [data-testid="onboarding-3-steps"] > div:first-child { padding: 11px 16px; border-bottom: 1px solid var(--ops-border); }
  .p02-dashboard [data-testid="onboarding-3-steps"] > div:first-child > svg:first-child { display: none; }
  .p02-dashboard [data-testid="onboarding-3-steps"] > div:first-child::before {
    content: "引导"; display: inline-flex; align-items: center; height: 21px; padding: 0 7px;
    border-radius: 6px; background: var(--ops-accent-soft); color: var(--ops-accent-ink);
    font-size: 12px; font-weight: 600;
  }
  .p02-dashboard [data-testid="onboarding-3-steps"] > div:first-child h2 { font-size: 13px; font-weight: 700; }
  .p02-dashboard [data-testid="onboarding-3-steps"] > div:first-child > span { font-size: 12px; color: var(--ops-muted); }
  .p02-dashboard [data-testid="onboarding-3-steps"] > div:nth-child(2) { padding: 12px 14px; gap: 10px; }
  .p02-dashboard [data-testid="onboarding-3-steps"] > div:nth-child(2) > div { padding: 11px 12px; border: 1px solid var(--ops-border); border-radius: 8px; background: var(--ops-subtle); }
  .p02-dashboard [data-testid="onboarding-3-steps"] > div:nth-child(2) > div > span:first-child {
    width: 22px; height: 22px; background: var(--ops-accent-soft); color: var(--ops-accent-ink); font-size: 12px;
  }
  .p02-dashboard [data-testid="onboarding-3-steps"] .text-\[13px\] { font-size: 12px; font-weight: 600; }
  .p02-dashboard [data-testid="onboarding-3-steps"] > div:nth-child(2) svg { display: none; }
  .p02-dashboard .feature-footer { flex-direction: row; align-items: center; justify-content: flex-start; }
  .p02-dashboard #desktop-main-line > div:first-child { padding: 10px 14px; background: var(--ops-subtle); border-bottom: 1px solid var(--ops-border); }
  .p02-dashboard #desktop-main-line > div:first-child h3 { font-size: 13px; font-weight: 700; }
  .p02-dashboard #desktop-main-line > div:first-child span { font-size: 12px; }
  .p02-dashboard #desktop-main-line a,
  .p02-dashboard #desktop-main-line li { font-size: 12px; }
  .p02-dashboard .p02-two-col { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
  .p02-dashboard .p02-two-col:not(:has(> :nth-child(2))) { grid-template-columns: minmax(0, 1fr); }
  .p02-dashboard .desktop-dashboard-panels { display: block; }
  .p02-dashboard .stats-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
  .p02-dashboard .stats-grid .rounded-xl {
    min-height: 0; padding: 12px 14px; border: 1px solid var(--ops-border);
    border-radius: 12px; background: var(--ops-surface); box-shadow: none;
  }
  .p02-dashboard .stats-grid > * > div { min-height: 0; background: transparent; }
  .p02-dashboard .stats-grid > .rounded-xl { background: var(--ops-surface); }
  .p02-dashboard .stats-grid .rounded-xl .font-display { font-size: 22px; margin-top: 6px; margin-bottom: 3px; }
  .p02-dashboard .stats-grid .rounded-xl .text-\[12\.5px\] { color: var(--ops-muted); }
  .p02-dashboard .desktop-all-todos > h2 { margin: 0 0 12px; color: var(--ops-text); font-size: 14px; font-weight: 700; }
  .p02-dashboard .p02-todos-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
  .p02-dashboard .p02-todos-grid > .rounded-xl { border: 1px solid var(--ops-border); border-radius: 12px; background: var(--ops-surface); box-shadow: none; }
  .p02-dashboard .p02-todos-grid > .rounded-xl > div:first-child { padding: 9px 12px; background: var(--ops-subtle); border-bottom: 1px solid var(--ops-border); }
  .p02-dashboard .p02-todos-grid > .rounded-xl > div:first-child h3 { font-size: 12px; font-weight: 700; }
  .p02-dashboard .p02-todos-grid > .rounded-xl li > a { padding: 9px 12px; font-size: 12px; }
  .p02-dashboard .p02-todos-grid .todo-title { font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .p02-dashboard .p02-todos-grid .rounded.bg-mist-100 { height: 17px; line-height: 15px; padding: 1px 4px; border-radius: 6px; background: var(--ops-subtle); color: var(--ops-text); }
  .p02-dashboard #desktop-account-health > div { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr); gap: 12px; margin-bottom: 0; }
  .p02-dashboard #desktop-account-health > div > .rounded-xl:first-child { grid-column: auto; }
  .p02-dashboard #desktop-account-health > div > .rounded-xl { padding: 12px 14px; border: 1px solid var(--ops-border); border-radius: 12px; background: var(--ops-surface); box-shadow: none; }
  .p02-dashboard #desktop-account-health h3 { font-size: 13px; }
  .p02-dashboard #desktop-account-health .font-display { font-size: 16px; }
  .p02-dashboard .p02-pending-setup { margin-bottom: 0; border-radius: 12px; box-shadow: none; }
  .p02-dashboard .p02-pending-head { padding: 10px 14px; background: var(--ops-confirm-soft); border-bottom: 1px solid var(--ops-border); }
  .p02-dashboard .p02-pending-head > div:first-child { font-size: 13px; font-weight: 700; }
  .p02-dashboard .p02-pending-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); }
  .p02-dashboard .p02-pending-grid > a { padding: 11px 13px; border-right: 1px solid var(--ops-border); }
  .p02-dashboard .p02-pending-grid > a:last-child { border-right: 0; }
  .p02-dashboard .p02-pending-grid > a > div > div:first-child { font-size: 12px; font-weight: 600; }
  .p02-dashboard .p02-pending-grid > a > div > div:last-child { font-size: 12px; color: var(--ops-muted); }
  .p02-dashboard .desktop-first-value-disclosure { margin-top: 0; border: 1px solid var(--ops-border); border-radius: 12px; background: var(--ops-surface); box-shadow: none; }
  .p02-dashboard .desktop-first-value-disclosure > summary { min-height: 0; padding: 10px 14px; font-size: 12px; }
  .p02-dashboard .desktop-first-value-disclosure > summary .desktop-first-value-icon { width: 24px; height: 24px; border-radius: 8px; background: var(--ops-accent-soft); color: var(--ops-accent); }
  .p02-dashboard .desktop-first-value-disclosure > summary .desktop-first-value-icon svg { width: 14px; height: 14px; }
  .p02-dashboard .desktop-first-value-disclosure > summary strong { font-size: 12px; }
  .p02-dashboard .desktop-first-value-disclosure > summary small { font-size: 12px; }
  @media (max-width: 960px) {
    .p02-dashboard .creative-main-grid { grid-template-columns: 1fr; }
    .p02-dashboard .feature-meter { width: 100%; }
    .p02-dashboard .feature-footer { flex-direction: column; align-items: flex-start; gap: 9px; }
    .p02-dashboard .pending-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  }
`

function platformBadgeLabel(account: Account) {
  const names: Record<Account['platform'], string> = { wechat_mp: '公众号', xhs: '小红书', toutiao: '头条号' }
  const def = account.content_format ? platformFormatLabel(account.platform, account.content_format) : '未设置'
  const preferred = (account.preferred_formats ?? []).map((f) => platformFormatLabel(account.platform, f)).filter(Boolean)
  return `${names[account.platform] ?? account.platform} · 默认形态：${def}${preferred.length ? ` · 常用形态：${preferred.join('、')}` : ''}`
}

function featureProgress(status?: WorkStatus) {
  switch (status) {
    case 'drafting': return 2
    case 'checking':
    case 'reviewing': return 4
    case 'ready':
    case 'pushed':
    case 'packed': return 5
    case 'published': return 6
    default: return 0
  }
}

function DesktopDashboard({
  account, data, canWrite, guideVisible, create, setup, setupItems, pendingSetup, hideSetup,
}: {
  account: Account
  data: Dash
  canWrite: boolean
  guideVisible: boolean
  create: () => void
  setup: Dash['setup']
  setupItems: { done: boolean; label: string; desc: string; to: string; icon: React.ReactNode }[]
  pendingSetup: { done: boolean; label: string; desc: string; to: string; icon: React.ReactNode }[]
  hideSetup: boolean
}) {
  const agent = useAgentBootstrap()
  const recent = useRecentWorks(3)
  const extrasRef = useRef<HTMLDetailsElement>(null)
  const [extrasOpen, setExtrasOpen] = useState(false)
  const { items: mainLine } = useMainLine(account.id, hideSetup)
  const rhythm = useQuery({ queryKey: ['rhythm', account.id], queryFn: () => get<Rhythm>(`/accounts/${account.id}/rhythm`), staleTime: 60_000 })
  const activeWork = data.todos.find((todo) => todo.kind === 'write' || todo.kind === 'check') ?? data.todos[0]
  const checking = data.todos.find((todo) => todo.kind === 'check')
  // 待回填单独拎出来：它藏在「今天的安排」前 3 条里容易被挤掉，而复盘数据全靠它。
  const pendingPublish = data.todos.filter((todo) => todo.kind === 'publish')
  const inProgress = (data.counts.drafting ?? 0) + (data.counts.checking ?? 0)
  const totalWorks = Object.values(data.counts).reduce((sum, count) => sum + (count ?? 0), 0)
  const canOpenAgent = !!agent.data && (agent.data.can_use || agent.data.reason === 'no_model' || agent.data.reason === 'not_tested')
  const today = new Date()
  const weekday = '日一二三四五六'[today.getDay()]
  const dateLabel = `${today.getMonth() + 1} 月 ${today.getDate()} 日，星期${weekday}`
  const publishedThisWeek = rhythm.data?.published ?? 0
  const plannedThisWeek = rhythm.data?.planned ?? 0
  const weeklyTarget = Math.max(publishedThisWeek, plannedThisWeek)
  // DB-04：把接口返回的真实日期映射成周一到周日；缺失时退化为文字说明。
  const weekLabels = ['一', '二', '三', '四', '五', '六', '日']
  const weekDays = (rhythm.data?.days ?? []).map((day, index) => ({ ...day, label: weekLabels[index] ?? '·' }))
  const steps = featureProgress(activeWork?.status)
  const progressHint = activeWork
    ? activeWork.kind === 'check' ? '点击可直达需要核实的句子' : '点击继续推进这篇作品'
    : '新建第一篇后，这里会显示推进度'
  const openExtra = (target: string) => {
    if (!extrasRef.current) return
    extrasRef.current.open = true
    setExtrasOpen(true)
    requestAnimationFrame(() => document.getElementById(target)?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
  }

  return (
    <div className={cn('desktop-dashboard creative-page p02-dashboard animate-fade-in', !canWrite && 'is-readonly')} data-testid="desktop-dashboard">
      <style>{P02_CSS}</style>
      <DemoModeBanner account={account} />
      <header className="creative-welcome welcome-bar">
        <div>
          <div className="welcome-title-row">
            <h1>今天，给灵感一点空间</h1>
            {account.is_demo && <span data-testid="demo-account-badge" className="p02-badge p02-badge-confirm">示例</span>}
            <span className="p02-badge p02-badge-platform" data-platform={account.platform}>{platformBadgeLabel(account)}</span>
          </div>
          <p className="welcome-sub">{account.name} · 从一个小想法，到一篇有温度的内容。</p>
        </div>
        <div className="actions welcome-actions">
          <span className="date-pill">{dateLabel}</span>
          {canWrite && <button type="button" className="button primary p02-primary" onClick={create}><span aria-hidden="true">+</span>新建作品</button>}
        </div>
      </header>
      {canWrite && <OnboardingStepsCard account={account} modelReady={data.setup.ai} totalWorks={totalWorks} sampleWorkId={activeWork?.work_id} onCreateWork={create} />}
      <div className="creative-main-grid bento-main-grid">
        <div className="creative-left">
          <article className="creation-feature">
            <div className="feature-copy">
              <div className="feature-kicker"><span>你的创作进行时</span>{canWrite ? <span className="p02-badge p02-badge-confirm">{activeWork ? statusMeta[activeWork.status].label : '开始创作'}</span> : <span className="feature-readonly">只读浏览</span>}</div>
              <h2 title={activeWork?.title}>{activeWork?.title || '从一个小想法，开始新的创作'}</h2>
              <p>{canWrite ? (activeWork?.hint || '写下你最想表达的观点，再逐步整理大纲、打磨每一段内容。') : activeWork ? '当前为只读视图；可浏览这篇作品与复盘看板，创建与确认需编辑者或所有者权限。' : '当前无活跃写作待办；观察者可浏览作品与复盘看板，创建与确认需编辑者或所有者权限。'}</p>
              <div className="feature-footer">
                {!canWrite ? <Link className="button human" to={`/a/${account.id}/works`}>浏览作品 <ArrowRight aria-hidden="true" /></Link>
                  : activeWork ? (() => {
                    const action = todoAction(activeWork, account.id, account.platform)
                    return <Link className="button p02-ghost" to={action.to}>{action.label} <ArrowRight aria-hidden="true" /></Link>
                  })()
                    : <button type="button" className="button p02-ghost" onClick={create}>新建第一篇作品 <ArrowRight aria-hidden="true" /></button>}
                <small>{!canWrite ? `${inProgress} 篇进行中的作品` : activeWork ? `${todoAction(activeWork, account.id, account.platform).stage} · ${activeWork.hint} · ${relTime(activeWork.at)}` : `${inProgress} 篇进行中的作品`}</small>
              </div>
            </div>
            <div className="feature-meter">
              <div className="feature-meter-label">当前文稿推进度</div>
              <div className="feature-meter-val">{steps} / 6 步</div>
              <div className="meter-bar"><i style={{ width: `${Math.round((steps / 6) * 100)}%` }} /></div>
              <div className="feature-meter-hint">{progressHint}</div>
            </div>
          </article>

          <div className="journey-row" aria-label="创作阶段入口">
            <Link className="journey-card" to={`/a/${account.id}/topics`}>
              <div className="journey-top"><span className="journey-ico journey-ico-accent"><Lightbulb aria-hidden="true" /></span></div>
              <div className="journey-val">{data.pending_topics}<small>个</small></div>
              <div className="journey-title">让想法长成选题</div>
            </Link>
            <Link className="journey-card" to={`/a/${account.id}/works`}>
              <div className="journey-top"><span className="journey-ico journey-ico-confirm"><FilePen aria-hidden="true" /></span></div>
              <div className="journey-val">{inProgress}<small>篇</small></div>
              <div className="journey-title">正在慢慢写好的内容</div>
            </Link>
            <Link className="journey-card" to={checking ? todoLink(checking, account.id, account.platform) : `/a/${account.id}/works?status=checking`}>
              <div className="journey-top"><span className="journey-ico journey-ico-success"><Shield aria-hidden="true" /></span></div>
              <div className="journey-val">{data.counts.checking ?? 0}<small>篇</small></div>
              <div className="journey-title">发布前，再看一遍</div>
            </Link>
          </div>

          {pendingPublish.length > 0 && (
            <section className="creative-section section-box" aria-labelledby="pending-publish-title" data-testid="pending-publish">
              <div className="section-head">
                <h3 id="pending-publish-title">待回填 · {pendingPublish.length} 篇</h3>
                <Link className="text-link" to={`/a/${account.id}/works`}>全部作品 →</Link>
              </div>
              <p className="section-desc">已经生成发布包或写入草稿箱。在平台发布后回来标记「已发布」，这篇才会进入复盘；不标记就永远缺数据。</p>
              <div className="pending-grid">
                {pendingPublish.slice(0, 3).map((todo) => (
                  <Link key={todo.work_id} to={todoLink(todo, account.id, account.platform)} className="pending-card rounded-xl">
                    <span className="pending-ico"><UploadCloud aria-hidden="true" /></span>
                    <span className="pending-meta">
                      <strong>{todo.title || '未命名作品'}</strong>
                      <span>{todo.status === 'packed' ? '已生成发布包' : '已写入草稿箱'} · {relTime(todo.at)}</span>
                    </span>
                    <ArrowRight className="pending-arrow" aria-hidden="true" />
                  </Link>
                ))}
              </div>
              {pendingPublish.length > 3 && <p className="p02-more-hint">还有 {pendingPublish.length - 3} 篇，<Link to={`/a/${account.id}/works?status=out`}>查看全部待回填</Link></p>}
            </section>
          )}

          <section className="creative-section section-box" aria-labelledby="desktop-recent-title">
            <div className="section-head"><h3 id="desktop-recent-title">最近打开</h3><Link className="text-link" to={`/a/${account.id}/works`}>全部作品 →</Link></div>
            {recent.length ? <div className="recent-grid">{recent.map((item) => <Link key={item.link} to={item.link} className="recent-tile"><div className="tile-thumb" aria-hidden="true"><i /><i /></div><span className="recent-tag">最近打开</span><h4 title={item.title}>{item.title || '未命名作品'}</h4><div className="tile-foot"><span>{relTime(new Date(item.at).toISOString())}</span><span>打开 →</span></div></Link>)}</div> : <div className="desktop-recent-empty">最近打开的作品会显示在这里。 <Link to={`/a/${account.id}/works`}>查看作品列表</Link></div>}
          </section>

          <div className="inspiration-strip">
            <article className="insp-card"><span className="insp-ico"><Lightbulb aria-hidden="true" /></span><div className="insp-copy"><strong>灵感先放这里</strong><p>散步时的想法、看到的一句话，先收好，之后再逐条整理。</p>{canWrite && <div className="insp-links"><button className="text-link" type="button" onClick={() => openQuickCollect('inbox')}>记下一条灵感 ＋</button><Link className="text-link" to={`/a/${account.id}/topics?tab=inbox`}>查看收件箱</Link></div>}</div></article>
            <article className="insp-card"><span className="insp-ico"><BookOpenCheck aria-hidden="true" /></span><div className="insp-copy"><strong>今天的内容参考</strong><p>从一个真实生活场景开始，读者更容易读到你自己的声音。</p>{canWrite && <div className="insp-links"><button className="text-link" type="button" onClick={() => openExtra('desktop-daily-recommendations')}>查看每日推荐 →</button></div>}</div></article>
          </div>
        </div>
        <aside className="creative-right" aria-label="今日安排与创作入口">
          <section className="today-panel" aria-labelledby="today-panel-title">
            <div className="section-head"><h3 id="today-panel-title">今天的主线</h3><span className="today-count">{mainLine.length} 件小事</span></div>
            {/* DB-05：工作台只保留一套带序号的待办。右栏只做摘要（第 1 项 + 剩余数量），
                完整列表统一由 MainLine 呈现，避免两套「今天做什么」排序和截断都不同。 */}
            {mainLine.length ? <Link className="today-item" to={mainLine[0].link}>
              <span className="today-dot" /><span><strong>1. {mainLine[0].text}</strong><small>{mainLine[0].action}{mainLine.length > 1 ? ` · 还有 ${mainLine.length - 1} 项` : ''}</small></span>
            </Link> : <div className="today-item"><span className="today-dot" /><span><strong>今天，从一个小想法开始</strong><small>去选题池挑一个想继续的方向</small></span></div>}
            {mainLine.length > 1 && <div className="today-more"><button type="button" className="text-link" onClick={() => openExtra('desktop-main-line')}>查看全部 {mainLine.length} 项 →</button></div>}
            <div className="week-block"><div className="week-title">本周节奏</div>
              <div className="week-line">
              {/* DB-04：按真实 published_at / planned_date 点亮对应星期；没有日期数据时退化成「本周 N 篇」，不假装进度。 */}
              {weekDays.length ? <div className="week-dots" data-testid="week-dots">{weekDays.map((day) => <span key={day.date} title={`${day.date}：发布 ${day.published} 篇，计划 ${day.planned} 篇`}
                className={cn('w-day', day.published > 0 && 'done', day.published === 0 && day.planned > 0 && 'planned')}><i>{day.published > 0 ? <Check aria-hidden className="size-3" /> : ''}</i>{day.label}</span>)}</div>
                : <p className="week-empty">本周 {publishedThisWeek} 篇已发布{plannedThisWeek > 0 ? `，${plannedThisWeek} 篇待发布` : ''}。</p>}
              <span className="week-count">{publishedThisWeek} / {weeklyTarget} 篇已完成</span>
              </div>
            </div>
          </section>
          <section className="assistant-invite ballast-card" aria-labelledby="assistant-invite-title">
            <div className="ballast-top"><span className="assistant-icon"><Bot aria-hidden="true" /></span></div>
            <h3 id="assistant-invite-title">一个想法，也可以聊聊</h3>
            <p>让 AI 帮你梳理方向、查找素材。<br />每一次写入，仍然由你决定。</p>
            <Link className="ballast-cta" to={canOpenAgent ? '/agent' : '/settings/agent'}>{canOpenAgent ? '打开 AI 对话' : '配置 AI 对话'} <ArrowRight aria-hidden="true" /></Link>
          </section>
          <div className="creative-usage usage-card"><span>今日 AI 用量 <strong>{fmtNum(data.tokens_today)}</strong></span><Link className="text-link" to="/settings/usage">查看用量 →</Link></div>
        </aside>
      </div>
      <div className="creative-footer"><span>共 {totalWorks} 篇作品 · 本周已发布 {publishedThisWeek} 篇</span><div className="actions footer-actions"><button type="button" className="text-link" onClick={() => openExtra('desktop-account-health')}>账号健康度</button><Link className="text-link" to={`/a/${account.id}/calendar`}>内容日历</Link><Link className="text-link" to={`/a/${account.id}/profile`}>风格与记忆</Link></div></div>

      <details ref={extrasRef} className="desktop-home-extras home-extras" data-testid="desktop-home-extras" onToggle={(event) => setExtrasOpen(event.currentTarget.open)}>
        <summary><span>查看更多工作台内容</span><span className="p02-extras-state">{extrasOpen ? '收起' : '展开'}</span></summary>
        <div className="desktop-home-extra-content extras-body">
          {canWrite && <div className="desktop-home-extra-actions extras-actions"><Link to={`/a/${account.id}/topics?suggest=1`}><Button size="sm" icon={<Lightbulb className="size-3.5" />}>AI 选题建议</Button></Link><Button size="sm" variant="secondary" icon={<PenLine className="size-3.5" />} onClick={create}>新建作品</Button></div>}
          <MainLine accountId={account.id} hideSetup={hideSetup} panelID="desktop-main-line" onCreate={create} />
          <div className="p02-two-col">
            <div id="desktop-daily-recommendations"><DailyPanel key={`daily-${account.id}`} accountId={account.id} compact /></div>
            <BriefCard accountId={account.id} />
          </div>
          <div className="desktop-dashboard-panels"><HotPanel key={`hot-${account.id}`} account={account} compact /></div>
          <div className="desktop-stats-grid stats-grid">
            <Stat label="进行中的作品" value={inProgress} sub={`共 ${totalWorks} 篇作品`} icon={<FilePen />} to={`/a/${account.id}/works`} />
            <Stat label="待定选题" value={data.pending_topics} sub="去选题池挑一个" icon={<Lightbulb />} to={`/a/${account.id}/topics`} />
            {account.platform === 'wechat_mp' ? <Stat label="今日写入草稿" value={<>{data.today_push}<span className="text-lg text-mist-400"> / {data.daily_limit}</span></>} sub="超出上限需要二次确认" icon={<Send />} /> : <Stat label="已发布" value={data.counts.published ?? 0} sub="回填后计入" icon={<ClipboardCheck />} />}
            <Stat label="今日 AI 用量" value={fmtNum(data.tokens_today)} sub={data.ai_limit.enabled ? `上限 ${fmtNum(data.ai_limit.daily_tokens)} token` : '未设置每日上限'} icon={<Cpu />} to="/settings/usage" />
          </div>
          <section className="desktop-all-todos" aria-labelledby="desktop-all-todos-title"><h2 id="desktop-all-todos-title">全部作品待办</h2><div className="p02-todos-grid">{groups.map((group) => {
            const items = data.todos.filter((todo) => group.kinds.includes(todo.kind))
            const mixedFormat = new Set(items.map((todo) => todo.content_format).filter(Boolean)).size > 1
            return <Card key={group.title} className="flex flex-col"><div className="flex items-center gap-2"><span className="text-mist-400">{group.icon}</span><h3>{group.title}</h3><span className="ml-auto text-xs tabular-nums text-mist-400">{items.length}</span></div>{items.length === 0 ? <p className="px-3 py-6 text-center text-xs text-mist-400">{group.empty}</p> : <ul className="divide-y divide-mist-100">{items.slice(0, 6).map((todo) => <li key={todo.work_id + todo.kind}><Link to={todoLink(todo, account.id, account.platform)} className="group flex items-center gap-2 transition hover:bg-mist-50"><div className="min-w-0 flex-1"><div className="todo-title font-medium text-mist-800 group-hover:text-ink-700">{todo.title || '未命名作品'}</div><div className="mt-0.5 flex items-center gap-1.5 overflow-hidden text-xs text-mist-500"><StatusBadge status={todo.status} />{(mixedFormat || platformFormatDefs(account.platform).length > 1) && todo.content_format && <span className="rounded bg-mist-100 px-1 py-px text-xs">{platformFormatLabel(account.platform, todo.content_format)}</span>}<span className="min-w-0 truncate">{todo.hint} · {relTime(todo.at)}</span></div></div><ArrowRight className="size-4 shrink-0 text-mist-300" /></Link></li>)}</ul>}
              {/* DB-03：每列只显示 6 条，剩下的必须给"查看全部（N）"而不是静默截断。 */}
              {items.length > 6 && (
                <Link to={`/a/${account.id}/works?status=${groupStatus(group.kinds)}`} className="mt-auto block border-t border-mist-100 px-3 py-2.5 text-center text-xs font-medium text-ink-700 transition hover:bg-mist-50">
                  查看全部（{items.length}）
                </Link>
              )}
            </Card>
          })}</div></section>
          <div id="desktop-account-health"><HealthAndRhythm accountId={account.id} /></div>
          {pendingSetup.length > 0 && <Card className="p02-pending-setup overflow-hidden"><div className="p02-pending-head flex items-center justify-between"><div className="text-sm font-semibold text-mist-800">进阶提升 · 还有 {pendingSetup.length} 项可补充</div><div className="text-xs text-mist-500">{setupItems.length - pendingSetup.length} / {setupItems.length} 已完成</div></div><div className="p02-pending-grid">{setupItems.map((item) => <Link key={item.label} to={item.to} className={cn('group flex items-start gap-2.5 transition hover:bg-mist-50', item.done && 'opacity-55')}>{item.done ? <CheckCircle2 className="mt-0.5 size-4 text-success" /> : <Circle className="mt-0.5 size-4 text-gamboge-400" />}<div><div className="text-sm font-medium text-mist-800 group-hover:text-ink-700">{item.label}</div><div className="text-xs text-mist-500">{item.desc}</div></div></Link>)}</div></Card>}
          {canWrite && guideVisible && <details className="desktop-first-value-disclosure" data-testid="desktop-first-value-disclosure"><summary><span className="desktop-first-value-icon"><Lightbulb aria-hidden="true" /></span><span className="desktop-first-value-copy"><strong>首次创作路径</strong><small>查看从第一篇作品到第一条推荐的 5 步准备</small></span><ChevronDown aria-hidden="true" /></summary><FirstValueGuide key={account.id} accountId={account.id} modelReady={setup.ai} profileReady={setup.profile} hasWork={totalWorks > 0} /></details>}
        </div>
      </details>
    </div>
  )
}

export default function Dashboard() {
  const acc = useCurrentAccount()
  const canWrite = useCanWrite()
  const { data, isLoading, error, failureReason, isFetching, refetch } = useQuery({ queryKey: ['dashboard', acc?.id], queryFn: () => get<Dash>(`/accounts/${acc!.id}/dashboard`), enabled: !!acc })
  const create = useCreateWork(acc?.id, acc?.platform)
  const prefetch = usePrefetchWork()
  const daily = useQuery({ queryKey: ['daily', acc?.id, 'preview'], queryFn: () => get<DailyResult>(`/accounts/${acc!.id}/daily?prepare=false`), enabled: !!acc })
  const health = useQuery({ queryKey: ['health', acc?.id], queryFn: () => get<{ score: number; items: HealthItem[] }>(`/accounts/${acc!.id}/health`), enabled: !!acc, staleTime: 60_000 })
  const firstTodos = (data?.todos ?? []).slice(0, 3).map((t) => t.work_id).join(',')
  useEffect(() => {
    if (firstTodos) for (const id of firstTodos.split(',')) void prefetch.load(id)
  }, [firstTodos]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!acc || isLoading || !data) return <PageState loading={!acc || isLoading} error={error ?? failureReason} retrying={isFetching} onRetry={() => void refetch()} emptyTitle="暂无工作台数据" />
  const s = data.setup
  const setupItems = [
    { done: s.ai, label: '配置模型', desc: 'AI 功能需要至少一个模型', to: '/settings/models', icon: <Cpu className="size-4" /> },
    ...(health.data
      ? health.data.items.map((it) => ({ done: it.score >= it.max, label: it.label, desc: it.hint || `${it.score}/${it.max}`, to: it.link, icon: <HeartPulse className="size-4" /> }))
      : [
          { done: s.profile, label: '填写定位档案', desc: '定位、读者、语气', to: `/a/${acc.id}/profile`, icon: <BookOpenCheck className="size-4" /> },
          { done: s.samples, label: '补充风格样本', desc: '建议 3 篇以上过往作品', to: `/a/${acc.id}/profile?tab=samples`, icon: <PenLine className="size-4" /> },
        ]),
    ...(acc.platform === 'wechat_mp' ? [{ done: s.credential, label: '连接公众号', desc: 'AppID、AppSecret 和 IP 白名单', to: currentAccountSettingsPath(acc.id), icon: <KeyRound className="size-4" /> }] : []),
  ]
  const pendingSetup = setupItems.filter((i) => !i.done)
  const guideVisible = canWrite && !!daily.data && !daily.data.recommendation
  const inProgress = (data.counts.drafting ?? 0) + (data.counts.checking ?? 0)
  const hour = new Date().getHours()
  const greet = hour < 6 ? '夜深了' : hour < 12 ? '早上好' : hour < 18 ? '下午好' : '晚上好'

  if (document.documentElement.dataset.presentation === 'ops-creative-desktop') {
    return <DesktopDashboard account={acc} data={data} canWrite={canWrite} guideVisible={guideVisible} create={() => create()} setup={s} setupItems={setupItems} pendingSetup={pendingSetup} hideSetup={guideVisible} />
  }

  return (
    <div className="animate-fade-in">
      <PageHeader
        eyebrow={new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })}
        title={`${greet}，今天写点什么？`}
        desc={<span className="inline-flex flex-wrap items-center gap-2">当前账号：{acc.name}{acc.is_demo && <Badge tone="gamboge">示例</Badge>}</span>}
        action={canWrite ? <>
          <Link to={`/a/${acc.id}/topics?suggest=1`}><Button icon={<Compass className="size-4" />}>AI 选题建议</Button></Link>
          <Button variant="primary" icon={<PenLine className="size-4" />} onClick={() => create()}>新建作品</Button>
        </> : undefined}
      />

      <DemoModeBanner account={acc} />
      <OnboardingStepsCard account={acc} modelReady={s.ai} totalWorks={Object.values(data.counts).reduce((a, b) => a + (b ?? 0), 0)} sampleWorkId={data.todos[0]?.work_id} onCreateWork={() => create()} />
      {!acc.is_demo && <DemoImportRow className="mb-6" />}
      {canWrite && <FirstValueGuide key={acc.id} accountId={acc.id} modelReady={s.ai} profileReady={s.profile} hasWork={!!data?.counts && Object.values(data.counts).some((n) => (n ?? 0) > 0)} />}
      <MainLine accountId={acc.id} hideSetup={guideVisible} onCreate={() => create()} />
      <BriefCard accountId={acc.id} />
      <div className="mb-6 grid gap-5 xl:grid-cols-2"><DailyPanel key={`daily-${acc.id}`} accountId={acc.id} compact /><HotPanel key={`hot-${acc.id}`} account={acc} compact /></div>

      <div className="mb-8 grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Stat label="进行中的作品" value={inProgress} sub={`共 ${Object.values(data.counts).reduce((a, b) => a + (b ?? 0), 0)} 篇作品`} icon={<FilePen />} to={`/a/${acc.id}/works`} />
        <Stat label="待定选题" value={data.pending_topics} sub="去选题池挑一个" icon={<Lightbulb />} to={`/a/${acc.id}/topics`} />
        {acc.platform === 'wechat_mp' ? (
          <Stat label="今日写入草稿" value={<>{data.today_push}<span className="text-lg text-mist-400"> / {data.daily_limit}</span></>} sub="超出上限需要二次确认" icon={<Send />} />
        ) : (
          <Stat label="已发布" value={data.counts.published ?? 0} sub="回填后计入" icon={<ClipboardCheck />} />
        )}
        <Stat label="今日 AI 用量" value={fmtNum(data.tokens_today)} sub={data.ai_limit.enabled ? `上限 ${fmtNum(data.ai_limit.daily_tokens)} token` : '未设置每日上限'} icon={<Cpu />} to="/settings/usage" />
      </div>

      <h2 className="mb-3 text-sm font-semibold text-mist-500">全部作品待办</h2>
      <div className="mb-8 grid gap-5 lg:grid-cols-2 2xl:grid-cols-4">
        {groups.map((g) => {
          const items = data.todos.filter((t) => g.kinds.includes(t.kind))
          const mixedFormat = new Set(items.map((t) => t.content_format).filter(Boolean)).size > 1
          return (
            <Card key={g.title} className="flex flex-col">
              <div className="flex items-center gap-2 border-b border-mist-100 px-5 py-3.5">
                <span className={cn('text-mist-400', g.title === '待回填' && items.length > 0 && 'text-gamboge-500')}>{g.icon}</span>
                <h3 className="text-base font-semibold text-mist-900">{g.title}</h3>
                <span className="text-xs tabular-nums text-mist-400">{items.length}</span>
              </div>
              {items.length === 0 ? (
                <p className="px-5 py-8 text-center text-sm text-mist-400">{g.empty}</p>
              ) : (
                <ul className="divide-y divide-mist-100">
                  {items.slice(0, 6).map((t) => (
                    <li key={t.work_id + t.kind}>
                      <Link to={todoLink(t, acc.id, acc.platform)} {...prefetch.hover(t.work_id)} className="group flex items-center gap-3 px-5 py-3 transition hover:bg-mist-50">
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm font-medium text-mist-800 group-hover:text-ink-700">{t.title || '未命名作品'}</div>
                          <div className="mt-0.5 flex items-center gap-2 text-xs text-mist-500"><StatusBadge status={t.status} />{(mixedFormat || platformFormatDefs(acc.platform).length > 1) && t.content_format && <span className="rounded bg-mist-100 px-1 py-px text-xs">{platformFormatLabel(acc.platform, t.content_format)}</span>} {t.hint} · {relTime(t.at)}</div>
                        </div>
                        <ArrowRight className="size-4 text-mist-300 transition group-hover:translate-x-0.5 group-hover:text-ink-500" />
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
              {/* DB-03：网页版同样只在列内显示 6 条，剩下的给"查看全部（N）"。 */}
              {items.length > 6 && (
                <Link to={`/a/${acc.id}/works?status=${groupStatus(g.kinds)}`} className="mt-auto block border-t border-mist-100 px-5 py-3 text-center text-xs font-medium text-ink-700 transition hover:bg-mist-50">
                  查看全部（{items.length}）
                </Link>
              )}
            </Card>
          )
        })}
      </div>

      <HealthAndRhythm accountId={acc.id} />

      {pendingSetup.length > 0 && (
        <Card className="mb-6 overflow-hidden">
          <div className="flex items-center justify-between border-b border-mist-100 bg-gamboge-50/50 px-5 py-3">
            <div className="text-sm font-semibold text-mist-800">进阶提升 · 还有 {pendingSetup.length} 项可补充</div>
            <div className="text-xs text-mist-500">{setupItems.length - pendingSetup.length} / {setupItems.length} 已完成</div>
          </div>
          <div className="grid divide-mist-100 sm:grid-cols-2 lg:grid-cols-4 lg:divide-x">
            {setupItems.map((i) => (
              <Link key={i.label} to={i.to} className={cn('group flex items-start gap-3 px-5 py-4 transition hover:bg-mist-50', i.done && 'opacity-55')}>
                {i.done ? <CheckCircle2 className="mt-0.5 size-4 text-success" /> : <Circle className="mt-0.5 size-4 text-gamboge-400" />}
                <div>
                  <div className="text-sm font-medium text-mist-800 group-hover:text-ink-700">{i.label}</div>
                  <div className="text-xs text-mist-500">{i.desc}</div>
                </div>
              </Link>
            ))}
          </div>
        </Card>
      )}
    </div>
  )
}
