import { useQuery } from '@tanstack/react-query'
import { useNavigate } from 'react-router-dom'
import { Badge, Button, Card, CardHeader } from '@/components/ui'
import { get } from '@/lib/api'
import type { AILimit } from '@/lib/types'

// AI-25（B05b / §6.3 Q7=A，D-279）：每日 token 上限唯一编辑位置保留在 /settings/budget
// （DesktopPanels.tsx::BudgetSettings，AI-29 负责去重）。本卡只只读展示启用状态与每日 token 摘要，
// 并提供跳转按钮；不得再出现可编辑 input/switch，也不再直接 PUT /settings ai_limit。
export interface LimitCardProps {
  /** 测试/宿主注入跳转；缺省使用 react-router 导航到 /settings/budget。 */
  onGoBudget?: () => void
}

export function LimitCard({ onGoBudget }: LimitCardProps = {}) {
  const navigate = useNavigate()
  // 与 BudgetSettings 共用 ['settings'] queryKey，保存后由其 invalidate 双向刷新。
  const { data } = useQuery({ queryKey: ['settings'], queryFn: () => get<{ ai_limit: AILimit }>('/settings') })
  const limit = data?.ai_limit ?? null
  if (!limit) return null
  const goBudget = () => {
    if (onGoBudget) onGoBudget()
    else navigate('/settings/budget')
  }
  return (
    <Card data-testid="ai-access-limit-card">
      <CardHeader title="每日 token 上限" desc="达到上限后，当天的 AI 功能暂停，写作、检查和推送不受影响。"
        action={<span data-testid="ai-access-limit-status"><Badge tone={limit.enabled ? 'green' : 'gray'}>{limit.enabled ? '已启用' : '未启用'}</Badge></span>} />
      <div className="space-y-4 p-5">
        {limit.enabled ? (
          <p className="rounded-lg bg-mist-50 px-3 py-2.5 text-xs leading-relaxed text-mist-600" data-testid="ai-access-limit-summary">
            当前每日上限为 <span className="font-semibold text-mist-800">{limit.daily_tokens}</span> token / 天；次日 00:00 重置。达到 80% / 100% 时会在通知与任务中心提示，不会阻断手动操作。
          </p>
        ) : (
          <p className="rounded-lg bg-mist-50 px-3 py-2.5 text-xs leading-relaxed text-mist-500" data-testid="ai-access-limit-summary">
            当前未启用每日上限；开启后可设置工作区每天可用的 token 总量。
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-mist-100 pt-3">
          <p className="text-xs text-mist-500">每日 token 上限的唯一编辑位置在「AI 用量与成本」页（/settings/budget），此处仅展示摘要。</p>
          <Button size="sm" variant="outline" data-testid="ai-access-limit-goto-budget" onClick={goBudget}>去 AI 用量与成本设置</Button>
        </div>
      </div>
    </Card>
  )
}
