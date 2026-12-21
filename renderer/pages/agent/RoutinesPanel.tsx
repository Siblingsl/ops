import { useEffect, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { toast } from 'sonner'
import { confirm } from '@/components/dialog'
import { Badge, Button, Input, Select, Textarea } from '@/components/ui'
import { errorMessage, get, patch, post, del } from '@/lib/api'

// B-10 / UB-10（D-237 第一阶段）：受限例行任务面板。
// 口径：仅只读 / 生成建议 / 待确认动作卡片；面板不提供一次性对多任务生效的入口，不触发任何外部写入。
// 功能开关由 Agent.tsx 挂载处按 agent_routines flag 判断；本组件只接收 canManage 权限。

type RestrictedRoutine = {
  id: string
  owner_user_id: string
  name: string
  instruction: string
  allowed_tools: string[]
  interval_minutes: number
  timezone: string
  enabled: boolean
  budget: { tokens?: number; calls?: number }
  max_duration_sec?: number
  failure_count: number
  last_run_at?: string | null
  next_due_at?: string | null
  created_at: string
  updated_at: string
}

type RestrictedRun = {
  id: string
  routine_id: string
  trigger: string
  status: string
  run_id: string
  attempt: number
  duration_ms?: number
  tokens_used?: number
  error_code?: string
  error_message?: string
  summary: { proposals?: unknown[]; read_only?: boolean; note?: string }
  audit: Record<string, unknown>
  started_at?: string | null
  finished_at?: string | null
  created_at: string
}

type FormState = {
  name: string
  instruction: string
  intervalMinutes: number
  timezone: string
  tokens: string
  calls: string
  maxDurationSec: string
}

const emptyForm = (): FormState => ({
  name: '',
  instruction: '',
  intervalMinutes: 30,
  timezone: 'Asia/Shanghai',
  tokens: '',
  calls: '',
  maxDurationSec: '300',
})

const safeTimezones = ['Asia/Shanghai', 'UTC', 'Europe/London', 'America/New_York', 'Asia/Tokyo']

const statusLabel: Record<string, string> = {
  queued: '等待执行', running: '运行中', succeeded: '已完成', failed: '失败', skipped: '已跳过',
}

const triggerLabel: Record<string, string> = { periodic: '周期触发', manual: '手动运行', retry: '失败重试' }

function formatDate(value?: string | null) {
  return value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '未执行'
}

export function RoutinesPanel({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient()
  const [editingID, setEditingID] = useState<string | null>(null)
  const [form, setForm] = useState<FormState>(emptyForm)
  const [saving, setSaving] = useState(false)
  const [historyID, setHistoryID] = useState<string | null>(null)

  const list = useQuery({
    queryKey: ['agent-routine-tasks'],
    queryFn: () => get<RestrictedRoutine[]>('/agent/restricted-routines'),
    staleTime: 0,
  })

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['agent-routine-tasks'] })
    if (historyID) await qc.invalidateQueries({ queryKey: ['agent-routine-task-runs', historyID] })
  }

  const resetForm = () => {
    setForm(emptyForm())
    setEditingID(null)
  }

  const edit = (routine: RestrictedRoutine) => {
    setEditingID(routine.id)
    setForm({
      name: routine.name,
      instruction: routine.instruction,
      intervalMinutes: routine.interval_minutes,
      timezone: routine.timezone,
      tokens: routine.budget?.tokens != null ? String(routine.budget.tokens) : '',
      calls: routine.budget?.calls != null ? String(routine.budget.calls) : '',
      maxDurationSec: routine.max_duration_sec != null ? String(routine.max_duration_sec) : '300',
    })
  }

  const buildPayload = () => {
    const tokens = form.tokens.trim() === '' ? undefined : Number(form.tokens)
    const calls = form.calls.trim() === '' ? undefined : Number(form.calls)
    const maxDurationSec = form.maxDurationSec.trim() === '' ? undefined : Number(form.maxDurationSec)
    return {
      name: form.name.trim(),
      instruction: form.instruction.trim(),
      allowed_tools: ['global_search'],
      interval_minutes: Number(form.intervalMinutes),
      timezone: form.timezone,
      budget: { ...(tokens != null && !Number.isNaN(tokens) ? { tokens } : {}), ...(calls != null && !Number.isNaN(calls) ? { calls } : {}) },
      max_duration_sec: maxDurationSec != null && !Number.isNaN(maxDurationSec) ? maxDurationSec : undefined,
    }
  }

  const save = async () => {
    if (!canManage || saving || !form.name.trim() || !form.instruction.trim()) return
    setSaving(true)
    try {
      const payload = buildPayload()
      if (editingID) await patch(`/agent/restricted-routines/${editingID}`, payload)
      else await post('/agent/restricted-routines', payload)
      resetForm()
      await refresh()
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  const toggleEnabled = async (routine: RestrictedRoutine) => {
    if (!canManage || saving) return
    setSaving(true)
    try {
      await patch(`/agent/restricted-routines/${routine.id}`, { enabled: !routine.enabled })
      await refresh()
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  const runOnce = async (routine: RestrictedRoutine) => {
    if (!canManage || saving) return
    setSaving(true)
    try {
      await post(`/agent/restricted-routines/${routine.id}/runs`, {})
      toast.success('已提交单次只读运行；结果将在执行记录中展示。')
      await refresh()
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  const remove = async (routine: RestrictedRoutine) => {
    if (!canManage || saving || !(await confirm({ title: `删除任务「${routine.name}」？`, desc: '历史运行记录将一并删除。', confirmText: '删除任务', danger: true }))) return
    setSaving(true)
    try {
      await del(`/agent/restricted-routines/${routine.id}`, {})
      if (editingID === routine.id) resetForm()
      await refresh()
    } catch (error) {
      toast.error(errorMessage(error))
    } finally {
      setSaving(false)
    }
  }

  useEffect(() => {
    if (!editingID) return
    const existing = list.data?.find((item) => item.id === editingID)
    if (!existing) resetForm()
  }, [list.data, editingID])

  return (
    <div className="agent-routines-panel space-y-4">
      <section className="agent-routines-panel__notice">
        受限例行任务只读取公开运营信息并生成待确认建议；任务本身不会发布、推送或自动写入业务对象。
        每次执行前都会重新校验成员身份、权限与预算上限。
      </section>

      {canManage && (
        <section className="agent-routines-panel__form" aria-labelledby="agent-routine-form-heading">
          <div className="flex items-center justify-between gap-2">
            <h3 id="agent-routine-form-heading">{editingID ? '修改受限任务' : '新建受限任务'}</h3>
            {editingID && <Button type="button" size="sm" variant="ghost" onClick={resetForm}>取消修改</Button>}
          </div>
          <label className="block space-y-1 text-xs font-medium text-mist-600">
            名称
            <Input maxLength={100} value={form.name} onChange={(event) => setForm((old) => ({ ...old, name: event.target.value }))} placeholder="例如：每周选题建议" />
          </label>
          <label className="block space-y-1 text-xs font-medium text-mist-600">
            任务指令（最多 4000 字）
            <Textarea maxLength={4000} rows={4} value={form.instruction} onChange={(event) => setForm((old) => ({ ...old, instruction: event.target.value }))} placeholder="说明只读范围、建议结构和提醒条件；指令不会放宽只读权限。" />
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1 text-xs font-medium text-mist-600">
              间隔（分钟，15–1440）
              <Input type="number" min={15} max={1440} value={form.intervalMinutes} onChange={(event) => setForm((old) => ({ ...old, intervalMinutes: Number(event.target.value) }))} />
            </label>
            <label className="block space-y-1 text-xs font-medium text-mist-600">
              时区
              <Select value={form.timezone} onChange={(event) => setForm((old) => ({ ...old, timezone: event.target.value }))}>
                {safeTimezones.map((tz) => <option key={tz} value={tz}>{tz}</option>)}
              </Select>
            </label>
            <label className="block space-y-1 text-xs font-medium text-mist-600">
              Token 预算上限（可留空）
              <Input type="number" min={0} value={form.tokens} onChange={(event) => setForm((old) => ({ ...old, tokens: event.target.value }))} />
            </label>
            <label className="block space-y-1 text-xs font-medium text-mist-600">
              调用次数上限（可留空）
              <Input type="number" min={0} value={form.calls} onChange={(event) => setForm((old) => ({ ...old, calls: event.target.value }))} />
            </label>
            <label className="block space-y-1 text-xs font-medium text-mist-600">
              单次时长上限（秒，1–3600）
              <Input type="number" min={1} max={3600} value={form.maxDurationSec} onChange={(event) => setForm((old) => ({ ...old, maxDurationSec: event.target.value }))} />
            </label>
          </div>
          <p className="text-xs text-mist-500">白名单工具：global_search（只读检索）；写入、发布、外发类工具由服务端强制拒绝。</p>
          <div className="flex justify-end">
            <Button type="button" variant="primary" size="sm" loading={saving} disabled={!form.name.trim() || !form.instruction.trim()} onClick={() => void save()}>
              {editingID ? '保存修改' : '创建任务'}
            </Button>
          </div>
        </section>
      )}

      <section className="space-y-2" aria-labelledby="agent-routine-list-heading">
        <div className="flex items-center justify-between gap-2">
          <h3 id="agent-routine-list-heading">已配置任务</h3>
          {list.data && <span className="text-xs text-mist-500">{list.data.length} 项</span>}
        </div>
        {list.isLoading && <p role="status" className="py-5 text-center text-sm text-mist-500">正在读取受限任务…</p>}
        {list.isError && (
          <div role="alert" className="space-y-2 rounded-lg border border-danger/30 p-3 text-sm text-danger">
            <p>{errorMessage(list.error)}</p>
            <Button type="button" size="sm" variant="outline" onClick={() => void list.refetch()}>重试读取</Button>
          </div>
        )}
        {list.data?.map((routine) => (
          <article key={routine.id} className="agent-routines-panel__item">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h4 className="font-semibold text-mist-800">{routine.name}</h4>
                <p className="mt-0.5 text-xs text-mist-500">每 {routine.interval_minutes} 分钟 · {routine.timezone}</p>
              </div>
              <Badge tone={routine.enabled ? 'green' : 'gray'}>{routine.enabled ? '已启用' : '已暂停'}</Badge>
            </div>
            <p className="whitespace-pre-wrap break-words text-sm text-mist-700">{routine.instruction}</p>
            <p className="text-xs text-mist-500">
              下次：{formatDate(routine.next_due_at)} · 最近：{formatDate(routine.last_run_at)}
              {routine.failure_count > 0 ? ` · 连续失败 ${routine.failure_count}/3` : ''}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => setHistoryID(historyID === routine.id ? null : routine.id)}>
                {historyID === routine.id ? '收起记录' : '执行记录'}
              </Button>
              {canManage && (
                <>
                  <Button type="button" size="sm" variant="outline" loading={saving} onClick={() => void toggleEnabled(routine)}>
                    {routine.enabled ? '暂停' : '启用'}
                  </Button>
                  <Button type="button" size="sm" variant="secondary" loading={saving} onClick={() => void runOnce(routine)}>立即运行一次</Button>
                  <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => edit(routine)}>编辑</Button>
                  <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => void remove(routine)}>删除</Button>
                </>
              )}
            </div>
            {historyID === routine.id && <RoutineHistory routineID={routine.id} />}
          </article>
        ))}
        {list.data?.length === 0 && (
          <p className="rounded-xl border border-dashed border-mist-300 px-4 py-8 text-center text-sm text-mist-500">
            还没有受限任务。创建后，服务器会按计划只读检索并留下待确认建议。
          </p>
        )}
      </section>
    </div>
  )
}

function RoutineHistory({ routineID }: { routineID: string }) {
  const history = useQuery({
    queryKey: ['agent-routine-task-runs', routineID],
    queryFn: () => get<RestrictedRun[]>(`/agent/restricted-routines/${routineID}/runs`),
  })
  if (history.isLoading) return <p role="status" className="text-xs text-mist-500">正在读取执行记录…</p>
  if (history.isError) return <p role="alert" className="text-xs text-danger">执行记录读取失败：{errorMessage(history.error)}</p>
  if (!history.data?.length) return <p className="text-xs text-mist-500">暂无执行记录</p>
  return (
    <ol className="space-y-1 border-l border-mist-200 pl-3" aria-label="受限任务执行记录">
      {history.data.map((item) => (
        <li key={item.id} className="text-xs text-mist-600">
          {formatDate(item.created_at)} · {triggerLabel[item.trigger] ?? item.trigger} · {statusLabel[item.status] ?? item.status}
          {item.attempt > 1 ? ` · 第 ${item.attempt} 次尝试` : ''}
          {item.duration_ms != null ? ` · 用时 ${item.duration_ms} ms` : ''}
          {item.error_code ? ` · ${item.error_code}${item.error_message ? `：${item.error_message}` : ''}` : ''}
          {item.summary?.note ? ` · ${item.summary.note}` : ''}
        </li>
      ))}
    </ol>
  )
}
