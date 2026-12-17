// DEV-DC02-R0（docs/45 §5.1 / §5.2 / §5.3 / §7.11）：渲染器侧设备连接器服务端客户端。
//
// 目录说明：本文件只放渲染器调用的服务端端点；`/tools/device/*` 属智能体运行循环（工具门），
// 渲染器不调用。设备本机能力（发现 / 会话 / 输入）走 device-bridge.ts 的桌面桥固定意图。
import type { DevicePlatform } from './desktop-presentation'
import { ApiError, del, errorMessage, get, post, rawRequest } from './api'

// ---------------------------------------------------------------------------
// §5.3 错误码总表（19 个码，顺序与规格表一致；字面不得增删改）
// ---------------------------------------------------------------------------

export const DEVICE_ERROR_CODES = [
  'agent_feature_unavailable',
  'device_not_found',
  'device_offline',
  'device_unauthorized',
  'device_grant_missing',
  'device_foreground_busy',
  'device_approval_conflict',
  'device_hard_forbidden',
  'device_scope_denied',
  'device_policy_denied',
  'device_model_no_vision',
  'device_invalid_args',
  'device_budget_exceeded',
  'device_timeout',
  'device_action_failed',
  'device_action_not_supported',
  'device_runtime_unavailable',
  'device_transport_error',
  'device_internal',
] as const

export type DeviceErrorCode = (typeof DEVICE_ERROR_CODES)[number]

/**
 * 中文提示：与 COMPUTER_ERROR_HINTS 同风格——先说发生了什么，再说用户下一步。
 * 每个码都必须有独立文案；不允许共用「未知错误」之类的兜底句（兜底会掩盖真实原因）。
 */
export const DEVICE_ERROR_HINTS: Record<DeviceErrorCode, string> = {
  agent_feature_unavailable: '设备连接器尚未启用，请联系管理员在智能体能力中打开。',
  device_not_found: '设备或记录不存在，可能已被移除。',
  device_offline: '手机未连接或已断开；请检查数据线、解锁屏幕并保持 USB 调试授权后重试。',
  device_unauthorized: '手机尚未授权此电脑：Android 请在手机上点「允许 USB 调试」，iPhone 请点「信任此电脑」。',
  device_grant_missing: '尚未授权任何手机；请先请用户选择设备。',
  device_foreground_busy: '已有设备正在被操作，请先停止它，再选择新的手机。',
  device_approval_conflict: '这次操作的内容或授权版本已变化，请重新生成确认卡后再确认。',
  device_hard_forbidden: '该操作属于设备硬禁区（支付、密码、系统授权、发布等），任何情况下都不会自动执行；请人工处理。',
  device_scope_denied: '当前授权只允许观察，不允许操作；请用户选择「允许操作」后重试。',
  device_policy_denied: '当前身份或设置不允许使用设备连接器（观察者、代访问或未同意截图发送）。',
  device_model_no_vision: '当前模型不能看图，无法在手机上操作；请切换支持看图的模型。',
  device_invalid_args: '请求参数不合法（坐标需 0–1、文本超长或含控制符等）。',
  device_budget_exceeded: '操作次数已达上限（10 分钟 60 次），请稍后再试。',
  device_timeout: '操作超时，无法确认是否已生效；请先人工核对手机画面，不要重复操作。',
  device_action_failed: '动作没有达到预期结果；请重新观察后再决定。',
  device_action_not_supported: '这台手机不支持该操作（例如 iPhone 不支持程序化旋转）。',
  device_runtime_unavailable: '内置手机投屏组件未能启动（可能被系统安全软件拦截或在「设置 → 手机设备」被覆盖）。可在设置页「重新检测」或恢复默认路径后重试。',
  device_transport_error: '本机投屏会话异常；请重试或重新连接手机。',
  device_internal: '设备连接器内部错误；请重新观察，仍失败时人工接管。',
}

/** 已知码返回码值，非 ApiError 或表外码返回空串（调用方据此决定是否走本地文案）。 */
export function deviceErrorCode(error: unknown): DeviceErrorCode | '' {
  if (!(error instanceof ApiError)) return ''
  return (DEVICE_ERROR_CODES as readonly string[]).includes(error.code)
    ? (error.code as DeviceErrorCode)
    : ''
}

/** 已知码给中文下一步提示；表外码不吞——原样透出服务端 message（含请求 ID）。 */
export function deviceErrorHint(error: unknown): string {
  const code = deviceErrorCode(error)
  return code ? DEVICE_ERROR_HINTS[code] : errorMessage(error)
}

