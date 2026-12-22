import { DailyStatsCard } from './ops/DailyStats'
import { useQuery } from '@tanstack/react-query'
import { BarChart3, Brain, Check, ClipboardPaste, Lightbulb, Pencil, Plus, Sparkles, Trash2, Upload } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { confirm, Dialog, Drawer } from '@/components/dialog'
import { Badge, Button, Card, CardHeader, cn, Empty, Field, HumanGate, IconButton, Input, PageHeader, PageLoading, PageState, platformFormatDefs, platformFormatLabel, Select, StatusBadge, Textarea } from '@/components/ui'
import { aiError } from '@/lib/ai-error'
import { del, errorMessage, get, patch, post, rawRequest } from '@/lib/api'
import { waitJob } from '@/lib/v3'
import { isEnterWithoutComposition } from '@/lib/keyboard'
import { describeRefs, fmtNum, fmtTime, toLocalInput } from '@/lib/format'
import { useCanWrite, useCurrentAccount, useInvalidate } from '@/lib/session'
import type { BoardRow, Metric, MetricSource, Platform, ReviewReport } from '@/lib/types'
import { FollowersCard } from './review-followers'
import { ConversionCard } from '@/components/conversion-link-card'
import { AttributionCard, DigestsCard, TopWorksCard } from './review-insights'
import { metricFields, MAGNITUDE_OPTIONS, normalizeCountValue, previewCountValue, type MagnitudeUnit, type MetricKey, ScreenshotImport } from './review-screenshots'
import { ReviewPeerCompare } from './review-peer'
import { PanelReviewCard } from './work/panel-review'
import { ReviewCX21 } from './review-cx21'
import { VideoReviewPanel } from './review/VideoReviewPanel'
import './review/review-p09.css'

const metricSourceLabel: Record<MetricSource, string> = {
  manual: '手动录入', paste: '粘贴回填', file: '表格导入', wechat_api: '公众号接口', screenshot: '截图识别',
  wechat_browser: '公众号后台', xhs_browser: '小红书后台',
}

const nodeLabel = (m: Pick<Metric, 'day_offset'>) => (m.day_offset == null ? '发布时间未知' : `发布后第 ${m.day_offset} 天`)

// 桌面看板只展示“最接近第 7 天”的节点；非第 7 天时必须把真实节点说出来，不能伪装成第 7 天。
const reviewNodeNote = (m: Pick<Metric, 'day_offset'> | null | undefined) => {
  if (!m || m.day_offset === 7) return ''
  return m.day_offset == null ? '按发布时间未知节点' : `按第 ${m.day_offset} 天`
}

// OP-04：`pushed/packed` 是没回填发布链接，`published` 才是已发布但没录数据，两者不能都写成“尚未录入”。
type RecordState = { kind: 'missing_link' | 'missing_data' | 'recorded'; label: string; to?: string }

const recordStateOf = (r: BoardRow): RecordState => {
  if (r.d7) return { kind: 'recorded', label: metricSourceLabel[r.d7.source] ?? r.d7.source }
  if (r.status === 'pushed') return { kind: 'missing_link', label: '待回填链接', to: `/works/${r.id}/push#backfill` }
  if (r.status === 'packed') return { kind: 'missing_link', label: '待回填链接', to: `/works/${r.id}/pack#backfill` }
  return { kind: 'missing_data', label: r.published_at ? '已回填，未录数据' : '未回填，未录数据' }
}

function RecordCell({ row, onRecord }: { row: BoardRow; onRecord: () => void }) {
  const state = recordStateOf(row)
  const nodeNote = reviewNodeNote(row.d7)
  return (
    <div className={cn('desktop-review-source-cell', nodeNote && 'desktop-review-source-cell--node')}>
      <Badge tone={state.kind === 'recorded' ? 'ink' : 'gamboge'}>{state.label}</Badge>
      {nodeNote && <span className="desktop-review-node-label">{nodeNote}</span>}
      {unitHint(row.d7) && <span className="text-[11.5px] text-mist-400">{unitHint(row.d7)}</span>}
      {state.to
        ? <Link to={state.to} className="text-[12px] text-ink-700 underline underline-offset-2">去回填链接</Link>
        : <IconButton label={`录入${row.title || '作品'}数据`} onClick={onRecord}><Plus className="size-3.5" /></IconButton>}
    </div>
  )
}


function NodeDots({ nodes }: { nodes: number[] }) {
  return (
    <span className="inline-flex items-center gap-1" title="第 1 / 3 / 7 天数据是否已录入">
      {[1, 3, 7].map((n) => (
        <span key={n} className={cn('inline-flex size-[18px] items-center justify-center rounded-full text-[10px] tabular-nums',
          nodes.includes(n) ? 'bg-ink-600 text-white' : 'border border-mist-200 text-mist-400')}>{n}</span>
      ))}
    </span>
  )
}

type ImportPreviewRow = {
  title: string; work_id: string | null; matched: boolean; match_type?: 'exact' | 'fuzzy' | 'none'; similarity?: number
  url?: string; content_format?: string; published_at?: string; captured_at?: string
  estimated?: boolean; error?: string
  reads: number | null; impressions?: number | null; impressions_exact?: string | null; likes: number | null; wows?: number | null; favorites?: number | null
  comments?: number | null; shares?: number | null; follows_gained?: number | null
}

const num = (v: number | null | undefined) => (v == null ? '—' : fmtNum(v))

const formatInt64 = (v: string) => {
  try { return new Intl.NumberFormat('zh-CN').format(BigInt(v)) } catch { return v }
}

const ctrLabel = (ctr: number | null | undefined) => ctr == null ? '—' : new Intl.NumberFormat('zh-CN', { style: 'percent', maximumFractionDigits: 2 }).format(ctr)

const metricDisplay = (metric: Metric | null | undefined, key: MetricKey) => key === 'impressions'
  ? (metric?.impressions_exact ? formatInt64(metric.impressions_exact) : num(metric?.impressions))
  : num(metric?.[key])

type BoardSortKey = MetricKey | 'ctr'

// 口径提示（20 文档 §9.1）：单位未知的读数不能与人数/次数相加，界面必须说明而不是当成 0。
const unitHint = (metric: Metric | null | undefined): string => {
  if (!metric) return ''
  if (metric.read_unit === 'users') return '阅读人数'
  if (metric.read_unit === 'times') return '阅读次数'
  if (metric.source === 'wechat_browser' || metric.source === 'xhs_browser') return '口径不明（未计入统计）'
  return ''
}

