// 桌面主进程对线上 API 错误的结构化、可安全透传封装。
// 只保留稳定错误码、服务端用户文案与白名单字段；不保存原始响应体、路径或堆栈。
const SAFE_CODE = /^[a-z][a-z0-9_]{0,63}$/;
const COOLDOWN_CODE = 'platform_target_cooldown';

export class DesktopAPIError extends Error {
  readonly status: number;
  readonly code: string;
  readonly userSafe = true as const;
  readonly nextAllowedAt?: string;

  constructor(code: string, message: string, status: number, nextAllowedAt?: string) {
    super(message);
    this.name = 'DesktopAPIError';
    this.code = code;
    this.status = status;
    this.nextAllowedAt = nextAllowedAt;
  }
}

function normalizeNextAllowedAt(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > 40) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
}

export function desktopApiErrorFromPayload(payload: unknown, status: number): DesktopAPIError {
  const envelope = payload && typeof payload === 'object' && 'error' in payload
    ? (payload as { error?: unknown }).error
    : undefined;
  const error = envelope && typeof envelope === 'object' ? envelope as Record<string, unknown> : undefined;
  const rawCode = typeof error?.code === 'string' && SAFE_CODE.test(error.code) ? error.code : 'api_error';
  const rawMessage = typeof error?.message === 'string' && error.message.trim()
    ? error.message.trim().slice(0, 300)
    : `线上服务请求失败（HTTP ${status}）。`;
  const detail = error?.detail && typeof error.detail === 'object' ? error.detail as Record<string, unknown> : undefined;
  const nextAllowedAt = rawCode === COOLDOWN_CODE ? normalizeNextAllowedAt(detail?.next_allowed_at) : undefined;
  return new DesktopAPIError(rawCode, rawMessage, status, nextAllowedAt);
}