/**
 * 按码值取中文提示（供本机意图的 {ok:false, code, message} 结果用，不经过 ApiError）。
 * 表外码返回空串，调用方回落到结果自带的 message——同样不吞错。
 */
export function deviceHintForCode(code: string): string {
  return (DEVICE_ERROR_CODES as readonly string[]).includes(code)
    ? DEVICE_ERROR_HINTS[code as DeviceErrorCode]
    : ''
}

// ---------------------------------------------------------------------------
// 轮询间隔常量（§7.11.A 对照表；不得在各处自定间隔）
// ---------------------------------------------------------------------------

/** 渲染器会话页：目标请求轮询（§7.11.A，1.5s）。 */
export const DEVICE_POLL_TARGET_REQUESTS_MS = 1500
/** 渲染器设备坞：会话租约轮询（§7.11.A，1.5s）。 */
export const DEVICE_POLL_GRANTS_MS = 1500
/** 渲染器设备坞/卡片：命令状态轮询（§7.11.A，1s）。 */
export const DEVICE_POLL_COMMANDS_MS = 1000
/** 主进程发现：活跃间隔（§7.11.A，2s）。 */
export const DEVICE_DISCOVERY_ACTIVE_MS = 2000
/** 主进程发现：空闲间隔（§7.11.A，10s；pollWhileIdle=false 时空闲不轮询）。 */
export const DEVICE_DISCOVERY_IDLE_MS = 10000
/** 主进程：待 ack 租约 + 活跃租约对账（§7.11.A，1.5s）。 */
export const DEVICE_GRANT_RECONCILE_MS = 1500
/** 主进程：待执行命令领取（§7.11.A，1s，串行单次一条）。 */
export const DEVICE_COMMAND_PENDING_MS = 1000
/** 主进程截屏面：出帧判定（§7.11.A，200ms，上限 8s）。 */
export const DEVICE_HEALTH_FRAME_MS = 200

// ---------------------------------------------------------------------------
// 服务端视图（字段与 Go 侧 json tag 一一对应，§5.2）
// ---------------------------------------------------------------------------

/** §5.2② GET /agent/devices 设备项（绝不含 external_id）。 */
export type DeviceView = {
  id: string
  platform: DevicePlatform
  name: string
  short_id: string
  state: string
  online: boolean
  connection: string
  desktop_online: boolean
  last_seen_at: string
  active_grant_id: string | null
  active_grant_scope: 'act' | 'observe' | null
}

/** §5.2③ grantView（不含 external_id、不含 after_event_seq）。 */
export type DeviceGrantView = {
  id: string
  conversation_id: string
  run_id: string
  device_id: string
  device_name: string
  platform: DevicePlatform
  short_id: string
  scope: 'act' | 'observe'
  state: string
  generation: number
  device_ack_pending: boolean
  created_at: string
  expires_at: string
}

/** §5.2④-2 目标请求（DevicePicker 自动弹窗来源）。 */
export type DeviceTargetRequest = {
  id: string
  request_id: string
  run_id: string
  expires_at: string
}

/** §5.2⑨ 能力快照。 */
export type DeviceCapabilities = {
  available: boolean
  reason: string
  device_state: 'connected' | 'none' | 'unknown'
  connected_devices: number
  runtime_state: 'ready' | 'missing' | 'unknown'
  runtime_version: string
  ai_consent: boolean
  vision_required: boolean
  model_vision_ok: boolean
  actions: string[]
  limits: {
    budget_window_seconds: number
    budget_max_commands: number
    grant_max_seconds: number
    observe_deadline_seconds: number
    action_deadline_seconds: number
  }
}

/** §5.2⑦ deviceCommandView（渲染器只读；不含 payload 原文 / approval_hash / request_id）。 */
export type DeviceCommandView = {
  id: string
  card_id: string
  grant_id: string
  action_kind: string
  state: string
  summary: string
  pre_snapshot_id: string | null
  post_snapshot_id: string | null
  error_code: string | null
  error_message: string | null
  result?: { duration_ms: number; post_snapshot_sha256: string }
  created_at: string
  updated_at: string
}

/** §5.2③ 创建租约入参（request_id 同时用于幂等与关闭对应 target_request）。 */
export type CreateDeviceGrantInput = {
  device_id: string
  scope: 'act' | 'observe'
  run_id?: string
  request_id: string
}

/** §5.2⑦ 用户确认入参（不传 grant_id，服务端由卡片取；approval_hash 只进 body、不进 DOM）。 */
export type ConfirmDeviceCommandInput = {
  run_id: string
  request_id: string
  card_id: string
  approval_hash: string
}

