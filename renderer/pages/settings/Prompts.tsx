import { useQuery } from '@tanstack/react-query'
import { FlaskConical } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Badge, Button, Card, CardHeader, cn, Empty, Field, PageHeader, PageLoading, PageState, Tabs, Textarea } from '@/components/ui'
import { BackToSettings } from '@/components/back-to-settings'
import { ApiError, errorMessage, get, put } from '@/lib/api'
import { runeLen } from '@/lib/format'
import { PromptEval } from './Quality'

interface PromptTemplate {
  task_type: string
  label: string
  version: number
  content: string
  active: boolean
  updated_at: string
}

// 设计稿 S04T04 §4：右侧「版本与边界」只展示前三条系统规则；完整规则由服务端注入且不可编辑。
const SYSTEM_RULE_PREVIEW = [
  '不编造数据、案例、引语、人物和机构；缺数据时用「【待核实：需要的内容】」占位。',
  '只使用作者提供的素材作为事实来源，不虚构作者的亲身经历。',
  '不模仿可识别的他人作品或作者风格；只模仿本账号的风格样本。',
]

const VERSION_FLOW = [
  ['编辑任务指令', '输入只影响下一次任务，不修改历史版本。'],
  ['先和当前版本对比', '候选 B 带入「测试集」，选择同任务用例再跑 A/B。'],
  ['保存生成新版本', '每次保存追加一个版本，旧版本保留。'],
] as const

