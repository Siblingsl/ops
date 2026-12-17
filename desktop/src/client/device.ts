/**
 * 设备连接器 · 桌面 → 服务端通道（docs/45 §7.11.B、§5.2⑧）。
 *
 * 全部请求走既有桌面设备证明通道（与 `platformSignedCall` 同形的签名请求适配）；
 * 路径、body 字段名与主文档契约逐字对齐，不自创同义名。
 *
 * 本文件不含轮询循环、会话管理或 WS 注入（分别归 manager / command-runner）。
 */

import type {
  DeviceActionKind,
  DeviceConnection,
  DevicePlatform,
  DeviceState,
} from '../device-connector/types';

// ---------------------------------------------------------------------------
// 错误类型与 §5.3 错误码映射
// ---------------------------------------------------------------------------

/** §5.3 全部设备错误码（与服务端 deviceErrorHTTPStatus 对齐；客户端只做投影与透传）。 */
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
] as const;

export type DeviceErrorCode = typeof DEVICE_ERROR_CODES[number];

/** 已知错误码 → HTTP 状态（§5.3 表；未知按 500）。 */
const DEVICE_ERROR_HTTP_STATUS: Record<string, number> = {
  agent_feature_unavailable: 409,
  device_not_found: 404,
  device_offline: 409,
  device_unauthorized: 409,
  device_grant_missing: 409,
  device_foreground_busy: 409,
  device_approval_conflict: 409,
  device_hard_forbidden: 403,
  device_scope_denied: 403,
  device_policy_denied: 403,
  device_model_no_vision: 409,
  device_invalid_args: 422,
  device_budget_exceeded: 429,
  device_timeout: 409,
  device_action_failed: 409,
  device_action_not_supported: 422,
  device_runtime_unavailable: 409,
  device_transport_error: 502,
  device_internal: 500,
};

/** 设备通道错误：保留服务端错误码与 HTTP 状态，供执行器分类回执。 */
export class DeviceConnectorError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(code: string, message: string, httpStatus: number) {
    super(message || '设备连接器请求失败。');
    this.name = 'DeviceConnectorError';
    this.code = code || 'device_internal';
    this.httpStatus = httpStatus || (DEVICE_ERROR_HTTP_STATUS[this.code] ?? 500);
  }
}

/**
 * 把通道适配层抛出的错误归一化为 `{ code, httpStatus }`。
 * 优先识别 `DeviceConnectorError`；其次解析 `code: message` 形态（APIError.Error()）；
 * 无法识别时落 `device_internal`，HTTP 状态取 0（本地/网络错误）。
 */
export function classifyDeviceError(error: unknown): { code: string; httpStatus: number } {
  if (error instanceof DeviceConnectorError) {
    return { code: error.code, httpStatus: error.httpStatus };
  }
  if (error instanceof Error) {
    const match = /^([a-z][a-z0-9_]+):/.exec(error.message);
    if (match && DEVICE_ERROR_HTTP_STATUS[match[1]] !== undefined) {
      return { code: match[1], httpStatus: DEVICE_ERROR_HTTP_STATUS[match[1]] };
    }
  }
  return { code: 'device_internal', httpStatus: 0 };
}

// ---------------------------------------------------------------------------
// 通道适配（由既有 DesktopClient 的签名请求能力注入）
// ---------------------------------------------------------------------------

/**
 * 签名请求适配：与 `DesktopClient.platformSignedCall(operation, method, path, body, extraHeaders)`
 * 同形。GET/HEAD 不携带 body；路径为去掉 `/api/v1` 前缀的相对路径（与既有平台签名规则一致）。
 */
export type DeviceGatewayRequest = (
  operation: string,
  method: 'GET' | 'POST',
  pathName: string,
  body: unknown,
  extraHeaders?: Record<string, string>,
) => Promise<unknown>;

// ---------------------------------------------------------------------------
// 请求 / 响应类型（§5.2 ①④⑧）
// ---------------------------------------------------------------------------

/** §5.2① sync 运行时段。 */
export interface DeviceSyncRuntimeBody {
  name: string;
  version: string;
  available: boolean;
  source: string;
  ai_consent: boolean;
}

