import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { Clock3, Database, Globe2, LockKeyhole, ShieldAlert, ShieldCheck } from 'lucide-react'
import { Link, Navigate } from 'react-router-dom'
import { toast } from 'sonner'
import { Badge, Button, Card, CardHeader, Empty, Field, Input, Notice, PageHeader, roleReadOnlyHint, Select, Spinner, Textarea } from '@/components/ui'
import { BackToSettings } from '@/components/back-to-settings'
import { HotFallbackDialog } from '@/components/hot-fallback-dialog'
import { errorMessage, get, post, put } from '@/lib/api'
import { useCurrentAccount, useInvalidate, useMe } from '@/lib/session'
import type { CrawlHealth, CrawlRun, CrawlSettings, CrawlSource, HotSourceIssue, HotSourcesResult, Provider } from '@/lib/types'
import { useSettingsDraft } from '@/lib/desktop-settings'

type Platform = { platform: string; enabled: boolean; level: string; interval_min: number; daily_max: number; repeat_hours: number; jitter_min: number; today_requests: number; paused_until: string | null; strikes_7d: number }

/** 只有仍在生效的暂停时间才算异常；过期时间不再提示，也不阻塞采集判断。 */
export function isActivePause(until?: string | null): boolean {
  return !!until && new Date(until).getTime() > Date.now()
}

/** 与后端 classifyHotSourceIssue 同口径的前端兜底分类，仅用于单个来源卡片的即时提示。 */
function sourceIssue(source: CrawlSource, errorText = source.error ?? ''): HotSourceIssue {
  const text = errorText
  const code = /429|402|额度|限流/.test(text)
    ? 'rate_or_quota'
    : /403|401|robots|访问限制|认证|验证码/i.test(text)
      ? 'blocked'
      : 'unreachable'
  const reason =
    code === 'rate_or_quota'
      ? '搜索额度已耗尽或触发限流，来源已临时暂停'
      : code === 'blocked'
        ? '被目标站拒绝访问或受 robots / 认证限制'
        : '采集源暂时不可达或返回结构异常'
  return { key: source.key, name: source.name, kind: source.kind, code, reason, error: text, paused_until: isActivePause(source.paused_until) ? source.paused_until : null }
}

function levelLabel(settings: CrawlSettings) {
  if (settings.mode !== 'allow') return '部署未开放'
  return settings.level === 'standard' ? '标准' : settings.level === 'conservative' ? '保守' : '关闭'
}

function formatTime(value?: string | null) {
  return value ? new Date(value).toLocaleString('zh-CN') : '—'
}

function KpiCard({ label, value, meta, tone }: {
  label: string
  value: string
  meta: string
  tone?: 'ok' | 'warn' | 'danger'
}) {
  const toneClass = tone === 'ok' ? 'text-emerald-600' : tone === 'danger' ? 'text-danger' : tone === 'warn' ? 'text-gamboge-700' : 'text-mist-900'
  return (
    <div className="rounded-xl border border-mist-200/80 bg-white p-3.5 shadow-card">
      <div className="text-xs font-semibold text-mist-500">{label}</div>
      <div className={`mt-1 text-lg font-semibold leading-tight ${toneClass}`}>{value}</div>
      <div className="mt-1 truncate text-xs text-mist-400">{meta}</div>
    </div>
  )
}

function CrawlKpis({ settings, sources }: { settings: CrawlSettings; sources: CrawlSource[] }) {
  const health = useQuery({ queryKey: ['crawl-health'], queryFn: () => get<CrawlHealth>('/admin/crawl/health') })
  const runs = health.data?.sources.reduce((sum, row) => sum + row.days_7.runs, 0) ?? 0
  const successful = health.data?.sources.reduce((sum, row) => sum + row.days_7.successful, 0) ?? 0
  const rate = runs > 0 ? (successful / runs) * 100 : null
  const enabled = sources.filter((source) => source.enabled).length
  const paused = sources.filter((source) => isActivePause(source.paused_until)).length
  const level = levelLabel(settings)
  const levelMeta = settings.mode !== 'allow'
    ? '部署方未开启采集'
    : settings.level === 'standard'
      ? '标准档 · 默认推荐'
      : settings.level === 'conservative'
        ? '保守档 · 低频'
        : '当前不发出采集请求'
  const rateLabel = rate !== null ? '近 7 天成功率' : '近 7 天尝试次数'
  const rateValue = rate !== null ? `${rate.toFixed(1)}%` : health.data ? String(runs) : '—'
  const rateMeta = rate !== null
    ? '按 crawl_run 只读汇总'
    : health.isError
      ? 'health 读取失败'
      : health.data
        ? '窗口内暂无完成记录'
        : '读取中…'

  return (
    <section aria-label="采集概览" className="grid grid-cols-2 gap-3 xl:grid-cols-4">
      <KpiCard label="采集强度" value={level} meta={levelMeta} tone={settings.mode !== 'allow' || settings.level === 'off' ? 'warn' : undefined} />
      <KpiCard label="每日请求上限" value={String(settings.limits.daily_requests)} meta="次/日 · 全站共享 · 试采也计入" />
      <KpiCard label="启用来源" value={`${enabled} / ${sources.length}`} meta={paused ? `${paused} 个来源风控暂停` : '全站来源与工作区来源分开治理'} tone={paused ? 'danger' : undefined} />
      <KpiCard label={rateLabel} value={rateValue} meta={rateMeta} tone={rate !== null ? rate >= 90 ? 'ok' : 'warn' : undefined} />
    </section>
  )
}

