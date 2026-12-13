import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Bot, CalendarDays, Link2, Lock, Plus, Send, Trash2, Users } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Dialog } from '@/components/dialog'
import { Badge, Button, Card, Empty, Input, Notice, PageLoading, PageState } from '@/components/ui'
import { api, errorMessage, get } from '@/lib/api'
import { useMe } from '@/lib/session'

// REF41 E1（docs/41 §E1）：飞书出站与 ChatOps 配置页。
// webhook 只在创建时粘贴，保存后不回显明文；事件多选白名单；发送测试消息；
// 绑定管理（chat_id/群聊/私聊/账号/角色）；登录二维码仅 p2p 提示。

interface FeishuBot { id: string; name: string; events: string[]; status: string; created_at: string }
interface FeishuBinding { id: string; bot_id: string; chat_id: string; chat_type: string; account_id: string | null; role: string; active: boolean }

const EVENT_LABELS: Record<string, string> = {
  publish_login_required: '发布掉线（未登录）',
  publish_drift: '定时漂移',
  review_peer: '同龄对比卡',
  job_failed: '任务失败',
  conversion: '转化回传',
}

function formatCreatedAt(value: string) {
  const date = new Date(value)
  if (!value || Number.isNaN(date.getTime())) return ''
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function statusChip(active: boolean) {
  return <Badge tone={active ? 'green' : 'gamboge'} className="gap-1.5">
    <span className={active ? 'size-1.5 rounded-full bg-emerald-500' : 'size-1.5 rounded-full bg-gamboge-500'} />
    {active ? '启用中' : '已停用'}
  </Badge>
}

export default function FeishuSettings() {
  const me = useMe()
  const queryClient = useQueryClient()
  const isOwner = me.data?.role === 'owner'
  const bots = useQuery({ queryKey: ['feishu-bots', me.data?.workspace.id], queryFn: ({ signal }) => get<{ items: FeishuBot[]; events: string[] }>('/feishu-bots', { signal }), enabled: isOwner })
  const [creating, setCreating] = useState(false)
  const [selected, setSelected] = useState<string | null>(null)
  const refresh = async () => {
    setCreating(false); setSelected(null)
    await queryClient.invalidateQueries({ queryKey: ['feishu-bots'] })
  }
  const items = bots.data?.items ?? []
  const activeCount = items.filter((bot) => bot.status === 'active').length
  const disabledCount = items.length - activeCount
  return (
    <div className="animate-fade-in">
      <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <div className="mb-1 text-xs font-medium tracking-wide text-ink-600">数据与工具 / 保留深链 · 飞书通知</div>
          <h1 className="page-header-title font-display text-[26px] font-bold leading-tight text-mist-900">飞书通知</h1>
          <p className="mt-1.5 text-sm text-mist-500">把发布掉线、定时漂移、同龄对比卡、任务失败与转化回传推送到飞书；群聊只接收通知与状态查询，不提供发布、确认或群发操作。</p>
        </div>
        {isOwner && <div className="flex items-center gap-2"><Button variant="primary" icon={<Plus aria-hidden="true" className="size-4" />} onClick={() => setCreating(true)}>新建机器人</Button></div>}
      </header>
      {me.isPending ? <PageLoading /> : !isOwner ? (
        <Card className="mt-6" data-testid="feishu-readonly">
          <div className="flex items-start gap-3 px-5 py-4">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-ink-50 text-ink-600"><Lock aria-hidden="true" className="size-[18px]" /></span>
            <div className="min-w-0">
              <h2 className="text-[15px] font-semibold text-mist-900">只读权限</h2>
              <p className="mt-1 text-[13px] leading-relaxed text-mist-600">只有工作区所有者可以配置飞书机器人。</p>
              <p className="mt-1 text-[12px] leading-relaxed text-mist-400">机器人列表、Webhook 与事件订阅仅向所有者开放；本页不会为非所有者发起配置请求。</p>
            </div>
          </div>
        </Card>
      ) : (
        <>
          {bots.data && <div className="mt-4 flex flex-wrap items-center gap-2" aria-label="飞书机器人概览">
            <Badge tone="gray" className="h-6 gap-1.5 px-2.5"><Bot aria-hidden="true" className="size-3.5" />{items.length} 个机器人</Badge>
            <Badge tone="green" className="h-6 gap-1.5 px-2.5">{activeCount} 启用</Badge>
            <Badge tone="gamboge" className="h-6 gap-1.5 px-2.5">{disabledCount} 停用</Badge>
            <Badge tone="blue" className="h-6 gap-1.5 px-2.5">{Object.keys(EVENT_LABELS).length} 类事件</Badge>
          </div>}
          <Notice className="mt-4" icon={<Lock aria-hidden="true" className="size-4" />}>
            Webhook 只在创建时粘贴一次，保存后不在界面回显、不写前端日志。群聊只接收通知与状态查询；不提供发布、确认或群发操作。
          </Notice>
          <section className="mt-6">
            <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
              <div>
                <h2 className="text-[15px] font-semibold text-mist-900">机器人</h2>
                <p className="mt-0.5 text-[12px] text-mist-400">按事件订阅推送；停用后不接收任何事件。</p>
              </div>
              <span className="text-[12px] text-mist-400">{items.length} 个</span>
            </div>
            {(bots.isPending || bots.error) && <PageState loading={bots.isPending} error={bots.error} onRetry={() => void bots.refetch()} />}
            {bots.data?.items.length === 0 && <Empty title="还没有飞书机器人" desc="新建一个机器人并粘贴 webhook 地址，按事件订阅推送。" />}
            <div className="space-y-3">
              {bots.data?.items.map(bot => <Card key={bot.id} data-testid={`feishu-bot-${bot.id}`}>
                <div className="flex items-start gap-3 px-5 py-4">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-ink-50 text-ink-600"><Bot aria-hidden="true" className="size-[18px]" /></span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="min-w-0 truncate text-[15px] font-semibold text-mist-900">{bot.name}</h3>
                      {statusChip(bot.status === 'active')}
                    </div>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-mist-400">
                      {formatCreatedAt(bot.created_at) && <span className="inline-flex items-center gap-1"><CalendarDays aria-hidden="true" className="size-3.5" />创建于 {formatCreatedAt(bot.created_at)}</span>}
                      <span>{formatCreatedAt(bot.created_at) ? '· ' : ''}事件订阅 {bot.events.length} 项</span>
                    </p>
                    <div className="mt-3 flex flex-wrap items-center gap-1.5">
                      <span className="text-[12px] text-mist-400">订阅事件</span>
                      {bot.events.length === 0
                        ? <span className="rounded-md border border-mist-200 bg-white px-2 py-0.5 text-[11.5px] text-mist-600">（空）</span>
                        : bot.events.map((event) => <span key={event} className="rounded-md border border-mist-200 bg-white px-2 py-0.5 text-[11.5px] text-mist-600">{EVENT_LABELS[event] ?? event}</span>)}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-mist-100 px-5 py-3">
                  <p className="min-w-0 flex-1 text-[12px] leading-relaxed text-mist-400">
                    {bot.status === 'active' ? '发送测试会向已绑定的群聊或私聊发送一条测试卡。' : '停用期间不接收事件推送；发送测试会由服务端拒绝。'}
                  </p>
                  <div className="flex shrink-0 flex-wrap items-center gap-1">
                    <Button variant="ghost" size="sm" icon={<Link2 aria-hidden="true" className="size-3.5" />} onClick={() => setSelected(bot.id)}>绑定与事件</Button>
                    <TestButton botId={bot.id} />
                    <DeleteButton botId={bot.id} onDeleted={() => void refresh()} />
                  </div>
                </div>
              </Card>)}
            </div>
          </section>
          {creating && <BotEditor onClose={() => setCreating(false)} onSaved={() => void refresh()} />}
          {selected && <BindingEditor botId={selected} onClose={() => setSelected(null)} />}
        </>
      )}
    </div>
  )
}

function BotEditor({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('')
  const [webhook, setWebhook] = useState('')
  const [secret, setSecret] = useState('')
  const [events, setEvents] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const all = Object.keys(EVENT_LABELS)
  const submit = async () => {
    if (busy) return
    setBusy(true); setFailure('')
    try {
      await api('POST', '/feishu-bots', { name, webhook_url: webhook, webhook_secret: secret, events })
      toast.success('机器人已创建')
      onSaved()
    } catch (e) { setFailure(errorMessage(e)) } finally { setBusy(false) }
  }
  return <Dialog open onClose={onClose} title="新建飞书机器人" ariaLabel="新建飞书机器人" width="max-w-xl" footer={
    <Button variant="primary" loading={busy} disabled={!name.trim() || !webhook.trim() || events.length === 0} onClick={() => void submit()}>创建</Button>
  }>
    <div className="space-y-4 text-sm">
      <label className="block">
        <span className="flex items-center justify-between gap-2 text-[13px] font-medium text-mist-700">名称<span className="text-[11px] font-normal text-mist-400">{name.length}/40</span></span>
        <Input value={name} onChange={e => setName(e.target.value)} placeholder="如：发布告警群机器人" className="mt-1.5" />
      </label>
      <label className="block">
        <span className="text-[13px] font-medium text-mist-700">Webhook 地址（保存后不回显）</span>
        <Input value={webhook} onChange={e => setWebhook(e.target.value)} placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/…" className="mt-1.5" />
        <span className="mt-1 block text-[11.5px] leading-relaxed text-mist-400">只在创建时粘贴一次；保存后不会在机器人卡片或详情中回显。</span>
      </label>
      <label className="block">
        <span className="text-[13px] font-medium text-mist-700">签名密钥（可选）</span>
        <Input value={secret} onChange={e => setSecret(e.target.value)} type="password" className="mt-1.5" />
        <span className="mt-1 block text-[11.5px] leading-relaxed text-mist-400">仅用于飞书签名校验，保存后不展示明文。</span>
      </label>
      <fieldset className="rounded-xl border border-mist-200 bg-mist-50/40 p-4">
        <legend className="px-1 text-[13px] font-medium text-mist-700">订阅事件</legend>
        <p className="mb-3 text-[11.5px] leading-relaxed text-mist-400">至少选择 1 个；创建后当前页面不提供运行中修改。</p>
        <div className="grid gap-2 sm:grid-cols-2">
          {all.map(e => <label key={e} className="flex cursor-pointer items-center gap-2 rounded-lg border border-mist-200 bg-white px-3 py-2 text-[13px] text-mist-700 transition-colors hover:border-mist-300">
            <input type="checkbox" className="accent-ink-600" checked={events.includes(e)} onChange={ev => setEvents(ev.target.checked ? [...events, e] : events.filter(x => x !== e))} />
            {EVENT_LABELS[e]}
          </label>)}
        </div>
      </fieldset>
      {failure && <Notice tone="gamboge">{failure}</Notice>}
    </div>
  </Dialog>
}

function TestButton({ botId }: { botId: string }) {
  const [busy, setBusy] = useState(false)
  const test = async () => {
    setBusy(true)
    try {
      await api('POST', `/feishu-bots/${botId}/test`, {})
      toast.success('测试消息已发送；请到飞书群查看')
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  return <Button variant="ghost" size="sm" icon={<Send aria-hidden="true" className="size-3.5" />} loading={busy} data-testid={`feishu-test-${botId}`} onClick={() => void test()}>发送测试</Button>
}

function DeleteButton({ botId, onDeleted }: { botId: string; onDeleted: () => void }) {
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)
  const remove = async () => {
    setBusy(true)
    try { await api('DELETE', `/feishu-bots/${botId}`); toast.success('已删除'); onDeleted() } finally { setBusy(false) }
  }
  return <>
    <Button variant="danger" size="sm" icon={<Trash2 aria-hidden="true" className="size-3.5" />} onClick={() => setConfirm(true)}>删除</Button>
    {confirm && <Dialog open onClose={() => setConfirm(false)} title="删除机器人" footer={<>
      <Button variant="ghost" onClick={() => setConfirm(false)}>取消</Button>
      <Button variant="primary" loading={busy} onClick={() => void remove()}>确认删除</Button>
    </>}><p className="text-sm">删除后该机器人的全部绑定与订阅一并移除，此操作不可撤销。</p></Dialog>}
  </>
}

function BindingEditor({ botId, onClose }: { botId: string; onClose: () => void }) {
  const bindings = useQuery({ queryKey: ['feishu-bindings', botId], queryFn: ({ signal }) => get<{ items: FeishuBinding[] }>(`/feishu-bots/${botId}/bindings`, { signal }) })
  const queryClient = useQueryClient()
  const [chatId, setChatId] = useState('')
  const [chatType, setChatType] = useState('group')
  const [busy, setBusy] = useState(false)
  const save = async () => {
    if (!chatId.trim() || busy) return
    setBusy(true)
    try {
      await api('PUT', `/feishu-bots/${botId}/bindings`, { chat_id: chatId.trim(), chat_type: chatType, role: 'member' })
      setChatId('')
      await queryClient.invalidateQueries({ queryKey: ['feishu-bindings', botId] })
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  return <Dialog open onClose={onClose} title="绑定与事件" ariaLabel="绑定与事件" width="max-w-xl">
    <div className="space-y-4 text-sm">
      <Notice icon={<Lock aria-hidden="true" className="size-4" />}>登录二维码只发私聊（p2p）；群聊只返回聚合状态，不含账号敏感字段。</Notice>
      <div className="flex items-end justify-between gap-2">
        <div>
          <h3 className="text-[14px] font-semibold text-mist-900">已绑定会话</h3>
          <p className="mt-0.5 text-[11.5px] text-mist-400">绑定后才能接收推送；同一 chat_id 保存会更新原行。</p>
        </div>
        <span className="text-[12px] text-mist-400">{bindings.data?.items.length ?? 0} 个</span>
      </div>
      {(bindings.isPending || bindings.error) && <PageState loading={bindings.isPending} error={bindings.error} onRetry={() => void bindings.refetch()} />}
      {bindings.data?.items.length === 0 && <Empty title="还没有绑定会话" desc="把群聊或私聊的 chat_id 绑定到机器人后才能收到推送。" />}
      <div className="space-y-2">
        {bindings.data?.items.map(b => <div key={b.id} data-testid={`feishu-binding-${b.id}`} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-mist-200 bg-white px-3.5 py-3 text-[13px]">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-ink-50 text-ink-600"><Users aria-hidden="true" className="size-4" /></span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-mist-700">{b.chat_type === 'group' ? '群聊' : '私聊'}</span>
                <Badge tone={b.chat_type === 'group' ? 'blue' : 'gray'}>{b.chat_type}</Badge>
              </div>
              <p className="mt-0.5 truncate font-mono text-[11.5px] text-mist-500" title={b.chat_id}>{b.chat_id.slice(0, 12)}…</p>
            </div>
          </div>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {b.role === 'owner' && <Badge tone="ink">管理</Badge>}
            {!b.active && <Badge tone="gamboge">已停用</Badge>}
          </div>
        </div>)}
      </div>
      <div className="rounded-xl border border-mist-200 bg-mist-50/40 p-3.5">
        <p className="mb-2 text-[12px] font-medium text-mist-700">新增或更新绑定</p>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Input value={chatId} onChange={e => setChatId(e.target.value)} placeholder="chat_id（oc_…）" className="min-w-0 flex-1" />
          <div className="flex items-center gap-2">
            <select aria-label="会话类型" value={chatType} onChange={e => setChatType(e.target.value)} className="h-9 rounded-lg border border-mist-200 bg-white px-2 text-[13px] text-mist-700">
              <option value="group">群聊</option><option value="p2p">私聊</option>
            </select>
            <Button loading={busy} disabled={!chatId.trim()} onClick={() => void save()}>保存绑定</Button>
          </div>
        </div>
      </div>
    </div>
  </Dialog>
}
