// W26：平台指标刷新 429 platform_target_cooldown 的本地提示与逐项冷却态。
// 只读服务端已返回的安全错误码与 next_allowed_at（UTC ISO）；不改冷却规则、不伪造剩余时间。
export const PLATFORM_COOLDOWN_CODE = 'platform_target_cooldown'
export const PLATFORM_COOLDOWN_FALLBACK = '同一作品的手动指标刷新至少间隔 15 分钟，请稍后再试。'

export function isPlatformTargetCooldown(error: unknown): boolean {
  return !!error && typeof error === 'object' && (error as { code?: unknown }).code === PLATFORM_COOLDOWN_CODE
}

export function cooldownDeadline(error: unknown): number | null {
  if (!isPlatformTargetCooldown(error)) return null
  const raw = (error as { nextAllowedAt?: unknown }).nextAllowedAt
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 40) return null
  const ms = Date.parse(raw)
  return Number.isFinite(ms) && ms > 0 ? ms : null
}

export function formatPlatformCooldown(deadlineMs: number | null, now = Date.now()): string {
  if (deadlineMs === null) return PLATFORM_COOLDOWN_FALLBACK
  if (deadlineMs <= now) return '该作品的 15 分钟指标刷新冷却已结束，可再次刷新。'
  const minutes = Math.max(1, Math.ceil((deadlineMs - now) / 60_000))
  const deadline = new Date(deadlineMs)
  const clock = `${String(deadline.getHours()).padStart(2, '0')}:${String(deadline.getMinutes()).padStart(2, '0')}`
  return `该作品指标刷新冷却中（同一作品至少间隔 15 分钟），约 ${minutes} 分钟后可再次刷新（${clock}）。`
}

export function platformCooldownMessage(error: unknown, now = Date.now()): string {
  return formatPlatformCooldown(cooldownDeadline(error), now)
}