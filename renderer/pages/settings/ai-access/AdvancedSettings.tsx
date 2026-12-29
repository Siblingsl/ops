import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Button, Card, CardHeader, Notice, roleReadOnlyHint } from '@/components/ui'
import type { WorkspaceRole } from '@/lib/types'
import { LimitCard } from './LimitCard'
import { SamplingCard } from './SamplingCard'
import { WeeklyDraftCard } from './WeeklyDraftCard'

// AI-25（B05b，docs/53 §4.19、§6.3 Q7=A/D-279；docs/52 §4.9、§5.2 B05b、§5.4）：
// 高级 AI 设置折叠容器，聚合：采样温度、每日 token 上限只读摘要（唯一编辑在 /settings/budget）、
// 每周复盘草稿、供应商价格/币种/上下文窗口说明（按供应商计，仅提供编辑入口，不复制供应商表单）、
// 提示词模板跳转 /settings/prompts。
//
// 折叠与挂载：默认 collapsed，未展开时不挂载三张带 useQuery 的重表单卡；
// defaultOpen 供父容器显式展开，focus="advanced" 支持 /settings/models?focus=advanced 深链展开（AI-27 装配）。
// 权限：owner 可写采样/周报；editor/viewer 只读并沿用 roleReadOnlyHint；LimitCard 对所有角色均为摘要+跳转。

export interface AdvancedSettingsProps {
  /** 初始是否展开（默认 false）。 */
  defaultOpen?: boolean
  /** 深链 focus 参数；值为 advanced 时自动展开。 */
  focus?: string | null
  /** 当前工作区角色；不传时按 owner 可写的旧页面行为处理（AI-27 装配时传入）。 */
  role?: WorkspaceRole | null
  /** 显式只读（优先于 role 推导）。 */
  readOnly?: boolean
  /** 只读原因文案；缺省按角色取 roleReadOnlyHint。 */
  roleReadOnlyHint?: string
  /** 注入预算页跳转（测试/宿主）；缺省 navigate('/settings/budget')。 */
  onGoBudget?: () => void
  /** 注入提示词模板跳转；缺省由 Link 客户端导航到 /settings/prompts。 */
  onGoPrompts?: () => void
  /** 编辑供应商回调（打开供应商编辑弹窗/定位 suppliers 区）；缺省跳 /settings/models?focus=providers。 */
  onEditProvider?: (providerId?: string) => void
}

