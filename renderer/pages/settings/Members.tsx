import { useQuery } from '@tanstack/react-query'
import { Copy, Mail, Plus, UserMinus } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { toast } from 'sonner'
import { confirm } from '@/components/dialog'
import { Badge, Button, Card, CardHeader, Empty, Field, Input, Notice, PageHeader, PageLoading, Select, cn } from '@/components/ui'
import { errorMessage, get, patch, post } from '@/lib/api'
import { fmtTime } from '@/lib/format'
import { useInvalidate, useMe } from '@/lib/session'
import type { WorkspaceInvite, WorkspaceMember, WorkspaceRole } from '@/lib/types'
import { useEmbeddedSettings, useSettingsDraft } from '@/lib/desktop-settings'

const ROLE_LABEL: Record<WorkspaceRole, string> = {
  owner: '所有者',
  editor: '编辑者',
  viewer: '观察者',
}

export default function SettingsMembers() {
  const { data: me } = useMe()
  const inv = useInvalidate()
  const isOwner = me?.role === 'owner'
  const embedded = useEmbeddedSettings()
  const members = useQuery({ queryKey: ['members'], queryFn: () => get<WorkspaceMember[]>('/workspaces/current/members') })
  const invites = useQuery({
    queryKey: ['invites'],
    queryFn: () => get<WorkspaceInvite[]>('/workspaces/current/invites'),
    enabled: !!isOwner,
  })
  const [joinCode, setJoinCode] = useState('')
  const [newWsName, setNewWsName] = useState('')
  const [inviteRole, setInviteRole] = useState<'editor' | 'viewer'>('editor')
  const [busy, setBusy] = useState(false)
  const [emailFor, setEmailFor] = useState<Record<string, string>>({})
  const clearDraft = useSettingsDraft(!!(joinCode.trim() || newWsName.trim()) || Object.values(emailFor).some((email) => email.trim()), busy)

  const createWorkspace = async () => {
    const name = newWsName.trim() || '新工作区'
    if (!(await confirm({
      title: `创建「${name}」并切换过去？`,
      desc: '你会成为新工作区的所有者；当前工作区仍保留，可随时切回。',
      confirmText: '创建并切换',
    }))) return
    setBusy(true)
    try {
      await post('/workspaces', { name, switch: true })
      toast.success('已创建并切换')
      clearDraft()
      window.location.assign('/')
    } catch (e) {
      toast.error(errorMessage(e))
      setBusy(false)
    }
  }

  const createInvite = async () => {
    setBusy(true)
    try {
      const created = await post<WorkspaceInvite>('/workspaces/current/invites', { role: inviteRole, max_uses: 10, days: 7 })
      await navigator.clipboard.writeText(created.code).catch(() => undefined)
      toast.success(`邀请码 ${created.code} 已生成（已尝试复制）`)
      inv(['invites'])
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const join = async () => {
    setBusy(true)
    try {
      await post('/workspaces/join', { code: joinCode.trim(), switch: true })
      toast.success('已加入工作区')
      setJoinCode('')
      await inv(['me'], ['accounts'], ['members'])
      clearDraft()
      window.location.assign('/')
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const leave = async () => {
    if (!(await confirm({ title: '离开当前工作区？', desc: '离开后需邀请码才能再次加入。', danger: true }))) return
    try {
      const res = await post<{ needs_workspace?: boolean }>('/workspaces/current/leave', {})
      toast.success('已离开')
      if (res.needs_workspace) window.location.assign('/register')
      else {
        await inv(['me'], ['accounts'])
        window.location.assign('/')
      }
    } catch (e) {
      toast.error(errorMessage(e))
    }
  }

  const sendEmail = async (inviteId: string) => {
    const email = (emailFor[inviteId] || '').trim()
    if (!email) {
      toast.error('请填写收件邮箱')
      return
    }
    setBusy(true)
    try {
      const r = await post<{ message: string }>(`/workspaces/current/invites/${inviteId}/send-email`, { email })
      toast.success(r.message || '已发送')
      setEmailFor((m) => ({ ...m, [inviteId]: '' }))
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  if (members.isLoading || !me) return <PageLoading />

  return (
    <div className="max-w-3xl animate-fade-in space-y-5">
      <PageHeader
        title="成员与邀请"
        desc={`工作区成员、角色与邀请码；只有所有者能管理成员与邀请。当前工作区：${me.workspace.name}。`}
      />

      <Card>
        <CardHeader
          title="成员"
          desc={`${me.workspace.name} · ${(members.data ?? []).length} 人 · 角色变更即时生效`}
          action={<div className="flex items-center gap-2">
            {isOwner
              ? <Badge tone="ink">你是 owner</Badge>
              : <Button variant="ghost" size="sm" onClick={leave}><UserMinus className="size-4" /> 离开工作区</Button>}
          </div>}
        />
        <div className="px-5 py-4">
          {(members.data ?? []).length === 0 ? <Empty title="暂无成员" /> : (
            <ul className="divide-y divide-mist-100">
              {(members.data ?? []).map((m) => (
                <li key={m.user_id} className="flex flex-wrap items-center justify-between gap-3 py-3.5">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <span aria-hidden="true" className={cn(
                      'grid size-9 shrink-0 place-items-center rounded-full text-[12px] font-semibold',
                      m.role === 'owner' ? 'bg-ink-100 text-ink-800' : 'bg-mist-100 text-mist-600',
                    )}>{Array.from(m.username)[0] ?? '?'}</span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[13.5px] font-semibold text-mist-900">{m.username}</span>
                        {m.user_id === me.user_id && <Badge tone="ink">你</Badge>}
                        <Badge tone={m.status === 'active' ? 'green' : 'gray'}>{m.status === 'active' ? '使用中' : '已停用'}</Badge>
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-mist-400">工作区成员</div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {isOwner && m.user_id !== me.user_id ? (
                      <Select
                        className="h-9 w-28"
                        value={m.role}
                        onChange={async (e) => {
                          // 角色直设仅允许 editor/viewer；所有者只能经「转让」流程变更。
                          const role = e.target.value as 'editor' | 'viewer'
                          try {
                            await patch(`/workspaces/current/members/${m.user_id}`, { role })
                            toast.success('角色已更新')
                            inv(['members'])
                          } catch (err) {
                            toast.error(errorMessage(err))
                          }
                        }}
                      >
                        <option value="editor">编辑者</option>
                        <option value="viewer">观察者</option>
                      </Select>
                    ) : (
                      <Badge>{ROLE_LABEL[m.role] || m.role}</Badge>
                    )}
                    {isOwner && m.user_id !== me.user_id && m.status === 'active' && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={async () => {
                          if (!(await confirm({
                            title: `把所有者转让给 ${m.username}？`,
                            desc: '对方将成为所有者；你变为编辑者，仍可创作但不能改凭证与成员。',
                            danger: true,
                            confirmText: '转让',
                          }))) return
                          try {
                            await post('/workspaces/current/transfer', { user_id: m.user_id })
                            toast.success('已转让所有者')
                            await inv(['me'], ['members'])
                            window.location.reload()
                          } catch (e) {
                            toast.error(errorMessage(e))
                          }
                        }}
                      >
                        转让
                      </Button>
                    )}
                    {isOwner && m.user_id !== me.user_id && (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={async () => {
                          if (!(await confirm({ title: `移出 ${m.username}？`, desc: '对方将失去对本工作区的访问。', danger: true }))) return
                          try {
                            await patch(`/workspaces/current/members/${m.user_id}`, { remove: true })
                            toast.success('已移出')
                            inv(['members'])
                          } catch (e) {
                            toast.error(errorMessage(e))
                          }
                        }}
                      >
                        移出
                      </Button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>
      {isOwner && (
        <Card>
          <CardHeader
            title="工作区名称"
            desc="名称对成员与邀请邮件可见；改名不影响作品、账号与成员。"
            action={<Badge tone="ink">owner 可修改</Badge>}
          />
          <div className="p-5"><RenameWorkspace name={me.workspace.name} id={me.workspace.id} onDone={() => inv(['me'])} /></div>
        </Card>
      )}

      {isOwner ? (
        <Card>
          <CardHeader
            title="邀请码"
            desc="7 天有效 · 最多 10 次；生成后可复制邀请码，或直接发送到邮箱。"
            action={(invites.data ?? []).length > 0 ? <Badge tone="green">{(invites.data ?? []).length} 个有效</Badge> : undefined}
          />
          <div className="space-y-3 px-5 py-4">
            <div className="flex flex-wrap items-center justify-end gap-2">
              <div className="w-28 shrink-0">
                <Select className="h-9" value={inviteRole} onChange={(e) => setInviteRole(e.target.value as 'editor' | 'viewer')}>
                  <option value="editor">编辑者</option>
                  <option value="viewer">观察者</option>
                </Select>
              </div>
              <Button size="sm" loading={busy} onClick={createInvite}><Plus className="size-4" /> 生成邀请码</Button>
            </div>
            <Notice tone="ink">可邀请编辑者或观察者；7 天有效，最多 10 次。也可填写邮箱直接发送（需在「<Link to={embedded ? '/settings/mail' : '/settings/security'} className="font-medium underline underline-offset-2">{embedded ? '邀请邮件' : '登录与安全'}</Link>」配置 SMTP）。</Notice>
            {(invites.data ?? []).length === 0 ? <Empty className="py-8" title="还没有有效邀请码" desc="生成一个邀请码发给同事，对方注册时填写即可加入这个工作区。"
              action={<Button variant="primary" loading={busy} icon={<Plus className="size-4" />} onClick={createInvite}>生成邀请码</Button>} /> : (
              <ul className="space-y-2.5">
                {(invites.data ?? []).map((i) => (
                  <li key={i.id} className="rounded-xl border border-mist-100 bg-mist-50/40 px-3.5 py-3">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-mono text-[15px] font-semibold tracking-[0.08em] text-mist-900">{i.code}</div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px] text-mist-500">
                          <Badge tone="gray">{ROLE_LABEL[i.role] || i.role}</Badge>
                          <span>已用 {i.used_count}/{i.max_uses}</span>
                          <span aria-hidden="true">·</span>
                          <span>到期 {fmtTime(i.expires_at)}</span>
                        </div>
                      </div>
                      <div className="flex gap-1">
                        <Button size="sm" variant="ghost" onClick={() => { void navigator.clipboard.writeText(i.code); toast.success('已复制') }}>
                          <Copy className="size-4" /> 复制
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={async () => {
                            try {
                              await post(`/workspaces/current/invites/${i.id}/revoke`, {})
                              toast.success('已撤销')
                              inv(['invites'])
                            } catch (e) {
                              toast.error(errorMessage(e))
                            }
                          }}
                        >
                          撤销
                        </Button>
                      </div>
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t border-mist-100 pt-2.5">
                      <Input
                        className="h-9 max-w-[240px] text-[12.5px]"
                        type="email"
                        placeholder="收件邮箱"
                        value={emailFor[i.id] || ''}
                        onChange={(e) => setEmailFor((m) => ({ ...m, [i.id]: e.target.value }))}
                      />
                      <Button size="sm" variant="ghost" loading={busy} onClick={() => sendEmail(i.id)}>
                        <Mail className="size-4" /> 发送邮件
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Card>
      ) : (
        <Notice>
          {me.role === 'viewer'
            ? '你是观察者：可浏览，不能修改内容；只有所有者可管理成员与模型/凭证。'
            : '只有工作区所有者可以生成邀请码、管理成员与模型/凭证。'}
        </Notice>
      )}
      <Card className="@container">
        <CardHeader title="加入或创建工作区" desc="切换工作区不会删除当前工作区；加入需要有效邀请码。" />
        <div className="grid gap-4 p-5 @[720px]:grid-cols-2">
          <div className="min-w-0 space-y-1.5">
            <div className="text-[13px] font-medium text-mist-700">加入其他工作区</div>
            <div className="flex flex-wrap gap-2">
              <Input className="h-9 min-w-0 flex-1 font-mono tracking-wider" placeholder="邀请码" value={joinCode} onChange={(e) => setJoinCode(e.target.value.toUpperCase())} />
              <Button loading={busy} disabled={!joinCode.trim()} onClick={join}>加入并切换</Button>
            </div>
            <p className="text-[11.5px] leading-relaxed text-mist-500">邀请码不区分大小写；加入后当前工作区仍保留在切换列表。</p>
          </div>
          <div className="min-w-0 space-y-1.5">
            <div className="text-[13px] font-medium text-mist-700">创建工作区</div>
            <div className="flex flex-wrap gap-2">
              <Input className="h-9 min-w-0 flex-1" placeholder="工作区名称" value={newWsName} onChange={(e) => setNewWsName(e.target.value)} />
              <Button loading={busy} onClick={() => void createWorkspace()}><Plus className="size-4" /> 创建并切换</Button>
            </div>
            <p className="text-[11.5px] leading-relaxed text-mist-500">创建者会成为新工作区的所有者，可随时切回。</p>
          </div>
        </div>
      </Card>
      {!embedded && <Notice tone="ink">角色差异：所有者管理成员与凭证；编辑者可创作、导出与发布，不能改凭证；观察者只读。</Notice>}

    </div>
  )
}

function RenameWorkspace({ name, id, onDone }: { name: string; id: string; onDone: () => void }) {
  const [v, setV] = useState(name)
  const [busy, setBusy] = useState(false)
  useSettingsDraft(v.trim() !== name, busy)
  return (
    <div className="flex flex-wrap gap-2">
      <Field label="名称" className="min-w-[220px] flex-1">
        <Input value={v} onChange={(e) => setV(e.target.value)} className="h-10" />
      </Field>
      <Button
        className="self-end"
        loading={busy}
        disabled={!v.trim() || v.trim() === name}
        onClick={async () => {
          setBusy(true)
          try {
            await patch(`/workspaces/${id}`, { name: v.trim() })
            toast.success('已更新')
            onDone()
          } catch (e) {
            toast.error(errorMessage(e))
          } finally {
            setBusy(false)
          }
        }}
      >
        保存
      </Button>
    </div>
  )
}