/** §5.2① sync 设备条目。 */
export interface DeviceSyncDeviceBody {
  platform: DevicePlatform;
  external_id: string;
  name: string;
  state: DeviceState;
  connection: DeviceConnection;
  os_version?: string;
}

/** §5.2① sync 请求体。 */
export interface DeviceSyncBody {
  runtime: DeviceSyncRuntimeBody;
  devices: DeviceSyncDeviceBody[];
}

/** §5.2④ 待处理租约视图（含 external_id，仅桌面证明通道可见）。 */
export interface DeviceGrantPendingView {
  id: string;
  conversation_id: string;
  run_id: string;
  device_id: string;
  scope: 'act' | 'observe';
  state: 'pending' | 'revoking' | 'active' | 'revoked' | 'expired';
  generation: number;
  device_ack_pending: boolean;
  expires_at: string;
  device: { external_id: string; platform: DevicePlatform; name: string };
}

/** §5.2④ 活跃租约视图（active_grants）。 */
export interface DeviceActiveGrantView {
  id: string;
  conversation_id: string;
  scope: 'act' | 'observe';
  generation: number;
  expires_at: string;
  device: { external_id: string; platform: DevicePlatform; name: string };
}

/** §5.2④ `GET /agent/device-grants/pending` 响应。 */
export interface DeviceGrantsPendingResult {
  grants: DeviceGrantPendingView[];
  active_grants: DeviceActiveGrantView[];
}

/** §5.2⑧ 待执行命令（pending 队列条目）。 */
export interface DevicePendingCommand {
  id: string;
  grant_id: string;
  run_id: string;
  action_kind: DeviceActionKind;
  payload: Record<string, unknown>;
  deadline_at: string;
  generation: number;
  device: {
    external_id: string;
    platform: DevicePlatform;
    name: string;
    short_id?: string;
    device_id?: string;
  };
}

/** §5.2⑧ dispatch 响应。 */
export interface DeviceDispatchGrant {
  id: string;
  scope: 'act' | 'observe';
  generation: number;
  conversation_id: string;
}

/** §5.2⑧ dispatch 响应命令段。 */
export interface DeviceDispatchCommand {
  id: string;
  action_kind: DeviceActionKind;
  payload: Record<string, unknown>;
  deadline_at: string;
  device_external_id: string;
  platform: DevicePlatform;
  device_id: string;
}

export interface DeviceDispatchResult {
  command: DeviceDispatchCommand;
  grant: DeviceDispatchGrant;
  claimed: boolean;
}

/** §5.2⑧ 回执请求体（observe 成功带 `screenshot_base64`；图片为 base64 JSON 字段，非 multipart）。 */
export interface DeviceReceiptBody {
  ok: boolean;
  result: {
    duration_ms?: number;
    post_snapshot_sha256?: string;
    width?: number;
    height?: number;
    rotation?: number;
  };
  screenshot_base64?: string;
  width?: number;
  height?: number;
  error_code: string;
  error_message: string;
}

/** §5.2④-2 会话目标请求视图。 */
export interface DeviceTargetRequestView {
  id: string;
  request_id: string;
  run_id: string;
  expires_at: string;
}

// ---------------------------------------------------------------------------
// 通道客户端（§7.11.B 六个函数 + 目标请求只读查询）
// ---------------------------------------------------------------------------

/**
 * 设备连接器桌面通道。方法名 / URL / body 字段严格按主文档 §7.11.B：
 * - `syncDeviceConnectors`      POST /api/v1/desktop/device-connectors/sync
 * - `listPendingDeviceGrants`   GET  /api/v1/agent/device-grants/pending
 * - `ackDeviceGrant`            POST /api/v1/agent/device-grants/{id}/device-ack
 * - `listPendingDeviceCommands` GET  /api/v1/agent/device/commands/pending
 * - `dispatchDeviceCommand`     POST /api/v1/agent/device/commands/{id}/dispatch
 * - `postDeviceCommandReceipt`  POST /api/v1/agent/device/commands/{id}/receipt
 * - `listConversationTargetRequests` GET /api/v1/agent/conversations/{id}/device-target-requests
 */
