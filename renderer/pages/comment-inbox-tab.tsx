import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, Check, ClipboardCopy, MessageSquare, Plus, RotateCcw, Wand2 } from 'lucide-react'
import { useState } from 'react'
import { Badge, Button, Card, Field, Input, Notice, Select, Textarea } from '@/components/ui'
import { ApiError, del, errorMessage, get, patch, post } from '@/lib/api'
import { useCanWrite } from '@/lib/session'
import { copyText } from '@/lib/format'
import type { Account } from '@/lib/types'

// DEV-CX13-E / FR-CX-22：评论处理台账。
// 逐条录入与操作：POST 只收单条；复制/已发由客户端显式回执；无任何发送路径。
// 正文本地解析提示（空行分隔 ≤50 条）只做录入辅助，预览不写库。

type ReplyStatus = 'none' | 'drafted' | 'copied' | 'sent_manual'

interface InboxComment {
  id: string
  author_alias: string
  content: string
  category: string | null
  reply_draft: string
  reply_status: ReplyStatus
  revision: number
  reply_revision: number
  captured_at: string
}

const categoryLabel: Record<string, string> = {
  question: '提问', objection: '异议', praise: '好评', negative: '负面', spam: '垃圾',
}
const statusLabel: Record<ReplyStatus, string> = {
  none: '未处理', drafted: '已拟稿', copied: '已复制', sent_manual: '已人工回复',
}

function apiErrorText(reason: unknown) {
  if (reason instanceof ApiError && reason.code === 'version_conflict') return '内容已被其他窗口修改，请刷新后重试。'
  return errorMessage(reason)
}

function CommentCard({ comment, canWrite, onChange }: { comment: InboxComment; canWrite: boolean; onChange: () => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [copied, setCopied] = useState(false)

  const call = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      await fn()
      onChange()
    } catch (reason) {
      setError(apiErrorText(reason))
    } finally {
      setBusy(false)
    }
  }

  const suggest = () => call(() => post(`/comment-inbox/${comment.id}/reply-suggest`, { base_revision: comment.revision }))
  const markCopied = () => call(() => post(`/comment-inbox/${comment.id}/copy-reply`, { base_revision: comment.revision }))
  const markSent = () => call(() => post(`/comment-inbox/${comment.id}/confirm-sent`, { base_revision: comment.revision }))
  const copyToClipboard = async () => {
    // copied 必须剪贴板真正成功：先写剪贴板（含 execCommand 降级），成功后才调回执接口。
    try {
      await copyText(comment.reply_draft)
    } catch {
      setError('剪贴板写入失败，状态不前进；请手动复制后再点。')
      return
    }
    setCopied(true)
    await markCopied()
  }
  const convert = async () => {
    await call(async () => {
      const preview = await get<{ summary: string }>(`/comment-inbox/${comment.id}/topic-preview`)
      const title = window.prompt('转为选题的标题（预览摘要：' + preview.summary.slice(0, 40) + '…）')
      if (!title) throw new Error('已取消')
      await post(`/comment-inbox/${comment.id}/convert-topic`, { title, idempotency_key: comment.id })
    })
  }
  const remove = () => {
    if (!window.confirm('删除这条评论？正文与草稿将被清除，不可恢复。')) return
    void call(() => del(`/comment-inbox/${comment.id}`))
  }

  return (
    <div
      className={`rounded-[10px] border border-mist-200/80 bg-[var(--ops-surface)] px-3 py-[11px] ${comment.category === 'spam' ? 'border-dashed' : ''}`}
      data-testid="inbox-comment-item"
      data-comment-category={comment.category ?? undefined}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {comment.category && <Badge tone="gray">{categoryLabel[comment.category] ?? comment.category}</Badge>}
        <Badge tone={comment.reply_status === 'sent_manual' ? 'ink' : 'gamboge'}>{statusLabel[comment.reply_status]}</Badge>
        <span className="text-[12px] text-mist-400">{comment.author_alias || '（未具名）'} · {comment.captured_at.slice(0, 10)}</span>
        <Button size="sm" variant="ghost" className="ml-auto" icon={<Archive className="size-3.5" />} disabled={!canWrite || busy} aria-label="删除评论" onClick={remove} />
      </div>
      <p className="mt-[7px] whitespace-pre-wrap break-words text-[12.5px] leading-[1.65] text-mist-800">{comment.content}</p>
      {comment.reply_draft && <div className="mt-2 rounded-lg bg-[color-mix(in_srgb,var(--ops-accent-soft)_52%,var(--ops-surface))] px-[9px] py-2" data-testid="comment-reply-draft">
        <p className="flex flex-wrap items-center gap-1.5 text-[12px] font-[650] text-[var(--ops-accent-ink)]"><MessageSquare className="size-3" />回复草稿（v{comment.reply_revision}）</p>
        <p className="mt-1 text-[12.5px] leading-[1.55] text-mist-700">{comment.reply_draft}</p>
      </div>}
      {error && <div className="mt-2"><Notice tone="red">{error}</Notice></div>}
      <div className="mt-2 flex flex-wrap gap-[3px]">
        {canWrite && <Button size="sm" variant="ghost" icon={<Wand2 className="size-3" />} loading={busy} onClick={() => void suggest()}>AI 分类拟稿</Button>}
        {comment.reply_status !== 'none' && canWrite && (
          <Button size="sm" variant="ghost" icon={<ClipboardCopy className="size-3" />} disabled={busy} onClick={() => void copyToClipboard()}>
            {copied ? '已复制' : '复制草稿'}
          </Button>
        )}
        {comment.reply_status === 'copied' && canWrite && (
          <Button size="sm" variant="ghost" icon={<Check className="size-3" />} disabled={busy} onClick={() => void markSent()}>确认已人工发送</Button>
        )}
        {canWrite && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void convert()}>转为选题</Button>}
      </div>
    </div>
  )
}