/** §5.2④ 桌面待处理 ack 回执体（仅桌面证明；渲染器端点不返回 external_id）。 */
export type DeviceActiveGrantSummary = {
  id: string
  conversation_id: string
  scope: 'act' | 'observe'
  generation: number
  expires_at: string
  device: { external_id: string; platform: DevicePlatform; name: string }
}

// ---------------------------------------------------------------------------
// 服务端接口封装：只用 §5.1 已登记路径，不新增任何批量/脚本入口。
// ---------------------------------------------------------------------------

export const deviceApi = {
  /** GET /agent/devices：本人可见设备（不含 external_id）。 */
  listDevices() {
    return get<{ devices: DeviceView[] }>('/agent/devices')
  },
  /** GET /agent/device/capabilities：能力快照（available/reason/vision_required/model_vision_ok 等）。 */
  capabilities() {
    return get<DeviceCapabilities>('/agent/device/capabilities')
  },
  /** POST /agent/conversations/{id}/device-grants：新建 pending 租约（202）。 */
  createGrant(conversationId: string, input: CreateDeviceGrantInput) {
    return post<{ grant: DeviceGrantView }>(`/agent/conversations/${conversationId}/device-grants`, input)
  },
  /** GET /agent/conversations/{id}/device-grants：列会话租约（设备坞轮询）。 */
  listGrants(conversationId: string) {
    return get<{ grants: DeviceGrantView[] }>(
      `/agent/conversations/${conversationId}/device-grants`,
    )
  },
  /** DELETE /agent/device-grants/{id}：撤销租约（→revoking，幂等）。 */
  revokeGrant(grantId: string) {
    return del<{ grant: DeviceGrantView }>(`/agent/device-grants/${grantId}`)
  },
  /** POST /agent/device-grants/{id}/handoff：人工接管（同撤销语义，写审计 device_handoff）。 */
  handoffGrant(grantId: string) {
    return post<{ grant: DeviceGrantView }>(`/agent/device-grants/${grantId}/handoff`, {})
  },
  /** GET /agent/conversations/{id}/device-target-requests?state=pending：待选设备请求。 */
  listPendingTargetRequests(conversationId: string) {
    return get<{ requests: DeviceTargetRequest[] }>(
      `/agent/conversations/${conversationId}/device-target-requests?state=pending`,
    )
  },
  /** POST /agent/device-target-requests/{id}/dismiss：pending→cancelled，幂等。 */
  dismissTargetRequest(id: string) {
    return post<void>(`/agent/device-target-requests/${id}/dismiss`, {})
  },
  /** GET /agent/device-grants/pending：桌面待 ack 租约与活跃租约对账（桌面证明通道，渲染器不调用）。 */
  listPendingGrants() {
    return get<{ grants: DeviceGrantView[]; active_grants: DeviceActiveGrantSummary[] }>(
      '/agent/device-grants/pending',
    )
  },
  /** POST /agent/device-grants/{id}/device-ack：pending→active / revoking→revoked（桌面证明通道）。 */
  ackDeviceGrant(id: string, ack: 'active' | 'revoked', generation: number, errorCode = '') {
    return post<unknown>(`/agent/device-grants/${id}/device-ack`, { ack, generation, error_code: errorCode })
  },
  /** POST /agent/device/commands：以 card_id+approval_hash 入队写命令（202，同 request_id 幂等）。 */
  confirmCommand(input: ConfirmDeviceCommandInput) {
    return post<{ command: DeviceCommandView }>('/agent/device/commands', input)
  },
  /** POST /agent/device/cards/{cardId}/cancel：卡 pending→cancelled，不建命令；已消费卡 409。 */
  cancelCommandCard(cardId: string) {
    return post<void>(`/agent/device/cards/${cardId}/cancel`, {})
  },
  /** GET /agent/device/commands?conversation_id=…&limit=50：命令视图（不含 payload/哈希/request_id）。 */
  listCommands(conversationId: string, limit = 50) {
    return get<{ commands: DeviceCommandView[] }>(
      `/agent/device/commands?conversation_id=${encodeURIComponent(conversationId)}&limit=${limit}`,
    )
  },
}

/**
 * 拉取私有截图快照：带鉴权（credentials include + CSRF）请求
 * `GET /agent/device/snapshots/{id}`，返回 Blob；objectURL 由调用方在组件卸载时 revoke。
 */
export async function fetchDeviceSnapshot(id: string): Promise<Blob> {
  const response = await rawRequest('GET', `/agent/device/snapshots/${encodeURIComponent(id)}`)
  return response.blob()
}
