import { CheckCircle2, CircleAlert, MinusCircle, XCircle } from 'lucide-react'
import { Dialog } from '@/components/dialog'
import { Badge, Button, Notice } from '@/components/ui'
import type { SelfTestResult } from './types'
import { CapabilityTag } from './CapabilityTag'
import {
  APPLY_ROLE_VISION,
  APPLY_ROLE_WRITING,
  buildSelfTestViewModel,
  resolveRoleApply,
  type CapabilityProbeView,
} from './capability'

// AI-26：旧桌面 5 布尔在无 probes 回退视图中的中文标签（不向用户暴露英文 key）。
const LEGACY_BOOL_LABELS: Record<string, string> = {
  text_ok: '文本',
  json_ok: 'JSON',
  tools_ok: '工具调用',
  vision_ok: '看图',
  image_gen_ok: '图片生成',
}

const LEGACY_STRING_LABELS: { key: 'chat' | 'tools' | 'vision'; label: string }[] = [
  { key: 'chat', label: '对话摘要' },
  { key: 'tools', label: '工具调用摘要' },
  { key: 'vision', label: '看图摘要' },
]

export interface SelfTestDialogProps {
  result: SelfTestResult
  onClose: () => void
  /** AI-26 additive：model_capability.detail 原始值（对象或 JSON 字符串），缺省时回退 result.results。 */
  detail?: unknown
  /** AI-26 additive：套用角色回调所需供应商 ID（由 AI-27 装配传入）。 */
  providerId?: string
  /** AI-26 additive：覆盖回调使用的模型名，默认取 result.model。 */
  model?: string
  /** AI-26 additive：viewer 只读；禁用套用按钮并展示原因。 */
  readOnly?: boolean
  /** AI-26 additive：显式角色写权限（owner/editor 由装配层判定）；false 时禁用套用。 */
  canApplyRole?: boolean
  roleReadOnlyHint?: string
  /**
   * AI-26 additive：显式「用于角色」回调。仅触发回调，弹窗自身不调用任何写路由接口；
   * 不传时不渲染套用区域。
   */
  onApplyRole?: (role: string, providerId: string, model: string) => void
}

