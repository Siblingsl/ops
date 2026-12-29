import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button, Card, CardHeader, Field, Input, Switch } from '@/components/ui'
import { errorMessage, get, put } from '@/lib/api'
import { useSettingsDraft } from '@/lib/desktop-settings'

// AI-25（B05b / Q7）：采样温度仍在高级设置内编辑，GET/PUT /settings 契约与 queryKey 不变；
// readOnly 为 additive 权限态（editor/viewer 由 AdvancedSettings 透传），默认 false 保持 owner 原行为。
export interface SamplingCardProps {
  readOnly?: boolean
  readOnlyHint?: string
}

export function SamplingCard({ readOnly = false, readOnlyHint }: SamplingCardProps = {}) {
  const { data, refetch } = useQuery({ queryKey: ['settings'], queryFn: () => get<{ ai_sampling: { temperature: number | null } }>('/settings') })
  const [fixed, setFixed] = useState(false)
  const [value, setValue] = useState('0.7')
  const [busy, setBusy] = useState(false)
  useSettingsDraft(!!data && (fixed !== (data.ai_sampling.temperature !== null) || fixed && Number(value) !== data.ai_sampling.temperature), busy)
  useEffect(() => {
    if (!data) return
    setFixed(data.ai_sampling.temperature !== null)
    setValue(String(data.ai_sampling.temperature ?? 0.7))
  }, [data])
  if (!data) return null
  const save = async () => {
    setBusy(true)
    try {
      await put('/settings', { ai_sampling: { temperature: fixed ? Number(value) : null } })
      await refetch()
      toast.success('采样温度已保存')
    } catch (e) { toast.error(errorMessage(e)) } finally { setBusy(false) }
  }
  return <Card data-testid="ai-access-sampling-card">
    <CardHeader title="采样温度" desc="默认按任务设置：标题和选题更发散，事实核查更稳定。部分模型会忽略此参数，以供应商支持为准。"
      action={<Switch checked={fixed} onChange={setFixed} label="统一温度" disabled={readOnly} disabledHint={readOnlyHint} />} />
    <div className="space-y-4 p-5">
      {fixed
        ? <Field label="统一温度值" hint="0–2；建议 0.7，事实核查可设 0.2–0.4。"><Input type="number" min={0} max={2} step={0.1} value={value} disabled={readOnly} disabledHint={readOnlyHint} onChange={e => setValue(e.target.value)} /></Field>
        : <p className="rounded-lg bg-mist-50 px-3 py-2.5 text-xs leading-relaxed text-mist-500">当前按任务自动取样：标题 / 选题更发散，事实核查更稳定。</p>}
      {readOnly && readOnlyHint && <p role="note" className="rounded-lg bg-mist-50 px-3 py-2.5 text-xs text-mist-500" data-testid="ai-access-sampling-readonly-hint">{readOnlyHint}</p>}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-mist-100 pt-3">
        <p className="text-xs text-mist-500">修改后保存才会写入工作区设置。</p>
        <Button size="sm" data-testid="ai-access-sampling-save" loading={busy} disabled={readOnly || (fixed && (value.trim() === '' || !Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 2))} disabledHint={readOnlyHint} onClick={save}>保存采样温度</Button>
      </div>
    </div>
  </Card>
}