// REF41 I3：问题簇与本周关注点。样例只显示正文/平台/时间，不显示昵称、头像或评论 ID。
interface ClusterSample {
  content: string
  platform: string
  captured_at: string
}

interface QuestionCluster {
  id: string
  question_text: string
  mention_count: number
  first_seen_at: string | null
  last_seen_at: string | null
  status: 'open' | 'converted' | 'ignored'
  topic_id: string | null
  topic_title?: string
  revision: number
  samples: ClusterSample[]
}

interface ReaderTerm {
  term: string
  doc_freq: number
  window_start: string
  window_end: string
}

const platformLabel: Record<string, string> = {
  xhs: '小红书', wechat_mp: '公众号', toutiao: '今日头条',
}

function ClusterCard({ cluster, canWrite, onChange }: { cluster: QuestionCluster; canWrite: boolean; onChange: () => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const call = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      await fn()
      onChange()
    } catch (reason) {
      setError(apiErrorText(reason))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="rounded-[10px] border border-mist-200/80 bg-[var(--ops-surface)] px-3 py-[11px]" data-testid="comment-cluster-item">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone="gray">问题簇</Badge>
        <Badge tone={cluster.status === 'converted' ? 'ink' : cluster.status === 'ignored' ? 'gray' : 'gamboge'}>
          {cluster.status === 'converted' ? '已转选题' : cluster.status === 'ignored' ? '已忽略' : '待处理'}
        </Badge>
        <Badge tone="gray">{cluster.mention_count} 条提及</Badge>
        <span className="text-[12px] text-mist-400">
          {cluster.first_seen_at?.slice(0, 10) ?? '—'} 至 {cluster.last_seen_at?.slice(0, 10) ?? '—'}
        </span>
        {cluster.status === 'converted' && cluster.topic_title && <span className="ml-auto text-[12px] text-mist-500">选题：{cluster.topic_title}</span>}
      </div>
      <p className="mt-[7px] break-words text-[12.5px] leading-[1.65] text-mist-800">{cluster.question_text}</p>
      <div className="mt-[7px] space-y-1" data-testid="comment-cluster-samples">
        {cluster.samples.map((sample, index) => (
          <p key={index} className="rounded-md bg-[var(--ops-subtle)] px-[7px] py-[5px] text-[12px] leading-normal text-mist-600">
            <span className="text-mist-400">{platformLabel[sample.platform] ?? sample.platform} · {sample.captured_at.slice(0, 10)}</span>
            <span className="ml-1.5 break-words">{sample.content}</span>
          </p>
        ))}
      </div>
      {error && <div className="mt-2"><Notice tone="red">{error}</Notice></div>}
      {canWrite && cluster.status !== 'converted' && (
        <div className="mt-[7px] flex flex-wrap gap-2">
          {cluster.status === 'open' && (
            <Button size="sm" variant="ghost" icon={<Wand2 className="size-3" />} loading={busy}
              onClick={() => void call(() => post(`/comment-clusters/${cluster.id}/convert`, {}))}>生成选题</Button>
          )}
          {cluster.status === 'open' && (
            <Button size="sm" variant="ghost" icon={<Archive className="size-3" />} disabled={busy}
              onClick={() => void call(() => post(`/comment-clusters/${cluster.id}/ignore`, {}))}>忽略</Button>
          )}
          {cluster.status === 'ignored' && (
            <Button size="sm" variant="ghost" icon={<RotateCcw className="size-3" />} disabled={busy}
              onClick={() => void call(() => post(`/comment-clusters/${cluster.id}/reopen`, {}))}>重新打开</Button>
          )}
        </div>
      )}
    </div>
  )
}


