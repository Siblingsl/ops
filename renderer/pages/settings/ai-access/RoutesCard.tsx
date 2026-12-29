import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Badge, Button, Card, CardHeader, Select } from '@/components/ui'
import { errorMessage, get, put } from '@/lib/api'
import { useInvalidate } from '@/lib/session'
import { useSettingsDraft } from '@/lib/desktop-settings'
import type { ModelRoute, Provider } from '@/lib/types'

const keyRoutes = ['default', 'tier_economy', 'tier_quality', 'metric_screenshot', 'image_gen']

export function RoutesCard({ providers }: { providers: Provider[] }) {
  const { data, refetch } = useQuery({ queryKey: ['routes'], queryFn: () => get<ModelRoute[]>('/model-routes') })
  const [routes, setRoutes] = useState<ModelRoute[]>([])
  const [busy, setBusy] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const inv = useInvalidate()
  useEffect(() => setRoutes(data ?? []), [data])
  useSettingsDraft(JSON.stringify(routes) !== JSON.stringify(data ?? []), busy)
  const custom = routes.filter((r) => !keyRoutes.includes(r.task_type) && r.provider_id).length
  const set = (i: number, p: Partial<ModelRoute>) => setRoutes(routes.map((r, j) => (j === i ? { ...r, ...p } : r)))
  const save = async () => {
    setBusy(true)
    try {
      setRoutes(await put<ModelRoute[]>('/model-routes', routes.map((r) => ({
        task_type: r.task_type, provider_id: r.provider_id || null, model: r.model,
        fallback_provider_id: r.fallback_provider_id || null, fallback_model: r.fallback_model ?? '',
      }))))
      toast.success('任务路由已保存')
      await refetch()
      inv(['ai-status'])
    } catch (e) {
      toast.error(errorMessage(e))
    } finally {
      setBusy(false)
    }
  }
  const active = providers.filter((p) => p.status === 'active')
  return (
    <Card data-testid="s02-routing">
      <CardHeader title="任务路由" desc="每类任务可以指定不同模型和备用模型。主模型网络错误、限流或超时时自动改用备用模型。未指定的任务使用「默认模型」；经济档 / 质量档在个人偏好中切换。"
        action={<div className="flex items-center gap-2">
          <Badge>共 {routes.length} 类</Badge>
          <Button size="sm" variant="primary" loading={busy} onClick={save}>保存路由</Button>
        </div>} />
      <div className="overflow-x-auto">
        <div className="min-w-[760px]">
          <div className="grid grid-cols-[160px_1fr_1fr_1fr_1fr] gap-3 border-b border-mist-100 px-5 py-2 text-xs text-mist-400">
            <span>任务</span><span>供应商</span><span>模型</span><span>备用供应商</span><span>备用模型</span>
          </div>
          <div className="divide-y divide-mist-100">
        {routes.map((r, i) => {
          if (!showAll && !keyRoutes.includes(r.task_type)) return null
          const prov = providers.find((p) => p.id === r.provider_id)
          const fb = providers.find((p) => p.id === r.fallback_provider_id)
          return (
            <div key={r.task_type} className="grid grid-cols-[160px_1fr_1fr_1fr_1fr] items-center gap-3 px-5 py-2.5">
              <div className="text-sm font-medium text-mist-800">{r.label}{r.task_type === 'default' && <Badge tone="ink" className="ml-1.5">必填</Badge>}</div>
              <Select aria-label={`${r.label} 供应商`} value={r.provider_id ?? ''} onChange={(e) => {
                const p = providers.find((x) => x.id === e.target.value)
                set(i, { provider_id: e.target.value || null, model: p?.models[0] ?? '' })
              }}>
                <option value="">{r.task_type === 'default' ? '未配置' : '使用默认模型'}</option>
                {active.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
              <Select aria-label={`${r.label} 模型`} value={r.model} disabled={!prov} onChange={(e) => set(i, { model: e.target.value })}>
                {!prov && <option value="">—</option>}
                {prov?.models.map((m) => <option key={m} value={m}>{m}</option>)}
              </Select>
              <Select aria-label={`${r.label} 备用供应商`} value={r.fallback_provider_id ?? ''} disabled={!prov} onChange={(e) => {
                const p = providers.find((x) => x.id === e.target.value)
                set(i, { fallback_provider_id: e.target.value || null, fallback_model: p?.models[0] ?? '' })
              }}>
                <option value="">不设备用</option>
                {active.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </Select>
              <Select aria-label={`${r.label} 备用模型`} value={r.fallback_model ?? ''} disabled={!fb} onChange={(e) => set(i, { fallback_model: e.target.value })}>
                {!fb && <option value="">—</option>}
                {fb?.models.map((m) => <option key={m} value={m}>{m}</option>)}
              </Select>
            </div>
          )
        })}
          </div>
        </div>
      </div>
      <button type="button" data-testid="s02-routing-all" onClick={() => setShowAll((v) => !v)}
        className="w-full cursor-pointer border-t border-mist-100 px-5 py-2.5 text-left text-xs text-mist-500 hover:bg-mist-50 hover:text-ink-700">
        {showAll ? '收起其他任务' : `其他 ${routes.length - keyRoutes.length} 类任务默认跟随主力模型，需要时再单独指定${custom ? `（已单独指定 ${custom} 类）` : ''} →`}
      </button>
    </Card>
  )
}

// AI-24（docs/53 §4.18，B05a）：高级任务覆盖表的兼容转出。
// 旧 RoutesCard（含 s02-routing / s02-routing-all testid 与全量保存行为）保持不变，
// AiAccessPage 仍按原方式装配；AdvancedTaskRoutes 由 AI-27 接入高级折叠与深链。
export { AdvancedTaskRoutes } from './AdvancedTaskRoutes'
export type { AdvancedTaskRoutesProps } from './AdvancedTaskRoutes'