function ImportMetrics({ accountId, platform, works, onDone }: { accountId: string; platform: Platform; works: BoardRow[]; onDone: () => void }) {
  const inv = useInvalidate()
  const [open, setOpen] = useState(false)
  const [pasteOpen, setPasteOpen] = useState(false)
  const [pasteText, setPasteText] = useState('')
  const [rows, setRows] = useState<ImportPreviewRow[]>([])
  const [source, setSource] = useState<'paste' | 'file'>('paste')
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const applyPreview = (preview: ImportPreviewRow[], from: 'paste' | 'file') => {
    setRows((preview ?? []).map((r) => ({ ...r, work_id: r.work_id ?? null })))
    setSource(from)
    setOpen(true)
  }
  const upload = async (file: File) => {
    setBusy(true)
    try {
      const fd = new FormData()
      fd.append('file', file)
      const res = await rawRequest('POST', `/accounts/${accountId}/metrics/import`, fd)
      const data = await res.json() as { preview: ImportPreviewRow[] }
      applyPreview(data.preview ?? [], 'file')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  // DEV-U106（12 文档）：粘贴平台后台复制的表格文本，批量解析并匹配作品。
  const paste = async () => {
    if (!pasteText.trim()) return
    setBusy(true)
    try {
      const data = await post<{ preview: ImportPreviewRow[] }>(`/accounts/${accountId}/metrics/import`, { text: pasteText })
      applyPreview(data.preview ?? [], 'paste')
      setPasteOpen(false)
      setPasteText('')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const confirmImport = async () => {
    if (rows.some((r) => r.work_id && r.error)) {
      toast.error('存在格式错误的行，请先修正或跳过后再导入')
      return
    }
    const payload = rows.filter((r) => r.work_id).map((r) => ({
      title: r.title, work_id: r.work_id!, url: r.url, content_format: r.content_format, published_at: r.published_at,
      captured_at: r.captured_at, reads: r.reads, impressions: r.impressions, likes: r.likes, wows: r.wows,
      favorites: r.favorites, comments: r.comments, shares: r.shares, follows_gained: r.follows_gained,
    }))
    if (!payload.length) {
      toast.error('请至少为一行指定作品')
      return
    }
    if (platform === 'toutiao' && rows.some((r) => r.work_id && r.impressions_exact && !Number.isSafeInteger(Number(r.impressions_exact)))) {
      toast.error('展现量超出 JavaScript 安全整数范围，请先核对并修正这些行')
      return
    }
    setBusy(true)
    try {
      const r = await post<{ imported: number }>(`/accounts/${accountId}/metrics/import`, { source, rows: payload })
      toast.success(`已导入 ${r.imported} 行`)
      setOpen(false)
      onDone()
      inv(['data-preferences', accountId])
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <Button size="sm" variant="secondary" icon={<ClipboardPaste className="size-3.5" />} onClick={() => setPasteOpen(true)}>粘贴回填</Button>
      <Button size="sm" variant="ghost" icon={<Upload className="size-3.5" />} loading={busy && !open && !pasteOpen} onClick={() => input.current?.click()}>导入表格（CSV）</Button>
      <input ref={input} type="file" accept=".csv,text/csv" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) upload(f) }} />
      <Dialog open={pasteOpen} onClose={() => setPasteOpen(false)} title="粘贴数据回填" width="max-w-2xl"
        footer={<><Button variant="ghost" onClick={() => setPasteOpen(false)}>取消</Button><Button variant="primary" loading={busy} disabled={!pasteText.trim()} onClick={paste}>解析并匹配</Button></>}>
        <Field label="表格文本" hint="每行一篇：标题 + 各项数据，用 Tab、竖线或两个以上空格分隔；首行可以是表头（标题/阅读/点赞/在看/收藏/评论/分享/涨粉）。「10万+」按 100000 计入并标注为估计值。">
          <Textarea rows={7} value={pasteText} onChange={(e) => setPasteText(e.target.value)}
            placeholder={'标题\t阅读\t点赞\t在看\t收藏\t评论\t分享\t涨粉\n谈谈内容运营的三个习惯\t1,234\t56\t7\t8\t9\t10\t2'} className="font-mono text-[12.5px]" />
        </Field>
        <p className="text-xs text-mist-400">数据完全来自你粘贴的内容；解析后逐行确认匹配的作品，不会自动访问任何平台。</p>
      </Dialog>
      <Dialog open={open} onClose={() => setOpen(false)} title="确认作品匹配" desc="按唯一标题匹配；同名作品可按发布时间匹配，否则请人工指定。模糊匹配请确认后再导入。" width="max-w-3xl"
        footer={<><Button variant="ghost" onClick={() => setOpen(false)}>取消</Button><Button variant="primary" loading={busy} onClick={confirmImport}>确认导入</Button></>}>
        <div className="scrollbar-thin max-h-[55vh] space-y-2 overflow-y-auto">
          {rows.map((r, i) => (
            <div key={i} className={cn('rounded-lg border p-3', r.error ? 'border-danger bg-orange-50/60' : 'border-mist-200')}>
              <div className="grid gap-2 sm:grid-cols-[1fr_180px]">
                <div className="min-w-0">
                  <div className="truncate text-[13.5px] font-medium text-mist-800">{r.title || '（无外部标题）'}</div>
                  <div className="text-xs text-mist-400">
                    {r.error ? <span className="text-danger">{r.error}</span> : <span>{r.match_type === 'exact' ? '已精确匹配'
                      : r.match_type === 'fuzzy' ? `模糊匹配 ${Math.round((r.similarity ?? 0) * 100)}%，请确认` : '未匹配，请选择作品或跳过'}</span>}
                    {r.content_format && <span>{` · ${platformFormatLabel(platform, r.content_format)}`}</span>}
                    {r.published_at && <span>{` · ${r.published_at}`}</span>}
                    {!r.error && r.captured_at && <span>{` · 采集 ${r.captured_at}`}</span>}
                  </div>
                </div>
                <Select value={r.work_id ?? ''} onChange={(e) => setRows((list) => list.map((x, j) => j === i ? { ...x, work_id: e.target.value || null, matched: !!e.target.value } : x))}>
                  <option value="">跳过此行</option>
                  {works.map((w) => <option key={w.id} value={w.id}>{w.title || '未命名'}{w.content_format ? ` · ${platformFormatLabel(platform, w.content_format)}` : ''} · {w.published_at ? fmtTime(w.published_at) : '发布时间未知'} · {w.id.slice(0, 8)}</option>)}
                </Select>
              </div>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-mist-500">
                {platform === 'toutiao' && <span>展现 {r.impressions_exact ? formatInt64(r.impressions_exact) : num(r.impressions)}{r.estimated && r.impressions != null && <Badge>≥ 估计</Badge>}</span>}
                <span>阅读 {num(r.reads)}{r.estimated && r.reads != null && <Badge>≥ 估计</Badge>}</span>
                <span>点赞 {num(r.likes)}</span>
                <span>在看 {num(r.wows)}</span>
                <span>收藏 {num(r.favorites)}</span>
                <span>评论 {num(r.comments)}</span>
                <span>分享 {num(r.shares)}</span>
                <span>涨粉 {num(r.follows_gained)}</span>
              </div>
            </div>
          ))}
        </div>
      </Dialog>
    </>
  )
}

const localDay = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000

// 合理性提示（DEV-DR04）：只提醒，不阻止保存。
function metricWarnings(platform: Platform, vals: Record<string, string>, at: string, publishedAt: string | null | undefined, history: Metric[], editingId?: string) {
  const fields = metricFields[platform]
  const val = (k: MetricKey) => (vals[k] === '' || vals[k] == null ? null : Number(vals[k]))
  const out: string[] = []
  const reads = val('reads')
  const impressions = val('impressions')
  const readsLabel = fields[0].label
  if (reads != null && impressions != null && reads > impressions) out.push('阅读量大于展现量，请核对平台口径和录入数字')
  for (const f of fields) {
    const v = val(f.key)
    if (f.key !== 'reads' && f.key !== 'impressions' && f.key !== 'follows_gained' && reads != null && v != null && v > reads) out.push(`${f.label}比${readsLabel}还多，请确认没有填错格`)
  }
  if (publishedAt && at) {
    const offset = localDay(new Date(at)) - localDay(new Date(publishedAt))
    const prev = history.filter((m) => m.id !== editingId && m.day_offset != null && m.day_offset < offset)
      .sort((a, b) => (b.day_offset ?? 0) - (a.day_offset ?? 0))[0]
    if (prev) {
      for (const f of fields) {
        const v = val(f.key)
        const p = prev[f.key]
        if (f.key !== 'follows_gained' && v != null && p != null && v < p) out.push(`${f.label}比第 ${prev.day_offset} 天的 ${fmtNum(p)} 还少，累计数一般不会变少`)
      }
    }
  }
  return out
}

function MetricForm({ workId, platform, editing, prefill, publishedAt, history, onDone, onNext }: {
  workId: string
  platform: Platform
  editing: Metric | null
  prefill?: Metric | null
  publishedAt?: string | null
  history: Metric[]
  onDone: () => void
  onNext?: () => void
}) {
  const base = editing ?? prefill ?? null
  const [at, setAt] = useState(toLocalInput(editing?.captured_at))
  const [vals, setVals] = useState<Record<string, string>>(() => Object.fromEntries(metricFields[platform].map((f) => [f.key,
    f.key === 'impressions' ? (base?.impressions_exact ?? base?.impressions?.toString() ?? '') : (base?.[f.key]?.toString() ?? '')])))
  // 口径单位（B-16）：缺省 unknown，不默认计数；量级单位随字段选择。
  const [readUnit, setReadUnit] = useState<string>(base?.read_unit || 'unknown')
  const [shareUnit, setShareUnit] = useState<string>(base?.share_unit || 'unknown')
  const [units, setUnits] = useState<Record<string, MagnitudeUnit>>(() =>
    Object.fromEntries(metricFields[platform].map((f) => [f.key, 'count' as MagnitudeUnit])))
  const [note, setNote] = useState(editing?.note ?? '')
  const [busy, setBusy] = useState(false)
  const inputs = useRef<(HTMLInputElement | null)[]>([])
  useEffect(() => { inputs.current[0]?.focus() }, [])
  const warnings = metricWarnings(platform, vals, at, publishedAt, history, editing?.id)
  const save = async (next = false) => {
    const body: Record<string, unknown> = { captured_at: new Date(at).toISOString(), note, read_unit: readUnit, share_unit: shareUnit }
    if (editing) body.base_revision = editing.revision
    for (const f of metricFields[platform]) {
      if (vals[f.key] === '') { body[f.key] = null; continue }
      if (f.key === 'impressions') {
        const n = Number(vals[f.key])
        if (!/^\d+$/.test(vals[f.key]) || !Number.isSafeInteger(n) || n < 0) {
          toast.error('展现量必须是 JavaScript 安全范围内的非负整数，请核对后再保存')
          return
        }
        body[f.key] = n
        continue
      }
      const normalized = normalizeCountValue(vals[f.key], units[f.key])
      if (normalized.error || normalized.value == null) {
        toast.error(`${f.label}：${normalized.error ?? '请核对数值与单位'}`)
        return
      }
      body[f.key] = normalized.value
    }
    setBusy(true)
    try {
      if (editing) {
        await patch(`/metrics/${editing.id}`, body)
        toast.success('数据已保存')
      } else {
        const res = await post<Metric & { merged: boolean }>(`/works/${workId}/metrics`, body)
        toast.success(res.merged ? `已合并到${nodeLabel(res)}的同一条记录` : '数据已保存')
      }
      if (next && onNext) onNext()
      else onDone()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="space-y-4 rounded-xl border border-mist-200 bg-mist-50/50 p-4">
      <Field label="数据采集时间" hint="按发布后第几天记录，例如第 1、3、7 天；同一天再次录入会合并到同一条"><Input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></Field>
      {!editing && prefill && <p className="text-[12px] text-mist-500">已预填上次录入的数值，改成平台后台的最新数字即可。</p>}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Field label="阅读口径" hint="人数/次数/计数口径不一致时不参与率值比较">
          <Select value={readUnit} onChange={(e) => setReadUnit(e.target.value)}>
            <option value="users">阅读人数</option>
            <option value="times">阅读次数</option>
            <option value="count">计数</option>
            <option value="unknown">未知</option>
          </Select>
        </Field>
        <Field label="分享口径">
          <Select value={shareUnit} onChange={(e) => setShareUnit(e.target.value)}>
            <option value="times">次数</option>
            <option value="count">计数</option>
            <option value="unknown">未知</option>
          </Select>
        </Field>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {metricFields[platform].map((f, i) => {
          const unit = units[f.key]
          const normalized = normalizeCountValue(vals[f.key], unit)
          return (
            <Field key={f.key} label={f.label} plain>
              <div className="flex gap-2">
                <Input ref={(el) => { inputs.current[i] = el }} type="number" min={0} max={f.key === 'impressions' ? Number.MAX_SAFE_INTEGER : undefined} step={1} inputMode="numeric" enterKeyHint={i === metricFields[platform].length - 1 ? 'done' : 'next'}
                  aria-label={f.label}
                  value={vals[f.key]} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })}
                  onKeyDown={(e) => {
                    if (!isEnterWithoutComposition(e.nativeEvent)) return
                    e.preventDefault()
                    const next = inputs.current[i + 1]
                    if (next) next.focus()
                    else void save()
                  }} />
                <Select aria-label={`${f.label}单位`} value={unit} onChange={(e) => setUnits({ ...units, [f.key]: e.target.value as MagnitudeUnit })}>
                  {MAGNITUDE_OPTIONS.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
                </Select>
              </div>
              {vals[f.key] !== '' && normalized.value != null && (
                <span className="mt-1 block text-[11px] text-mist-400">归一化：{previewCountValue(normalized.value, unit)}</span>
              )}
            </Field>
          )
        })}
      </div>
      {platform === 'toutiao' && <p className="text-[12px] text-mist-500">展现量与阅读量分开记录；大于安全整数范围的数字请通过原始平台数据核对后再录入。</p>}
      {platform === 'toutiao' && <div className="rounded-lg bg-mist-50 px-3 py-2 text-[13px] text-mist-600">只读 CTR：{vals.reads !== '' && vals.impressions !== '' && Number(vals.impressions) > 0 ? ctrLabel(Number(vals.reads) / Number(vals.impressions)) : '—'}</div>}
      {warnings.length > 0 && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-[12.5px] leading-relaxed text-amber-800">
          {warnings.map((w) => <div key={w}>{w}</div>)}
          <div className="text-amber-700/70">只是提醒，确认无误可以直接保存。</div>
        </div>
      )}
      <Field label="备注"><Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="例如：被某大号转载" /></Field>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={onDone}>取消</Button>
        {onNext && !editing && <Button variant="secondary" loading={busy} onClick={() => save(true)}>保存，录下一篇</Button>}
        <Button variant="primary" loading={busy} onClick={() => save()}>保存</Button>
      </div>
    </div>
  )
}

