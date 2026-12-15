import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, Info, RotateCcw, Trash2 } from 'lucide-react'
import { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { Dialog } from '@/components/dialog'
import { Badge, Button, Card, cn, Empty, Input, Notice, PageHeader, PageState, Tabs, platformLabel, platformFormatLabel } from '@/components/ui'
import { BackToSettings } from '@/components/back-to-settings'
import type { Platform, ContentFormat } from '@/lib/types'
import { ApiError, del, errorMessage, get, post } from '@/lib/api'
import { fmtTime } from '@/lib/format'
import { useCanWrite, useInvalidate } from '@/lib/session'

interface Item { type: 'work' | 'topic' | 'material' | 'style_sample' | 'character_card' | 'reference' | 'sensitive_word'; id: string; title: string; account_name: string | null; account_id: string | null; platform: Platform | null; content_format: ContentFormat | null; deleted_at: string; days_left: number }

const typeLabel: Record<Item['type'], string> = { work: '作品', topic: '选题', material: '素材', style_sample: '风格样本', character_card: '角色卡', reference: '对标参考', sensitive_word: '敏感词' }

/**
 * DV2-92：彻底删除不可逆，确认框内要求输入当前密码并先调 `/auth/reauth`；
 * 服务端仍会二次校验 reauth 窗口（reauth_required），这里只做入口体验，不放宽服务端。
 */
function PurgeDialog({ item, onClose, onDeleted }: { item: Item; onClose: () => void; onDeleted: () => void }) {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submit = async () => {
    if (busy || !password) return
    setBusy(true)
    setError('')
    try {
      await post('/auth/reauth', { password })
      await del(`/trash/${item.type}/${item.id}?confirm=true`)
      onDeleted()
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'reauth_required'
        ? '登录验证已过期，请重新输入当前密码后再试。'
        : errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title="彻底删除？"
      width="max-w-md"
      footer={<>
        <Button variant="ghost" disabled={busy} onClick={onClose}>取消</Button>
        <Button variant="danger" loading={busy} disabled={!password || busy} onClick={() => void submit()}>彻底删除</Button>
      </>}
    >
      <div data-testid="trash-purge-dialog" className="space-y-3">
        <p className="text-[13px] leading-relaxed text-mist-700">
          「{item.title}」将被永久删除{item.type === 'work' ? '，包括图片文件和版本历史' : ''}，无法恢复。
        </p>
        <p className="text-[12px] leading-relaxed text-mist-500">为确认是你本人操作，请输入当前登录密码；验证 5 分钟内有效。</p>
        <Input
          type="password"
          autoFocus
          value={password}
          placeholder="当前登录密码"
          data-testid="trash-purge-password"
          onChange={(e) => setPassword(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') void submit() }}
        />
        {error && <p role="alert" data-testid="trash-purge-error" className="text-[12px] text-danger">{error}</p>}
      </div>
    </Dialog>
  )
}

export default function Trash() {
  const { data, isLoading, isError, error, failureReason, isFetching, refetch } = useQuery({ queryKey: ['trash'], queryFn: () => get<Item[]>('/trash') })
  const [tab, setTab] = useState<'all' | Item['type']>('all')
  const inv = useInvalidate()
  const canWrite = useCanWrite()
  const navigate = useNavigate()
  const [busyKey, setBusyKey] = useState('')
  const [purgeTarget, setPurgeTarget] = useState<Item | null>(null)
  const busyRef = useRef(false)
  if (isLoading || (isError && !data)) return <PageState loading={isLoading} error={error ?? failureReason} retrying={isFetching} onRetry={() => void refetch()} />
  const all = data ?? []
  const list = all.filter((i) => tab === 'all' || i.type === tab)
  const restore = async (i: Item, open = false) => {
    const key = `restore:${i.type}:${i.id}`
    if (busyRef.current) return
    busyRef.current = true
    setBusyKey(key)
    try {
      await post(`/trash/${i.type}/${i.id}/restore`)
      toast.success(`已恢复${typeLabel[i.type]}`)
      refetch()
      inv(['works'], ['topics'], ['materials'], ['samples'], ['characters'], ['words'])
      if (open && i.type === 'work') navigate(`/works/${i.id}`)
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      busyRef.current = false
      setBusyKey('')
    }
  }
  const purge = (i: Item) => {
    if (busyRef.current) return
    setPurgeTarget(i)
  }
  const count = (t: Item['type']) => all.filter((i) => i.type === t).length
  const urgent = list.filter((i) => i.days_left <= 3).length
  const tabLabel = tab === 'all' ? '全部' : typeLabel[tab]
  return (
    <div className="animate-fade-in">
      <PageHeader
        eyebrow="团队与工作区 / 回收站"
        title="回收站"
        desc={<span>删除的内容保留 <b className="font-semibold text-mist-700">30 天</b>，到期后自动彻底删除。</span>}
        action={<BackToSettings />}
      />
      {isError && <Notice tone="red" className="mb-4">{errorMessage(error ?? failureReason)} <Button size="sm" variant="ghost" onClick={() => void refetch()}>重试</Button></Notice>}
      {urgent > 0 && (
        <div className="mb-3 flex items-start gap-2.5 rounded-[10px] border border-orange-200/70 bg-gamboge-50 px-3.5 py-2.5 text-[12px] leading-relaxed text-gamboge-700">
          <AlertTriangle className="mt-px size-3.5 shrink-0" />
          <p><b className="font-bold">{urgent} 项</b>将在 3 天内自动清除，如需保留请尽快恢复。</p>
        </div>
      )}
      <div className="mb-5 overflow-x-auto pb-0.5">
        <Tabs value={tab} onChange={setTab} items={[
          { value: 'all', label: '全部', count: all.length },
          { value: 'work', label: '作品', count: count('work') },
          { value: 'topic', label: '选题', count: count('topic') },
          { value: 'material', label: '素材', count: count('material') },
          { value: 'style_sample', label: '风格样本', count: count('style_sample') },
          { value: 'character_card', label: '角色卡', count: count('character_card') },
          { value: 'reference', label: '对标参考', count: count('reference') },
          { value: 'sensitive_word', label: '敏感词', count: count('sensitive_word') },
        ]} />
      </div>
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-mist-100 px-5 py-2.5">
          <p className="text-[12px] font-medium text-mist-600">{tabLabel} · {tab === 'all' ? '按类型分组' : '按删除时间倒序'}</p>
          <p className="text-[11.5px] tabular-nums text-mist-400">{list.length} 项{urgent > 0 ? ` · ${urgent} 项 ≤3 天` : ''}</p>
        </div>
        {list.length === 0 ? (
          <Empty
            className="min-h-[300px] py-12"
            icon={<Trash2 className="size-5" />}
            title="回收站是空的"
            desc="删除的作品、选题、素材等内容会在这里保留 30 天，期间可以随时恢复。"
          />
        ) : (
          <>
            <div className="overflow-x-auto">
              <ul className="min-w-0 divide-y divide-mist-100 max-[1023px]:min-w-[640px]">
                {list.map((i) => (
                  <li key={i.type + i.id} className="grid min-h-[64px] grid-cols-[72px_minmax(0,1fr)_92px_auto] items-center gap-3 px-[18px] py-[11px] transition-colors hover:bg-mist-50/60">
                    <Badge className="font-semibold">{typeLabel[i.type]}</Badge>
                    <div className="min-w-0">
                      <div className="truncate text-[14px] font-[560] leading-[1.45] tracking-[-0.005em] text-mist-800">{i.title}</div>
                      <div className="mt-[3px] truncate text-[11.5px] leading-[1.5] text-mist-400">{i.platform ? `${platformLabel[i.platform]} · ` : ''}{i.content_format && i.platform ? `${platformFormatLabel(i.platform, i.content_format)} · ` : ''}{i.account_name ?? '共享'} · 删除于 {fmtTime(i.deleted_at)}</div>
                    </div>
                    <span className={cn('justify-self-end whitespace-nowrap text-[11.5px] tabular-nums', i.days_left <= 3 ? 'rounded-full bg-orange-50 px-2 py-0.5 font-bold text-danger ring-1 ring-inset ring-orange-200' : 'text-mist-400')}>{i.days_left} 天后清除</span>
                    <div className="flex items-center justify-end gap-0.5">
                      {canWrite && <Button size="sm" variant="ghost" className="h-7 gap-1 rounded-[7px] px-2 text-[11.5px] font-semibold" icon={<RotateCcw className="size-3.5" />} loading={busyKey === `restore:${i.type}:${i.id}`} disabled={!!busyKey} onClick={() => restore(i)}>恢复</Button>}
                      {canWrite && i.type === 'work' && <Button size="sm" variant="ghost" className="h-7 rounded-[7px] px-2 text-[11.5px] font-semibold" loading={busyKey === `restore:${i.type}:${i.id}`} disabled={!!busyKey} onClick={() => restore(i, true)}>恢复并查看</Button>}
                      {canWrite && <Button size="sm" variant="ghost" className="ml-1 h-7 rounded-[7px] px-2 text-[11.5px] font-semibold text-danger hover:bg-orange-50 hover:text-danger" disabled={!!busyKey} onClick={() => purge(i)}>彻底删除</Button>}
                    </div>
                  </li>
                ))}
              </ul>
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-mist-100 bg-mist-50/40 px-[18px] py-2.5 text-[11.5px] leading-relaxed text-mist-400">
              <Info className="size-3.5 shrink-0" />
              <span>恢复后内容会回到原列表；彻底删除无法撤销，作品的图片与版本历史会一并清除。</span>
            </div>
          </>
        )}
      </Card>
      {purgeTarget && (
        <PurgeDialog
          item={purgeTarget}
          onClose={() => setPurgeTarget(null)}
          onDeleted={() => { setPurgeTarget(null); refetch() }}
        />
      )}
    </div>
  )
}