export function AdvancedSettings({
  defaultOpen = false,
  focus = null,
  role = null,
  readOnly,
  roleReadOnlyHint: hintProp,
  onGoBudget,
  onGoPrompts,
  onEditProvider,
}: AdvancedSettingsProps) {
  const navigate = useNavigate()
  const [open, setOpen] = useState<boolean>(() => defaultOpen === true || focus === 'advanced')

  // 深链参数在挂载后到达（如页内导航）时也能展开；不强制在用户手动收起后重新展开。
  useEffect(() => {
    if (focus === 'advanced') setOpen(true)
  }, [focus])

  const roleLocked = role != null && role !== 'owner'
  const locked = readOnly === true || roleLocked
  const resolvedHint = hintProp
    ?? (locked ? (role === 'viewer' ? roleReadOnlyHint.writer : roleReadOnlyHint.owner) : undefined)

  const editProvider = () => {
    if (onEditProvider) onEditProvider()
    else navigate('/settings/models?focus=providers')
  }

  return (
    <section data-testid="ai-access-settings" aria-label="高级 AI 设置" className="space-y-4">
      <div data-testid="ai-access-advanced" className="overflow-hidden rounded-xl border border-mist-200/80 bg-white shadow-card">
        <button
          type="button"
          data-testid="ai-access-advanced-toggle"
          aria-expanded={open}
          aria-controls="ai-access-advanced-panel"
          onClick={() => setOpen((v) => !v)}
          className="flex w-full items-center justify-between gap-3 px-5 py-4 text-left transition-colors hover:bg-mist-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink-400"
        >
          <span className="min-w-0">
            <span className="block text-sm font-semibold text-mist-900">高级 AI 设置</span>
            <span className="mt-0.5 block text-xs text-mist-500">采样温度、每日 token 上限摘要、每周复盘草稿，以及供应商价格与提示词模板入口</span>
          </span>
          <span aria-hidden="true" className="shrink-0 text-mist-400">{open ? '▾' : '▸'}</span>
        </button>

        {open && (
          <div id="ai-access-advanced-panel" data-testid="ai-access-advanced-panel" className="space-y-4 border-t border-mist-100 bg-mist-50/40 p-4 sm:p-5">
            {locked && resolvedHint && (
              <Notice tone="ink" data-testid="ai-access-advanced-readonly-hint">{resolvedHint}</Notice>
            )}

            <SamplingCard readOnly={locked} readOnlyHint={resolvedHint} />

            <LimitCard onGoBudget={onGoBudget} />

            <WeeklyDraftCard readOnly={locked} readOnlyHint={resolvedHint} />

            <Card data-testid="ai-access-provider-pricing">
              <CardHeader
                title="单价 / 币种 / 上下文窗口"
                desc="价格、计价币种与上下文窗口按供应商（AI 服务）维护，属于供应商级配置；本期不下沉到单个模型（Q5=A，零迁移）。"
              />
              <div className="space-y-4 p-5">
                <p className="rounded-lg bg-mist-50 px-3 py-2.5 text-xs leading-relaxed text-mist-600" data-testid="ai-access-provider-pricing-note">
                  <span className="mr-1 inline-flex items-center rounded bg-ink-50 px-1.5 py-px font-medium text-ink-700">按供应商计</span>
                  以下字段在供应商编辑弹窗中维护；本区域只做说明与入口，不复制供应商表单。
                </p>
                <dl className="grid grid-cols-1 gap-3 text-xs sm:grid-cols-3">
                  <div className="rounded-lg bg-mist-50 px-3 py-2">
                    <dt className="text-mist-400">供应商单价</dt>
                    <dd className="mt-0.5 font-medium text-mist-700">输入 / 输出 token 价格，按供应商填写</dd>
                  </div>
                  <div className="rounded-lg bg-mist-50 px-3 py-2">
                    <dt className="text-mist-400">计价币种</dt>
                    <dd className="mt-0.5 font-medium text-mist-700">供应商账单币种（如 CNY / USD）</dd>
                  </div>
                  <div className="rounded-lg bg-mist-50 px-3 py-2">
                    <dt className="text-mist-400">上下文窗口</dt>
                    <dd className="mt-0.5 font-medium text-mist-700">该供应商模型支持的最大上下文 token 数</dd>
                  </div>
                </dl>
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-mist-100 pt-3">
                  <p className="text-xs text-mist-500">需要修改价格、币种或上下文窗口时，请编辑对应 AI 服务（供应商）。</p>
                  <Button
                    size="sm"
                    variant="outline"
                    data-testid="ai-access-provider-edit"
                    disabled={locked}
                    disabledHint={resolvedHint}
                    onClick={editProvider}
                  >
                    编辑供应商价格与上下文
                  </Button>
                </div>
              </div>
            </Card>

            <Card data-testid="ai-access-prompts-card">
              <CardHeader title="提示词模板" desc="提示词模板与 A/B 测试入口在「提示词模板」页统一维护，本区域仅提供跳转，不复制模板编辑表单。" />
              <div className="flex flex-wrap items-center justify-between gap-2 p-5">
                <p className="text-xs text-mist-500">模板正文、默认值与 A/B 测试集合保持不变。</p>
                {onGoPrompts ? (
                  <Button size="sm" variant="outline" data-testid="ai-access-prompts-link" onClick={onGoPrompts}>打开提示词模板</Button>
                ) : (
                  <Link
                    to="/settings/prompts"
                    data-testid="ai-access-prompts-link"
                    className="inline-flex h-7 items-center justify-center whitespace-nowrap rounded-md border border-ink-300 px-3 text-sm font-medium text-ink-700 transition-colors hover:bg-ink-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ink-400"
                  >
                    打开提示词模板
                  </Link>
                )}
              </div>
            </Card>
          </div>
        )}
      </div>
    </section>
  )
}
