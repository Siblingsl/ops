import { useQuery, useQueryClient } from '@tanstack/react-query'
import { HelpCircle, Lightbulb, PenLine, Wand2 } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { Dialog } from '@/components/dialog'
import { FormatPicker } from '@/components/format-picker'
import { Button, Field, Input, Notice, Select, platformFormatLabel } from '@/components/ui'
import { api, errorMessage, get, post } from '@/lib/api'
import { isEnterWithoutComposition } from '@/lib/keyboard'
import { currentWorkQueryKey, useCurrentAccount, useMe } from '@/lib/session'
import type { Account, ContentFormat, CreationTemplate, Platform, Topic, Work } from '@/lib/types'
import { defaultFormat, formatDef } from '../../shared/platform-registry'

// L4：非必需说明收进 label 旁的「?」hover，字段下只保留一行短 hint。
function FieldHelp({ text }: { text: string }) {
  return (
    <span title={text} aria-label={text} className="inline-flex cursor-help items-center text-mist-400 transition-colors hover:text-mist-600">
      <HelpCircle className="size-3.5" />
    </span>
  )
}

function FieldLabel({ children, help }: { children: ReactNode; help?: string }) {
  return (
    <span className="inline-flex items-center gap-1">
      {children}
      {help && <FieldHelp text={help} />}
    </span>
  )
}

// NW-A1/A4/A5/A6：所有"新建作品"入口都打开同一个面板；创建只有一个前端实现、一个 HTTP 契约。
export interface CreateWorkIntent {
  accountId?: string
  // D-232：平台类型改由 shared Platform（注册表派生），不再写死三平台字面量（主窗口 Wave 1 门禁最小修正，T15 接管整文件）。
  platform?: Platform
  format?: ContentFormat
  title?: string
  topicId?: string
  templateId?: string
}

export function openCreateWork(intent: CreateWorkIntent = {}) {
  // 用模块级 store 而不是纯事件：入口页的 effect 可能先于面板的监听器注册，
  // 事件会丢；pending 保证打开请求一定被消费。
  pendingIntent = intent
  for (const listener of listeners) listener(intent)
}

let pendingIntent: CreateWorkIntent | null = null
const listeners = new Set<(intent: CreateWorkIntent) => void>()

/** D-232：`POST /accounts/{id}/format-suggest` 的响应（失败时 degraded:true，不阻塞创建）。 */
type FormatSuggestion = { format: string; label?: string; family?: string; score?: number; fit?: string; reason?: string }
type FormatSuggestResponse = { suggestions?: FormatSuggestion[]; recommended?: string; degraded?: boolean; model?: string }

/**
 * D-232 开头默认形态回退链：
 * 显式意图（须通过注册表校验）→ 常用形态偏好首项 → 账号默认形态 → 平台默认形态。
 */
function resolveInitialFormat(targetPlatform: string, account: Account | undefined, intent: CreateWorkIntent): ContentFormat {
  if (!targetPlatform) return intent.format ?? account?.content_format ?? 'long_article'
  if (intent.format && formatDef(targetPlatform, intent.format)) return intent.format
  const preferred = (account?.preferred_formats ?? []).find((f) => formatDef(targetPlatform, f))
  if (preferred) return preferred
  if (account?.content_format && formatDef(targetPlatform, account.content_format)) return account.content_format
  return defaultFormat(targetPlatform) || 'long_article'
}

