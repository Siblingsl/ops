import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'sonner'
import {
  Badge, Button, Card, cn, Empty, Field, Input, Notice, PageHeader, Select, Switch, Tabs,
} from '@/components/ui'
import { errorMessage, get, patch, post } from '@/lib/api'
import { invokeDesktopInBrowse } from '@/lib/platform-bridge'
import { useCanWrite, useCurrentAccount } from '@/lib/session'
import type { Account } from '@/lib/types'
import type {
  IntelligenceGap, IntelligencePreset, IntelligenceSignal, IntelligenceSignalType, IntelligenceSource,
} from '../../../shared/intelligence'
import './intelligence.css'

const signalTypeLabel: Record<IntelligenceSignalType, string> = {
  trend_breakout: '趋势爆发',
  pain_point: '真实痛点',
  debate: '争议辩论',
  tool_showcase: '工具实测',
  case_study: '案例复盘',
}

const gapLabel: Record<IntelligenceGap, string> = {
  high: '信息差高',
  medium: '信息差中',
  low: '信息差低',
  unknown: '基线未知',
}

const statusLabel: Record<IntelligenceSignal['status'], string> = {
  new: '待处理',
  adopted_topic: '已转选题',
  saved_material: '已存素材',
  dismissed: '已忽略',
}

const gapTone: Record<IntelligenceGap, 'red' | 'gamboge' | 'green' | 'gray'> = {
  high: 'red',
  medium: 'gamboge',
  low: 'green',
  unknown: 'gray',
}

type DesktopSignalDraft = {
  url: string
  subreddit: string
  title: string
  score: number | null
  num_comments: number | null
  comments: string[]
}

