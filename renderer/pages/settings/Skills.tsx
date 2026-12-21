import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { Download, Pencil, Plus, Search, Sparkles, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { Dialog } from '@/components/dialog'
import { Badge, Button, Card, CardHeader, Empty, FormatBadge, Input, Notice, PageHeader, PageState, platformLabelOf, Tabs } from '@/components/ui'
import { api, errorMessage, get, rawRequest } from '@/lib/api'
import { emptySkillForm, skillFields, skillScopeLabel, type SkillComboWarning, type SkillDefinition, type SkillForm, type SkillImpact, type SkillList } from '@/lib/skills'
import { useAccounts, useMe } from '@/lib/session'
import SkillEditor from './SkillEditor'
import '@/styles/skills-impact.css'

/** D-224 / OPT-W02：桌面端直接渲染技能库，CRUD、另存副本、导入导出均在同一页面完成。 */
export default function Skills() {
  return <SkillsLibrary />
}

/**
 * exportSkill 走 rawRequest 取 blob 再触发下载（D-153）。
 * 直接给 <a href download> 在跨源部署时既不会带会话 Cookie，也读不到 Content-Disposition，
 * 因此统一改走带凭据的请求。
 */
async function exportSkill(id: string) {
  try {
    const res = await rawRequest('GET', `/skills/${id}/export`)
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = '写作技能.md'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 4000)
  } catch (e) {
    toast.error(errorMessage(e))
  }
}

