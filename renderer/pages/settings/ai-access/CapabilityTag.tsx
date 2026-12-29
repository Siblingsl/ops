// CapabilityTag shows one model's tool-calling / vision self-test state (D-117, 16 文档第 7.2 节第 3 项).
import { CAPABILITY_STATUS_TEXT, type CapabilityStatus } from './capability'

// AI-26：显式 4 态配色沿用桌面蓝色盘（ink 蓝 / mist 浅底 / 语义红仅用于失败），不引入新品牌色。
const STATUS_CLS: Record<CapabilityStatus, string> = {
  available: 'bg-ink-50 text-ink-700',
  unavailable: 'bg-red-50 text-danger',
  untested: 'bg-mist-100 text-mist-400',
  failed: 'bg-mist-100 text-danger',
}

interface CapabilityTagProps {
  label: string
  /** 旧 props：true 通过 / false 未通过 / null|undefined 未测试，行为保持不变。 */
  ok?: boolean | null
  /** AI-26 additive：显式 4 态；传入后优先于 ok 渲染中文状态。 */
  status?: CapabilityStatus
  /** AI-26 additive：悬停/aria 补充摘要（中文，不泄露英文 key）。 */
  detail?: string | null
  ariaLabel?: string
  testId?: string
}

export function CapabilityTag({ label, ok, status, detail, ariaLabel, testId }: CapabilityTagProps) {
  if (status) {
    const stateText = CAPABILITY_STATUS_TEXT[status]
    const title = detail ? `${label}：${stateText}（${detail}）` : `${label}：${stateText}`
    return (
      <span
        data-testid={testId}
        role="status"
        aria-label={ariaLabel ?? title}
        title={title}
        className={`whitespace-nowrap rounded px-1 text-xs ${STATUS_CLS[status]}`}
      >
        {label}·{stateText}
      </span>
    )
  }
  // 旧调用方（ProviderCard/ThreeSlotCard）路径：文案、class、title 逐字保留。
  const state = ok === true ? '通过' : ok === false ? '未通过' : '未测试'
  const cls = ok === true ? 'bg-ink-50 text-ink-700' : ok === false ? 'bg-mist-100 text-danger' : 'bg-mist-100 text-mist-400'
  const title = `${label}：${state}`
  return (
    <span
      data-testid={testId}
      aria-label={ariaLabel ?? title}
      title={title}
      className={`whitespace-nowrap rounded px-1 text-xs ${cls}`}
    >
      {label}·{state}
    </span>
  )
}

// AI-20：纯函数已搬至 capability.ts，保留转出以兼容既有引用习惯。
export { usableSummary } from './capability'