export function CreateWorkPanel() {
  const acc = useCurrentAccount()
  const { data: me } = useMe()
  const nav = useNavigate()
  const qc = useQueryClient()
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState('')
  const [format, setFormat] = useState<ContentFormat>('long_article')
  const [topicId, setTopicId] = useState('')
  const [templateId, setTemplateId] = useState('')
  const [busy, setBusy] = useState(false)
  const [aiBusy, setAiBusy] = useState(false)
  const [aiSuggestion, setAiSuggestion] = useState<FormatSuggestResponse | null>(null)
  const key = useRef<string | null>(null)
  const [accountId, setAccountId] = useState<string | undefined>(acc?.id)
  const platform = (accountId && accountId === acc?.id ? acc.platform : undefined) ?? undefined

  useEffect(() => {
    const show = (d: CreateWorkIntent) => {
      // 只为当前账号打开面板；外部传入其他账号时按旧行为保留，不解析形态回退链。
      const targetAccount = d.accountId && d.accountId !== acc?.id ? undefined : acc
      const targetPlatform = targetAccount?.platform ?? ''
      setAccountId(d.accountId ?? acc?.id)
      setTitle(d.title ?? '')
      setFormat(resolveInitialFormat(targetPlatform, targetAccount, d))
      setTopicId(d.topicId ?? '')
      setTemplateId(d.templateId ?? '')
      setAiSuggestion(null)
      key.current = null
      setOpen(true)
    }
    listeners.add(show)
    if (pendingIntent) { show(pendingIntent); pendingIntent = null }
    return () => { listeners.delete(show) }
  }, [acc?.id, acc?.content_format, acc?.preferred_formats, acc?.platform])

  const topics = useQuery({
    queryKey: ['create-work-topics', accountId],
    queryFn: async () => (await get<Topic[]>(`/accounts/${accountId}/topics`)).filter((t) => t.status === 'pending' && !t.work_id),
    enabled: open && !!accountId,
    staleTime: 15_000,
  })
  // D-232 / DEV-416：模板按 (平台, 形态) 查询；不再用账号默认形态代替当前作品形态。
  const templates = useQuery({
    queryKey: ['creation-templates', platform, format],
    queryFn: () => get<CreationTemplate[]>(`/creation-templates?platform=${platform}&content_format=${format}`),
    enabled: open && !!accountId && !!platform && !!format,
    staleTime: 60_000,
  })

  const close = () => { if (!busy) setOpen(false) }
  const changeFormat = (next: string) => {
    if (next === format) return
    // 切换形态时清空不属于新形态的已选模板；AI 建议保留为提示，不强制采用。
    const keepTemplate = !!templateId && (templates.data ?? []).some((t) => t.id === templateId && t.content_format === next)
    setFormat(next)
    if (!keepTemplate) setTemplateId('')
  }
  const pendingTopics = topics.data ?? []
  const fromTopic = pendingTopics.find((t) => t.id === topicId)
  const canSuggestFormat = !!(title.trim() || fromTopic)
  const suggestFormat = async () => {
    if (!accountId || aiBusy || !canSuggestFormat) return
    setAiBusy(true)
    try {
      const res = await post<FormatSuggestResponse>(`/accounts/${accountId}/format-suggest`, {
        ...(title.trim() ? { title: title.trim() } : {}),
        ...(fromTopic ? { topic: fromTopic.angle ? `${fromTopic.title}\n${fromTopic.angle}` : fromTopic.title } : {}),
      })
      setAiSuggestion(res)
    } catch (e) {
      // 形态建议失败不阻塞创建，用户仍可手动选形态。
      toast.error(errorMessage(e))
    } finally {
      setAiBusy(false)
    }
  }
  const aiRecommended = aiSuggestion?.suggestions?.find((s) => s.format === aiSuggestion.recommended) ?? aiSuggestion?.suggestions?.[0]
  const aiRecommendedKey = aiSuggestion?.recommended || aiRecommended?.format || ''
  const create = async () => {
    if (!accountId || busy) return
    setBusy(true)
    key.current ??= crypto.randomUUID()
    try {
      // D-232：所有平台始终提交 content_format（账号平台内合法形态），不再有头条分支。
      const w = await api<Work>('POST', `/accounts/${accountId}/works`, {
        title: title.trim(),
        content_format: format,
        ...(topicId ? { topic_id: topicId } : {}),
        ...(templateId ? { template_id: templateId } : {}),
      }, { headers: { 'Idempotency-Key': key.current } })
      key.current = null
      qc.setQueryData(currentWorkQueryKey(w.id, me?.user_id ?? me?.username ?? '', me?.workspace.id ?? ''), w)
      qc.setQueryData(['work', w.id], w)
      void qc.invalidateQueries({ queryKey: ['works', accountId] })
      setOpen(false)
      nav(`/works/${w.id}`)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog open={open} onClose={close} title="新建作品" width="max-w-xl"
      desc="先选来源与形态，标题可稍后再定。"
      footer={<>
        <Button variant="ghost" disabled={busy} onClick={close}>取消</Button>
        <Button variant="primary" loading={busy} onClick={() => void create()} icon={<PenLine className="size-4" />}>开始创作</Button>
      </>}>
      <div className="space-y-2.5">
        <Field
          label={<FieldLabel help="最多 64 字；可留空，作品会先显示为「未命名作品」，也可以到第 4 步再定标题。">作品标题</FieldLabel>}
          hint="可留空，默认显示「未命名作品」">
          <Input autoFocus value={title} maxLength={64} placeholder="未命名作品" onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => { if (isEnterWithoutComposition(e.nativeEvent)) void create() }} />
        </Field>

        {platform && (
          <div className="space-y-2">
            <Field
              label={<FieldLabel help="形态决定这篇作品的编辑器、检查项与输出方式；创建后不可修改形态，如需更换请新建作品。">作品形态</FieldLabel>}
              hint="创建后不可修改形态">
              <FormatPicker platform={platform} mode="single" value={format} onChange={changeFormat} aiSuggested={aiSuggestion?.recommended} columns={2} />
            </Field>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" size="sm" icon={<Wand2 className="size-3.5" />} loading={aiBusy} disabled={!canSuggestFormat} disabledHint="先填写标题或选择选题" onClick={() => void suggestFormat()}>让 AI 建议形态</Button>
            </div>
            {aiSuggestion && aiRecommendedKey && (
              <Notice tone="ink">
                <div className="flex flex-wrap items-center gap-2">
                  <span>建议形态：{platformFormatLabel(platform, aiRecommendedKey)}{aiSuggestion.degraded ? '（按账号偏好推荐）' : aiRecommended?.reason ? `（${aiRecommended.reason}）` : ''}</span>
                  <Button variant="outline" size="sm" onClick={() => changeFormat(aiRecommendedKey)}>采用</Button>
                </div>
              </Notice>
            )}
          </div>
        )}

        <Field
          label={<FieldLabel help="模板决定结构、语气与段落数；不选则按所选形态的通用写法。">模板（可选）</FieldLabel>}>
          <Select value={templateId} onChange={(e) => setTemplateId(e.target.value)} disabled={!accountId}>
            <option value="">不用模板</option>
            {(templates.data ?? []).map((t) => (
              <option key={t.id} value={t.id}>{t.name}{t.builtin ? '（内置）' : ''}</option>
            ))}
          </Select>
          {templates.isSuccess && (templates.data ?? []).length === 0 && <p className="mt-1 text-xs text-mist-400">该形态暂无模板，可直接创建</p>}
          {(() => {
            const t = (templates.data ?? []).find((x) => x.id === templateId)
            if (!t) return null
            const structure = t.structure.map((s) => s.heading).filter(Boolean).join(' → ')
            return <p className="mt-2 rounded-lg bg-mist-50 px-3 py-2 text-xs text-mist-600">
              {structure || '结构由你决定'}
              {t.tone && <> · 语气：{t.tone}</>}
              {t.section_min > 0 && t.section_max > 0 && <> · {t.section_min}–{t.section_max} 段</>}
            </p>
          })()}
        </Field>

        <Field
          label={<FieldLabel help="选题的角度会作为观点提示带入正文；观点仍需你自己确认与撰写。">从选题开始（可选）</FieldLabel>}>
          <div className="flex gap-2">
            <Select value={topicId} onChange={(e) => { setTopicId(e.target.value); const t = pendingTopics.find((x) => x.id === e.target.value); if (t && !title.trim()) setTitle(t.title) }} disabled={!accountId}>
              <option value="">空白开始</option>
              {pendingTopics.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
            </Select>
            <Button variant="ghost" icon={<Lightbulb className="size-4" />} onClick={() => { setOpen(false); if (accountId) nav(`/a/${accountId}/topics`) }}>选题池</Button>
          </div>
          {fromTopic?.angle && <p className="mt-2 rounded-lg bg-mist-50 px-3 py-2 text-xs text-mist-600">选题角度：{fromTopic.angle}</p>}
          {pendingTopics.length === 0 && <p className="mt-2 text-xs text-mist-400">暂无待定选题；可先空白开始，或去选题池记一个想法。</p>}
        </Field>
      </div>
    </Dialog>
  )
}