function PromptInfoCard({ total }: { total: number }) {
  return (
    <Card
      data-testid="prompt-info-card"
      role="complementary"
      aria-label="版本与边界"
      className="order-2 min-h-[484px] min-w-0 self-start overflow-hidden"
    >
      <div
        className="px-[18px] pb-[13px] pt-4"
        style={{ background: 'radial-gradient(130% 140% at 100% 0%, color-mix(in srgb, var(--ops-accent-soft) 72%, transparent) 0%, transparent 60%), var(--ops-surface)' }}
      >
        <div className="text-[11px] font-semibold tracking-[0.08em] text-mist-400">PROMPT TEMPLATES</div>
        <h2 className="mt-1 font-display text-[20px] font-bold leading-[1.3] tracking-[-0.025em] text-mist-900">版本与边界</h2>
        <p className="mt-1 max-w-[420px] text-[11.5px] leading-[1.55] text-mist-500">模板只可编辑任务指令；系统规则由服务端统一注入，任何保存都不会改动它。</p>
        <div className="mt-2.5 grid grid-cols-3 gap-[7px]">
          <div data-testid="prompt-info-stat-tasks" className="rounded-[9px] border border-mist-200/80 bg-white/80 px-2.5 py-2">
            <b className="block text-[16px] font-bold leading-none tracking-[-0.04em] tabular-nums text-mist-900">{total}</b>
            <span className="mt-0.5 block text-[10px] leading-[1.3] text-mist-500">可编辑任务</span>
          </div>
          <div data-testid="prompt-info-stat-rules" className="rounded-[9px] border border-mist-200/80 bg-white/80 px-2.5 py-2">
            <b className="block text-[16px] font-bold leading-none tracking-[-0.04em] tabular-nums text-mist-900">6</b>
            <span className="mt-0.5 block text-[10px] leading-[1.3] text-mist-500">系统规则</span>
          </div>
          <div data-testid="prompt-info-stat-version" className="rounded-[9px] border border-mist-200/80 bg-white/80 px-2.5 py-2">
            <b className="block text-[16px] font-bold leading-none tracking-[-0.04em] tabular-nums text-mist-900">N+1</b>
            <span className="mt-0.5 block text-[10px] leading-[1.3] text-mist-500">保存后版本</span>
          </div>
        </div>
      </div>
      <div className="border-t border-mist-200/70 px-[18px] pb-3 pt-[11px]">
        <h3 className="mb-[7px] flex items-center justify-between gap-2 text-[11.5px] font-semibold text-mist-900">
          <span>版本流程</span>
          <span className="text-[9.5px] font-medium text-mist-400">只追加 · 不覆盖</span>
        </h3>
        <div className="grid gap-[5px]">
          {VERSION_FLOW.map(([title, desc], index) => (
            <div key={title} data-testid="prompt-flow-step" className="flex items-start gap-[7px] text-[10.5px] leading-[1.45] text-mist-500">
              <span className="mt-px inline-grid size-4 shrink-0 place-items-center rounded-full bg-mist-100 font-mono text-[8.5px] text-mist-500">{index + 1}</span>
              <span><strong className="font-semibold text-mist-900">{title}</strong> {desc}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="border-t border-mist-200/70 px-[18px] pb-4 pt-[11px]">
        <h3 className="mb-[7px] flex items-center justify-between gap-2 text-[11.5px] font-semibold text-mist-900">
          <span>系统规则</span>
          <span className="text-[9.5px] font-medium text-mist-400">服务端注入 · 只读</span>
        </h3>
        <div data-testid="prompt-rule-preview" className="grid gap-[5px]">
          {SYSTEM_RULE_PREVIEW.map((rule) => (
            <div key={rule} className="flex items-start gap-1.5 text-[10.5px] leading-[1.45] text-mist-500">
              <span className="mt-1 size-1 shrink-0 rounded-full bg-mist-300" aria-hidden="true" />
              <span>{rule}</span>
            </div>
          ))}
        </div>
        <div data-testid="prompt-rule-limit" className="mt-2 flex items-start gap-[7px] rounded-lg border border-mist-200/80 bg-mist-50/60 px-2 py-[7px] text-[9.5px] leading-[1.5] text-mist-500">
          <span aria-hidden="true" className="mt-px shrink-0 text-mist-400">🔒</span>
          <span>系统规则不在可编辑正文内；含「系统规则」字样或超过 8,000 字的任务指令会被服务端拒绝。</span>
        </div>
      </div>
      <p className="mt-auto border-t border-mist-200/70 px-[18px] py-3 text-[10px] leading-[1.5] text-mist-400">保存后立即生效；没有「批量保存」「批量应用」或覆盖旧版本入口。</p>
    </Card>
  )
}

export default function Prompts() {
  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['prompt-templates'], queryFn: () => get<PromptTemplate[]>('/prompt-templates') })
  const [editing, setEditing] = useState<PromptTemplate | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState<'templates' | 'eval'>('templates')
  const [evalFor, setEvalFor] = useState<{ task: string; candidate?: string }>({ task: '' })
  if (isLoading) return <PageLoading />
  if (error) return <PageState loading={false} error={error} onRetry={() => void refetch()} />
  const list = data ?? []
  const open = (t: PromptTemplate) => {
    setEditing(t)
    setText(t.content)
  }
  // 保存带 base_version 走服务端 CAS（DV2-93）：版本已被他人推进时返回 409，
  // 刷新列表但保留正在编辑的正文，用户可确认后再保存。
  const save = async () => {
    if (!editing) return
    setBusy(true)
    try {
      await put(`/prompt-templates/${editing.task_type}`, { content: text, base_version: editing.version })
      toast.success('已保存新版本（系统规则不可改）')
      setEditing(null)
      refetch()
    } catch (e) {
      if (e instanceof ApiError && e.code === 'version_conflict') {
        toast.error('模板已被他人更新，请刷新后重试')
        const fresh = await refetch()
        const latest = fresh.data?.find((t) => t.task_type === editing.task_type)
        if (latest) setEditing(latest)
      } else {
        toast.error(errorMessage(e))
      }
    } finally {
      setBusy(false)
    }
  }
  const compare = () => {
    if (!editing) return
    setEvalFor({ task: editing.task_type, candidate: text })
    setTab('eval')
  }
  const changed = !!editing && text.trim().length > 0 && text !== editing.content
  const status = !editing ? '' : !text.trim() ? '内容为空：保存和对比都禁用' : changed ? '编辑中 · 未保存修改' : '未修改：对比需先改动内容；保存仍会生成新版本'
  return (
    <div className="animate-fade-in">
      <PageHeader eyebrow="高级与诊断 / 提示词模板" title="提示词模板" desc="只可编辑各任务的指令部分；系统规则（不编造事实等）始终生效。改之前可以先在「测试集」里新旧对比。"
        action={<><BackToSettings /><Tabs value={tab} onChange={setTab} items={[{ value: 'templates', label: '模板' }, { value: 'eval', label: '测试集' }]} /></>} />
      {tab === 'eval' ? <PromptEval key={evalFor.task + (evalFor.candidate ?? '')} initialTask={evalFor.task} candidate={evalFor.candidate} /> : (
        <div className="grid min-w-0 gap-5 min-[1181px]:grid-cols-[minmax(0,1.2fr)_minmax(360px,1fr)]">
          <Card data-testid="prompt-template-panel" className="order-2 min-w-0 self-start overflow-hidden min-[1181px]:order-1">
            <CardHeader title="任务模板" desc={`${list.length} 个任务类型 · 保存只追加版本`} />
            {list.length === 0 ? <div className="px-5 py-10"><Empty title="还没有可编辑的提示词模板" desc="系统模板会在首次启动时初始化；如为空请检查服务端初始化状态。" /></div> : (
            <ul data-testid="prompt-template-list" className="max-h-[360px] divide-y divide-mist-100 overflow-y-auto scrollbar-thin">
              {list.map((t) => (
                <li key={t.task_type} data-testid="prompt-template-card"
                  className={cn('flex items-center gap-3 px-5 py-3 transition-colors hover:bg-mist-50/60', editing?.task_type === t.task_type && 'bg-mist-50/70')}>
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="truncate text-[14px] font-medium text-mist-800">{t.label}</span>
                      <span data-testid="prompt-row-version" className="inline-flex h-[18px] items-center rounded-[5px] bg-mist-100 px-1.5 font-mono text-[10px] font-semibold text-mist-500">v{t.version}</span>
                      <span data-testid="prompt-row-task" className="truncate font-mono text-[10.5px] text-mist-400">{t.task_type}</span>
                    </div>
                    <div data-testid="prompt-row-preview" className="mt-1 line-clamp-2 text-[12px] leading-[1.45] text-mist-400">{t.content.slice(0, 80)}</div>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => open(t)}>编辑</Button>
                </li>
              ))}
            </ul>
            )}
            <p className="border-t border-mist-100 px-5 py-3 text-[11.5px] leading-relaxed text-mist-500">{list.length} 个模板 · 当前每个任务只展示最新活动版本，保存不会覆盖旧版本</p>
          </Card>
          {!editing && <PromptInfoCard total={list.length} />}
          {editing && (
            <Card className="order-1 min-w-0 self-start overflow-hidden min-[1181px]:order-2">
              <CardHeader title={`编辑：${editing.label}`} desc="保存后生成新版本并立即用于后续任务。"
                action={<Badge tone={changed ? 'ink' : 'gray'}>{`v${editing.version} → v${editing.version + 1}`}</Badge>} />
              <div className="space-y-3 p-5">
                <Field label="任务指令">
                  <Textarea rows={12} value={text} onChange={(e) => setText(e.target.value)} />
                </Field>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] leading-relaxed text-mist-500">
                  <span>{status}</span>
                  <span className="tabular-nums text-mist-400">{runeLen(text)} 字</span>
                </div>
              </div>
              <div className="flex flex-wrap justify-end gap-2 border-t border-mist-100 px-5 py-3">
                <Button variant="ghost" data-testid="prompt-cancel" onClick={() => setEditing(null)}>取消</Button>
                <Button icon={<FlaskConical className="size-4" />} disabled={!text.trim() || text === editing.content} onClick={compare}>先和当前版本对比</Button>
                <Button variant="primary" loading={busy} disabled={!text.trim()} onClick={save}>保存</Button>
              </div>
            </Card>
          )}
        </div>
      )}
    </div>
  )
}
