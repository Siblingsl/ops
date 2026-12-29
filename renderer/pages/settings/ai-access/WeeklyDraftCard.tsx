import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { toast } from 'sonner'
import { Badge, Card, CardHeader, Switch } from '@/components/ui'
import { errorMessage, get, put } from '@/lib/api'
import { useSettingsDraft } from '@/lib/desktop-settings'

// DEV-DR08（14 文档 4.6 第 2 条）：默认关闭；打开后每周一用经济档模型生成一次复盘草稿。
// AI-25（B05b/Q7）：开关与 PUT /settings { review_weekly_draft } 语义不变；
// readOnly 为 additive 权限态（editor/viewer 由 AdvancedSettings 透传），默认 false 保持 owner 原行为。
export interface WeeklyDraftCardProps {
  readOnly?: boolean
  readOnlyHint?: string
}

export function WeeklyDraftCard({ readOnly = false, readOnlyHint }: WeeklyDraftCardProps = {}) {
  const { data, refetch } = useQuery({ queryKey: ['settings'], queryFn: () => get<{ review_weekly_draft?: 'on' | 'off' }>('/settings') })
  const [busy, setBusy] = useState(false)
  useSettingsDraft(false, busy)
  if (!data) return null
  const on = data.review_weekly_draft === 'on'
  const save = async (v: boolean) => {
    setBusy(true)
    try {
      await put('/settings', { review_weekly_draft: v ? 'on' : 'off' })
      toast.success(v ? '已开启每周复盘草稿' : '已关闭每周复盘草稿')
      await refetch()
    } catch (e) {
      toast.error(errorMessage(e))
    } finally { setBusy(false) }
  }
  return (
    <Card data-testid="ai-access-weekly-card">
      <CardHeader title="每周复盘草稿" desc="每周一在后台用经济档模型，按近 30 天作品的第 7 天数据为每个账号生成一份复盘草稿，并发通知。草稿里的建议仍要逐条采纳；第 7 天数据少于 3 篇时不生成，只提醒先补数据。会消耗 AI 用量。"
        action={<div className="flex items-center gap-2">
          <Badge tone={on ? 'green' : 'gray'}>{on ? '已开启' : '默认关闭'}</Badge>
          <Switch checked={on} onChange={save} disabled={busy || readOnly} disabledHint={readOnlyHint} label="每周复盘草稿" />
        </div>} />
      <div className="grid grid-cols-1 gap-3 p-5 text-xs text-mist-500 sm:grid-cols-3">
        <div className="rounded-lg bg-mist-50 px-3 py-2"><span className="text-mist-400">运行时间</span><div className="mt-0.5 font-medium text-mist-700">每周一 · 后台</div></div>
        <div className="rounded-lg bg-mist-50 px-3 py-2"><span className="text-mist-400">数据口径</span><div className="mt-0.5 font-medium text-mist-700">近 30 天作品第 7 天</div></div>
        <div className="rounded-lg bg-mist-50 px-3 py-2"><span className="text-mist-400">生成条件</span><div className="mt-0.5 font-medium text-mist-700">每个账号至少 3 篇</div></div>
      </div>
      {readOnly && readOnlyHint && <p role="note" className="border-t border-mist-100 px-5 py-3 text-xs text-mist-500" data-testid="ai-access-weekly-readonly-hint">{readOnlyHint}</p>}
    </Card>
  )
}
