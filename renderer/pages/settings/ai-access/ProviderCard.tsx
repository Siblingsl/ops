import { Activity, CheckCircle2, Cpu, Pencil, Plug, Trash2, XCircle } from 'lucide-react'
import { Badge, Button, Card, IconButton, Switch } from '@/components/ui'
import { currencySymbol, fmtTime } from '@/lib/format'
import type { Me, Provider } from '@/lib/types'
import { CapabilityTag } from './CapabilityTag'
import { usableSummary } from './capability'

// AI-20 纯拆分：原 Models.tsx 供应商卡片（含能力结论行、熔断展示、自检/测试/启停/编辑/删除），DOM 与行为不变。
interface ProviderCardProps {
  provider: Provider
  isOwner: boolean
  me: Me | undefined
  testing: boolean
  selfTesting: boolean
  onEdit: (p: Provider) => void
  onDelete: (p: Provider) => void
  onToggle: (p: Provider) => void
  onTest: (p: Provider) => void
  onSelfTest: (p: Provider) => void
}

export function ProviderCard({
  provider: p, isOwner, me, testing, selfTesting,
  onEdit, onDelete, onToggle, onTest, onSelfTest,
}: ProviderCardProps) {
  return (
    <Card className="group p-5">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-ink-50 text-ink-600"><Cpu className="size-4.5" /></div>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="min-w-0 break-words text-base font-semibold leading-snug text-mist-900">{p.name}</span>
            {p.status === 'disabled' && <Badge>已停用</Badge>}
            {p.status === 'active' && p.circuit_state === 'closed' && <Badge tone="green">运行中</Badge>}
            {p.status === 'active' && p.circuit_state === 'half_open' && <Badge tone="gamboge">等待恢复探测</Badge>}
            {p.status === 'active' && p.circuit_state === 'open' && <Badge tone="red">熔断中</Badge>}
            <Badge>{p.models.length} 个模型</Badge>
          </div>
          <div className="mt-0.5 truncate font-mono text-xs text-mist-500" title={p.base_url}>{p.base_url}</div>
        </div>
        {isOwner && (
          <div className="flex shrink-0 opacity-0 transition group-hover:opacity-100">
            <IconButton label="编辑" onClick={() => onEdit(p)}><Pencil className="size-3.5" /></IconButton>
            <IconButton label="删除" className="hover:text-danger" onClick={() => onDelete(p)}><Trash2 className="size-3.5" /></IconButton>
          </div>
        )}
      </div>
      {p.status === 'active' && p.circuit_state === 'open' && <p className="mt-2 text-xs text-danger">供应商暂不可用，约 {p.retry_after_seconds} 秒后恢复</p>}
      <div className="mt-3 space-y-1.5">
        {p.models.map((m) => {
          const cap = p.capabilities?.find((c) => c.model === m)
          const usable = usableSummary(cap, p.last_test_ok)
          return (
            // 结论行单独占一行：窄卡片里把长句塞进能力标签同一行会把「未测试」拆成两行。
            <div key={m} data-testid="model-usable-row" className="rounded border border-mist-200 bg-white px-2 py-1.5">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="min-w-0 break-all font-mono text-xs leading-snug text-mist-700" title={m}>{m}</span>
                <CapabilityTag label="工具调用" ok={cap?.tools_ok} />
                <CapabilityTag label="看图" ok={cap?.vision_ok} />
              </div>
              {/* ST-04：直接给结论，不用用户自己解读标签。 */}
              <div data-testid="model-usable" className={`mt-1 text-xs leading-snug ${usable.warn ? 'text-gamboge-700' : 'text-ink-600'}`}>{usable.text}</div>
            </div>
          )
        })}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-mist-100 pt-3 text-xs">
        <span className="font-mono text-mist-400">{p.key_mask}</span>
        {(p.input_price_micros_per_1k != null || p.price_per_1k_prompt != null) && (
          <span className="text-mist-400">
            {currencySymbol(p.price_currency)}{p.input_price_micros_per_1k != null ? p.input_price_micros_per_1k / 1000000 : p.price_per_1k_prompt} / 千 token
          </span>
        )}
        {p.last_test_at && (p.last_test_ok ? <span className="flex items-center gap-1 text-ink-600"><CheckCircle2 className="size-3.5" />{fmtTime(p.last_test_at)} 测试通过</span>
          : <span className="flex items-center gap-1 text-danger" title={p.last_test_result}><XCircle className="size-3.5" />测试失败</span>)}
        {(isOwner || me?.role === 'editor') && (
          <div className="ml-auto flex items-center gap-2">
            {isOwner && <Switch checked={p.status === 'active'} onChange={() => onToggle(p)} label="启用" />}
            <Button size="sm" variant="ghost" icon={<Activity className="size-3.5" />} loading={selfTesting}
              onClick={() => onSelfTest(p)} title="探测对话、JSON、流式、出图、联网搜索、工具调用与看图能力">自检</Button>
            {(isOwner || me?.role === 'editor') && <Button size="sm" variant="ghost" icon={<Plug className="size-3.5" />} loading={testing} onClick={() => onTest(p)}>测试</Button>}
          </div>
        )}
      </div>
      {p.last_test_ok === false && <p className="mt-2 rounded bg-orange-50 px-2 py-1.5 text-xs text-orange-800">{p.last_test_result}</p>}
    </Card>
  )
}