function MetricsDrawer({ row, works, accountId, platform, node, onClose, onNext }: {
  row: BoardRow; works: BoardRow[]; accountId: string; platform: Platform; node?: number; onClose: () => void; onNext?: () => void
}) {
  const { data, refetch } = useQuery({ queryKey: ['metrics', row.id], queryFn: () => get<Metric[]>(`/works/${row.id}/metrics`) })
  const [form, setForm] = useState<{ editing: Metric | null } | null>(node || (data && data.length === 0) ? { editing: null } : null)
  const inv = useInvalidate()
  useEffect(() => {
    if (data && data.length === 0) setForm({ editing: null })
  }, [data])
  const done = () => {
    setForm(null)
    refetch()
    inv(['board'])
    inv(['data-preferences', accountId])
  }
  const remove = async (m: Metric) => {
    if (!(await confirm({ title: '删除这条数据？', confirmText: '删除', danger: true }))) return
    await del(`/metrics/${m.id}?base_revision=${m.revision}`)
    done()
  }
  return (
    <Drawer open onClose={onClose} title={row.title || '未命名'} width="w-[560px]"
      desc={node ? `发布满 ${node} 天 · 快速录入：照着平台数据页填数字，回车跳到下一格` : '照着平台数据页抄录数字；也可以用粘贴回填一次补多篇。'}>
      <div className="mb-3"><ReviewPeerCompare workId={row.id} /></div>
      <div className="mb-3"><PanelReviewCard workId={row.id} /></div>
      <div className="mb-3 flex items-center gap-2 rounded-lg bg-mist-50 px-3 py-2 text-[12.5px] text-mist-500">
        <span className="flex-1">不想抄数字？上传这篇的数据页截图，识别后核对一下再导入。</span>
        <ScreenshotImport accountId={accountId} platform={platform} works={works} workId={row.id} label="上传截图识别" onDone={done} />
      </div>
      {form ? <MetricForm key={`${row.id}-${form.editing?.id ?? 'new'}-${data?.length ?? 0}`} workId={row.id} platform={platform} editing={form.editing} prefill={data?.[data.length - 1] ?? null}
        publishedAt={row.published_at} history={data ?? []} onDone={done}
        onNext={onNext && (() => { inv(['board']); onNext() })} /> : (
        <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setForm({ editing: null })}>录入一次数据</Button>
      )}
      <div className="mt-5 space-y-2">
        {data?.map((m) => (
          <div key={m.id} className="group rounded-lg border border-mist-200 p-3">
            <div className="mb-2 flex items-center gap-2">
              <span className="text-[13px] font-medium text-mist-700">{nodeLabel(m)}</span>
              <span className="text-xs text-mist-400">{fmtTime(m.captured_at)}</span>
              <Badge>{metricSourceLabel[m.source] ?? m.source}</Badge>
              <div className="ml-auto flex opacity-0 transition group-hover:opacity-100">
                <IconButton label="编辑" onClick={() => setForm({ editing: m })}><Pencil className="size-3.5" /></IconButton>
                <IconButton label="删除" className="hover:text-danger" onClick={() => remove(m)}><Trash2 className="size-3.5" /></IconButton>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2 text-[13px]">
              {metricFields[platform].map((f) => (
                <div key={f.key}><span className="text-mist-400">{f.label} </span><span className="font-semibold tabular-nums text-mist-800">{metricDisplay(m, f.key)}</span></div>
              ))}
            </div>
            {platform === 'toutiao' && <div className="mt-2 text-[12px] text-mist-500">CTR {ctrLabel(m.ctr)}</div>}
            {(m.read_unit === 'unknown' || !m.read_unit) && (
              <p className="mt-2 text-[11px] text-amber-700">口径单位未知：该条不参与收藏率 / 涨粉率 / 互动率计算，可编辑后选择口径。</p>
            )}
            {m.note && <p className="mt-2 text-xs text-mist-500">{m.note}</p>}
          </div>
        ))}
      </div>
    </Drawer>
  )
}

type UnmatchedRow = { id: string; external_id: string; title: string; ref_date: string; reason: 'none' | 'ambiguous'; days: number; reads: number | null }

