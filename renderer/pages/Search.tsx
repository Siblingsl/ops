import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { BookOpen, FileText, Lightbulb, PenTool, Search as SearchIcon, Star } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { Button, Card, cn, Empty, Input, Select, Spinner, StatusBadge, statusMeta, platformLabel, platformFormatLabel } from '@/components/ui'
import { del, errorMessage, get, post } from '@/lib/api'
import { relTime } from '@/lib/format'
import { useAccounts } from '@/lib/session'
import type { SearchHit, StarItem, WorkStatus } from '@/lib/types'
import { rememberRecent } from '@/lib/v3'

const typeMeta: Record<string, { label: string; icon: typeof FileText }> = {
  work: { label: '作品', icon: FileText },
  topic: { label: '选题', icon: Lightbulb },
  material: { label: '素材', icon: BookOpen },
  style_sample: { label: '风格样本', icon: PenTool },
}

const statusOptions: Record<string, [string, string][]> = {
  work: Object.entries(statusMeta).map(([v, m]) => [v, m.label]),
  topic: [['pending', '待定'], ['adopted', '已采用'], ['dropped', '已放弃']],
}

function Highlight({ text, terms }: { text: string; terms: string[] }) {
  const ts = terms.filter((t) => t.length > 0).sort((a, b) => b.length - a.length)
  if (ts.length === 0) return <>{text}</>
  const re = new RegExp(`(${ts.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi')
  return <>{text.split(re).map((p, i) => (i % 2 ? <mark key={i} className="rounded bg-gamboge-100 px-0.5 text-mist-900">{p}</mark> : p))}</>
}

/** Search (第 4.2 节): workspace-wide full-text search over works, topics, materials and style samples. */
export default function SearchPage() {
  const [params, setParams] = useSearchParams()
  const query = params.get('q') ?? ''
  const [q, setQ] = useState(query)
  // XC-02：筛选条件全部来自 URL，刷新/复制链接都能还原同一组结果。
  const type = params.get('type') ?? 'all'
  const account = params.get('account') ?? ''
  const status = params.get('status') ?? ''
  const days = params.get('days') ?? ''
  const { data: accounts } = useAccounts()
  const qc = useQueryClient()
  const statuses = statusOptions[type] ?? []
  const update = (patch: Record<string, string>) => setParams((prev) => {
    const next = new URLSearchParams(prev)
    for (const [key, value] of Object.entries(patch)) {
      if (value) next.set(key, value)
      else next.delete(key)
    }
    return next
  }, { replace: true })
  // 切换类型时清空状态筛选：作品的状态值和选题不通用，留着会查出空列表。
  const setType = (value: string) => update({ type: value === 'all' ? '' : value, status: '' })
  const setAccount = (value: string) => update({ account: value })
  const setStatus = (value: string) => update({ status: value })
  const setDays = (value: string) => update({ days: value })
  const filters = [type !== 'all' && `types=${type}`, account && `account_id=${account}`, status && `status=${status}`, days && `days=${days}`].filter(Boolean).join('&')
  useEffect(() => {
    const t = window.setTimeout(() => {
      if (q !== query) update({ q })
    }, 300)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, query])
  // XC-01：游标分页，每页 40 条；「加载更多」按 next_cursor 继续，不再静默截断。
  const searchPage = useInfiniteQuery({
    queryKey: ['search-page', query, filters],
    queryFn: ({ pageParam }) => get<{ items: SearchHit[]; next_cursor: string | null }>(`/search?q=${encodeURIComponent(query)}${filters ? `&${filters}` : ''}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}&limit=40`),
    initialPageParam: '' as string,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: query.trim().length > 0,
  })
  const stars = useQuery({ queryKey: ['stars'], queryFn: () => get<StarItem[]>('/stars') })
  const toggleStar = async (h: SearchHit) => {
    try {
      if (h.starred) await del(`/stars/${h.type}/${h.id}`)
      else await post('/stars', { object_type: h.type, object_id: h.id })
      void searchPage.refetch()
      void qc.invalidateQueries({ queryKey: ['stars'] })
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }
  const items = searchPage.data?.pages.flatMap((p) => p.items) ?? []
  return (
    <div className="mx-auto max-w-[1120px] animate-fade-in">
      <div className="mb-5 flex items-end gap-[18px]">
        <div className="min-w-0">
          <h1 className="m-0 text-[28px] font-[650] leading-[1.35] tracking-[-0.03em] text-mist-900">搜索</h1>
          <p className="m-0 mt-[7px] max-w-[680px] text-[12.5px] leading-[1.75] text-mist-500">
            在当前工作区的作品、选题、素材和风格样本里查找。按 Ctrl+K 可随时打开快速搜索。
          </p>
        </div>
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2.5">
        <div className="relative min-w-0 flex-1">
          <SearchIcon className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-mist-400" />
          <Input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="输入关键词，例如：周报 模板" className="h-[42px] pl-[38px] text-[13px]" />
        </div>
        <div className="inline-flex items-center gap-1.5 rounded-xl bg-mist-100 p-[5px]">
          {[
            { value: 'all', label: '全部' }, { value: 'work', label: '作品' }, { value: 'topic', label: '选题' },
            { value: 'material', label: '素材' }, { value: 'style_sample', label: '风格样本' },
          ].map((t) => (
            <button
              key={t.value}
              type="button"
              onClick={() => setType(t.value)}
              className={cn(
                'inline-flex cursor-pointer items-center rounded-lg px-[14px] py-[7px] text-[13px] font-medium transition-all',
                type === t.value ? 'bg-white font-[650] text-ink-600 shadow-card' : 'text-mist-500 hover:text-mist-800',
              )}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Select value={account} onChange={(e) => setAccount(e.target.value)} className="!w-auto h-9 min-w-[124px]" aria-label="账号">
          <option value="">全部账号</option>
          {(accounts ?? []).filter((a) => a.status === 'active').map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </Select>
        {statuses.length > 0 && (
          <Select value={status} onChange={(e) => setStatus(e.target.value)} className="!w-auto h-9 min-w-[116px]" aria-label="状态">
            <option value="">全部状态</option>
            {statuses.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </Select>
        )}
        <Select value={days} onChange={(e) => setDays(e.target.value)} className="!w-auto h-9 min-w-[112px]" aria-label="时间">
          <option value="">不限时间</option>
          <option value="7">最近 7 天</option>
          <option value="30">最近 30 天</option>
          <option value="90">最近 90 天</option>
        </Select>
        {type === 'all' && <span className="text-[12px] text-mist-400">选择「作品」或「选题」后可按状态筛选</span>}
      </div>
      {!query ? (
        <Card className="overflow-hidden p-0">
          <div className="flex items-center gap-[7px] border-b border-mist-100 px-5 py-3.5 text-[13px] font-[650] text-mist-900"><Star className="size-4 text-gamboge-500" />我的收藏</div>
          {(stars.data ?? []).length === 0 ? <p className="px-5 py-4 text-[13px] text-mist-400">在搜索结果或作品列表里点星标即可收藏，方便下次快速找到。</p> : (
            <ul className="divide-y divide-mist-100">
              {stars.data!.map((s) => (
                <li key={s.object_type + s.object_id}>
                  <Link to={s.link} className="flex items-center gap-2.5 px-5 py-2.5 text-[13px] text-mist-700 hover:text-ink-700">
                    <span className="w-[58px] shrink-0 text-[11.5px] text-mist-400">{typeMeta[s.object_type]?.label}</span>
                    <span className="truncate">{s.title}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : searchPage.isError ? (
        <Card className="overflow-hidden p-0" data-testid="search-error" role="alert">
          <Empty icon={<SearchIcon className="size-[22px]" />} title="搜索失败" desc={errorMessage(searchPage.error)}
            className="min-h-[300px] px-6 py-11"
            action={<Button loading={searchPage.isFetching} onClick={() => void searchPage.refetch()}>重试</Button>} />
        </Card>
      ) : searchPage.isLoading ? <div className="flex justify-center py-16"><Spinner /></div> : items.length === 0 ? (
        <Empty icon={<SearchIcon className="size-[22px]" />} title="没有找到相关内容" desc={filters ? '换个说法试试，或放宽筛选条件。' : '换个说法试试，或减少关键词。'}
          className="min-h-[340px] px-6 py-11 [&>div:first-child]:size-[50px] [&>p:first-of-type]:text-[16px] [&>p:first-of-type]:font-[650] [&>p:first-of-type]:text-mist-900 [&>p:nth-of-type(2)]:text-[12.5px] [&>p:nth-of-type(2)]:leading-[1.7] [&>div:last-child]:mt-4"
          action={filters ? <Button onClick={() => update({ type: '', account: '', status: '', days: '' })}>清除筛选</Button> : <Button onClick={() => setQ('')}>清空关键词</Button>} />
      ) : (
        <Card className="divide-y divide-mist-100 overflow-hidden">
          {items.map((h) => {
            const M = typeMeta[h.type] ?? typeMeta.work
            return (
              <div key={h.type + h.id} className="grid grid-cols-[30px_minmax(0,1fr)_30px] items-start gap-2.5 px-5 py-3.5">
                <span className="mt-px grid size-7 shrink-0 place-items-center rounded-[9px] bg-mist-100 text-mist-500">
                  <M.icon className="size-4" />
                </span>
                <div className="min-w-0">
                  <Link to={h.link} onClick={() => rememberRecent({ type: h.type, title: h.title, link: h.link })}
                    className="block truncate text-[14px] font-semibold leading-[1.5] text-mist-900 hover:text-ink-700">
                    <Highlight text={h.title} terms={[query, ...h.matched]} />
                  </Link>
                  <p className="mt-[3px] line-clamp-2 text-[12.5px] leading-[1.65] text-mist-500"><Highlight text={h.snippet} terms={[query, ...h.matched]} /></p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] text-mist-400">
                    <span>{M.label}</span>·<span>{h.account_name}</span>
                    {h.platform && <span>{platformLabel[h.platform]}{h.content_format ? ` · ${platformFormatLabel(h.platform, h.content_format)}` : ''}</span>}
                    {h.type === 'work' && h.status && <StatusBadge status={h.status as WorkStatus} />}
                    <span>{relTime(h.updated_at)}</span>
                  </div>
                </div>
                {h.type !== 'style_sample' && (
                  <button type="button" onClick={() => toggleStar(h)} title={h.starred ? '取消收藏' : '收藏'}
                    className={cn('mt-px inline-flex size-7 cursor-pointer items-center justify-center rounded-lg transition', h.starred ? 'text-gamboge-500' : 'text-mist-300 hover:text-gamboge-500')}>
                    <Star className="size-4" fill={h.starred ? 'currentColor' : 'none'} />
                  </button>
                )}
              </div>
            )
          })}
          {/* XC-01：加载更多按钮 */}
          {searchPage.isFetchingNextPage && (
            <div className="flex items-center justify-center gap-2.5 p-4 text-[12.5px] text-mist-500">
              <Spinner />正在加载更多结果…
            </div>
          )}
          {!searchPage.isFetchingNextPage && searchPage.hasNextPage && (
            <div className="flex justify-center p-4">
              <Button variant="outline" className="min-w-[156px]" onClick={() => void searchPage.fetchNextPage()}>加载更多结果</Button>
            </div>
          )}
        </Card>
      )}
    </div>
  )
}
