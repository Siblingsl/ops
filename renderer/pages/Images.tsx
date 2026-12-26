import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, Images as ImagesIcon, Wand2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { Dialog } from '@/components/dialog'
import { FilterBar, FilterMore, FilterMoreField, FilterSearch, FilterSelect } from '@/components/filter-bar'
import { Button, Card, cn, Empty, Notice, PageHeader, PageState, Skeleton, Textarea } from '@/components/ui'
import { errorMessage, get, patch, post, rawRequest } from '@/lib/api'
import { assetUrl } from '@/lib/api-base'
import { fmtNum, relTime } from '@/lib/format'
import { useAccounts, useCanWrite } from '@/lib/session'
import type { LibraryAsset, Work, WorkListItem } from '@/lib/types'
import './images/images-p07.css'

const WORK_OPTION_PAGE_SIZE = 300
const WORK_OPTION_PAGES = 4
const WORK_OPTION_LIMIT = WORK_OPTION_PAGE_SIZE * WORK_OPTION_PAGES

/** 图片库（EX-G-04）：工作区内所有作品的图片；复用在编辑器"从图片库选择"里完成，不重复上传。 */
export default function ImagesPage() {
  const [params, setParams] = useSearchParams()
  const account = params.get('account') ?? ''
  const workId = params.get('work') ?? ''
  const targetWorkId = params.get('target_work') ?? ''
  const ai = params.get('ai') ?? ''
  const [open, setOpen] = useState<LibraryAsset | null>(null)
  const [altText, setAltText] = useState('')
  const [savingAlt, setSavingAlt] = useState(false)
  const [suggestingAlt, setSuggestingAlt] = useState(false)
  const [imageQuery, setImageQuery] = useState('')
  const canWrite = useCanWrite()
  const qc = useQueryClient()
  const { data: accounts } = useAccounts()
  const set = (k: string, v: string) => setParams((p) => {
    const n = new URLSearchParams(p)
    if (v) n.set(k, v)
    else n.delete(k)
    if (k === 'account') n.delete('work')
    return n
  }, { replace: true })
  // DV2-72：作品筛选走服务端 work_id，不再依赖「前 300 条里客户端过滤」的兜底。
  const baseFilters = [account && `account_id=${account}`, ai && `ai=${ai}`].filter(Boolean).join('&')
  const filters = [baseFilters, workId && `work_id=${workId}`].filter(Boolean).join('&')
  const q = useQuery({ queryKey: ['library', 'page', filters], queryFn: () => get<LibraryAsset[]>(`/assets${filters ? `?${filters}` : ''}`) })
  // DV2-75：作品下拉改取账号作品列表（分页），没有图片的作品也必须能选中。
  // 每账号最多翻 4 页 × 300 篇；超出部分只在深链 `?work=` 时仍可通过图库数据补上。
  const workAccountIds = useMemo(() => (account ? [account] : (accounts ?? []).map((a) => a.id)), [account, accounts])
  const worksQ = useQuery({
    queryKey: ['library', 'work-options', workAccountIds],
    enabled: workAccountIds.length > 0,
    staleTime: 60_000,
    retry: false,
    queryFn: async () => {
      const out: Array<{ id: string; title: string }> = []
      let truncated = false
      for (const accountId of workAccountIds) {
        let cursor = ''
        for (let page = 0; page < WORK_OPTION_PAGES; page += 1) {
          const query = `limit=${WORK_OPTION_PAGE_SIZE}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
          const response = await rawRequest('GET', `/accounts/${accountId}/works?${query}`)
          const rows = await response.json() as WorkListItem[]
          out.push(...rows.map((row) => ({ id: row.id, title: row.title || '未命名' })))
          if (out.length >= WORK_OPTION_LIMIT) {
            // DV2-96：用户拍板保留 1200 上限；取满后不再请求下一页，并在选项末尾明示截断。
            truncated = true
            break
          }
          const next = response.headers.get('X-Next-Cursor')
          if (!next) break
          cursor = next
        }
        if (out.length >= WORK_OPTION_LIMIT) break
      }
      return { items: out.slice(0, WORK_OPTION_LIMIT), truncated }
    },
  })
  const works = useMemo(() => {
    const m = new Map<string, string>()
    for (const w of worksQ.data?.items ?? []) m.set(w.id, w.title)
    // 作品列表加载失败或尚未返回时，至少保住当前列表里出现过的作品（含 ?work= 深链）。
    for (const a of q.data ?? []) if (!m.has(a.work_id)) m.set(a.work_id, a.work_title || '未命名')
    return m
  }, [worksQ.data, q.data])
  const desktopPresentation = document.documentElement.dataset.presentation === 'ops-creative-desktop'
  const list = q.data ?? []
  const visibleList = imageQuery.trim()
    ? list.filter((asset) => `${asset.alt_text} ${asset.work_title} ${asset.account_name}`.toLocaleLowerCase().includes(imageQuery.trim().toLocaleLowerCase()))
    : list
  // MT-03：图库本身要能直接复用，不必记住图片再切回编辑器找一遍。
  // 带 ?target_work= 进来时（编辑器「从图片库选择」），详情里就能把这张图加进那篇作品。
  // DV2-72：target_work 目标标题三处（来源句/按钮/toast）统一取同一个 label；
  // 目标作品没图时也从 /works/{id} 取真实标题，避免回退成「当前作品/未命名」两套说法。
  const targetWorkQuery = useQuery({
    queryKey: ['work', targetWorkId],
    queryFn: () => get<Work>(`/works/${targetWorkId}`),
    enabled: !!targetWorkId,
    staleTime: 30_000,
  })
  const targetWorkTitle = targetWorkQuery.data?.title || works.get(targetWorkId) || ''
  const targetLabel = targetWorkTitle || '当前作品'
  const [reusing, setReusing] = useState(false)
  const reuseInto = async () => {
    if (!open || !targetWorkId) return
    setReusing(true)
    try {
      await post(`/works/${targetWorkId}/assets/reuse`, { asset_id: open.id })
      void qc.invalidateQueries({ queryKey: ['library', 'page'] })
      void qc.invalidateQueries({ queryKey: ['work', targetWorkId] })
      toast.success(`已加入《${targetLabel}》的图片`)
    } catch (e) { toast.error(errorMessage(e)) } finally { setReusing(false) }
  }
  const copyURL = async () => {
    if (!open) return
    try {
      await navigator.clipboard.writeText(assetUrl(open.url))
      toast.success('已复制图片链接')
    } catch { toast.error('浏览器不允许自动复制，请右键图片选择「复制图片地址」。') }
  }

  return (
    <div className={cn('animate-fade-in', desktopPresentation ? 'desktop-image-page' : 'mx-auto max-w-6xl')}>
      <PageHeader eyebrow={desktopPresentation ? undefined : '工作区'} title="图片库" desc={desktopPresentation ? '当前工作区的图片，打开详情即可查看来源、替代文字与复用位置。' : '汇总所有作品里的图片；在作品编辑器点「从图片库选择」即可复用。'}
        action={<Link to="/"><Button variant="primary">去写作品</Button></Link>} />
      <FilterBar as="card" className={cn('mb-4', desktopPresentation && 'desktop-image-toolbar')}>
        <FilterSearch
          className={cn(desktopPresentation && 'desktop-image-search', !desktopPresentation && 'w-60')}
          data-testid="desktop-image-search"
          value={imageQuery}
          onChange={(e) => setImageQuery(e.target.value)}
          placeholder="搜索图片描述"
          aria-label="搜索图片描述"
        />
        {!desktopPresentation && <FilterSelect width={160} value={account} onChange={(e) => set('account', e.target.value)} aria-label="按账号筛选">
          <option value="">全部账号</option>
          {(accounts ?? []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </FilterSelect>}
        <FilterSelect width={desktopPresentation ? undefined : 192} className={desktopPresentation ? 'desktop-image-work-select' : undefined} value={workId} onChange={(e) => set('work', e.target.value)} aria-label="按作品筛选">
          <option value="">全部作品</option>
          {[...works.entries()].map(([id, title]) => <option key={id} value={id}>{title}</option>)}
          {worksQ.data?.truncated && <option value="" disabled data-testid="work-options-truncated">仅显示前 1200 篇，更多作品请用搜索</option>}
        </FilterSelect>
        {!desktopPresentation && (
          <FilterMore label="更多筛选">
            <FilterMoreField label="图片来源">
              <FilterSelect value={ai} onChange={(e) => set('ai', e.target.value)} aria-label="按来源筛选">
                <option value="">全部图片</option>
                <option value="0">实拍 / 上传</option>
                <option value="1">AI 生成</option>
              </FilterSelect>
            </FilterMoreField>
          </FilterMore>
        )}
        {!desktopPresentation && <span className="ml-auto text-xs text-mist-400">{fmtNum(visibleList.length)} 张</span>}
      </FilterBar>
      {worksQ.isError && (
        <Notice tone="gamboge" role="alert" data-testid="works-error-notice" className="mb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>作品列表读取失败，当前仅显示已加载的作品（含链接直达的 ?work= 作品）。</span>
            <Button size="sm" variant="outline" loading={worksQ.isFetching} onClick={() => void worksQ.refetch()}>重试</Button>
          </div>
        </Notice>
      )}
      {q.isError ? <PageState loading={false} error={q.error} retrying={q.isFetching} onRetry={() => void q.refetch()} />
        : q.isLoading ? (
        <div className={desktopPresentation ? 'desktop-image-grid' : 'grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5'} data-testid="desktop-image-skeleton" aria-busy="true" aria-label="图片库加载中">
          {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
            <div key={i} className="overflow-hidden rounded-xl border border-mist-100 bg-white" data-testid="desktop-image-skeleton-card">
              <Skeleton className="aspect-square w-full rounded-none" />
              <div className="space-y-1.5 px-2 py-2">
                <Skeleton className="h-3 w-3/4" />
                <Skeleton className="h-2.5 w-1/2" />
              </div>
            </div>
          ))}
        </div>
      ) : visibleList.length === 0 ? (
        <Card className="desktop-image-empty-card">
          <Empty className="desktop-image-empty" icon={<ImagesIcon className="size-5" />} title={account || workId || ai || imageQuery.trim() ? '没有符合条件的图片' : '图片库还是空的'}
            desc={account || workId || ai || imageQuery.trim() ? '换个筛选条件试试。' : '在作品编辑器上传或生成配图后，会自动汇总到这里。'}
            action={account || workId || ai || imageQuery.trim()
              ? <Button variant="outline" onClick={() => { setParams({}, { replace: true }); setImageQuery('') }}>清除筛选</Button>
              : <Link to="/"><Button variant="outline">去写作品</Button></Link>} />
        </Card>
      ) : (
        <div className={desktopPresentation ? 'desktop-image-grid' : 'grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5'} data-testid={desktopPresentation ? 'desktop-image-grid' : undefined}>
          {visibleList.map((a) => (
            <button key={a.id} type="button" onClick={() => { setAltText(a.alt_text ?? ''); setOpen(a) }}
              className="group relative cursor-pointer overflow-hidden rounded-xl border border-mist-200 bg-mist-50 text-left transition hover:border-ink-400">
              <img src={`${assetUrl(a.url)}?variant=256`} alt={a.alt_text || ''} loading="lazy" className="aspect-square w-full object-cover" />
              {a.ai_generated && <span className="absolute left-1.5 top-1.5 rounded bg-mist-900/70 px-1.5 text-xs text-white desktop-image-ai-badge">AI</span>}
              <div className="bg-white px-2 py-1.5">
                <div className="truncate text-xs font-medium text-mist-800">{a.work_title || '未命名'}</div>
                <div className="truncate text-xs text-mist-400">{a.account_name || '—'}{a.created_at && ` · ${relTime(a.created_at)}`}</div>
              </div>
            </button>
          ))}
        </div>
      )}
      {open && (
        <Dialog open onClose={() => setOpen(null)} title={open.work_title || '未命名'} desc={`${open.account_name} · ${open.width}×${open.height} · ${open.ai_generated ? 'AI 生成' : '上传'}`} width="max-w-3xl" className="desktop-image-detail-dialog"
          footer={<div className="desktop-image-detail-actions flex flex-wrap items-center justify-between gap-2">
            {canWrite && <div className="flex gap-2">
              <Button variant="ghost" icon={<Wand2 className="size-3.5" />} loading={suggestingAlt} disabled={savingAlt || suggestingAlt}
                onClick={async () => {
                  setSuggestingAlt(true)
                  try {
                    const result = await post<{ suggestion: string }>(`/assets/${open.id}/alt-suggestion`)
                    setAltText(result.suggestion)
                  } catch (e) { toast.error(errorMessage(e)) }
                  finally { setSuggestingAlt(false) }
                }}>生成 AI 建议</Button>
              <Button variant="primary" loading={savingAlt} disabled={savingAlt || suggestingAlt}
                onClick={async () => {
                  setSavingAlt(true)
                  try {
                    await patch<LibraryAsset[]>(`/assets/${open.id}`, { alt_text: altText })
                  } catch (e) {
                    toast.error(errorMessage(e))
                    setSavingAlt(false)
                    return
                  }
                  // DV2-72：PATCH 已写库，后面的刷新失败不能报成「保存失败」。
                  setOpen({ ...open, alt_text: altText.trim() })
                  void qc.invalidateQueries({ queryKey: ['work', open.work_id] })
                  try {
                    // React Query v5 的 refetch 不会 reject，必须看返回结果里的 isError。
                    const refreshed = await q.refetch()
                    if (refreshed.isError) toast.warning(`替代文字已保存，但列表刷新失败：${errorMessage(refreshed.error)}`)
                    else toast.success('替代文字已保存')
                  } catch (e) {
                    toast.warning(`替代文字已保存，但列表刷新失败：${errorMessage(e)}`)
                  } finally { setSavingAlt(false) }
                }}>保存替代文字</Button>
            </div>}
            <div className="flex flex-wrap items-center gap-2">
              {canWrite && targetWorkId && open.work_id !== targetWorkId && (
                <Button variant="primary" loading={reusing} disabled={reusing} data-testid="image-reuse-into-work" onClick={() => void reuseInto()}>加入《{targetLabel}》</Button>
              )}
              <Button variant="ghost" onClick={() => void copyURL()}>复制图片链接</Button>
              <Link to={`/works/${open.work_id}`}><Button variant="secondary" icon={<ExternalLink className="size-3.5" />}>打开所在作品</Button></Link>
            </div>
          </div>}>
          <img src={assetUrl(open.url)} alt={open.alt_text || ''} className="desktop-image-detail-preview max-h-[55vh] w-full rounded-lg object-contain" />
          <p className="mt-2 text-xs text-mist-500" data-testid="image-source">
            来自《{open.work_title || '未命名'}》{open.account_name ? ` · ${open.account_name}` : ''}。{!targetWorkId
              ? '要在别的作品里复用，先在作品编辑器里点「从图片库选择」。'
              : open.work_id === targetWorkId
                ? '这就是当前作品里的图片，无需再次加入。'
                : `可以直接加入《${targetLabel}》，同一张图不会重复占用上传额度。`}
          </p>
          <div className="mt-4 space-y-2">
            <label htmlFor="image-alt-text" className="text-sm font-medium text-mist-700">替代文字</label>
            {canWrite
              ? <Textarea id="image-alt-text" value={altText} onChange={(e) => setAltText(e.target.value)} rows={3} placeholder="描述图片中重要的主体和信息" disabled={savingAlt || suggestingAlt} />
              : <>
                <p className="text-sm text-mist-500">{open.alt_text || '尚未填写替代文字'}</p>
                {/* P07 §9.4 设计增强：只读角色显式提示，权限仍以服务端 403 为准。 */}
                <p className="text-xs text-mist-500" data-testid="image-readonly-hint">当前角色只读：可以查看与复制图片，不能修改替代文字或复用图片。</p>
              </>}
          </div>
        </Dialog>
      )}
    </div>
  )
}