export class DeviceConnectorClient {
  constructor(private readonly gateway: DeviceGatewayRequest) {}

  /** §5.2① 上报运行时与设备列表（服务端 upsert + 在线刷新）。 */
  async syncDeviceConnectors(body: DeviceSyncBody): Promise<{ ok: boolean; devices: number; server_time: string }> {
    const payload = await this.gateway(
      'device.connector.sync',
      'POST',
      '/desktop/device-connectors/sync',
      body,
    );
    return asRecord(payload) as { ok: boolean; devices: number; server_time: string };
  }

  /** §5.2④ 本桌面待 ack 租约与活跃租约对账数据。 */
  async listPendingDeviceGrants(): Promise<DeviceGrantsPendingResult> {
    const payload = await this.gateway(
      'device.grants.pending',
      'GET',
      '/agent/device-grants/pending',
      undefined,
    );
    const root = asRecord(payload);
    return {
      grants: asArray(root.grants) as DeviceGrantPendingView[],
      active_grants: asArray(root.active_grants) as DeviceActiveGrantView[],
    };
  }

  /** §5.2④ 租约确认：`ack=active`（会话已启动）或 `ack=revoked`（启动失败 / 撤销）。 */
  async ackDeviceGrant(
    id: string,
    ack: 'active' | 'revoked',
    generation: number,
    errorCode = '',
  ): Promise<{ id: string; state: string; generation: number }> {
    const payload = await this.gateway(
      'device.grants.ack',
      'POST',
      `/agent/device-grants/${encodeURIComponent(id)}/device-ack`,
      { ack, generation, error_code: errorCode },
    );
    return asRecord(payload) as { id: string; state: string; generation: number };
  }

  /** §5.2⑧ 领取待执行命令（queued 未过期，仅本桌面设备）。 */
  async listPendingDeviceCommands(): Promise<{ commands: DevicePendingCommand[] }> {
    const payload = await this.gateway(
      'device.commands.pending',
      'GET',
      '/agent/device/commands/pending',
      undefined,
    );
    const root = asRecord(payload);
    return { commands: asArray(root.commands) as DevicePendingCommand[] };
  }

  /** §5.2⑧ CAS 派发：`generation` 不匹配 / 过期由服务端 409 拒绝。 */
  async dispatchDeviceCommand(id: string, generation: number): Promise<DeviceDispatchResult> {
    const payload = await this.gateway(
      'device.commands.dispatch',
      'POST',
      `/agent/device/commands/${encodeURIComponent(id)}/dispatch`,
      { generation },
    );
    return asRecord(payload) as unknown as DeviceDispatchResult;
  }

  /** §5.2⑧ 回执：终态收敛；失败由服务端置 failed，不自动重试。 */
  async postDeviceCommandReceipt(id: string, body: DeviceReceiptBody): Promise<{ command: unknown; snapshot_id: string | null }> {
    const payload = await this.gateway(
      'device.commands.receipt',
      'POST',
      `/agent/device/commands/${encodeURIComponent(id)}/receipt`,
      body,
    );
    const root = asRecord(payload);
    return {
      command: root.command ?? null,
      snapshot_id: typeof root.snapshot_id === 'string' ? root.snapshot_id : null,
    };
  }

  /** §5.2④-2 会话目标请求（只读；默认 state=pending）。 */
  async listConversationTargetRequests(
    conversationId: string,
    state = 'pending',
  ): Promise<{ requests: DeviceTargetRequestView[] }> {
    const query = state ? `?state=${encodeURIComponent(state)}` : '';
    const payload = await this.gateway(
      'device.target-requests.list',
      'GET',
      `/agent/conversations/${encodeURIComponent(conversationId)}/device-target-requests${query}`,
      undefined,
    );
    const root = asRecord(payload);
    return { requests: asArray(root.requests) as DeviceTargetRequestView[] };
  }
}

// ---------------------------------------------------------------------------
// 内部小工具
// ---------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
