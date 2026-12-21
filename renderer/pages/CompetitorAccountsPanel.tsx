// A-08 / UA-08-5：竞品账号库（登记 / 编辑 / 删除 / 订阅开关 / 手动刷新快照）。
// 不提供多账号集中执行入口；观察者仅可浏览。
import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Card, CardHeader, Empty, Field, Input, Notice, Select, Spinner, Badge } from '@/components/ui'
import { del, errorMessage, get, patch, post } from '@/lib/api'
import { useCanWrite } from '@/lib/session'
import { toast } from 'sonner'
import type { CompetitorAccount, CompetitorWatch } from './CompetitorTypes'
import { COMPETITOR_PROVIDERS, providerLabel } from './CompetitorTypes'

interface AccountFormState {
  name: string
  provider: string
  platform: string
  external_key: string
  note: string
}

const EMPTY_FORM: AccountFormState = { name: '', provider: 'qiangua', platform: '', external_key: '', note: '' }

export function CompetitorAccountsPanel() {
  const canWrite = useCanWrite()
  const queryClient = useQueryClient()
  const [form, setForm] = useState<AccountFormState>(EMPTY_FORM)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')

  const { data: accounts, isLoading } = useQuery({
    queryKey: ['cmp-accounts'],
    queryFn: () => get<CompetitorAccount[]>('/competitors/accounts'),
    staleTime: 30_000,
  })

  const { data: watches } = useQuery({
    queryKey: ['cmp-watches'],
    queryFn: () => get<CompetitorWatch[]>('/competitors/watches'),
    staleTime: 30_000,
  })

  const watchByAccount = new Map<string, CompetitorWatch>((watches ?? []).map((watch) => [watch.competitor_account_id, watch]))

  const invalidateInsights = () => {
    void queryClient.invalidateQueries({ queryKey: ['cmp-ranking'] })
    void queryClient.invalidateQueries({ queryKey: ['cmp-compare'] })
    void queryClient.invalidateQueries({ queryKey: ['cmp-opportunities'] })
  }

  const resetForm = () => {
    setForm(EMPTY_FORM)
    setEditingId(null)
  }

  const startEdit = (account: CompetitorAccount) => {
    setEditingId(account.id)
    setForm({
      name: account.name,
      provider: account.provider,
      platform: account.platform,
      external_key: account.external_key,
      note: account.note,
    })
  }

  const handleSubmit = async () => {
    if (!canWrite) return
    if (!form.name.trim() || !form.external_key.trim()) {
      setNotice('请填写账号名称与标识（昵称 / ID / 链接）')
      return
    }
    setBusy(true)
    setNotice('')
    try {
      if (editingId) {
        await patch(`/competitors/accounts/${editingId}`, form)
        toast.success('账号已更新')
      } else {
        await post('/competitors/accounts', form)
        toast.success('竞品账号已登记')
      }
      resetForm()
      void queryClient.invalidateQueries({ queryKey: ['cmp-accounts'] })
      invalidateInsights()
    } catch (e) {
      const message = errorMessage(e)
      setNotice(message)
      toast.error(message)
    } finally {
      setBusy(false)
    }
  }

  const handleRemove = async (account: CompetitorAccount) => {
    if (!canWrite) return
    setBusy(true)
    try {
      await del(`/competitors/accounts/${account.id}`)
      toast.success('账号已移除')
      void queryClient.invalidateQueries({ queryKey: ['cmp-accounts'] })
      void queryClient.invalidateQueries({ queryKey: ['cmp-watches'] })
      invalidateInsights()
      if (editingId === account.id) resetForm()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const handleRefreshSnapshot = async (account: CompetitorAccount) => {
    if (!canWrite) return
    setBusy(true)
    try {
      await post('/competitors/snapshots/refresh', { account_id: account.id })
      toast.success(`已刷新「${account.name}」当日快照`)
      invalidateInsights()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const toggleWatch = async (account: CompetitorAccount) => {
    if (!canWrite) return
    const existing = watchByAccount.get(account.id)
    setBusy(true)
    try {
      if (existing) {
        await patch(`/competitors/watches/${existing.id}`, { enabled: !existing.enabled })
      } else {
        await post('/competitors/watches', {
          competitor_account_id: account.id,
          metric_keys: ['fans', 'likes'],
          enabled: true,
          interval_minutes: 30,
        })
      }
      void queryClient.invalidateQueries({ queryKey: ['cmp-watches'] })
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }

  const list = accounts ?? []

  return (
    <Card className="cmp-card">
      <CardHeader title="竞品账号库" desc="登记当前工作区对标账号；指标仅来自已导入/已授权来源，不做未授权抓取。" />

      {!canWrite && (
        <Notice tone="gamboge" className="cmp-notice">
          观察者仅可浏览，不能登记、编辑、删除账号或刷新快照。
        </Notice>
      )}
      {notice && <Notice tone="red" className="cmp-notice">{notice}</Notice>}

      <div className="cmp-form-grid">
        <Field label="账号名称">
          <Input
            value={form.name}
            disabled={!canWrite}
            placeholder="对标账号昵称"
            onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
          />
        </Field>
        <Field label="数据来源">
          <Select value={form.provider} disabled={!canWrite} onChange={(e) => setForm((prev) => ({ ...prev, provider: e.target.value }))}>
            {COMPETITOR_PROVIDERS.map((p) => (
              <option key={p.key} value={p.key}>{p.label}</option>
            ))}
          </Select>
        </Field>
        <Field label="平台">
          <Input
            value={form.platform}
            disabled={!canWrite}
            placeholder="与导入报表一致的平台标识"
            onChange={(e) => setForm((prev) => ({ ...prev, platform: e.target.value }))}
          />
        </Field>
        <Field label="账号标识">
          <Input
            value={form.external_key}
            disabled={!canWrite}
            placeholder="昵称 / ID / 主页链接"
            onChange={(e) => setForm((prev) => ({ ...prev, external_key: e.target.value }))}
          />
        </Field>
        <Field label="备注" className="cmp-form-note">
          <Input
            value={form.note}
            disabled={!canWrite}
            placeholder="对标理由或分组说明"
            onChange={(e) => setForm((prev) => ({ ...prev, note: e.target.value }))}
          />
        </Field>
        <div className="cmp-form-actions">
          {editingId && (
            <Button variant="ghost" disabled={!canWrite || busy} onClick={resetForm}>取消编辑</Button>
          )}
          <Button variant="primary" loading={busy} disabled={!canWrite} onClick={() => void handleSubmit()}>
            {editingId ? '保存修改' : '登记账号'}
          </Button>
        </div>
      </div>

      {isLoading ? (
        <div className="cmp-loading"><Spinner /> 读取中…</div>
      ) : list.length === 0 ? (
        <Empty title="暂无竞品账号" desc="登记对标账号后，可基于已导入报表生成榜单、对比与选题建议。" />
      ) : (
        <div className="cmp-table-wrap">
          <table className="cmp-table">
            <thead>
              <tr>
                <th>名称</th>
                <th>来源</th>
                <th>平台</th>
                <th>标识</th>
                <th>备注</th>
                <th>订阅</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {list.map((account) => {
                const watch = watchByAccount.get(account.id)
                const subscribed = watch?.enabled ?? false
                return (
                  <tr key={account.id}>
                    <td className="cmp-cell-name">{account.name}</td>
                    <td><Badge tone="gray">{providerLabel(account.provider)}</Badge></td>
                    <td className="cmp-cell-platform">{account.platform || '—'}</td>
                    <td className="cmp-cell-key">{account.external_key}</td>
                    <td className="cmp-cell-note">{account.note || '—'}</td>
                    <td>
                      <Badge tone={subscribed ? 'green' : 'gray'}>{subscribed ? '已订阅' : '未订阅'}</Badge>
                    </td>
                    <td className="cmp-cell-actions">
                      <Button size="sm" variant="secondary" disabled={!canWrite || busy} onClick={() => void handleRefreshSnapshot(account)}>
                        刷新快照
                      </Button>
                      <Button size="sm" variant="ghost" disabled={!canWrite || busy} onClick={() => startEdit(account)}>
                        编辑
                      </Button>
                      <Button size="sm" variant="ghost" disabled={!canWrite || busy} onClick={() => void toggleWatch(account)}>
                        {subscribed ? '取消订阅' : '订阅观测'}
                      </Button>
                      <Button size="sm" variant="ghost" disabled={!canWrite || busy} onClick={() => void handleRemove(account)}>
                        删除
                      </Button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}