export default function IntelligencePage() {
  const [tab, setTab] = useState<'signals' | 'sources'>('signals')
  const [desktopDraft, setDesktopDraft] = useState<DesktopSignalDraft | null>(null)
  const [capturing, setCapturing] = useState(false)
  const canWrite = useCanWrite()
  const current = useCurrentAccount()
  const qc = useQueryClient()

  const signalsQuery = useQuery({
    queryKey: ['intelligence-signals'],
    queryFn: () => get<IntelligenceSignal[]>('/intelligence/signals'),
  })
  const sourcesQuery = useQuery({
    queryKey: ['intelligence-sources'],
    queryFn: () => get<IntelligenceSource[]>('/intelligence/sources'),
  })
  const presetsQuery = useQuery({
    queryKey: ['intelligence-presets'],
    queryFn: () => get<IntelligencePreset[]>('/intelligence/presets'),
  })
  const accountsQuery = useQuery({
    queryKey: ['intelligence-accounts'],
    queryFn: () => get<Account[]>('/accounts'),
  })

  const invalidate = () => {
    qc.invalidateQueries({ queryKey: ['intelligence-signals'] })
    qc.invalidateQueries({ queryKey: ['intelligence-sources'] })
  }

  const synthMutation = useMutation({
    mutationFn: (id: string) => post(`/intelligence/signals/${id}/synthesize`, {}),
    onSuccess: () => {
      toast.success('已提炼结构化线索')
      invalidate()
    },
    onError: (e) => toast.error(errorMessage(e)),
  })

  const adoptMutation = useMutation({
    mutationFn: (vars: { id: string; accountId: string }) =>
      post(`/intelligence/signals/${vars.id}/adopt-topic`, { account_id: vars.accountId }),
    onSuccess: () => {
      toast.success('已转为选题')
      invalidate()
    },
    onError: (e) => toast.error(errorMessage(e)),
  })

  const saveMutation = useMutation({
    mutationFn: (vars: { id: string; accountId: string | null }) =>
      post(`/intelligence/signals/${vars.id}/save-material`, { account_id: vars.accountId }),
    onSuccess: () => {
      toast.success('已存入素材库')
      invalidate()
    },
    onError: (e) => toast.error(errorMessage(e)),
  })

  const dismissMutation = useMutation({
    mutationFn: (id: string) => post(`/intelligence/signals/${id}/dismiss`, {}),
    onSuccess: () => {
      toast.success('已忽略')
      invalidate()
    },
    onError: (e) => toast.error(errorMessage(e)),
  })

  const refreshMutation = useMutation({
    mutationFn: (id: string) => post(`/intelligence/sources/${id}/refresh`, {}),
    onSuccess: () => {
      toast.success('已手动刷新来源')
      invalidate()
    },
    onError: (e) => toast.error(errorMessage(e)),
  })

  const toggleMutation = useMutation({
    mutationFn: (vars: { id: string; enabled: boolean }) =>
      patch(`/intelligence/sources/${vars.id}`, { enabled: vars.enabled }),
    onSuccess: invalidate,
    onError: (e) => toast.error(errorMessage(e)),
  })

  // A-07 Tier 2B：桌面内置浏览只读摘取当前 Reddit 帖 → 预览确认后单条入库（不自动提交）。
  const desktopCaptureMutation = useMutation({
    mutationFn: (draft: DesktopSignalDraft) =>
      post('/intelligence/signals/desktop-capture', {
        url: draft.url,
        title: draft.title,
        subreddit: draft.subreddit,
        score: draft.score ?? undefined,
        num_comments: draft.num_comments ?? undefined,
        comments: draft.comments,
      }),
    onSuccess: () => {
      toast.success('已存为情报信号')
      setDesktopDraft(null)
      invalidate()
    },
    onError: (e) => toast.error(errorMessage(e)),
  })

  const captureFromDesktop = async () => {
    if (capturing) return
    setCapturing(true)
    try {
      const res = await invokeDesktopInBrowse('inbrowse:capture-reddit-signal')
      if (!res.ok) {
        toast.error(res.message || '当前环境不支持桌面浏览摘取')
        return
      }
      const outer = res.data as { ok?: boolean; reason?: string; data?: DesktopSignalDraft } | null
      if (!outer?.ok || !outer.data) {
        toast.error(outer?.reason || '未读取到当前 Reddit 帖子内容（请先在内置浏览打开帖子页）')
        return
      }
      setDesktopDraft(outer.data)
      toast.success('已读取当前帖子，请核对预览后确认保存')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setCapturing(false)
    }
  }

  return (
    <div className="intelligence-page">
      <PageHeader
        title="海外情报"
        desc="Reddit 信号雷达：趋势、痛点、争议与工具实测；只留存结构化线索，不搬运原帖长文。"
      />
      <Tabs
        value={tab}
        onChange={(v) => setTab(v as 'signals' | 'sources')}
        items={[
          { value: 'signals', label: '情报信号', count: signalsQuery.data?.length ?? 0 },
          { value: 'sources', label: '雷达来源', count: sourcesQuery.data?.length ?? 0 },
        ]}
      />
      {tab === 'signals' && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          {canWrite && (
            <Button size="sm" variant="secondary" disabled={capturing} onClick={() => void captureFromDesktop()}>
              {capturing ? '读取中…' : '从桌面浏览摘取本帖'}
            </Button>
          )}
          <span className="text-[11px] text-mist-400">仅读取内置浏览当前打开的 Reddit 帖子可见内容，预览确认后单条保存。</span>
        </div>
      )}
      {desktopDraft && (
        <Card className="mb-3 p-4" data-testid="intelligence-desktop-draft">
          <p className="text-[13px] font-semibold text-mist-900">预览：确认后保存为情报信号</p>
          <p className="mt-1 text-[12px] text-mist-700">r/{desktopDraft.subreddit} · {desktopDraft.title}</p>
          <p className="mt-0.5 text-[11px] text-mist-500">
            {desktopDraft.url} · 分数 {desktopDraft.score ?? '未知'} · 评论 {desktopDraft.num_comments ?? '未知'}
          </p>
          {desktopDraft.comments.length > 0 && (
            <ul className="mt-1 list-disc pl-4 text-[11px] text-mist-600">
              {desktopDraft.comments.slice(0, 5).map((item, idx) => <li key={idx}>{item}</li>)}
            </ul>
          )}
          <div className="mt-2 flex gap-2">
            <Button size="sm" disabled={desktopCaptureMutation.isPending} onClick={() => desktopCaptureMutation.mutate(desktopDraft)}>确认保存为情报</Button>
            <Button size="sm" variant="ghost" onClick={() => setDesktopDraft(null)}>取消</Button>
          </div>
        </Card>
      )}
      {tab === 'signals' ? (
        <SignalList
          signals={signalsQuery.data ?? []}
          loading={signalsQuery.isLoading}
          accounts={accountsQuery.data ?? []}
          currentAccountId={current?.id}
          canWrite={canWrite}
          onSynth={(id) => synthMutation.mutate(id)}
          onAdopt={(id, accountId) => adoptMutation.mutate({ id, accountId })}
          onSave={(id, accountId) => saveMutation.mutate({ id, accountId })}
          onDismiss={(id) => dismissMutation.mutate(id)}
        />
      ) : (
        <SourcePanel
          sources={sourcesQuery.data ?? []}
          presets={presetsQuery.data ?? []}
          canWrite={canWrite}
          onRefresh={(id) => refreshMutation.mutate(id)}
          onToggle={(id, enabled) => toggleMutation.mutate({ id, enabled })}
          onSaved={invalidate}
        />
      )}
    </div>
  )
}

