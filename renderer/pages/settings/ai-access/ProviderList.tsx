import { Cpu, Plus, Zap } from 'lucide-react'
import { Button, Card, CardHeader, Empty } from '@/components/ui'
import type { Me, Provider } from '@/lib/types'
import { ProviderCard } from './ProviderCard'

// AI-20 纯拆分：原 Models.tsx 顶部供应商列表标题、空态（含「配置前先确认」卡）与供应商卡片网格。
interface ProviderListProps {
  list: Provider[]
  isOwner: boolean
  me: Me | undefined
  testingId: string | null
  selfTestingId: string | null
  onQuickSetup: () => void
  onAdd: () => void
  onEdit: (p: Provider) => void
  onDelete: (p: Provider) => void
  onToggle: (p: Provider) => void
  onTest: (p: Provider) => void
  onSelfTest: (p: Provider) => void
}

export function ProviderList({
  list, isOwner, me, testingId, selfTestingId,
  onQuickSetup, onAdd, onEdit, onDelete, onToggle, onTest, onSelfTest,
}: ProviderListProps) {
  return (
    <>
      {list.length > 0 && <div className="flex flex-wrap items-end justify-between gap-2 border-t border-mist-100 pt-4">
        <div>
          <h2 className="text-base font-semibold text-mist-900">模型供应商</h2>
          <p className="mt-0.5 text-xs text-mist-500">每张卡片对应一个 OpenAI 兼容接口；模型名与能力自检结果按供应商展示。</p>
        </div>
        <span className="text-xs text-mist-500">{list.length} 个供应商 · {list.reduce((count, provider) => count + provider.models.length, 0)} 个模型</span>
      </div>}
      {list.length === 0 ? (
        <>
          <Card>
            <Empty icon={<Cpu className="size-5" />} title="还没有配置模型" desc="没有模型时 AI 按钮不可用，写作、检查和推送不受影响。快速配置只需选供应商、填一次密钥，按用途填模型名。"
              action={isOwner ? <div className="flex flex-wrap items-center justify-center gap-2">
                <Button variant="primary" icon={<Zap className="size-4" />} onClick={onQuickSetup}>快速配置</Button>
                <Button icon={<Plus className="size-4" />} onClick={onAdd}>手动添加</Button>
              </div> : undefined} />
          </Card>
          <Card className="@container">
            <CardHeader title="配置前先确认" desc="服务器执行要求接口可从公网访问；本机执行适合 Ollama、LM Studio 与回环地址。" />
            <div className="grid grid-cols-1 gap-3 p-5 sm:grid-cols-3">
              <div className="rounded-lg bg-mist-50 px-3 py-2.5">
                <div className="text-xs text-mist-500">推荐接口</div>
                <div className="mt-0.5 text-sm font-medium text-mist-800">OpenAI 兼容 /v1</div>
              </div>
              <div className="rounded-lg bg-mist-50 px-3 py-2.5">
                <div className="text-xs text-mist-500">必填</div>
                <div className="mt-0.5 text-sm font-medium text-mist-800">地址 · 密钥 · 模型名</div>
              </div>
              <div className="rounded-lg bg-mist-50 px-3 py-2.5">
                <div className="text-xs text-mist-500">保存后</div>
                <div className="mt-0.5 text-sm font-medium text-mist-800">先自检再套用槽位</div>
              </div>
            </div>
          </Card>
        </>
      ) : (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {list.map((p) => (
            <ProviderCard key={p.id} provider={p} isOwner={isOwner} me={me}
              testing={testingId === p.id} selfTesting={selfTestingId === p.id}
              onEdit={onEdit} onDelete={onDelete} onToggle={onToggle} onTest={onTest} onSelfTest={onSelfTest} />
          ))}
        </div>
      )}
    </>
  )
}