// DEV-DR03：接口同步中没对上作品的文章，逐条由人指定或忽略，不自动猜。
function UnmatchedCard({ accountId, works, onDone }: { accountId: string; works: BoardRow[]; onDone: () => void }) {
  const { data, refetch } = useQuery({ queryKey: ['unmatched', accountId], queryFn: () => get<UnmatchedRow[]>(`/accounts/${accountId}/metrics/unmatched`) })
  const [pick, setPick] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  if (!data?.length) return null
  const act = async (row: UnmatchedRow, kind: 'assign' | 'ignore') => {
    setBusy(row.id)
    try {
      if (kind === 'assign') {
        const r = await post<{ written: number }>(`/metrics/unmatched/${row.id}/assign`, { work_id: pick[row.id] })
        toast.success(`已对应到作品，写入 ${r.written} 天数据`)
        onDone()
      } else {
        await post(`/metrics/unmatched/${row.id}/ignore`)
      }
      void refetch()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }
  return (
    <Card className="mb-6">
      <CardHeader title={`待匹配的公众号文章（${data.length}）`} desc="数据接口里有这些文章，但没能确定对应哪篇作品。请逐条指定；不是用本工具写的文章可以忽略，以后同步会跳过。" />
      <div className="divide-y divide-mist-100">
        {data.map((row) => (
          <div key={row.id} className="grid items-center gap-2 px-5 py-3 sm:grid-cols-[1fr_220px_auto]">
            <div className="min-w-0">
              <div className="truncate text-[13.5px] font-medium text-mist-800">{row.title || '（无标题）'}</div>
              <div className="text-xs text-mist-400">
                {row.ref_date} 群发 · {row.reason === 'ambiguous' ? '有多篇同名作品' : '没有找到同名作品'} · {row.days} 天数据{row.reads != null && ` · 阅读 ${fmtNum(row.reads)}`}
              </div>
            </div>
            <Select value={pick[row.id] ?? ''} onChange={(e) => setPick({ ...pick, [row.id]: e.target.value })}>
              <option value="">选择对应的作品</option>
              {works.map((w) => <option key={w.id} value={w.id}>{w.title || '未命名'}{w.published_at ? `（${fmtTime(w.published_at)}）` : ''}</option>)}
            </Select>
            <div className="flex gap-1.5">
              <Button size="sm" variant="primary" disabled={!pick[row.id]} loading={busy === row.id} onClick={() => act(row, 'assign')}>指定</Button>
              <Button size="sm" variant="ghost" disabled={busy === row.id} onClick={() => act(row, 'ignore')}>忽略</Button>
            </div>
          </div>
        ))}
      </div>
    </Card>
  )
}

type ReviewExperimentProposal = NonNullable<ReviewReport['content']['analysis_v2']>['experiments'][number]

function ReportCard({ report, accountId, platform, canWrite, onAdopted, onUseExperiment }: { report: ReviewReport; accountId: string; platform: Platform; canWrite: boolean; onAdopted: () => void; onUseExperiment: (proposal: ReviewExperimentProposal) => void }) {
  const [busy, setBusy] = useState<number | null>(null)
  const [remembering, setRemembering] = useState<number | null>(null)
  const [remembered, setRemembered] = useState<number[]>(report.remembered ?? [])
  const [ignored, setIgnored] = useState<number[]>(report.ignored ?? [])
  const [editDraft, setEditDraft] = useState<ReviewReport['content'] | null>(null)
  const [savingEdit, setSavingEdit] = useState(false)
  // OP-05：采纳后要能直接到刚生成的选题，而不是让用户回选题池自己找。
  const [adoptedTopic, setAdoptedTopic] = useState<Record<number, string>>({})
  const insights = report.content.writing_insights ?? []
  const analysis = report.content.analysis_v2
  const basis = report.content.cx_basis
  const edit = (update: (current: ReviewReport['content']) => ReviewReport['content']) => setEditDraft((current) => current ? update(current) : current)
  const saveEdit = async () => {
    if (!editDraft) return
    setSavingEdit(true)
    try {
      await patch<ReviewReport>(`/review-reports/${report.id}/content`, { base_revision: report.content_revision, content: editDraft })
      setEditDraft(null)
      toast.success('复盘内容已保存')
      onAdopted()
    } catch (e) { toast.error(errorMessage(e)) } finally { setSavingEdit(false) }
  }
  const ignore = async (i: number) => {
    setIgnored((x) => [...x, i])
    try {
      await post(`/review-reports/${report.id}/insights/${i}/ignore`)
    } catch (e) {
      setIgnored((x) => x.filter((k) => k !== i))
      toast.error(errorMessage(e))
    }
  }
  const remember = async (i: number) => {
    setRemembering(i)
    try {
      await post(`/review-reports/${report.id}/insights/${i}/remember`)
      setRemembered((r) => [...r, i])
      toast.success('已记住，之后生成标题和正文时会参考')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setRemembering(null)
    }
  }
  const adopt = async (i: number) => {
    setBusy(i)
    try {
      const r = await post<{ topic_id?: string }>(`/review-reports/${report.id}/suggestions/${i}/adopt`)
      toast.success('已加入选题池')
      onAdopted()
      if (r?.topic_id) setAdoptedTopic((x) => ({ ...x, [i]: r.topic_id as string }))
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(null)
    }
  }
  return (
    <Card data-testid={`cx-review-report-${report.id}`}>
      <CardHeader title={`${report.origin === 'weekly_draft' ? '每周复盘草稿' : '复盘报告'}${report.content.content_format ? ` · ${platformFormatLabel(platform, report.content.content_format)}` : ''} · ${fmtTime(report.created_at)}`}
        desc={report.origin === 'weekly_draft'
          ? `后台按第 7 天数据自动生成，覆盖 ${report.work_ids.length} 篇作品；建议要你逐条采纳，不采纳不影响任何东西`
          : `覆盖 ${report.work_ids.length} 篇作品`}
        action={canWrite ? editDraft
          ? <div className="flex gap-2"><Button size="sm" variant="ghost" onClick={() => setEditDraft(null)}>取消</Button><Button size="sm" variant="primary" loading={savingEdit} onClick={() => void saveEdit()}>保存修改</Button></div>
          : <Button size="sm" variant="outline" onClick={() => setEditDraft(structuredClone(report.content))}>编辑报告</Button> : undefined} />
      <div className="space-y-5 p-5">
        {analysis ? <section className="rounded-lg border border-ink-100 bg-ink-50/40 p-3" data-testid="cx-review-v2-evidence">
          <div className="flex flex-wrap items-center gap-2"><Badge tone="ink">增强复盘 v{basis?.analysis_version ?? 2}</Badge>
            <Badge>{basis?.task_type ?? 'review_analysis'}</Badge><Badge>{basis?.prompt_version ?? '提示词版本未知'}</Badge>
            <Badge>{basis?.model ?? '模型未记录'}</Badge><Badge>覆盖 {basis?.work_ids.length ?? report.work_ids.length} 篇作品 · {basis?.sources.length ?? 0} 项来源</Badge>
          </div>
          <p className="mt-2 text-xs text-mist-500">依据生成于 {basis?.assembled_at ? fmtTime(basis.assembled_at) : '未知时间'} · 上下文版本 {basis?.context_hash?.slice(0, 12) ?? '未知'} · 仅使用当前保留的正式指标快照</p>
          {basis?.followers && <p className="mt-1 text-xs text-mist-500">账号粉丝快照：{fmtNum(basis.followers.cumulate)} {basis.followers.unit === 'users' ? '人' : basis.followers.unit} · {basis.followers.source} · {basis.followers.date} · 引用 {basis.followers.source_ref}</p>}
          {!!basis?.missing.length && <div className="mt-2 rounded-md bg-amber-50 p-2 text-xs text-amber-800"><strong>本次缺失与覆盖限制</strong><ul className="mt-1 list-disc pl-4">{basis.missing.map((item, i) => <li key={`${item.code}-${i}`}>{item.code}：{item.message}</li>)}</ul></div>}
          {analysis.limitations.length > 0 && <div className="mt-2 text-xs text-mist-600"><strong>模型限制说明</strong>{analysis.limitations.map((item, i) => <p key={`${item.code}-${i}`}>{item.code}：{item.message}</p>)}</div>}
          <div className="mt-3 grid gap-3 lg:grid-cols-2">
            <div><div className="mb-1 text-xs font-semibold text-mist-700">观察事实</div>{analysis.observations.length ? analysis.observations.map((item, i) => <div key={i} className="mb-2 rounded-md bg-white p-2 text-sm">
              {editDraft?.analysis_v2 ? <Textarea aria-label={`观察事实 ${i + 1}`} rows={2} value={editDraft.analysis_v2.observations[i]?.finding ?? item.finding} onChange={(event) => edit((current) => ({ ...current, analysis_v2: current.analysis_v2 && { ...current.analysis_v2, observations: current.analysis_v2.observations.map((entry, index) => index === i ? { ...entry, finding: event.target.value } : entry) } }))} /> : item.finding}
              <div className="mt-1 break-all text-[10px] text-mist-400">来源：{item.source_refs.join(' · ')}</div>
            </div>) : <p className="text-xs text-mist-400">没有可引用的观察事实。</p>}</div>
            <div><div className="mb-1 text-xs font-semibold text-mist-700">可能解释（含反例与混杂）</div>{analysis.hypotheses.length ? analysis.hypotheses.map((item, i) => {
              const hypothesis = editDraft?.analysis_v2?.hypotheses[i] ?? item
              return <div key={i} className="mb-2 rounded-md bg-white p-2 text-sm">
              {editDraft?.analysis_v2 ? <>
                <Textarea aria-label={`可能解释 ${i + 1}`} rows={2} value={hypothesis.explanation} onChange={(event) => edit((current) => ({ ...current, analysis_v2: current.analysis_v2 && { ...current.analysis_v2, hypotheses: current.analysis_v2.hypotheses.map((entry, index) => index === i ? { ...entry, explanation: event.target.value } : entry) } }))} />
                <div className="mt-2 grid gap-2 md:grid-cols-2"><div><span className="text-xs text-mist-500">反例</span>{hypothesis.counterevidence.map((value, j) => <Input key={j} className="mt-1" aria-label={`可能解释 ${i + 1} 反例 ${j + 1}`} maxLength={200} value={value} onChange={(event) => edit((current) => ({ ...current, analysis_v2: current.analysis_v2 && { ...current.analysis_v2, hypotheses: current.analysis_v2.hypotheses.map((entry, index) => index === i ? { ...entry, counterevidence: entry.counterevidence.map((text, n) => n === j ? event.target.value : text) } : entry) } }))} />)}</div>
                  <div><span className="text-xs text-mist-500">混杂因素</span>{hypothesis.confounders.map((value, j) => <Input key={j} className="mt-1" aria-label={`可能解释 ${i + 1} 混杂因素 ${j + 1}`} maxLength={200} value={value} onChange={(event) => edit((current) => ({ ...current, analysis_v2: current.analysis_v2 && { ...current.analysis_v2, hypotheses: current.analysis_v2.hypotheses.map((entry, index) => index === i ? { ...entry, confounders: entry.confounders.map((text, n) => n === j ? event.target.value : text) } : entry) } }))} />)}</div></div>
              </> : <><p>{item.explanation}</p><p className="mt-1 text-xs text-mist-500">反例：{item.counterevidence.join('；') || '未提供'} · 混杂因素：{item.confounders.join('；') || '未提供'}</p></>}
              <div className="mt-1 break-all text-[10px] text-mist-400">来源：{item.source_refs.join(' · ')}</div>
            </div>}) : <p className="text-xs text-mist-400">没有足够来源支持可能解释。</p>}</div>
          </div>
          {analysis.experiments.length > 0 && <div className="mt-3"><div className="mb-1 text-xs font-semibold text-mist-700">下一次单变量行动草案</div><div className="space-y-2">{analysis.experiments.map((item, i) => {
            const draftItem = editDraft?.analysis_v2?.experiments[i] ?? item
            return <div key={i} className="flex flex-wrap items-center gap-2 rounded-md bg-white p-2 text-sm">
              {editDraft?.analysis_v2 ? <>
                <Input aria-label={`实验建议 ${i + 1} 假设`} className="min-w-56 flex-1" maxLength={300} value={draftItem.hypothesis} onChange={(event) => edit((current) => ({ ...current, analysis_v2: current.analysis_v2 && { ...current.analysis_v2, experiments: current.analysis_v2.experiments.map((entry, index) => index === i ? { ...entry, hypothesis: event.target.value } : entry) } }))} />
                <Select aria-label={`实验建议 ${i + 1} 变量`} value={draftItem.variable} onChange={(event) => edit((current) => ({ ...current, analysis_v2: current.analysis_v2 && { ...current.analysis_v2, experiments: current.analysis_v2.experiments.map((entry, index) => index === i ? { ...entry, variable: event.target.value as typeof entry.variable } : entry) } }))}><option value="title">标题</option><option value="cover">封面</option><option value="topic">选题</option><option value="format">内容形态</option><option value="posting_time">发布时间</option></Select>
                <Select aria-label={`实验建议 ${i + 1} 指标`} value={draftItem.metric_key} onChange={(event) => edit((current) => ({ ...current, analysis_v2: current.analysis_v2 && { ...current.analysis_v2, experiments: current.analysis_v2.experiments.map((entry, index) => index === i ? { ...entry, metric_key: event.target.value as typeof entry.metric_key } : entry) } }))}><option value="favorite_rate">收藏率</option><option value="interaction_rate">严格互动率</option><option value="follow_rate">涨粉率</option></Select>
                <Select aria-label={`实验建议 ${i + 1} 窗口`} value={draftItem.window} onChange={(event) => edit((current) => ({ ...current, analysis_v2: current.analysis_v2 && { ...current.analysis_v2, experiments: current.analysis_v2.experiments.map((entry, index) => index === i ? { ...entry, window: event.target.value as typeof entry.window } : entry) } }))}><option value="T1">T1</option><option value="T3">T3</option><option value="T7">T7</option><option value="T30">T30</option></Select>
                <Input aria-label={`实验建议 ${i + 1} 方案`} className="min-w-56 flex-1" maxLength={300} value={draftItem.selection_proposal} onChange={(event) => edit((current) => ({ ...current, analysis_v2: current.analysis_v2 && { ...current.analysis_v2, experiments: current.analysis_v2.experiments.map((entry, index) => index === i ? { ...entry, selection_proposal: event.target.value } : entry) } }))} />
              </> : <span className="min-w-0 flex-1">{item.hypothesis} · {item.variable} / {item.metric_key} / {item.window} · {item.selection_proposal}</span>}
              {canWrite && !editDraft && <Button size="sm" variant="outline" onClick={() => onUseExperiment(item)}>填入实验表单</Button>}
            </div>
          })}</div><p className="mt-1 text-[11px] text-mist-400">建议不会自动创建实验；仍需逐项检查变量、指标、窗口和日期。</p></div>}
          <details className="mt-3 text-xs"><summary className="cursor-pointer text-ink-700">查看全部来源修订</summary>
            <div className="mt-2 space-y-1">{basis?.sources.map((source) => <div key={source.source_ref} className="break-all text-mist-500">{source.kind} · {source.source_ref}{source.captured_at ? ` · ${fmtTime(source.captured_at)}` : ''}{source.revision ? ` · 修订 ${source.revision}` : ''}</div>)}</div>
          </details>
        </section> : <p className="rounded-md bg-mist-50 p-3 text-xs text-mist-500">旧版复盘，无新增证据结构。</p>}
        {editDraft && <section className="space-y-4 rounded-lg border border-mist-200 p-3" data-testid="cx-review-edit-form">
          <p className="text-xs text-mist-500">编辑会保留来源引用、数组数量和旧版采用索引。保存使用版本校验；若报告已变化，请刷新后重试。</p>
          <div><div className="mb-2 text-xs font-semibold">结论</div>{editDraft.conclusions.map((item, i) => <Textarea key={i} className="mb-2" rows={2} value={item} onChange={(event) => edit((current) => ({ ...current, conclusions: current.conclusions.map((value, index) => index === i ? event.target.value : value) }))} />)}</div>
          <div><div className="mb-2 text-xs font-semibold">选题建议</div>{editDraft.topic_suggestions.map((item, i) => <div key={i} className="mb-2 grid gap-2 rounded-md bg-mist-50 p-2 md:grid-cols-3">
            <Input aria-label={`选题 ${i + 1} 标题`} maxLength={64} value={item.title} onChange={(event) => edit((current) => ({ ...current, topic_suggestions: current.topic_suggestions.map((value, index) => index === i ? { ...value, title: event.target.value } : value) }))} />
            <Input aria-label={`选题 ${i + 1} 角度`} maxLength={300} value={item.angle} onChange={(event) => edit((current) => ({ ...current, topic_suggestions: current.topic_suggestions.map((value, index) => index === i ? { ...value, angle: event.target.value } : value) }))} />
            <Input aria-label={`选题 ${i + 1} 依据`} maxLength={300} value={item.reason} onChange={(event) => edit((current) => ({ ...current, topic_suggestions: current.topic_suggestions.map((value, index) => index === i ? { ...value, reason: event.target.value } : value) }))} />
          </div>)}</div>
          <div><div className="mb-2 text-xs font-semibold">写作结论</div>{(editDraft.writing_insights ?? []).map((item, i) => <Textarea key={i} className="mb-2" rows={2} value={item} onChange={(event) => edit((current) => ({ ...current, writing_insights: (current.writing_insights ?? []).map((value, index) => index === i ? event.target.value : value) }))} />)}</div>
          {editDraft.analysis_v2 && <div><div className="mb-2 text-xs font-semibold">数据限制说明</div>{editDraft.analysis_v2.limitations.map((item, i) => <Textarea key={i} className="mb-2" rows={2} aria-label={`数据限制 ${i + 1}`} maxLength={200} value={item.message} onChange={(event) => edit((current) => ({ ...current, analysis_v2: current.analysis_v2 && { ...current.analysis_v2, limitations: current.analysis_v2.limitations.map((value, index) => index === i ? { ...value, message: event.target.value } : value) } }))} />)}</div>}
        </section>}
        {!editDraft && <>
        <div>
          <div className="mb-2 text-[13px] font-semibold text-mist-700">结论</div>
          <ul className="space-y-1.5">
            {report.content.conclusions.map((c, i) => (
              <li key={i} className="flex gap-2 text-[14px] leading-relaxed text-mist-700"><span className="mt-2 size-1.5 shrink-0 rounded-full bg-ink-500" />{c}</li>
            ))}
          </ul>
        </div>
        {insights.length > 0 && (
          <div>
            <div className="mb-2 flex items-center gap-1.5 text-[13px] font-semibold text-mist-700"><Brain className="size-4" />写作层面的结论</div>
            <ul className="space-y-1.5">
              {insights.map((t, i) => (
                <li key={i} className={cn('flex items-start gap-2 rounded-lg border p-2.5 text-[13.5px]',
                  ignored.includes(i) ? 'border-dashed border-mist-200 opacity-60' : remembered.includes(i) ? 'border-ink-200 bg-ink-50/40' : 'border-mist-200')}>
                  <span className="flex-1 leading-relaxed text-mist-700">{t}</span>
                  {ignored.includes(i) ? <Badge>已忽略</Badge> : remembered.includes(i) ? <Badge tone="ink"><Check className="size-3" />已记住</Badge> : canWrite ? (
                    <>
                      <Button size="sm" variant="outline" loading={remembering === i} onClick={() => remember(i)}>记住</Button>
                      <Button size="sm" variant="ghost" onClick={() => ignore(i)}>忽略</Button>
                    </>
                  ) : null}
                </li>
              ))}
            </ul>
          </div>
        )}
        <div>
          <div className="mb-2 text-[13px] font-semibold text-mist-700">选题建议</div>
          <div className="space-y-2">
            {report.content.topic_suggestions.map((s, i) => {
              const adopted = report.adopted.includes(i)
              return (
                <div key={i} className={cn('flex items-start gap-3 rounded-lg border p-3', adopted ? 'border-ink-200 bg-ink-50/40' : 'border-mist-200')}>
                  <div className="min-w-0 flex-1">
                    <div className="font-display text-[15px] font-semibold text-mist-900">{s.title}</div>
                    <div className="mt-1 text-[13px] text-mist-600"><span className="text-mist-400">角度 · </span>{s.angle}</div>
                    <div className="text-[13px] text-mist-500"><span className="text-mist-400">依据 · </span>{s.reason}</div>
                  </div>
                  {adopted ? <span className="flex shrink-0 items-center gap-1.5">
                    <Badge tone="ink"><Check className="size-3" />已采纳</Badge>
                    <Link to={adoptedTopic[i] ? `/a/${accountId}/topics?focus=${adoptedTopic[i]}` : `/a/${accountId}/topics`}
                      className="whitespace-nowrap text-[12.5px] text-ink-700 underline underline-offset-2">
                      {adoptedTopic[i] ? '去创作这条选题' : '去选题池查看'}
                    </Link>
                  </span>
                    : canWrite && <Button size="sm" variant="outline" loading={busy === i} onClick={() => adopt(i)} icon={<Plus className="size-3.5" />}>采纳</Button>}
                </div>
              )
            })}
          </div>
        </div>
        </>}
      </div>
    </Card>
  )
}

export default function Review() {
  const acc = useCurrentAccount()
  const canWrite = useCanWrite()
  const [params, setParams] = useSearchParams()
  const [boardFormat, setBoardFormat] = useState('')
  const [selected, setSelected] = useState<string[]>([])
  const [boardSort, setBoardSort] = useState<BoardSortKey | ''>('')
  const [boardSortOrder, setBoardSortOrder] = useState<'asc' | 'desc'>('desc')
  const [recent, setRecent] = useState('10')
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [running, setRunning] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const [analysisV2, setAnalysisV2] = useState(true)
  const [experimentProposal, setExperimentProposal] = useState<ReviewExperimentProposal | null>(null)
  const inv = useInvalidate()
  const board = useQuery({ queryKey: ['board', acc?.id, boardFormat, boardSort, boardSortOrder], queryFn: () => {
    const query = new URLSearchParams()
    if (boardFormat) query.set('content_format', boardFormat)
    if (boardSort) { query.set('sort', boardSort); query.set('order', boardSortOrder) }
    const queryString = query.toString()
    return get<BoardRow[]>(`/accounts/${acc!.id}/board${queryString ? `?${queryString}` : ''}`)
  }, enabled: !!acc })
  const reports = useQuery({ queryKey: ['reviews', acc?.id], queryFn: () => get<ReviewReport[]>(`/accounts/${acc!.id}/reviews`), enabled: !!acc })
  const wantDigest = params.get('tab') === 'digest'
  const weeklyDraft = reports.data?.find((report) => report.origin === 'weekly_draft')
  const desktopPresentation = document.documentElement.dataset.presentation === 'ops-creative-desktop'
  const loaded = !!acc && !board.isLoading
  useEffect(() => {
    if (wantDigest && loaded) document.getElementById('digests')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [wantDigest, loaded])
  if (!acc || board.isLoading) return <PageLoading />
  // XC-04：复盘看板请求失败要给"加载失败 + 重试"。
  if (board.isError || reports.isError) {
    return <div className="mx-auto max-w-2xl px-6 py-16"><PageState loading={false}
      error={board.error ?? reports.error}
      onRetry={() => { void board.refetch(); void reports.refetch() }} /></div>
  }
  const rows = board.data ?? []
  const hasNonSevenNode = rows.some((r) => r.d7 && r.d7.day_offset !== 7)
  const summaryRows = rows.flatMap((row) => row.d7?.day_offset === 7 ? [row.d7] : [])
  const summaryValue = (key: MetricKey) => {
    if (key === 'impressions') {
      const exact = summaryRows.map((metric) => metric.impressions_exact).filter((value): value is string => !!value)
      if (exact.length === summaryRows.length && exact.length > 0) {
        return formatInt64(exact.reduce((total, value) => total + BigInt(value), 0n).toString())
      }
    }
    const values = summaryRows.map((metric) => metric[key]).filter((value): value is number => value != null)
    return values.length ? fmtNum(values.reduce((total, value) => total + value, 0)) : '—'
  }
  const openRow = rows.find((r) => r.id === params.get('work'))
  const nextRow = openRow && rows[rows.indexOf(openRow) + 1]
  const fields = metricFields[acc.platform].slice(0, 4)
  const sortFields: { key: BoardSortKey; label: string }[] = [...metricFields[acc.platform], ...(acc.platform === 'toutiao' ? [{ key: 'ctr' as const, label: 'CTR' }] : [])]
  const boardSortControls = <div className="flex flex-wrap items-center gap-2" data-testid="review-sort-controls">
    <Select aria-label="按指标排序" className="w-40" value={boardSort} onChange={(event) => setBoardSort(event.target.value as BoardSortKey | '')}>
      <option value="">默认（按发布时间）</option>{sortFields.map((field) => <option key={field.key} value={field.key}>{field.label}</option>)}
    </Select>
    <Select aria-label="排序方向" className="w-32" value={boardSortOrder} onChange={(event) => setBoardSortOrder(event.target.value as 'asc' | 'desc')}>
      <option value="desc">从高到低</option><option value="asc">从低到高</option>
    </Select>
  </div>
  const desktopStats: [string, MetricKey][] = acc.platform === 'toutiao'
    ? [['近 7 天展现', 'impressions'], ['近 7 天阅读', 'reads'], ['点赞', 'likes'], ['收藏', 'favorites']]
    : [['近 7 天阅读', 'reads'], ['收藏', 'favorites'], ['分享', 'shares'], ['粉丝净增', 'follows_gained']]
  // OPT-U05：个人号复盘零障碍。只在确实需要手动录入的场景置顶「截图粘贴 / 拖拽一键识图录入」，
  // 已开启公众号 datacube 自动同步时保持界面清爽；viewer 只读角色不展示写入口。
  const screenshotDropzoneReason = acc.platform === 'xhs' ? 'xhs'
    : acc.platform === 'wechat_mp' && acc.datacube_state === 'no_permission' ? 'wechat_no_datacube'
      : acc.platform === 'wechat_mp' && !acc.metrics_wechat_auto?.enabled ? 'wechat_no_auto'
        : ''
  const showScreenshotDropzone = canWrite && screenshotDropzoneReason !== ''
  const screenshotHint = screenshotDropzoneReason === 'wechat_no_datacube'
    ? '当前公众号无数据统计接口权限，直接 Ctrl+V 粘贴或拖入后台数据截图即可识别录入（与 CSV 表格导入并列）。'
    : screenshotDropzoneReason === 'xhs'
      ? '小红书创作者后台数据页截图可直接 Ctrl+V 粘贴或拖入识别，逐行核对后入库。'
      : screenshotDropzoneReason === 'wechat_no_auto'
        ? '当前未开启自动同步，可直接 Ctrl+V 粘贴或拖入数据截图快速录入。'
        : ''
  const runReview = async () => {
    setRunning(true)
    try {
      const { job_id } = await post<{ job_id: string }>(`/accounts/${acc.id}/reviews`, { ...(selected.length ? { work_ids: selected } : { recent: Number(recent) }), ...(boardFormat ? { content_format: boardFormat } : {}), ...(analysisV2 ? { analysis_version: 2 } : {}), background: true })
      toast.message('AI 正在复盘，可以先去做别的，完成后会通知你')
      await waitJob(job_id)
      void reports.refetch()
      const note = describeRefs({ works: selected.length || Number(recent) })
      toast.success(note ? `复盘报告已生成 · ${note}` : '复盘报告已生成')
    } catch (e) {
      aiError(e, '生成复盘报告', runReview)
    } finally {
      setRunning(false)
    }
  }
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]))
  const scrollTo = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  const revealAdvanced = (id: string) => {
    setShowAdvanced(true)
    window.setTimeout(() => scrollTo(id), 0)
  }
  const syncWechat = async () => {
    setSyncing(true)
    try {
      const r = await post<{ message: string }>(`/accounts/${acc.id}/metrics/sync-wechat`, {})
      toast.success(r.message)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setSyncing(false)
      board.refetch()
      inv(['board'])
      inv(['data-preferences', acc.id])
      inv(['unmatched', acc.id])
      inv(['followers', acc.id])
      inv(['accounts'])
    }
  }
  const syncMatch = () => {
    if (acc.platform === 'wechat_mp' && acc.datacube_state !== 'no_permission') void syncWechat()
    else scrollTo('desktop-review-board')
  }
  const boardActions = <>
    {desktopPresentation && <>
      <Button size="sm" variant="ghost" onClick={() => revealAdvanced('desktop-review-followers')}>粉丝记录</Button>
      <Button size="sm" variant="ghost" loading={syncing} onClick={syncMatch}>同步与匹配</Button>
    </>}
    {acc.platform === 'wechat_mp' && acc.datacube_state !== 'no_permission' && (
      <Button size="sm" variant="secondary" icon={<BarChart3 className="size-3.5" />} loading={syncing} onClick={() => void syncWechat()}>同步公众号数据</Button>
    )}
    {!desktopPresentation && canWrite && <ImportMetrics accountId={acc.id} platform={acc.platform} works={rows} onDone={() => { board.refetch(); inv(['board']) }} />}
  </>
  return (
    <div className={cn('animate-fade-in', desktopPresentation && 'desktop-review-page max-[960px]:[&>div:first-child>div:last-child]:w-full max-[960px]:[&>div:first-child>div:last-child]:flex-wrap max-[960px]:[&>div:first-child>div:last-child>button]:flex-1 [&>#desktop-review-board]:mb-[19px] [&>#desktop-review-board]:rounded-[16px]')}>
      <PageHeader title="数据复盘" desc={desktopPresentation ? '先记录真实结果，再把观察变成下一次创作的参考。' : '手动录入平台数据，让 AI 帮你找规律。复盘建议需要你逐条采纳。'} action={desktopPresentation && <>
        <ScreenshotImport accountId={acc.id} platform={acc.platform} works={rows} onDone={() => { board.refetch(); inv(['board']); inv(['data-preferences', acc.id]) }} label="截图识别" />
        <Button variant="primary" disabled={!rows.length} onClick={() => rows[0] && setParams({ work: rows[0].id })}>录入数据</Button>
      </>} />
      {desktopPresentation && <div className="desktop-review-stats" data-testid="desktop-review-stats">
        {desktopStats.map(([label, key]) => (
          <div className="desktop-review-stat" key={label}><small>{label}</small><strong>{summaryValue(key)}</strong></div>
        ))}
      </div>}
      {showScreenshotDropzone && (
        <div className="mb-5" data-testid="review-screenshot-dropzone-slot">
          <ScreenshotImport variant="dropzone" enableWindowPaste accountId={acc.id} platform={acc.platform} works={rows}
            highlightHint={screenshotHint}
            onDone={() => { board.refetch(); inv(['board']); inv(['data-preferences', acc.id]) }} />
        </div>
      )}
      {desktopPresentation && <div className="desktop-review-board-heading">
        <h2 className={hasNonSevenNode ? 'desktop-review-board-heading-mixed' : undefined}>{hasNonSevenNode ? '作品数据 · 默认第 7 天（缺第 7 天按实采节点）' : '作品数据 · 发布后第 7 天'}</h2>
        <div className="flex flex-wrap items-center gap-3">{boardSortControls}{boardActions}</div>
      </div>}
      <Card className="mb-6 overflow-hidden" id="desktop-review-board">
        {!desktopPresentation && <CardHeader title="作品数据看板" desc="只列出已进入草稿箱、已生成发布包或已发布的作品；数字统一取发布后第 7 天的数据，便于作品之间比较" action={<>
          {boardSortControls}
          {acc.platform === 'wechat_mp' && acc.datacube_state !== 'no_permission' && (
            <Button size="sm" variant="secondary" icon={<BarChart3 className="size-3.5" />} loading={syncing} onClick={() => void syncWechat()}>同步公众号数据</Button>
          )}
          <ScreenshotImport accountId={acc.id} platform={acc.platform} works={rows} onDone={() => { board.refetch(); inv(['board']); inv(['data-preferences', acc.id]) }} />
          {canWrite && <ImportMetrics accountId={acc.id} platform={acc.platform} works={rows} onDone={() => { board.refetch(); inv(['board']) }} />}
        </>} />}
        {platformFormatDefs(acc.platform).length > 1 && <div className="flex flex-wrap items-center justify-between gap-3 border-b border-mist-100 px-5 py-3">
          <div><div className="text-[13px] font-medium text-mist-700">复盘形态</div><div className="text-xs text-mist-400">按形态分开比较和取样</div></div>
          <Select aria-label="复盘内容形态" className="w-40" value={boardFormat} onChange={(e) => { setBoardFormat(e.target.value); setSelected([]) }}>
            <option value="">全部形态</option>{platformFormatDefs(acc.platform).map((f) => <option key={f.key} value={f.key}>{platformFormatLabel(acc.platform, f.key)}</option>)}
          </Select>
        </div>}
        {rows.length === 0 ? (
          <Empty icon={<BarChart3 className="size-5" />} title="还没有可以复盘的作品" desc="作品写入草稿箱或生成发布包后会出现在这里。"
            action={<Link to={`/a/${acc.id}/works`}><Button variant="primary">去作品列表</Button></Link>} />
        ) : (
          <div className="overflow-x-auto">
            {desktopPresentation ? (
              <table className="desktop-review-table min-w-[760px]" data-testid="desktop-review-table">
                <thead><tr><th>作品</th><th className="text-right">阅读</th>{acc.platform === 'toutiao' && <><th className="text-right">展现</th><th className="text-right">CTR</th></>}<th className="text-right">收藏</th><th className="text-right">分享</th><th>记录方式</th></tr></thead>
                <tbody>{rows.map((r) => (
                  <tr key={r.id}>
                    <td><Link to={`/works/${r.id}`} className="desktop-review-work-title">{r.title || '未命名'}</Link></td>
                    <td className="text-right tabular-nums">{metricDisplay(r.d7, 'reads')}</td>
                    {acc.platform === 'toutiao' && <><td className="text-right tabular-nums">{metricDisplay(r.d7, 'impressions')}</td><td className="text-right tabular-nums">{ctrLabel(r.d7?.ctr)}</td></>}
                    <td className="text-right tabular-nums">{fmtNum(r.d7?.favorites)}</td>
                    <td className="text-right tabular-nums">{fmtNum(r.d7?.shares)}</td>
                    <td><RecordCell row={r} onRecord={() => setParams({ work: r.id })} /></td>
                  </tr>
                ))}</tbody>
              </table>
            ) : (
            <table className="w-full text-[13.5px]">
              <thead>
                <tr className="border-b border-mist-100 text-left text-xs text-mist-400">
                  <th className="w-10 py-2.5 pl-5" />
                  <th className="py-2.5 font-medium">作品</th>
                  <th className="py-2.5 font-medium">状态</th>
                  <th className="py-2.5 font-medium">发布时间</th>
                  <th className="py-2.5 font-medium">数据节点</th>
                  {fields.map((f) => <th key={f.key} className="py-2.5 text-right font-medium">{f.label}</th>)}
                  {acc.platform === 'toutiao' && <th className="py-2.5 text-right font-medium">CTR</th>}
                  <th className="py-2.5 pr-5 text-right font-medium">记录</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} className="border-b border-mist-50 hover:bg-mist-50/60">
                    <td className="py-3 pl-5"><input type="checkbox" className="accent-ink-600" disabled={!r.points} checked={selected.includes(r.id)} onChange={() => toggle(r.id)} title={r.points ? '加入本次复盘' : '先录入数据'} /></td>
                    <td className="max-w-xs py-3"><Link to={`/works/${r.id}`} className="line-clamp-1 font-medium text-mist-800 hover:text-ink-700">{r.title || '未命名'}</Link></td>
                    <td className="py-3"><StatusBadge status={r.status} /></td>
                    <td className="py-3 text-mist-500">{r.published_at ? fmtTime(r.published_at) : '—'}</td>
                    <td className="py-3">
                      <NodeDots nodes={r.nodes ?? []} />
                      {r.d7 && r.d7.day_offset !== 7 && <div className="mt-0.5 text-[11px] text-mist-400">按{r.d7.day_offset == null ? '发布时间未知的' : `第 ${r.d7.day_offset} 天`}数据</div>}
                    </td>
                    {fields.map((f) => <td key={f.key} className="py-3 text-right tabular-nums text-mist-700">{metricDisplay(r.d7, f.key)}</td>)}
                    {acc.platform === 'toutiao' && <td className="py-3 text-right tabular-nums text-mist-700">{ctrLabel(r.d7?.ctr)}</td>}
                    <td className="py-3 pr-5 text-right">
                      {recordStateOf(r).to
                        ? <Link to={recordStateOf(r).to as string}><Button size="sm" variant="outline">去回填链接</Button></Link>
                        : <Button size="sm" variant={r.points ? 'ghost' : 'outline'} onClick={() => setParams({ work: r.id })}>{r.points ? `${r.points} 次 · 录入` : '录入数据'}</Button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            )}
          </div>
        )}
        {acc.platform === 'wechat_mp' && acc.datacube_state === 'no_permission' && (
          <p className="border-t border-mist-100 px-5 py-3 text-xs text-mist-500">当前公众号没有数据统计接口权限（通常需要微信认证），数据请用截图识别、粘贴回填或手动录入。</p>
        )}
        {acc.platform === 'wechat_mp' && acc.datacube_state === 'ok' && acc.metrics_wechat_auto && (
          <p className="border-t border-mist-100 px-5 py-3 text-xs text-mist-500">
            {acc.metrics_wechat_auto.enabled
              ? `每天 10:00 后自动同步公众号数据${acc.metrics_wechat_auto.last_at ? `，上次同步 ${fmtTime(acc.metrics_wechat_auto.last_at)}` : ''}；已同步的作品不再提醒手动录入。`
              : `每日自动同步已关闭${acc.metrics_wechat_auto.note ? `（${acc.metrics_wechat_auto.note}）` : ''}，可在「设置 → 账号」重新打开；期间会照常提醒录入。`}
          </p>
        )}
      </Card>
        {acc.platform === 'wechat_mp' && <div id="desktop-review-unmatched"><UnmatchedCard accountId={acc.id} works={rows} onDone={() => { board.refetch(); inv(['board']); inv(['data-preferences', acc.id]) }} /></div>}

      {desktopPresentation && <div className="desktop-review-teasers" data-testid="desktop-review-teasers">
        <Card className="desktop-review-teaser">
          <h3>本周复盘草稿</h3>
          <p>{weeklyDraft?.content.conclusions[0] ?? '本周复盘草稿会在生成后显示在这里。录入第 7 天数据后，可以生成复盘报告并逐条处理选题建议。'}</p>
          <div className="desktop-review-teaser-actions">
            <Button variant="secondary" onClick={() => revealAdvanced('desktop-review-report-list')}>查看报告与证据</Button>
            <Button variant="human" disabled={!weeklyDraft?.content.topic_suggestions.length} onClick={() => revealAdvanced('desktop-review-report-list')}>采纳这一条建议</Button>
          </div>
        </Card>
        <Card className="desktop-review-teaser">
          <h3>趋势与数据来源</h3>
          <p>保留原数据看板、趋势分析、待匹配文章、粉丝记录与逐条建议采纳。数字不会仅因界面动画而变化。</p>
          <div className="desktop-review-teaser-actions"><Button variant="secondary" onClick={() => revealAdvanced('desktop-review-insights')}>查看趋势</Button></div>
        </Card>
      </div>}
      <div className="mt-6 [&_.rounded-xl]:rounded-[16px] [&_.rounded-xl]:border-0 [&_.p-5]:p-[16px_18px]"><ConversionCard accountId={acc.id} /></div>
      <ReviewCX21 accountId={acc.id} platform={acc.platform} contentFormat={boardFormat || undefined} works={rows}
        proposal={experimentProposal} onProposalUsed={() => setExperimentProposal(null)} />

      {(!desktopPresentation || showAdvanced) && <div id="desktop-review-advanced" className="grid gap-6 lg:grid-cols-[340px_1fr] 2xl:grid-cols-[380px_1fr] scroll-mt-24">
        <Card className="h-fit p-5">
          <h3 className="mb-1 font-display text-[16px] font-bold text-mist-900">AI 复盘</h3>
          <p className="mb-4 text-[13px] text-mist-500">在看板中勾选作品，或按最近几篇有数据的作品分析。</p>
          {selected.length > 0 ? (
            <p className="mb-4 rounded-lg bg-ink-50 px-3 py-2 text-[13px] text-ink-800">已选 {selected.length} 篇 <button className="ml-2 cursor-pointer text-xs underline" onClick={() => setSelected([])}>清除</button></p>
          ) : (
            <Field label="分析范围" className="mb-4">
              <Select value={recent} onChange={(e) => setRecent(e.target.value)}>
                {['5', '10', '20'].map((n) => <option key={n} value={n}>最近 {n} 篇有数据的作品</option>)}
              </Select>
            </Field>
          )}
          <label className="mb-3 flex items-start gap-2 text-xs text-mist-600"><input type="checkbox" checked={analysisV2} onChange={(event) => setAnalysisV2(event.target.checked)} />使用增强复盘：包含窗口、来源、可能解释和实验草案；可切回原版</label>
          <Button variant="primary" className="w-full" loading={running} onClick={runReview} icon={<Sparkles className="size-4" />}>生成复盘报告</Button>
          <HumanGate code="H-08" className="mt-4">AI 的选题建议不会自动进入选题池，需要你逐条采纳。</HumanGate>
          {desktopPresentation && canWrite && <div className="desktop-review-import-actions"><ImportMetrics accountId={acc.id} platform={acc.platform} works={rows} onDone={() => { board.refetch(); inv(['board']) }} /></div>}
        </Card>
        <div id="desktop-review-report-list" className="space-y-4 scroll-mt-24">
          {reports.data?.length ? reports.data.map((r) => <ReportCard key={r.id} report={r} accountId={acc.id} platform={acc.platform} canWrite={canWrite} onAdopted={() => { reports.refetch(); inv(['topics', acc.id]) }} onUseExperiment={setExperimentProposal} />)
            : <Card><Empty icon={<Lightbulb className="size-5" />} title="还没有复盘报告" desc="录入几篇作品的数据后，生成第一份复盘报告。"
              action={<Button variant="primary" icon={<Sparkles className="size-4" />} loading={running} onClick={runReview}>生成复盘报告</Button>} /></Card>}
        </div>
      </div>}
      {(!desktopPresentation || showAdvanced) && <div id="desktop-review-followers" className="mt-6 space-y-6 scroll-mt-24">
        <FollowersCard accountId={acc.id} platform={acc.platform} canManage={canWrite} />
        <VideoReviewPanel accountId={acc.id} />
        <div className="[&_.rounded-xl]:rounded-[16px] [&_.rounded-xl]:border-0 [&_.p-5]:p-[16px_18px] [&_h3]:text-[14px] [&_p]:text-[10.5px] [&_p]:leading-[1.65] [&_table]:min-w-[620px] [&_table]:text-[9.5px] [&_th]:p-[6px] [&_td]:p-[6px]"><DailyStatsCard accountId={acc.id} contentFormat={boardFormat || undefined} /></div>
        <div id="desktop-review-insights" className="scroll-mt-24"><AttributionCard accountId={acc.id} platform={acc.platform} contentFormat={boardFormat || undefined} /></div>
        <div className="grid gap-[13px] min-[1101px]:grid-cols-2">
          <TopWorksCard accountId={acc.id} platform={acc.platform} contentFormat={boardFormat || undefined} />
          <div id="digests" className={cn('rounded-xl transition', params.get('tab') === 'digest' && 'ring-2 ring-ink-300')}>
            <DigestsCard accountId={acc.id} />
          </div>
        </div>
      </div>}
      {openRow && <MetricsDrawer key={openRow.id} row={openRow} works={rows} accountId={acc.id} platform={acc.platform} node={Number(params.get('node')) || undefined} onClose={() => setParams({}, { replace: true })}
        onNext={nextRow ? () => setParams({ work: nextRow.id }, { replace: true }) : undefined} />}
    </div>
  )
}
