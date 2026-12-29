import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { Badge, Button, Card, CardHeader, Notice, PageHeader, PageState, roleReadOnlyHint, Switch } from '@/components/ui'
import { errorMessage, get, put } from '@/lib/api'
import { useSettingsDraft } from '@/lib/desktop-settings'
import { useMe } from '@/lib/session'

interface DesktopPolicyState {
  global_enabled: boolean
  policy: {
    workspace_id: string
    enabled: boolean
    allow_member_endpoints: boolean
    authorization_revision: number
  }
}

export default function DesktopPolicy() {
  const { data: me } = useMe()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: ['desktop-policy', me?.workspace.id ?? ''],
    queryFn: () => get<DesktopPolicyState>('/desktop/policy'),
    enabled: !!me?.workspace.id,
  })
  const [draft, setDraft] = useState<{ enabled: boolean; allow_member_endpoints: boolean } | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (query.data) setDraft({
      enabled: query.data.policy.enabled,
      allow_member_endpoints: query.data.policy.allow_member_endpoints,
    })
  }, [query.data])

  const owner = me?.role === 'owner' && !me.admin_override
  const dirty = !!draft && !!query.data && (
    draft.enabled !== query.data.policy.enabled
    || draft.allow_member_endpoints !== query.data.policy.allow_member_endpoints
  )
  useSettingsDraft(dirty, busy)

  const save = async () => {
    if (!draft) return
    setBusy(true)
    try {
      await put('/desktop/policy', draft)
      await queryClient.invalidateQueries({ queryKey: ['desktop-policy'] })
      toast.success('桌面 AI 策略已保存')
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  if (query.isPending || !query.data || !draft) {
    return <PageState loading={query.isPending} error={query.error} retrying={query.isFetching} onRetry={() => void query.refetch()} />
  }

  return <div className="space-y-5">
    <PageHeader title="桌面 AI 策略" desc="控制当前工作区是否允许成员本人设备上的桌面 AI；服务端仍会逐次检查身份、角色与设备授权。"
      action={<Badge tone={owner ? 'ink' : 'gray'}>{owner ? 'owner 可修改' : '只读'}</Badge>} />
    {me?.admin_override && <Notice tone="ink">系统管理员代入工作区时不能读取或修改桌面 AI 策略。</Notice>}
    {!owner && !me?.admin_override && <Notice tone="ink">当前为只读模式，只有工作区所有者可以修改策略。</Notice>}
    {!query.data.global_enabled && (
      <Notice tone="ink">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span>服务端尚未全局启用桌面 AI；工作区开关当前不会生效。</span>
          {me?.is_system_admin && (
            <Button size="sm" variant="ghost" onClick={() => navigate('/settings/admin')}>前往系统管理</Button>
          )}
        </div>
      </Notice>
    )}
    {/* AI-30（B07b）：旧桌面策略页非阻断软引导到 AI 接入总览；权限判定、策略保存与既有 navigate 跳转行不变。 */}
    <Notice tone="ink" data-testid="desktop-policy-ai-access-guide">
      <span>服务器模型、联网搜索与 AI 接入总览已统一到「AI 接入（模型配置）」，可前往</span>
      <Link to="/settings/models?focus=overview" className="mx-1 font-medium text-ink-600 underline underline-offset-2">AI 接入总览 →</Link>
      <span>查看；本页仍负责工作区桌面 AI 策略与成员端点保存，旧「模型配置」入口保持可访问。</span>
    </Notice>
    <Card>
      <CardHeader title="工作区桌面 AI 策略" desc={`授权版本 ${query.data.policy.authorization_revision}`}
        action={<Badge tone={owner ? 'green' : 'gray'}>{owner ? '你是 owner' : '只读'}</Badge>} />
      <div className="space-y-3 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-mist-100 px-4 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-mist-800">允许此工作区使用桌面 AI</span>
              <Badge tone={draft.enabled ? 'green' : 'gray'}>{draft.enabled ? '已允许' : '未允许'}</Badge>
            </div>
            <p className="mt-0.5 text-xs text-mist-500">关闭后，所有成员的本机模型都不会被业务任务调用。</p>
          </div>
          <Switch label="允许此工作区使用桌面 AI" checked={draft.enabled} disabled={!owner || !query.data.global_enabled || busy} disabledHint={!owner ? roleReadOnlyHint.owner : query.data.global_enabled ? undefined : '服务端尚未全局启用桌面 AI'} onChange={(enabled) => setDraft({ ...draft, enabled, allow_member_endpoints: enabled && draft.allow_member_endpoints })} />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-mist-100 px-4 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-mist-800">允许 editor 使用各自的桌面 AI 端点</span>
              <Badge tone={draft.allow_member_endpoints ? 'green' : 'gray'}>{draft.allow_member_endpoints ? '允许 editor' : '仅 owner'}</Badge>
            </div>
            <p className="mt-0.5 text-xs text-mist-500">业务上下文可能发送到成员本人配置的 AI 服务；回环地址也不代表数据不会离开本机。</p>
          </div>
          <Switch label="允许 editor 使用各自的桌面 AI 端点" checked={draft.allow_member_endpoints} disabled={!owner || !query.data.global_enabled || !draft.enabled || busy} disabledHint={!owner ? roleReadOnlyHint.owner : !query.data.global_enabled ? '服务端尚未全局启用桌面 AI' : !draft.enabled ? '需先允许此工作区使用桌面 AI' : undefined} onChange={(allow_member_endpoints) => setDraft({ ...draft, allow_member_endpoints })} />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-mist-100 pt-3">
          <p className="min-w-0 flex-1 text-xs leading-relaxed text-mist-500">保存操作按服务端要求重新认证；保存前请确认成员已知晓数据发送边界。</p>
          {(owner || !me?.admin_override) && (
            <div className="flex flex-wrap items-center gap-2">
              {!me?.admin_override && (
                <Button variant="secondary" onClick={() => navigate('/settings/local/ai')}>前往本机 AI 配置</Button>
              )}
              {owner && <Button variant="primary" loading={busy} disabled={!dirty || !query.data.global_enabled} onClick={() => void save()}>保存工作区策略</Button>}
            </div>
          )}
        </div>
      </div>
    </Card>
    <Card>
      <CardHeader title="授权与费用边界" desc="服务端只记录策略版本与授权结果，不保存本机密钥。" />
      <div className="grid grid-cols-3 gap-3 p-5">
        <div className="rounded-lg bg-mist-50 px-3 py-2.5">
          <div className="text-xs text-mist-500">当前模式</div>
          <div className="mt-0.5 text-sm font-medium text-mist-800">{draft.enabled ? '桌面 AI 允许' : '仅服务器 AI'}</div>
        </div>
        <div className="rounded-lg bg-mist-50 px-3 py-2.5">
          <div className="text-xs text-mist-500">成员端点</div>
          <div className="mt-0.5 text-sm font-medium text-mist-800">{draft.allow_member_endpoints ? '允许 editor' : '仅 owner'}</div>
        </div>
        <div className="rounded-lg bg-mist-50 px-3 py-2.5">
          <div className="text-xs text-mist-500">费用归属</div>
          <div className="mt-0.5 text-sm font-medium text-mist-800">各自端点各自承担</div>
        </div>
      </div>
    </Card>
  </div>
}