export default function CommentInboxTab({ account }: { account: Account }) {
  const qc = useQueryClient()
  const canWrite = useCanWrite()
  const [filter, setFilter] = useState('')
  const [content, setContent] = useState('')
  const [alias, setAlias] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const page = useQuery({
    queryKey: ['comment-inbox', account.id, filter],
    queryFn: () => get<{ items: InboxComment[]; next_cursor: number }>(`/accounts/${account.id}/comments${filter ? `?category=${filter}` : ''}`),
  })
  const clusters = useQuery({
    queryKey: ['comment-clusters', account.id],
    queryFn: () => get<{ items: QuestionCluster[] }>(`/accounts/${account.id}/comment-clusters`),
  })
  const readerTerms = useQuery({
    queryKey: ['reader-terms', account.id],
    queryFn: () => get<{ items: ReaderTerm[]; window_start: string; window_end: string }>(`/accounts/${account.id}/reader-terms`),
  })
  const drafts = content.split(/\n\s*\n/).map((s) => s.trim()).filter(Boolean)

  const create = async () => {
    if (!canWrite || busy || !content.trim()) return
    setBusy(true)
    setError('')
    try {
      // 一次只入库一条（多条本地提示逐条点）；这里取第一段，其余保留在输入框。
      const first = drafts[0]
      await post('/comments', { account_id: account.id, author_alias: alias.trim(), content: first })
      const rest = drafts.slice(1).join('\n\n')
      setContent(rest)
      await qc.invalidateQueries({ queryKey: ['comment-inbox', account.id] })
    } catch (reason) {
      setError(apiErrorText(reason))
    } finally {
      setBusy(false)
    }
  }

  const patchCategory = async (comment: InboxComment, category: string) => {
    try {
      await patch(`/comment-inbox/${comment.id}`, { base_revision: comment.revision, category })
      await qc.invalidateQueries({ queryKey: ['comment-inbox', account.id] })
    } catch (reason) {
      setError(apiErrorText(reason))
    }
  }

  return (
    <div className="grid items-start gap-[14px] min-[1261px]:grid-cols-[minmax(0,1.35fr)_minmax(0,0.95fr)]" data-testid="comment-inbox-tab">
      <Card className="overflow-hidden border-0 shadow-card">
        <div className="flex flex-wrap items-start justify-between gap-x-[18px] gap-y-3 px-5 pb-3 pt-[18px]">
          <div className="min-w-0">
            <h2 className="flex flex-wrap items-center gap-2 text-[16px] font-bold leading-[1.35] tracking-[-0.012em] text-mist-900">
              评论处理台账 <Badge tone="gray">逐条录入 · 无自动发送</Badge>
            </h2>
            <p className="mt-[5px] max-w-[860px] text-[12.5px] leading-[1.65] text-mist-500">
              手动粘贴读者评论并逐条入库；默认不保存真实昵称，只保存你自己填写的别名。回复草稿复制后由你在平台手动发送，这里不提供任何发送功能。
            </p>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <span className="text-[12px] text-mist-500">分类过滤</span>
            <Select aria-label="评论分类过滤" className="h-[31px] w-[92px] text-[12px]" value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="">全部</option>
              {Object.entries(categoryLabel).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </Select>
          </div>
        </div>
        <div className="px-5 pb-5 pt-2">
          {error && <div className="mb-2"><Notice tone="red">{error}</Notice></div>}
          {canWrite && <div className="grid gap-2 rounded-[11px] border border-mist-200/80 bg-[color-mix(in_srgb,var(--ops-subtle)_35%,var(--ops-surface))] p-[11px]">
            <Field label={`评论正文（空行分隔多条，共 ${drafts.length} 条待入库；每条 1..5000 字）`}>
              <Textarea rows={4} value={content} maxLength={5000} aria-label="评论正文" className="min-h-[75px]" onChange={(e) => setContent(e.target.value)}
                placeholder={'粘贴读者评论，多条用空行分隔。\n若含手机号等个人信息，请先手动删除再入库。'} />
            </Field>
            <div className="flex flex-wrap items-end gap-2">
              <Field label="作者别名（可选，最多 100 字）" className="w-[150px]"><Input value={alias} maxLength={100} onChange={(e) => setAlias(e.target.value)} /></Field>
              <Button size="sm" variant="primary" className="mb-0.5" icon={<Plus className="size-3.5" />} loading={busy}
                disabled={!canWrite || busy || !content.trim()} onClick={() => void create()}>
                入库第一条{drafts.length > 1 ? `（剩 ${drafts.length - 1} 条）` : ''}
              </Button>
            </div>
            {drafts.length > 50 && <Notice tone="gamboge">一次最多处理 50 条，请分批粘贴。</Notice>}
          </div>}
          <div className="mt-2 space-y-2" data-testid="comment-inbox-list">
            {page.data?.items.map((comment) => (
              <div key={comment.id}>
                <CommentCard comment={comment} canWrite={canWrite} onChange={() => void qc.invalidateQueries({ queryKey: ['comment-inbox', account.id] })} />
                {canWrite && <div className="mt-1 flex gap-1.5">
                  {Object.entries(categoryLabel).map(([value, label]) => (
                    <Button key={value} size="sm" variant={comment.category === value ? 'secondary' : 'ghost'}
                      disabled={busy} onClick={() => void patchCategory(comment, value)}>{label}</Button>
                  ))}
                </div>}
              </div>
            ))}
            {page.data && page.data.items.length === 0 && <p className="text-[12px] text-mist-400">还没有评论。粘贴后逐条入库。</p>}
          </div>
        </div>
      </Card>

      <div className="grid gap-[14px]">
        <Card className="overflow-hidden border-0 shadow-card" data-testid="comment-clusters">
          <div className="flex flex-wrap items-start justify-between gap-x-[18px] gap-y-3 px-5 pb-3 pt-[18px]">
            <div className="min-w-0">
              <h2 className="flex flex-wrap items-center gap-2 text-[16px] font-bold leading-[1.35] tracking-[-0.012em] text-mist-900">
                <MessageSquare className="size-4 text-mist-500" />问题簇 <Badge tone="gray">同一问题 ≥2 条评论</Badge>
              </h2>
              <p className="mt-[5px] max-w-[860px] text-[12.5px] leading-[1.65] text-mist-500">
                每小时归并一次；只统计提问类评论。样例仅显示正文、平台与时间，不显示评论者身份。一次只把一个簇转为选题，不提供批量操作。
              </p>
            </div>
          </div>
          <div className="px-5 pb-5 pt-2">
            {clusters.isError && <div className="mb-2"><Notice tone="red">{errorMessage(clusters.error)}</Notice></div>}
            {clusters.isLoading && <p className="text-[12px] text-mist-400">正在读取问题簇…</p>}
            {clusters.data && clusters.data.items.length === 0 && (
              <p className="text-[12px] text-mist-400">还没有达到 2 条提及的问题簇。继续逐条入库，下一轮归并后出现。</p>
            )}
            <div className="mt-2 space-y-2">
              {clusters.data?.items.map((cluster) => (
                <ClusterCard key={cluster.id} cluster={cluster} canWrite={canWrite}
                  onChange={() => void qc.invalidateQueries({ queryKey: ['comment-clusters', account.id] })} />
              ))}
            </div>
          </div>
        </Card>

        <Card className="overflow-hidden border-0 shadow-card" data-testid="reader-terms">
          <div className="flex flex-wrap items-start justify-between gap-x-[18px] gap-y-3 px-5 pb-3 pt-[18px]">
            <div className="min-w-0">
              <h2 className="flex flex-wrap items-center gap-2 text-[16px] font-bold leading-[1.35] tracking-[-0.012em] text-mist-900">
                本周读者关注点 <Badge tone="gray">提问与异议 · 2–4 字高频词</Badge>
              </h2>
              <p className="mt-[5px] max-w-[860px] text-[12.5px] leading-[1.65] text-mist-500">
                按周统计出现在至少 2 条评论里的高频词，最多显示 50 个；不统计垃圾评论，也不包含评论者身份。
              </p>
            </div>
            {readerTerms.data && <span className="ml-auto text-[12px] text-mist-400">{readerTerms.data.window_start} 至 {readerTerms.data.window_end}</span>}
          </div>
          <div className="px-5 pb-5 pt-2">
            {readerTerms.isError && <div className="mb-2"><Notice tone="red">{errorMessage(readerTerms.error)}</Notice></div>}
            {readerTerms.isLoading && <p className="text-[12px] text-mist-400">正在统计本周关注点…</p>}
            {readerTerms.data && readerTerms.data.items.length === 0 && (
              <p className="text-[12px] text-mist-400">本周还没有重复出现的高频词。入库更多提问或异议后再看。</p>
            )}
            <div className="mt-3 flex flex-wrap gap-[5px]">
              {readerTerms.data?.items.map((item) => (
                <span key={item.term} className="inline-flex items-center gap-1 rounded-full bg-[var(--ops-subtle)] px-2 py-1 text-[12px] text-mist-800">
                  {item.term} <b className="font-[700] text-[var(--ops-accent-ink)]">· {item.doc_freq}</b>
                </span>
              ))}
            </div>
          </div>
        </Card>
      </div>
    </div>
  )
}