function SkillsLibrary() {
  const me = useMe()
  const accounts = useAccounts()
  const [params] = useSearchParams()
  const queryClient = useQueryClient()
  const identity = [me.data?.user_id, me.data?.workspace.id]
  const [tab, setTab] = useState('all')
  const [q, setQ] = useState('')
  const [accountFilter, setAccountFilter] = useState('')
  const [creating, setCreating] = useState<SkillForm | null>(() => params.get('new') === 'account' && params.get('account_id')
    ? { ...emptySkillForm(), scope: 'account', account_id: params.get('account_id') } : null)
  const [selected, setSelected] = useState<{ id: string; mode: 'view' | 'edit' | 'copy' } | null>(null)
  const list = useInfiniteQuery({
    queryKey: ['skills', ...identity, tab, q, accountFilter], initialPageParam: '',
    queryFn: ({ pageParam, signal }) => get<SkillList>('/skills?' + new URLSearchParams({
      view: 'library', limit: '12', ...(tab !== 'all' ? { scope: tab } : {}), q,
      ...(tab === 'account' && accountFilter ? { account_id: accountFilter } : {}), ...(pageParam ? { cursor: pageParam } : {}),
    }), { signal }),
    getNextPageParam: page => page.next_cursor ?? undefined,
  })
  const refresh = async () => {
    setCreating(null); setSelected(null)
    for (const key of ['skills', 'skill-bindings', 'skill-context', 'skill-quota', 'skill-definition']) await queryClient.invalidateQueries({ queryKey: [key] })
  }
  const canEdit = (skill: SkillDefinition) => skill.scope !== 'builtin' && (skill.scope === 'personal' || me.data?.role === 'owner' || me.data?.role === 'editor')
  return (
    <div className="animate-fade-in">
      <PageHeader title="写作技能" desc="可复用的创作指令包：按账号启用后进入 AI 生成与智能体。个人技能仅本人可见、跨工作区携带，需在每个账号分别启用。"
        action={<Button variant="primary" onClick={() => setCreating(emptySkillForm())}><Plus className="size-4" />新建技能</Button>} />
      <Card>
        <CardHeader title={<Tabs value={tab} onChange={setTab} items={[
          { value: 'all', label: '全部' }, { value: 'personal', label: '我的技能' }, { value: 'workspace', label: '工作区' },
          { value: 'account', label: '账号' }, { value: 'builtin', label: '内置' },
        ]} />} action={<div className="flex items-center gap-2">
          {tab === 'account' && <select aria-label="账号" value={accountFilter} onChange={e => setAccountFilter(e.target.value)} className="h-8 rounded border border-mist-200 text-[13px]">
            <option value="">选择账号查看专属技能</option>{accounts.data?.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>}
          <div className="relative w-44"><Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-mist-400" />
            <Input value={q} onChange={e => setQ(e.target.value)} placeholder="搜索名称、用途、触发" className="h-8 pl-8 text-[13px]" /></div>
        </div>} />
        {(list.isPending || list.error) && <PageState loading={list.isPending} error={list.error} onRetry={() => void list.refetch()} />}
        <div className="divide-y divide-mist-100">
          {!list.isPending && !list.error && list.data?.pages[0].total === 0 && <Empty title="还没有匹配的技能" desc="新建一条个人技能，或从内置技能另存为副本。" />}
          {list.data?.pages.flatMap(p => p.items).map(skill => (
            <div key={skill.id} className="flex items-start gap-3 px-5 py-3.5 transition hover:bg-mist-50/60">
              <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg bg-ink-50 text-ink-600 ring-1 ring-inset ring-ink-100">
                <Sparkles className="size-4" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2"><span className="text-[14px] font-medium text-ink-800">{skill.name}</span>
                  <Badge>{skillScopeLabel(skill.scope)}</Badge>
                  <Badge tone={skill.status === 'active' ? 'green' : 'gray'}>{skill.status === 'active' ? '启用中' : '已停用'}</Badge>
                  {skill.origin === 'imported' && <Badge>导入</Badge>}{skill.origin === 'copied' && <Badge>另存</Badge>}
                  <span className="text-[12px] text-mist-400">v{skill.revision}</span></div>
                <p className="mt-0.5 line-clamp-2 text-[13px] leading-relaxed text-mist-500">{skill.summary}</p>
                <p className="mt-0.5 line-clamp-2 text-[12px] text-mist-400">触发：{skill.triggers}</p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center gap-1">
                <Button variant="ghost" size="sm" onClick={() => setSelected({ id: skill.id, mode: 'view' })}>查看详情</Button>
                <Button variant="ghost" size="sm" onClick={() => setSelected({ id: skill.id, mode: 'copy' })}>另存副本</Button>
                <button type="button" title="导出 .md" onClick={() => void exportSkill(skill.id)} className="rounded p-1.5 text-mist-400 hover:bg-mist-100"><Download className="size-4" /></button>
                {canEdit(skill) && <button type="button" title="编辑" onClick={() => setSelected({ id: skill.id, mode: 'edit' })} className="rounded p-1.5 text-mist-400 hover:bg-mist-100"><Pencil className="size-4" /></button>}
                {canEdit(skill) && <DeleteSkillButton skill={skill} onDeleted={() => void refresh()} />}
              </div>
            </div>
          ))}
        </div>
        {list.hasNextPage && <div className="border-t border-mist-100 px-5 py-2.5 text-center">
          <Button variant="ghost" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>加载更多（共 {list.data?.pages[0].total} 条）</Button>
        </div>}
      </Card>
      {creating && <SkillEditor key={identity.join(':')} initial={creating} fixedAccount={creating.scope === 'account' && params.get('new') === 'account' ? params.get('account_id') ?? undefined : undefined} onClose={() => setCreating(null)} onSaved={() => void refresh()} />}
      {selected && <SkillDefinitionDialog key={[...identity, selected.id, selected.mode].join(':')} id={selected.id} mode={selected.mode} onClose={() => setSelected(null)} onCopy={() => setSelected({ ...selected, mode: 'copy' })} onSaved={() => void refresh()} />}
    </div>
  )
}

function SkillDefinitionDialog({ id, mode, onClose, onCopy, onSaved }: {
  id: string; mode: 'view' | 'edit' | 'copy'; onClose: () => void; onCopy: () => void; onSaved: () => void
}) {
  const me = useMe()
  const detail = useQuery({ queryKey: ['skill-definition', me.data?.user_id, me.data?.workspace.id, id], queryFn: ({ signal }) => get<SkillDefinition>(`/skills/${id}`, { signal }), staleTime: 0, refetchOnWindowFocus: false })
  if (!detail.data || detail.error || detail.isFetching) return <Dialog open onClose={onClose} title="读取技能"><PageState loading={detail.isFetching} error={detail.error} onRetry={() => void detail.refetch()} /></Dialog>
  const def = detail.data
  if (mode !== 'view') return <SkillEditor def={mode === 'edit' ? def : undefined} copyFrom={mode === 'copy' ? def : undefined}
    initial={{ ...skillFields(def), status: mode === 'edit' ? def.status : 'active', scope: mode === 'edit' ? def.scope : 'personal', account_id: mode === 'edit' ? def.account_id : '' }} onClose={onClose} onSaved={onSaved} />
  return <Dialog open onClose={onClose} title="技能详情" ariaLabel="技能详情" width="max-w-2xl" footer={<SkillReplayFooter skill={def} onCopy={onCopy} />}>
    <div data-testid="s03-skill-detail" className="space-y-4 text-sm">
      <div className="rounded-xl border border-mist-200 bg-mist-50/40 p-4">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-lg bg-white text-ink-600 ring-1 ring-inset ring-ink-100"><Sparkles className="size-4" /></div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2"><h2 className="font-semibold text-ink-900">{def.name}</h2>
              <Badge tone={def.status === 'active' ? 'green' : 'gray'}>{def.status === 'active' ? '启用中' : '已停用'}</Badge></div>
            <p className="mt-0.5 text-[12.5px] text-mist-500">{skillScopeLabel(def.scope)} · 可复用创作指令包</p>
          </div>
        </div>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
          <div className="rounded-lg bg-white p-2.5 ring-1 ring-inset ring-mist-100"><span className="block text-[11.5px] text-mist-400">保存范围</span><span className="mt-0.5 block font-medium text-ink-800">{skillScopeLabel(def.scope)}</span></div>
          <div className="rounded-lg bg-white p-2.5 ring-1 ring-inset ring-mist-100"><span className="block text-[11.5px] text-mist-400">版本</span><span className="mt-0.5 block font-medium text-ink-800">v{def.revision}</span></div>
          <div className="rounded-lg bg-white p-2.5 ring-1 ring-inset ring-mist-100"><span className="block text-[11.5px] text-mist-400">入口</span><span className="mt-0.5 block font-medium text-ink-800">{def.task_enabled || def.agent_enabled ? '已开启' : '未开启'}</span></div>
        </div>
      </div>
      <section className="rounded-xl border border-mist-100 bg-white p-4">
        <h3 className="text-[13px] font-semibold text-ink-800">用途</h3>
        <p className="mt-1 leading-relaxed text-mist-600">{def.summary}</p>
        <h3 className="mt-4 text-[13px] font-semibold text-ink-800">触发说明</h3>
        <p className="mt-1 leading-relaxed text-mist-600">{def.triggers}</p>
      </section>
      <section className="rounded-xl border border-mist-100 bg-white p-4">
        <h3 className="text-[13px] font-semibold text-ink-800">适用配置</h3>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 leading-relaxed text-mist-600">
          <span>平台：</span>
          {def.platforms.length > 0
            ? def.platforms.map(p => <Badge key={p} tone="gray">{platformLabelOf(p)}</Badge>)
            : <span>全部</span>}
          <span className="ml-2">形态：</span>
          {def.content_formats.length > 0
            ? def.content_formats.map(f => <FormatBadge key={f} platform={def.platforms.length === 1 ? def.platforms[0] : ''} format={f} />)
            : <span>全部</span>}
          <span className="ml-2">任务：{def.task_types.join('、') || '默认创作集合'}</span>
        </div>
      </section>
      <section className="rounded-xl border border-mist-100 bg-white p-4">
        <h3 className="text-[13px] font-semibold text-ink-800">完整指令（只读）</h3>
        <pre className="mt-2 whitespace-pre-wrap break-words rounded-lg bg-mist-50 p-3 font-sans text-[13px] leading-relaxed text-mist-700">{def.instructions}</pre>
      </section>
      <SkillImpactPanel skillId={def.id} />
      {(def.procedure?.length ?? 0) > 0 && <SkillProcedureTimeline skill={def} />}
      <p className="rounded-lg bg-mist-50 px-3 py-2 text-[12.5px] text-mist-500">{def.task_enabled ? '生成入口已开启' : '生成入口已关闭'}；{def.agent_enabled ? '智能体入口已开启' : '智能体入口已关闭'}</p>
    </div>
  </Dialog>
}

function DeleteSkillButton({ skill, onDeleted }: { skill: SkillDefinition; onDeleted: () => void }) {
  const [open, setOpen] = useState(false)
  const [impact, setImpact] = useState<SkillImpact | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const load = async () => {
    setOpen(true); setImpact(null); setFailure('')
    try { setImpact(await get(`/skills/${skill.id}/impact?action=delete`)) } catch (e) { setFailure(errorMessage(e)) }
  }
  const remove = async () => {
    if (!impact || busy) return
    setBusy(true)
    try {
      await api('DELETE', `/skills/${skill.id}?` + new URLSearchParams({ confirm: 'true', base_revision: String(impact.base_revision), impact_token: impact.impact_token }))
      toast.success('技能已删除'); setOpen(false); onDeleted()
    } catch (e) { setFailure(errorMessage(e)); setImpact(null) } finally { setBusy(false) }
  }
  return <>
    <button type="button" title="删除" onClick={() => void load()} className="rounded p-1.5 text-mist-400 hover:bg-mist-100 hover:text-red-600"><Trash2 className="size-4" /></button>
    <Dialog open={open} onClose={() => { if (!busy) setOpen(false) }} title="删除技能" ariaLabel="删除技能" footer={<>
      <Button variant="ghost" disabled={busy} onClick={() => setOpen(false)}>取消</Button><Button variant="primary" loading={busy} disabled={!impact} onClick={() => void remove()}>确认删除</Button>
    </>}>
      {impact ? <p>将删除「{skill.name}」的 {impact.affected_bindings} 条绑定，影响 {impact.accounts.map(a => a.name).join('、') || '无绑定账号'}。已生成的作品不受影响。此操作不可撤销。</p>
        : <PageState loading={!failure} error={failure || undefined} onRetry={() => void load()} />}
    </Dialog>
  </>
}

/**
 * A5（D-211）：procedure 步骤时间线。每步显示序号、标题、动作、门禁与工具；
 * gate=confirm 标注“需确认”。只展示，不执行。
 */
type ImpactComboWarning = SkillComboWarning & { category?: string }
type SkillImpactView = Omit<SkillImpact, 'combo_warnings'> & { combo_warnings?: ImpactComboWarning[] }

const comboCategoryLabel: Record<string, string> = {
  instruction_overlap: '指令重叠',
  same_task_conflict: '同任务冲突',
  instruction_contradiction: '指令矛盾',
  platform_format_mismatch: '平台/形态不匹配',
  budget_exceeded: '预算超限',
}

function adoptRateText(rate: number) {
  return `${Math.round((Number.isFinite(rate) ? rate : 0) * 100)}%`
}

/**
 * UB-08-4：技能效果看板（只读）。基于既有 /skills/{id}/impact 的 history 与 combo_warnings，
 * 展示采用率/效果对比与组合体检提示；不提供任何写入或批量切换入口。
 */
function SkillImpactPanel({ skillId }: { skillId: string }) {
  const me = useMe()
  const impact = useQuery({
    queryKey: ['skill-impact', me.data?.user_id, me.data?.workspace.id, skillId],
    queryFn: ({ signal }) => get<SkillImpactView>(`/skills/${skillId}/impact?action=update`, { signal }),
    staleTime: 0,
    refetchOnWindowFocus: false,
  })
  if (impact.error) {
    return <section className="rounded-xl border border-mist-100 bg-white p-4"><p className="text-[12.5px] text-mist-500">无权限读取该技能的效果数据。</p></section>
  }
  const history = impact.data?.history
  const warnings = impact.data?.combo_warnings ?? []
  return (
    <section className="rounded-xl border border-mist-100 bg-white p-4">
      <h3 className="text-[13px] font-semibold text-ink-800">效果与组合体检（只读）</h3>
      {(!history || history.uses === 0) && <p className="mt-1 text-[12.5px] text-mist-500">暂无历史采样数据。</p>}
      {history && history.uses > 0 && (
        <div className="skills-impact mt-2">
          <div className="skills-impact__stats">
            <div className="skills-impact__stat"><span className="skills-impact__stat-label">已使用</span><span className="skills-impact__stat-value">{history.uses}</span></div>
            <div className="skills-impact__stat"><span className="skills-impact__stat-label">已采用</span><span className="skills-impact__stat-value">{history.adopted}</span></div>
            <div className="skills-impact__stat"><span className="skills-impact__stat-label">已发布</span><span className="skills-impact__stat-value">{history.published}</span></div>
            <div className="skills-impact__stat"><span className="skills-impact__stat-label">采用率</span><span className="skills-impact__stat-value">{adoptRateText(history.adopt_rate)}</span></div>
          </div>
          {history.by_task.length > 0 && (
            <table className="skills-impact__table">
              <thead><tr><th>任务</th><th>使用</th><th>采用</th><th>采用率</th></tr></thead>
              <tbody>{history.by_task.map(t => (
                <tr key={t.task_type}><td>{t.task_type}</td><td>{t.uses}</td><td>{t.adopted}</td><td>{adoptRateText(t.adopt_rate)}</td></tr>
              ))}</tbody>
            </table>
          )}
        </div>
      )}
      {warnings.length > 0 && (
        <div className="mt-3 space-y-2">
          {warnings.map((w, i) => (
            <div key={`${w.other_skill_id}-${i}`} className="skills-impact__warning">
              <div className="skills-impact__warning-head">
                <Badge tone="gamboge">{comboCategoryLabel[w.category ?? ''] ?? '组合提示'}</Badge>
                <span>{w.other_name || '账号内组合'}</span>
              </div>
              <p className="skills-impact__warning-reason">{w.reason}</p>
              {w.suggested_exclude_skill_id && <p className="skills-impact__hint">建议较弱项：{w.other_name || w.suggested_exclude_skill_id}（仅提示，需逐项确认停用）</p>}
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

function SkillProcedureTimeline({ skill }: { skill: SkillDefinition }) {
  return <div data-testid="skill-procedure-timeline" className="rounded-xl border border-mist-100 bg-white p-4">
    <p className="text-[13px] font-semibold text-ink-800">流程步骤（v{skill.procedure_version ?? 1}）</p>
    <ol className="mt-3 space-y-3">
      {(skill.procedure ?? []).map(step => <li key={step.seq} data-testid={`skill-procedure-step-${step.seq}`} className="flex gap-3 text-[13px]">
        <span className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-ink-50 text-[11.5px] font-semibold text-ink-600 ring-1 ring-inset ring-ink-100">{step.seq}</span>
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-2 font-medium text-ink-800">{step.title}{step.gate === 'confirm' && <Badge tone="gamboge">需确认</Badge>}</span>
          <span className="mt-0.5 block leading-relaxed text-mist-500">{step.action}</span>
          {step.tool && <span className="mt-0.5 block text-[12px] text-mist-400">工具：{step.tool}</span>}
        </span>
      </li>)}
    </ol>
  </div>
}

/** A5 回放页脚：active 且 suggest_only 才显示回放入口；回放只建计划。 */
function SkillReplayFooter({ skill, onCopy }: { skill: SkillDefinition; onCopy: () => void }) {
  const [open, setOpen] = useState(false)
  const replayable = skill.status === 'active' && (skill.replay_policy ?? 'suggest_only') === 'suggest_only'
  return <>
    {replayable && <Button variant="ghost" data-testid="skill-replay-open" onClick={() => setOpen(true)}>回放此技能</Button>}
    <Button onClick={onCopy}>另存副本</Button>
    {open && <SkillReplayDialog skill={skill} onClose={() => setOpen(false)} />}
  </>
}

/**
 * A5 回放预览：提交 goal 后创建计划（agent_plan），不自动执行任何工具；
 * 每一步仍由用户逐步确认。
 */
function SkillReplayDialog({ skill, onClose }: { skill: SkillDefinition; onClose: () => void }) {
  const [goal, setGoal] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ summary: string; steps: { id: string; title: string; acceptance: string }[] } | null>(null)
  const [failure, setFailure] = useState('')
  const submit = async () => {
    if (!goal.trim() || busy) return
    setBusy(true); setFailure('')
    try {
      const res = await api<{ run_id: string; plan_id: string; summary: string; steps: { id: string; title: string; acceptance: string }[] }>(
        'POST', `/skills/${skill.id}/replay`, { goal: goal.trim() })
      setResult({ summary: res.summary, steps: res.steps })
    } catch (e) { setFailure(errorMessage(e)) } finally { setBusy(false) }
  }
  return <Dialog open onClose={onClose} title="回放技能" ariaLabel="回放技能" width="max-w-xl" footer={
    <Button variant="primary" data-testid="skill-replay-submit" loading={busy} disabled={!goal.trim()} onClick={() => void submit()}>生成回放计划</Button>
  }>
    <div className="space-y-3 text-sm">
      <p>回放只把「{skill.name}」的流程步骤组装成待确认计划，<strong>不会自动执行任何工具</strong>；每一步仍由你逐步确认。</p>
      <textarea aria-label="回放目标" data-testid="skill-replay-goal" value={goal} onChange={e => setGoal(e.target.value)}
        placeholder="这次想用这个流程做什么？（1–2000 字）" className="min-h-24 w-full rounded border border-mist-200 p-2 text-[13px]" />
      {failure && <Notice tone="gamboge">{failure}</Notice>}
      {result && <div data-testid="skill-replay-result" className="rounded border border-mist-200 p-3">
        <p className="text-[13px] font-medium">已生成计划（待确认）</p>
        <p className="mt-1 text-[12px] text-mist-500">{result.summary}</p>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-[13px]">
          {result.steps.map(s => <li key={s.id}>{s.title} · {s.acceptance}</li>)}
        </ol>
      </div>}
    </div>
  </Dialog>
}
