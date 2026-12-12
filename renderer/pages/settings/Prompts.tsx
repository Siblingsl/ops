import { useQuery } from '@tanstack/react-query'
import { FlaskConical } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { Badge, Button, Card, CardHeader, cn, Empty, Field, PageHeader, PageLoading, PageState, Tabs, Textarea } from '@/components/ui'
import { BackToSettings } from '@/components/back-to-settings'
import { errorMessage, get, put } from '@/lib/api'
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
  const save = async () => {
    if (!editing) return
    setBusy(true)
    try {
      await put(`/prompt-templates/${editing.task_type}`, { content: text })
      toast.success('已保存新版本（系统规则不可改）')
      setEditing(null)
      refetch()
    } catch (e) {
      toast.error(errorMessage(e))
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
        <div className={cn('grid min-w-0 gap-5', editing && 'lg:grid-cols-[minmax(0,1.2fr)_minmax(380px,1fr)]')}>
          <Card className={cn('order-2 min-w-0 self-start overflow-hidden', editing && 'lg:order-1')}>
            <CardHeader title="任务模板" desc={`${list.length} 个任务类型 · 保存只追加版本`} />
            {list.length === 0 ? <div className="px-5 py-10"><Empty title="还没有可编辑的提示词模板" desc="系统模板会在首次启动时初始化；如为空请检查服务端初始化状态。" /></div> : (
            <ul data-testid="prompt-template-list" className="max-h-[360px] divide-y divide-mist-100 overflow-y-auto scrollbar-thin">
              {list.map((t) => (
                <li key={t.task_type} data-testid="prompt-template-card"
                  className={cn('flex items-center gap-3 px-5 py-3 transition-colors hover:bg-mist-50/60', editing?.task_type === t.task_type && 'bg-mist-50/70')}>
                  <div className="min-w-0 flex-1">
                    <div className="text-[14px] font-medium text-mist-800">{t.label}</div>
                    <div className="truncate text-[12.5px] leading-relaxed text-mist-400">v{t.version} · {t.task_type} · {t.content.slice(0, 80)}</div>
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => open(t)}>编辑</Button>
                </li>
              ))}
            </ul>
            )}
            <p className="border-t border-mist-100 px-5 py-3 text-[11.5px] leading-relaxed text-mist-500">{list.length} 个模板 · 当前每个任务只展示最新活动版本，保存不会覆盖旧版本</p>
          </Card>
          {editing && (
            <Card className="order-1 min-w-0 self-start overflow-hidden lg:order-2">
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