function PlatformRow({ value, refresh, dev }: { value: Platform; refresh: () => void; dev: boolean }) {
 const [form, setForm] = useState(value)
 const [busy,setBusy]=useState(false)
 const save=async()=>{setBusy(true);try{await put(`/admin/crawl/platforms/${form.platform}`,form);refresh();toast.success('平台参数已保存')}catch(e){toast.error(errorMessage(e))}finally{setBusy(false)}}
  const paused = isActivePause(value.paused_until)
  return (
    <div className="border-b border-mist-100 px-5 py-4 last:border-0">
      <div className="flex flex-wrap items-center gap-1.5">
        <strong className="text-sm font-semibold text-mist-900">{form.platform === 'xhs_page' ? '小红书' : '公众号'}页面读取</strong>
        <Badge tone="red">真实平台固定停用</Badge>
        <Badge tone="gray">08:00–23:00</Badge>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-mist-500">仅读取免登录可见的单篇页面；碰到验证码或登录要求会自动停止，不会尝试绕过。</p>
      {paused && (
        <div role="alert" className="mt-2 flex items-start gap-2.5 rounded-lg border border-danger/25 bg-danger/5 px-3.5 py-2.5 text-sm leading-relaxed text-danger">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <div className="min-w-0">
            <strong className="font-semibold">平台读取风控熔断</strong>
            <p className="mt-0.5 text-xs leading-relaxed text-mist-600">已暂停至 {formatTime(value.paused_until)}；7 天内 {value.strikes_7d} 次风控命中。系统不会重试、换身份或尝试绕过验证码。</p>
          </div>
        </div>
      )}
      <div className="mt-3 grid grid-cols-2 gap-3 xl:grid-cols-5">
        <Field label="档位">
          <Select value={form.level} onChange={e => { const level = e.target.value; setForm({ ...form, level, interval_min: level === 'standard' ? 5 : 10, daily_max: level === 'standard' ? 80 : 30, repeat_hours: level === 'standard' ? 24 : 72, jitter_min: level === 'standard' ? 3 : 5 }) }}>
            <option value="conservative">保守</option>
            <option value="standard">标准</option>
          </Select>
        </Field>
        {([{ key: 'interval_min', label: '最短间隔', min: 3, max: 1440, hint: '≥3 分钟' }, { key: 'daily_max', label: '每日上限', min: 1, max: 100, hint: '1–100' }, { key: 'repeat_hours', label: '重复读取', min: 12, max: 720, hint: '≥12 小时' }, { key: 'jitter_min', label: '随机等待', min: 0, max: 5, hint: '0–5 分钟' }] as const).map(f => (
          <Field key={f.key} label={f.label} hint={f.hint}>
            <Input type="number" min={f.min} max={f.max} value={form[f.key]} onChange={e => setForm({ ...form, [f.key]: Number(e.target.value) })} />
          </Field>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-mist-400">今日 {value.today_requests} 次 · 七天内风控 {value.strikes_7d} 次{paused ? ` · 暂停至 ${formatTime(value.paused_until)}` : ''}</p>
        <Button size="sm" className="h-[27px] rounded-lg px-2 text-xs" loading={busy} onClick={save}>{busy ? '保存中…' : '保存平台参数'}</Button>
      </div>
      {dev && <label className="mt-2 flex gap-2 text-sm"><input type="checkbox" checked={form.enabled} onChange={e => setForm({ ...form, enabled: e.target.checked })} />启用本地 mock 页面读取（仍遵守限额）</label>}
    </div>
  )
}

function SourceRow({ source, onChange, disabled }: { source: CrawlSource; onChange: () => void; disabled: boolean }) {
  const [interval, setInterval] = useState(source.interval_min)
  const [maxItems, setMaxItems] = useState(source.max_items)
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<string>('')
  const [lastError, setLastError] = useState('')
  const [fallbackIssue, setFallbackIssue] = useState<HotSourceIssue | null>(null)
  const account = useCurrentAccount()
  const sensitive = source.kind === 'xhs_page' || source.kind === 'wechat_page'
  const activePause = isActivePause(source.paused_until)
  const stateClass = activePause
    ? 'border-l-gamboge-400 bg-gamboge-50/35'
    : source.error
      ? 'border-l-danger bg-orange-50/35'
      : 'border-l-transparent'
  const save = async (enabled: boolean) => {
    setBusy(true)
    setLastError('')
    try { await put(`/admin/crawl/sources/${encodeURIComponent(source.key)}`, { enabled, interval_min: interval, max_items: maxItems }); onChange(); toast.success('来源已更新') }
    catch (e) { const message = errorMessage(e); setLastError(message); toast.error(message) } finally { setBusy(false) }
  }
  const test = async () => {
    setBusy(true)
    try { const data = await post<{ items: { title: string; url: string }[] }>(`/admin/crawl/sources/${encodeURIComponent(source.key)}/test`); setPreview(data.items.map((x) => x.title).join('\n')); onChange() }
    catch (e) {
      const message = errorMessage(e)
      toast.error(message)
      setFallbackIssue({ ...sourceIssue(source, message), error: message })
      onChange()
    } finally { setBusy(false) }
  }
  return <div className={`space-y-2 border-b border-mist-100 border-l-[3px] px-5 py-4 ${stateClass}`}>
    <div className="flex flex-wrap items-center gap-1.5">
      <strong className="text-sm font-semibold text-mist-900">{source.name}</strong>
      <span className="break-all font-mono text-xs text-mist-400">{source.key}</span>
      <Badge tone={source.enabled ? 'green' : 'gray'}>{source.enabled ? '开启' : '关闭'}</Badge>
      {source.robots_allow === false
        ? <Badge tone="red">robots 禁止</Badge>
        : source.robots_allow === true
          ? <Badge tone="green">robots 允许</Badge>
          : <Badge tone="gray">robots 待检查</Badge>}
      {activePause && <Badge tone="gamboge">风控暂停</Badge>}
      {source.fail_count > 0 && <span className="text-xs font-medium text-gamboge-700">连续失败 {source.fail_count}</span>}
    </div>
    {sensitive ? <Notice>只读取免登录可见的单篇页面；碰到验证码或登录要求会自动停止，不会尝试绕过。当前 robots 禁止读取，保持停用；请使用手动粘贴参考。</Notice> : <div className="flex flex-wrap items-end gap-3">
      <Field label="最短间隔（分钟）"><Input type="number" min={10} value={interval} onChange={(e) => setInterval(Number(e.target.value))} /></Field>
      <Field label="每次条数"><Input type="number" min={1} max={100} value={maxItems} onChange={(e) => setMaxItems(Number(e.target.value))} /></Field>
      <Button size="sm" className="h-[27px] rounded-lg px-2 text-xs" loading={busy} disabled={disabled && !source.enabled} onClick={() => save(!source.enabled)}>{source.enabled ? '关闭来源' : '开启来源'}</Button>
      <Button size="sm" className="h-[27px] rounded-lg px-2 text-xs" disabled={busy || !source.enabled || disabled} onClick={() => save(source.enabled)}>保存限额</Button>
      <Button size="sm" variant="ghost" className="h-[27px] rounded-lg px-2 text-xs" disabled={busy || disabled || !source.enabled} onClick={test}>试采一次</Button>
    </div>}
    {lastError && <p role="alert" data-testid={`crawl-source-error-${source.key}`} className="mt-1 text-xs leading-relaxed text-danger">{lastError}</p>}
    <p className="text-xs text-mist-400">
      {source.workspace_id ? '工作区来源' : '全站来源'} · 最近成功：{source.last_ok_at ? formatTime(source.last_ok_at) : '尚无'}
      {activePause ? ` · 暂停至 ${formatTime(source.paused_until)}` : ''}
    </p>
    {source.error && <Notice tone="red" className="mt-1">{source.error}</Notice>}
    {preview && (
      <div className="mt-1 overflow-hidden rounded-lg border border-emerald-200 bg-emerald-50/35">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-emerald-100 px-3 py-1.5 text-xs font-semibold text-emerald-700">
          <span>试采预览 · {preview.split('\n').length} 条 · 服务端最多 10 条</span>
          <span className="font-normal text-emerald-600/80">只展示标题，不渲染外链</span>
        </div>
        <pre className="whitespace-pre-wrap px-3 py-2 font-mono text-xs leading-relaxed text-mist-700">{preview}</pre>
      </div>
    )}
    <HotFallbackDialog open={!!fallbackIssue} onClose={() => setFallbackIssue(null)} issues={fallbackIssue ? [fallbackIssue] : []} accountId={account?.id} />
  </div>
}

function SourceHealth() {
  const [days, setDays] = useState<7 | 30>(7)
  const q = useQuery({ queryKey: ['crawl-health'], queryFn: () => get<CrawlHealth>('/admin/crawl/health') })
  return (
    <Card>
      <CardHeader title="来源健康度" desc="按 crawl_run 只读汇总，不发起采集请求。" action={<Button size="sm" onClick={() => q.refetch()}>刷新统计</Button>} />
      <div className="space-y-3 px-5 py-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-medium text-mist-500">统计窗口</span>
          <Select className="h-8 w-[96px]" value={days} onChange={e => setDays(Number(e.target.value) as 7 | 30)}>
            <option value={7}>最近 7 天</option>
            <option value={30}>最近 30 天</option>
          </Select>
        </div>
        <Notice>采纳按同一推荐项去重，采用后开写不重复计数。转选题按匹配创建时间归入窗口；热点清理后关联统计可能减少。</Notice>
        {q.isError ? <Notice tone="red">{errorMessage(q.error)}</Notice> : q.isPending ? <Spinner /> : !q.data.sources.length ? (
          <Empty icon={<Database className="size-5" />} title="暂无来源健康度" desc="没有可统计的全站来源；单源在窗口内没有记录时仍保留该行。" className="min-h-[180px]" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[860px] table-fixed border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-mist-100 text-xs text-mist-500">
                  {['来源', '采集次数', '成功率', '条目数', '匹配数', '转选题数', '推荐采纳数'].map((x, i) => <th key={x} className={`px-3 py-2 font-medium ${i === 0 ? 'text-left' : 'text-right'}`}>{x}</th>)}
                </tr>
              </thead>
              <tbody>
                {q.data.sources.map(row => {
                  const stats = days === 7 ? row.days_7 : row.days_30
                  return (
                    <tr key={row.key} className="border-t border-mist-100">
                      <td className="px-3 py-2"><div className="font-medium text-mist-800">{row.name}</div><div className="font-mono text-xs text-mist-400">{row.key}</div></td>
                      <td className="px-3 py-2 text-right tabular-nums">{stats.runs || '暂无数据'}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{stats.success_rate === null ? '—' : `${(stats.success_rate * 100).toFixed(1)}%`}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{stats.items}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{stats.matches}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{stats.converted}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{stats.adopted}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-mist-100 px-5 py-3 text-xs text-mist-400">
        <span>热点保留 {q.data?.retention_days ?? '—'} 天 · 生成于 {q.data ? formatTime(q.data.generated_at) : '—'}</span>
        <span className="font-mono">GET /admin/crawl/health</span>
      </div>
    </Card>
  )
}

export default function Crawl() {
  const { data: me } = useMe()
  const inv = useInvalidate()
  const query = useQuery({ queryKey: ['crawl-admin'], queryFn: () => get<{ settings: CrawlSettings; sources: CrawlSource[]; platforms: Platform[] }>('/admin/crawl'), enabled: !!me?.is_system_admin })
  const runs = useQuery({ queryKey: ['crawl-runs'], queryFn: () => get<CrawlRun[]>('/admin/crawl/runs'), enabled: !!me?.is_system_admin })
  const [form, setForm] = useState<CrawlSettings | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => { if (query.data) setForm(query.data.settings) }, [query.data])
  if (me && !me.is_system_admin) return <Navigate to="/settings/accounts" replace />
  const refresh = () => { inv(['crawl-admin'], ['crawl-runs'], ['crawl-health'], ['hot-sources']) }
  const save = async () => {
    setBusy(true)
    try { await put('/admin/crawl', form); refresh(); toast.success('采集设置已保存') } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  const sources = query.data?.sources ?? []
  const enabledSources = sources.filter((source) => source.enabled).length
  const pausedSources = sources.filter((source) => isActivePause(source.paused_until)).length
  const sourceName = (key: string) => sources.find((source) => source.key === key)?.name ?? '—'
  return <div className="mx-auto max-w-[1380px] animate-fade-in space-y-5">
    <PageHeader
      eyebrow="高级与诊断 / 热点采集与日志"
      title="热点采集与日志"
      desc="公开内容内部参考；固定身份、遵守 robots，限速与风控熔断无法关闭。"
      action={<div className="flex max-w-full flex-wrap items-center justify-end gap-2">
        <Badge tone="ink"><ShieldCheck className="size-3" />系统管理员</Badge>
        <BackToSettings />
      </div>}
    />
    {/* AI-30（B07b）：旧热点采集页非阻断软引导到 AI 接入总览；来源表单、采集接口与 hot_search 行为均不变。 */}
    <Notice tone="ink" data-testid="crawl-ai-access-guide">
      <span>联网搜索供应商、搜索来源状态与模型路由已统一到「AI 接入（模型配置）」；</span>
      <Link to="/settings/models" className="mx-1 font-medium text-ink-600 underline underline-offset-2">联网搜索状态与 AI 接入总览 →</Link>
      <span>本页热点采集来源、限额、试采与日志配置保持不变。</span>
    </Notice>
    <section aria-label="不可关闭的采集安全边界" className="flex flex-wrap items-center gap-2 rounded-xl bg-mist-900 px-4 py-3 text-white">
      <span className="inline-flex items-center gap-1.5 text-xs font-semibold"><LockKeyhole className="size-3.5" />安全锁 · 不可关闭</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-xs text-white/85">
        {['固定 User-Agent', 'robots 先检查', '限速 + 熔断', '验证码 / 登录即停'].map((item) => <span key={item} className="rounded-md bg-white/10 px-1.5 py-0.5">{item}</span>)}
      </div>
      <span className="text-xs text-white/60">页面只调限额，不提供关闭入口</span>
    </section>
    {query.isError ? <Notice tone="red">{errorMessage(query.error)}</Notice> : !form ? <Spinner /> : <>
      {query.data && <CrawlKpis settings={form} sources={query.data.sources} />}
      <Card>
        <CardHeader
          title="全站采集参数"
          desc="只作用于全站采集；保存后下一次调度生效，不会立刻发起请求。固定身份、robots 校验、限速与风控熔断不提供关闭入口。"
          action={<div className="flex flex-wrap items-center justify-end gap-1.5">
            <Badge tone="ink">PUT /admin/crawl</Badge>
            <Badge tone="gray">system_setting</Badge>
          </div>}
        />
        <div className="space-y-4 px-5 py-4">
          {form.mode !== 'allow' && <Notice tone="gamboge">部署方未开启采集，当前无法开启来源。</Notice>}
          <Field label="采集强度">
            <Select value={form.level} onChange={(e) => { const level = e.target.value as CrawlSettings['level']; setForm({ ...form, level, summary_fetch: level === 'standard' && form.summary_fetch, limits: { ...form.limits, interval_min: level === 'standard' ? 20 : 60, max_items: level === 'standard' ? 100 : 50, daily_requests: level === 'standard' ? 1000 : 300 } }) }}>
              <option value="off">关闭：不发出采集请求</option>
              <option value="conservative" disabled={form.mode !== 'allow'}>保守：每来源一小时看一次榜单</option>
              <option value="standard" disabled={form.mode !== 'allow'}>标准：二十分钟看一次，可补少量摘要</option>
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-3">
            {([{ key: 'interval_min', label: '全站最短间隔（分钟）', min: 10, max: 1440, hint: '10–1,440 分钟' }, { key: 'max_items', label: '每次最多条数', min: 1, max: 100, hint: '1–100 条' }, { key: 'daily_requests', label: '每日请求总上限', min: 1, max: 2000, hint: '1–2,000 次/日' }, { key: 'fail_limit', label: '连续失败次数', min: 1, max: 3, hint: '1–3 次' }, { key: 'pause_hours', label: '失败暂停（小时）', min: 6, max: 168, hint: '6–168 小时' }] as const).map((f) => (
              <Field key={f.key} label={f.label} hint={f.hint}>
                <Input type="number" min={f.min} max={f.max} value={form.limits[f.key]} onChange={(e) => setForm({ ...form, limits: { ...form.limits, [f.key]: Number(e.target.value) } })} />
              </Field>
            ))}
            <Field label="热点保留（天）" hint="1–60 天">
              <Input type="number" min={1} max={60} value={form.retention_days} onChange={(e) => setForm({ ...form, retention_days: Number(e.target.value) })} />
            </Field>
          </div>
          <label className="flex items-start gap-2 rounded-lg border border-dashed border-mist-200 bg-mist-50/60 px-3 py-2 text-xs text-mist-600">
            <input className="mt-0.5" type="checkbox" disabled={form.level !== 'standard'} checked={form.summary_fetch} onChange={(e) => setForm({ ...form, summary_fetch: e.target.checked })} />
            <span>原文摘要抓取（仅 title/meta；每日最多 20 次，仍占用全站每日请求）{form.level !== 'standard' && <span className="block text-xs text-gamboge-700">仅标准档可开启</span>}</span>
          </label>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-mist-100 px-5 py-3 text-xs text-mist-400">
          <span>保存后下一次调度生效 · 不立即采集</span>
          <Button variant="primary" loading={busy} onClick={save}>保存参数</Button>
        </div>
      </Card>
      <Card>
        <CardHeader
          title="小红书 / 公众号页面读取（低频）"
          desc="页面读取只处理公开可见内容；真实平台 robots 禁止时保持停用，读取时段固定为本地 08:00–23:00。"
          action={<div className="flex flex-wrap items-center justify-end gap-1.5">
            <Badge tone="red">真实平台固定停用</Badge>
            <Badge tone="gray">crawl_platform_state</Badge>
          </div>}
        />
        {query.data?.platforms.length
          ? query.data.platforms.map(p => <PlatformRow key={`${p.platform}-${p.enabled}-${p.interval_min}-${p.daily_max}`} value={p} refresh={refresh} dev={false} />)
          : <Empty icon={<Globe2 className="size-5" />} title="没有可配置的平台读取记录" desc="需要数据库迁移先创建 xhs_page / wechat_page 两行；本页不伪造配置。" className="min-h-[200px]" />}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-mist-100 px-5 py-3 text-xs text-mist-400">
          <span>仅本地 08:00–23:00 分配读取 · 真实平台固定停用</span>
          <span className="font-mono">{'PUT /admin/crawl/platforms/{platform}'}</span>
        </div>
      </Card>
      <Card>
        <CardHeader
          title="来源开关与限额"
          desc="来源启停与单源限额；试采计入每日请求预算，并受来源最短间隔和风控暂停限制。全站开关关闭时所有来源不可启停或试采。"
          action={<div className="flex flex-wrap items-center justify-end gap-1.5">
            <Badge tone={enabledSources > 0 ? 'green' : 'gray'}>{enabledSources} / {sources.length} 启用</Badge>
            {pausedSources > 0 && <Badge tone="gamboge">{pausedSources} 暂停</Badge>}
          </div>}
        />
        {sources.length
          ? sources.map((source) => <SourceRow key={`${source.key}-${source.interval_min}-${source.max_items}`} source={source} onChange={refresh} disabled={form.mode !== 'allow' || query.data?.settings.level === 'off'} />)
          : <Empty icon={<Database className="size-5" />} title="暂无全站采集来源" desc="全站来源由部署与数据库配置；工作区 RSS 与联网搜索在「热点来源」页维护，本页不重复编辑。" className="min-h-[220px]" />}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-mist-100 px-5 py-3 text-xs text-mist-400">
          <span>逐行启停 · 逐项保存 · 无批量入口</span>
          <span className="font-mono">{'PUT /admin/crawl/sources/{key}'}</span>
        </div>
      </Card>
    </>}
    {me?.is_system_admin && <SourceHealth />}
    <Card>
      <CardHeader title="最近采集日志" desc="来源 / 时间 / 请求 / HTTP / 条数 / 错误；最多展示最近 100 条，只读。" action={<Button size="sm" onClick={() => runs.refetch()}>刷新日志</Button>} />
      <div className="px-5 pb-3">
        {runs.isError ? <Notice tone="red">{errorMessage(runs.error)}</Notice> : !runs.data?.length ? (
          <Empty icon={<Clock3 className="size-5" />} title="还没有采集日志" desc="来源从未运行，或运行记录已被保留策略清理。日志是只读证据，不在本页删除。" className="min-h-[200px]" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[920px] table-fixed border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-mist-100 text-xs text-mist-500">
                  {['来源', '时间', '请求', 'HTTP', '条数', '错误'].map((x, i) => <th key={x} className={`px-3 py-2 font-medium ${i >= 2 && i <= 4 ? 'text-right' : 'text-left'}`}>{x}</th>)}
                </tr>
              </thead>
              <tbody>
                {runs.data.map((r) => {
                  const ok = !r.error && r.http_status >= 200 && r.http_status < 300
                  return (
                    <tr key={r.id} className="border-t border-mist-100">
                      <td className="px-3 py-2"><div className="break-all font-medium text-mist-800">{r.source_key}</div><div className="text-xs text-mist-400">{sourceName(r.source_key)}</div></td>
                      <td className="px-3 py-2 text-mist-500">{formatTime(r.started_at)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.requests}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.http_status || '—'}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{r.items}</td>
                      <td className={`px-3 py-2 ${ok ? 'text-emerald-600' : 'text-danger'}`}>{r.error || (ok ? '成功' : `HTTP ${r.http_status || '—'}`)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-mist-100 px-5 py-3 text-xs text-mist-400">
        <span>日志只读 · 试采也会写入运行记录</span>
        <span className="font-mono">GET /admin/crawl/runs</span>
      </div>
    </Card>
  </div>
}

function SearchSourceForm({ refresh, disabled, source }: { refresh: () => void; disabled: boolean; source?: CrawlSource }) {
 const providers = useQuery({ queryKey: ['providers'], queryFn: () => get<Provider[]>('/model-providers') })
 const initialEngine = source?.config.engine || 'native'
 const initialProvider = source?.config.provider_id ?? ''
 const initialModel = source?.config.model ?? ''
 const initialQuery = source?.config.query ?? ''
 const initialBaseUrl = initialEngine === 'searxng' ? (source?.config.base_url ?? '') : ''
 const [engine, setEngine] = useState<string>(() => initialEngine)
 const [provider, setProvider] = useState(() => initialProvider)
 const [model, setModel] = useState(() => initialModel)
 const [query, setQuery] = useState(() => initialQuery)
 const [baseUrl, setBaseUrl] = useState(() => initialBaseUrl)
 const [apiKey, setApiKey] = useState('')
 const [busy, setBusy] = useState(false)
 // 外部配置变化（首次加载、保存后刷新）时同步回显；密钥输入永远清空，避免旧密文被再次提交。
 useEffect(() => {
   if (!source) return
   const nextEngine = source.config.engine || 'native'
   setEngine(nextEngine)
   setProvider(source.config.provider_id ?? '')
   setModel(source.config.model ?? '')
   setQuery(source.config.query ?? '')
   setBaseUrl(nextEngine === 'searxng' ? (source.config.base_url ?? '') : '')
   setApiKey('')
 }, [source?.key, source?.config.engine, source?.config.provider_id, source?.config.model, source?.config.query, source?.config.base_url, source?.config.has_api_key])
 const current = providers.data?.find((p) => p.id === provider)
 const external = engine !== 'native'
 // 仅同引擎更新时允许留空沿用旧密文；更换引擎必须重新填写。
 const canReuseKey = source?.config.has_api_key === 'true' && engine === initialEngine
 const canSubmit = !disabled && !!query.trim() && (external ? (engine !== 'searxng' || !!baseUrl.trim()) && (engine === 'searxng' || !!apiKey.trim() || canReuseKey) : !!provider && !!model)
 // 差值判脏：只比较当前值与该来源的初始回显值，打开页面不误报未保存。
 const isDirty = engine !== initialEngine || query !== initialQuery || baseUrl !== initialBaseUrl || provider !== initialProvider || model !== initialModel || apiKey.trim() !== ''
 useSettingsDraft(!disabled && isDirty, busy)
 return <div className="space-y-3 border-t border-mist-100 pt-4">
  <h3 className="font-semibold">联网搜索来源（默认关闭）</h3>
  <Notice>原生模型搜索复用支持百炼 DashScope / 方舟 Responses 的供应商；Tavily、博查、SearXNG 使用各自的真实搜索接口，只有返回公开链接时才入库。配置后再勾选来源开启；受全站采集预算和工作区 AI 用量上限约束。</Notice>
  <Field label="搜索方式">
   <Select disabled={disabled} disabledHint={roleReadOnlyHint.owner} value={engine} onChange={(e) => {
     const nextEngine = e.target.value
     setEngine(nextEngine)
     setProvider('')
     setModel('')
     setApiKey('')
     setBaseUrl(nextEngine === 'searxng' && initialEngine === 'searxng' ? (source?.config.base_url ?? '') : '')
   }}>
    <option value="native">原生模型搜索（已配置供应商）</option>
    <option value="tavily">Tavily</option>
    <option value="bocha">博查 Bocha</option>
    <option value="searxng">SearXNG 自建实例</option>
   </Select>
  </Field>
  {engine === 'native' ? <>
   <Field label="模型供应商"><Select disabled={disabled} disabledHint={roleReadOnlyHint.owner} value={provider} onChange={(e) => { setProvider(e.target.value); setModel('') }}><option value="">选择已配置的供应商</option>{providers.data?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
   <Field label="模型（如 qwen-plus，或已开通搜索的豆包模型）"><Select disabled={disabled} disabledHint={roleReadOnlyHint.owner} value={model} onChange={(e) => setModel(e.target.value)}><option value="">选择模型</option>{current?.models.map((m) => <option key={m} value={m}>{m}</option>)}</Select></Field>
  </> : <>
   {engine === 'searxng' && <Field label="SearXNG 实例地址（HTTPS，自动补 /search）" hint="必须是公网 HTTPS 地址；内网、保留 IP 与敏感域名会被拒绝。">
    <Input disabled={disabled} disabledHint={roleReadOnlyHint.owner} value={baseUrl} placeholder="https://searx.example.com" onChange={(e) => setBaseUrl(e.target.value)} />
   </Field>}
   {engine !== 'searxng' && <Notice tone="ink">为防 API Key 外泄，{engine === 'tavily' ? 'Tavily' : '博查'} 固定使用官方搜索接口，不接受自定义第三方地址。</Notice>}
   <Field label={engine === 'searxng' ? 'API Key（可选）' : '搜索 API Key'}>
    <Input type="password" autoComplete="new-password" disabled={disabled} disabledHint={roleReadOnlyHint.owner} value={apiKey} placeholder={canReuseKey ? '已保存密钥，留空沿用' : '填写搜索服务密钥'} onChange={(e) => setApiKey(e.target.value)} />
   </Field>
   {canReuseKey && <p className="text-xs text-mist-500">已保存密钥，修改关键词可留空沿用；更换引擎需重新填写。</p>}
  </>}
  <Field label="搜索关键词"><Input disabled={disabled} disabledHint={roleReadOnlyHint.owner} maxLength={200} value={query} onChange={(e) => setQuery(e.target.value)} /></Field>
  <Button loading={busy} disabled={!canSubmit} disabledHint={disabled ? roleReadOnlyHint.owner : '请填写搜索方式所需字段'} onClick={async () => {
    setBusy(true)
    try {
      await post('/hot-sources/search', {
        engine,
        query,
        ...(engine === 'native' ? { provider_id: provider, model } : { base_url: engine === 'searxng' ? baseUrl.trim() : '', api_key: apiKey.trim() }),
      })
      setApiKey('')
      refresh()
      toast.success('已配置，请勾选联网搜索来源后保存')
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }}>保存搜索配置</Button>
 </div>
}

export function HotSources() {
  const { data: me } = useMe()
  const owner = me?.role === 'owner'
  const inv = useInvalidate()
  const account = useCurrentAccount()
  const query = useQuery({ queryKey: ['hot-sources'], queryFn: () => get<HotSourcesResult>('/hot-sources') })
  const [selected, setSelected] = useState<string[]>([])
  const [rss, setRSS] = useState<{ key: string; name: string; url: string }[]>([])
  const [busy, setBusy] = useState(false)
  const [fallbackIssues, setFallbackIssues] = useState<HotSourceIssue[]>([])
  useEffect(() => { if (query.data) { setSelected(query.data.selected); setRSS(query.data.sources.filter((s) => s.workspace_id && s.kind === 'rss').map((s) => ({ key: s.key, name: s.name, url: s.config.url ?? '' }))) } }, [query.data])
  const storedRSS = query.data?.sources.filter((source) => source.workspace_id && source.kind === 'rss').map((source) => ({ key: source.key, name: source.name, url: source.config.url ?? '' })) ?? []
  useSettingsDraft(owner && !!query.data && (JSON.stringify([...selected].sort()) !== JSON.stringify([...query.data.selected].sort()) || JSON.stringify(rss) !== JSON.stringify(storedRSS)), busy)
  const save = async () => {
    setBusy(true)
    try { await put('/hot-sources', { sources: selected, rss }); await inv(['hot-sources']); toast.success('热点来源已保存') } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  const presets = query.data?.presets ?? []
  const searchSource = query.data?.sources.find((s) => s.kind === 'search')
  const collectionEnabled = query.data?.enabled ?? false
  const collectionLabel = query.data ? collectionEnabled ? '采集已开启' : '采集未开启' : '读取中'
  return <div className="max-w-3xl animate-fade-in space-y-5">
    <PageHeader title="热点来源" desc="只使用公开来源做内部参考；固定来源与行业 RSS 由工作区共享，联网搜索默认关闭。"
      action={<Badge tone={collectionEnabled ? 'green' : 'gray'}>{collectionLabel}</Badge>} />
    {query.isError ? <Notice tone="red">{errorMessage(query.error)}</Notice> : query.isPending ? <Spinner /> : <Card>
      <CardHeader title="来源开关" desc="勾选后才会进入采集；关闭不会删除配置。" />
      {!query.data.enabled && <div className="px-5 pt-4"><Notice>热点采集未开启；来源配置会保存，当前不发出采集请求。{me?.is_system_admin && <> 请前往「<Link to="/settings/crawl" className="font-medium underline underline-offset-2">热点采集与日志</Link>」开启全站采集。</>}</Notice></div>}
      <div className="divide-y divide-mist-100">
        {query.data.sources.map((s) => {
          const activePause = isActivePause(s.paused_until)
          return <div key={s.key} className="px-5 py-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <label className="flex min-w-0 flex-1 cursor-pointer items-start gap-3">
                <input type="checkbox" aria-label={s.name} title={!owner ? roleReadOnlyHint.owner : busy ? '正在保存…' : undefined} disabled={!owner || busy} checked={selected.includes(s.key)} onChange={(e) => setSelected((v) => e.target.checked ? [...v, s.key] : v.filter((key) => key !== s.key))} className="mt-0.5 size-4 shrink-0 rounded border-mist-300 accent-ink-600" />
                <span className="min-w-0">
                  <span className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink-800">
                    {s.name}
                    {s.kind === 'search' && <Badge tone="ink">联网搜索</Badge>}
                    {activePause ? <Badge tone="red">临时暂停</Badge> : s.error?.trim() ? <Badge tone="red">异常</Badge> : <Badge tone={selected.includes(s.key) ? 'green' : 'gray'}>{selected.includes(s.key) ? '已启用' : '已关闭'}</Badge>}
                  </span>
                  <span className="mt-0.5 block text-xs text-mist-400">
                    {s.kind === 'search' ? '联网搜索' : s.workspace_id ? '工作区 RSS' : '全站公开来源'} · 每 {s.interval_min} 分钟 · 每次最多 {s.max_items} 条
                  </span>
                </span>
              </label>
            </div>
            {(!!s.error?.trim() || activePause) && <div className="mt-2 flex flex-wrap items-center gap-2 pl-7">
              <span className={activePause ? 'text-xs text-gamboge-700' : 'text-xs text-danger'}>{sourceIssue(s).reason}{activePause ? ` · 暂停至 ${new Date(s.paused_until!).toLocaleString('zh-CN')}` : ''}</span>
              <Button size="sm" variant="ghost" onClick={() => setFallbackIssues([sourceIssue(s)])}>查看原因与手动粘贴参考</Button>
            </div>}
          </div>
        })}
      </div>
      {!query.data.sources.length && <div className="px-5 py-4"><Notice>暂无可选全站来源，可添加行业 RSS。</Notice></div>}
      <div className="space-y-5 p-5">
        <div className="space-y-3 rounded-xl border border-mist-200 bg-mist-50/40 p-4" data-testid="hot-source-presets">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="font-semibold text-ink-800">推荐公开 RSS 模板</h3>
              <p className="mt-0.5 text-xs text-mist-500">均为公开 RSS / Atom 地址；填入后仍需点击「保存来源」入库并勾选，才会进入采集。</p>
            </div>
            <Badge>{presets.length} 个可选</Badge>
          </div>
          <div className="grid gap-2 sm:grid-cols-2">
            {presets.map((preset) => {
              const filled = rss.some((r) => r.url.trim() === preset.url.trim())
              const blocked = !owner || busy || rss.length >= 10
              return <div key={preset.key} className="space-y-2 rounded-lg border border-mist-200 bg-white p-3">
                <div className="flex flex-wrap items-center gap-2"><strong className="text-sm text-ink-800">{preset.name}</strong><Badge>{preset.category}</Badge></div>
                <p className="text-xs leading-relaxed text-mist-600">{preset.description}</p>
                <p className="break-all text-xs text-mist-400">{preset.url}</p>
                <Button size="sm" disabled={filled || blocked} disabledHint={!owner ? roleReadOnlyHint.owner : filled ? '该地址已在下方表单中' : '最多 10 个自定义 RSS'} onClick={() => setRSS((v) => [...v, { key: '', name: preset.name, url: preset.url }])}>{filled ? '已填入' : '一键填入'}</Button>
              </div>
            })}
          </div>
        </div>
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-semibold text-ink-800">自定义 RSS</h3>
            <Badge>{rss.length} / 10</Badge>
          </div>
          {rss.length === 0 && <p className="text-xs text-mist-500">还没有自定义 RSS；可从上方模板一键填入，或手动添加。</p>}
          {rss.map((r, i) => <div key={i} className="grid gap-3 rounded-xl border border-mist-200 bg-white p-4 lg:grid-cols-[150px_minmax(0,1fr)_auto] lg:items-end">
            <Field label="名称"><Input disabled={!owner || busy} disabledHint={!owner ? roleReadOnlyHint.owner : '正在保存…'} value={r.name} onChange={(e) => setRSS((v) => v.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} /></Field>
            <Field label="订阅地址"><Textarea rows={1} className="min-h-9 resize-none" disabled={!owner || busy} disabledHint={!owner ? roleReadOnlyHint.owner : '正在保存…'} value={r.url} onChange={(e) => setRSS((v) => v.map((x, j) => j === i ? { ...x, url: e.target.value } : x))} /></Field>
            {!r.key && <Button size="sm" variant="ghost" disabled={!owner || busy} onClick={() => setRSS((v) => v.filter((_, j) => j !== i))}>移除</Button>}
          </div>)}
        </div>
        <SearchSourceForm disabled={!owner} refresh={() => inv(['hot-sources'])} source={searchSource} />
        {owner && <div className="flex flex-wrap items-center gap-2 border-t border-mist-100 pt-4">
          <Button disabled={busy || rss.length >= 10} onClick={() => setRSS((r) => [...r, { key: '', name: '', url: '' }])}>添加 RSS</Button>
          <Button variant="primary" loading={busy} onClick={save}>保存来源</Button>
        </div>}
      </div>
    </Card>}
    <HotFallbackDialog open={fallbackIssues.length > 0} onClose={() => setFallbackIssues([])} issues={fallbackIssues} accountId={account?.id} />
  </div>
}