function SignalList(props: {
  signals: IntelligenceSignal[]
  loading: boolean
  accounts: Account[]
  currentAccountId?: string
  canWrite: boolean
  onSynth: (id: string) => void
  onAdopt: (id: string, accountId: string) => void
  onSave: (id: string, accountId: string | null) => void
  onDismiss: (id: string) => void
}) {
  const [adoptFor, setAdoptFor] = useState<string | null>(null)
  const [accountId, setAccountId] = useState<string>(props.currentAccountId ?? '')

  if (props.loading) return <Empty title="加载中…" />
  if (props.signals.length === 0) {
    return <Empty title="暂无海外情报" desc="在「雷达来源」启用 Subreddit 雷达，或从桌面浏览摘取帖子。" />
  }

  return (
    <div className="intelligence-signal-list">
      {props.signals.map((sig) => {
        const leads = Array.isArray(sig.synthesis_json?.leads) ? (sig.synthesis_json.leads as string[]) : []
        return (
          <Card key={sig.id} className="intelligence-signal-card">
            <div className="intelligence-signal-head">
              <div className="intelligence-signal-titles">
                <span className="intelligence-signal-sub">r/{sig.subreddit}</span>
                <h3>{sig.title_zh || sig.title_orig}</h3>
              </div>
              <div className="intelligence-signal-badges">
                <Badge tone="blue">{signalTypeLabel[sig.signal_type]}</Badge>
                <Badge tone={gapTone[sig.cross_border_gap]}>{gapLabel[sig.cross_border_gap]}</Badge>
                <Badge tone="gray">{statusLabel[sig.status]}</Badge>
                {sig.risk_flags.map((f) => (
                  <Badge key={f} tone="red">风险：{f}</Badge>
                ))}
              </div>
            </div>
            {sig.keywords_bilingual.length > 0 && (
              <div className="intelligence-keywords">
                {sig.keywords_bilingual.map((k) => <span key={k} className="intelligence-keyword">{k}</span>)}
              </div>
            )}
            {leads.length > 0 && (
              <ul className="intelligence-leads">
                {leads.slice(0, 5).map((l) => <li key={l}>{l}</li>)}
              </ul>
            )}
            {!props.canWrite && <Notice tone="gray">当前角色只读，不能转选题或存素材。</Notice>}
            {props.canWrite && (
              <div className="intelligence-actions">
                <Button size="sm" variant="ghost" onClick={() => props.onSynth(sig.id)}>提炼线索</Button>
                {adoptFor === sig.id ? (
                  <div className="intelligence-adopt-row">
                    <Select value={accountId} onChange={(e) => setAccountId(e.target.value)}>
                      {props.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </Select>
                    <Button size="sm" disabled={!accountId} onClick={() => { props.onAdopt(sig.id, accountId); setAdoptFor(null) }}>确认转选题</Button>
                    <Button size="sm" variant="ghost" onClick={() => setAdoptFor(null)}>取消</Button>
                  </div>
                ) : (
                  <Button size="sm" variant="ghost" disabled={sig.status === 'adopted_topic'} onClick={() => setAdoptFor(sig.id)}>转选题</Button>
                )}
                <Button size="sm" variant="ghost" disabled={sig.status === 'saved_material'} onClick={() => props.onSave(sig.id, accountId || null)}>存素材</Button>
                <Button size="sm" variant="ghost" disabled={sig.status === 'dismissed'} onClick={() => props.onDismiss(sig.id)}>忽略</Button>
              </div>
            )}
          </Card>
        )
      })}
    </div>
  )
}

function SourcePanel(props: {
  sources: IntelligenceSource[]
  presets: IntelligencePreset[]
  canWrite: boolean
  onRefresh: (id: string) => void
  onToggle: (id: string, enabled: boolean) => void
  onSaved: () => void
}) {
  const [presetKey, setPresetKey] = useState('')
  const [subreddit, setSubreddit] = useState('')
  const [intervalMin, setIntervalMin] = useState(15)
  const preset = props.presets.find((p) => p.key === presetKey)

  const createSource = async () => {
    if (!subreddit) return
    try {
      await post('/intelligence/sources', {
        preset_key: presetKey || undefined,
        tier: 'rss',
        subreddit,
        sort_mode: preset?.sort_mode ?? 'rising',
        interval_min: intervalMin,
      })
      toast.success('雷达来源已启用')
      props.onSaved()
      setPresetKey('')
      setSubreddit('')
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  return (
    <div className="intelligence-source-panel">
      {props.canWrite && (
        <Card className="intelligence-source-form">
          <Field label="预置雷达包">
            <Select value={presetKey} onChange={(e) => { setPresetKey(e.target.value); setSubreddit('') }}>
              <option value="">不使用预设</option>
              {props.presets.map((p) => <option key={p.key} value={p.key}>{p.name}</option>)}
            </Select>
          </Field>
          <Field label="Subreddit">
            <Input value={subreddit} onChange={(e) => setSubreddit(e.target.value)} placeholder="如 LocalLLaMA" />
          </Field>
          <Field label="轮询间隔（分钟，≥15）">
            <Input type="number" min={15} value={intervalMin} onChange={(e) => setIntervalMin(Number(e.target.value) || 15)} />
          </Field>
          <Button onClick={createSource} disabled={!subreddit}>启用雷达</Button>
        </Card>
      )}
      {props.sources.length === 0 ? (
        <Empty title="还没有雷达来源" desc="选择预置雷达包并绑定 Subreddit，系统会按间隔拉取公开 RSS。" />
      ) : (
        <div className="intelligence-source-list">
          {props.sources.map((src) => (
            <Card key={src.id} className={cn('intelligence-source-card', !src.enabled && 'is-disabled')}>
              <div className="intelligence-source-main">
                <span className="intelligence-source-sub">r/{src.subreddit}</span>
                <Badge tone="gray">{src.sort_mode}</Badge>
                <Badge tone="gray">每 {src.interval_min} 分钟</Badge>
              </div>
              {src.last_error && <Notice tone="red">最近失败：{src.last_error}</Notice>}
              <div className="intelligence-source-actions">
                <Switch checked={src.enabled} label="启用" disabled={!props.canWrite} onChange={(v) => props.onToggle(src.id, v)} />
                <Button size="sm" variant="ghost" disabled={!props.canWrite} onClick={() => props.onRefresh(src.id)}>手动刷新</Button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  )
}