export function SelfTestDialog({
  result,
  onClose,
  detail,
  providerId,
  model,
  readOnly,
  canApplyRole,
  roleReadOnlyHint,
  onApplyRole,
}: SelfTestDialogProps) {
  const vm = buildSelfTestViewModel({ result, detail })
  const actions = resolveRoleApply({
    flags: vm.flags,
    hasCallback: typeof onApplyRole === 'function',
    readOnly,
    canApplyRole,
    readOnlyHint: roleReadOnlyHint,
  })
  const modelName = model ?? result.model
  const pid = providerId ?? ''

  const icon = (p: CapabilityProbeView) => p.skipped
    ? <MinusCircle className="size-4 text-mist-400" aria-label="已跳过" />
    : p.ok
      ? <CheckCircle2 className="size-4 text-ink-600" aria-label="通过" />
      : <XCircle className="size-4 text-danger" aria-label="未通过" />

  // 仅把点击转交给显式回调；不发起 PUT /model-routes 等任何写入。
  const handleApply = (role: string) => {
    if (role === APPLY_ROLE_WRITING && !actions.writing.enabled) return
    if (role === APPLY_ROLE_VISION && !actions.vision.enabled) return
    onApplyRole?.(role, pid, modelName)
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title="供应商能力自检"
      ariaLabel="供应商能力自检详情"
      desc={`模型 ${modelName} · ${vm.summary || result.summary}`}
      width="max-w-xl"
    >
      <Notice tone="ink" icon={<CircleAlert className="size-4" />} data-testid="ai-access-selftest-criteria">
        {vm.criteriaText}
      </Notice>

      {/* OPT-A01：三槽位只关心对话/工具/看图；桌面核心为文本/JSON；核心项单独置顶。 */}
      <div
        className="mb-3 mt-3 grid grid-cols-3 gap-2"
        data-testid="ai-access-selftest-core"
        role="list"
        aria-label="核心能力判定"
      >
        {vm.core.map((c) => (
          <div
            key={c.key}
            role="listitem"
            data-testid={`ai-access-selftest-core-${c.key}`}
            className={`rounded-lg border px-3 py-2 text-xs ${
              c.ok === null
                ? 'border-mist-200 bg-mist-50 text-mist-500'
                : c.ok
                  ? 'border-ink-100 bg-ink-50 text-ink-700'
                  : 'border-red-100 bg-red-50 text-danger'
            }`}
          >
            <div className="font-medium">{c.label}</div>
            <div>{c.ok === null ? '未测' : c.ok ? 'PASS' : 'FAIL'}</div>
          </div>
        ))}
      </div>

      {vm.hasProbes ? (
        <div
          data-testid="ai-access-selftest-probes"
          role="list"
          aria-label="自检探针明细"
          className="divide-y divide-mist-100 rounded-lg border border-mist-100"
        >
          {vm.probes.map((p) => (
            <div
              key={p.key}
              role="listitem"
              data-testid={`ai-access-selftest-probe-${p.key}`}
              className="flex items-start gap-3 px-4 py-3"
            >
              <div className="mt-0.5">{icon(p)}</div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-mist-800">
                  <span>{p.label}</span>
                  {p.skipped && <Badge>已跳过</Badge>}
                  {!p.skipped && <span className="font-mono text-xs text-mist-400">{p.latency_ms} ms</span>}
                </div>
                <p className={p.ok || p.skipped ? 'mt-0.5 text-xs text-mist-500' : 'mt-0.5 text-xs text-danger'}>{p.detail}</p>
              </div>
            </div>
          ))}
        </div>
      ) : (
        // 旧 detail（服务器字符串摘要 / 桌面 5 布尔 map）无 probes 时回退原摘要渲染，不崩。
        <div
          data-testid="ai-access-selftest-legacy"
          className="space-y-2 rounded-lg border border-mist-100 bg-mist-50/60 px-4 py-3 text-xs text-mist-600"
        >
          <p data-testid="ai-access-selftest-legacy-summary">{vm.summary || '暂无逐项探针结果，以下为旧版自检摘要。'}</p>
          {LEGACY_STRING_LABELS.map(({ key, label }) => vm.legacyStrings[key]
            ? (
              <p key={key} data-testid={`ai-access-selftest-legacy-${key}`}>
                <span className="font-medium text-mist-700">{label}：</span>
                {vm.legacyStrings[key]}
              </p>
            )
            : null)}
          {Object.keys(vm.legacyBools).length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {Object.entries(vm.legacyBools).map(([key, ok]) => (
                <CapabilityTag key={key} label={LEGACY_BOOL_LABELS[key] ?? '能力'} ok={ok} />
              ))}
            </div>
          )}
          {vm.legacyText && <p className="break-all text-mist-400">{vm.legacyText}</p>}
        </div>
      )}

      {onApplyRole && (
        <div
          data-testid="ai-access-apply-roles"
          role="group"
          aria-label="把自检通过的能力套用为角色路由（需显式确认）"
          className="mt-3 rounded-lg border border-ink-100 bg-ink-50/60 p-3"
        >
          <div className="text-xs font-medium text-ink-800">套用角色（仅触发选择，确认后才写入路由）</div>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="primary"
              data-testid="ai-access-apply-writing"
              disabled={!actions.writing.enabled}
              title={actions.writing.reason ?? '工具调用自检通过，可用于写作与对话'}
              onClick={() => handleApply(APPLY_ROLE_WRITING)}
            >
              用于写作与对话
            </Button>
            <Button
              size="sm"
              variant="primary"
              data-testid="ai-access-apply-vision"
              disabled={!actions.vision.enabled}
              title={actions.vision.reason ?? '看图自检通过，可用于视觉识图'}
              onClick={() => handleApply(APPLY_ROLE_VISION)}
            >
              用于视觉识图
            </Button>
          </div>
          {(actions.writing.reason || actions.vision.reason) && (
            <p className="mt-2 text-xs text-mist-500" data-testid="ai-access-apply-hint" role="note">
              {actions.writing.reason ?? actions.vision.reason}
            </p>
          )}
        </div>
      )}

      <Notice tone="ink" icon={<CircleAlert className="size-4" />}>
        自检直接调用供应商接口，会产生少量 token 与出图费用；调用不计入用量统计和质量看板。
      </Notice>
    </Dialog>
  )
}
