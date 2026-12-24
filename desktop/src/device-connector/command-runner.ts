/**
 * 设备连接器 · 命令执行器（docs/45 §7.6、§7.11.A/B、§5.2⑧）。
 *
 * 职责：1s 串行轮询待执行命令 → CAS 派发 → 确保会话 → observe 取截屏面 JPEG 回执 /
 * 写类经主进程 WS 直连 `session.ws` 注入动作（不经过内嵌组件）→ 回执终态收敛。
 *
 * 红线：不含任何批量 / 全部执行入口；任何失败都不自动重试；本地审计不落盘、不含文本与截图。
 * 会话注册表（D3）与截屏面（D3）由构造注入，本文件不修改其内部。
 */

import { createHash } from 'node:crypto';
import {
  classifyDeviceError,
  type DeviceConnectorClient,
  type DevicePendingCommand,
  type DeviceReceiptBody,
} from '../client/device';
import type {
  DeviceActionKind,
  DevicePlatform,
  DeviceSessionInfo,
} from './types';
import { RegistryError, type SessionRegistry } from './session-registry';
import { CaptureSurfaceError, createCaptureSurface } from './capture-surface';
import { unsupportedDeviceActionMessage } from './action-policy';

// ---------------------------------------------------------------------------
// 常量（§7.6 / §7.11.A）
// ---------------------------------------------------------------------------

const POLLING_INTERVAL_MS = 1_000;
const FEATURE_UNAVAILABLE_BACKOFF_MS = 30_000;
const WS_TIMEOUT_MS = 5_000;
const SETTLE_DEFAULT_MS = 400;
const SWIPE_SETTLE_EXTRA_MS = 300;
const AUDIT_LIMIT = 50;
const ERROR_MESSAGE_LIMIT = 200;
const WS_MAX_PAYLOAD_BYTES = 1_048_576;
/** PhoneBeam 0.1.17 起单控制端租约：主进程发控制前先 takeover，避免被内嵌页持有租约时 control_rejected。 */
const WS_TAKEOVER_MESSAGE = { type: 'takeover' };

/** §2.3 / 附录 A：15 个合法按键名。 */
const KEY_NAMES = new Set([
  'back', 'home', 'recents', 'power', 'volume_up', 'volume_down', 'mute',
  'enter', 'delete', 'rotate', 'notifications', 'quick_settings', 'keyboard',
  'wake', 'paste',
]);

/** §9.2 凭据 / 支付类文本硬禁区（桌面二次检查；服务端正则为主）。 */
const HARD_FORBIDDEN_RE =
  /支付密码|银行卡|卡号|验证码|校验码|身份证|恢复出厂|抹掉|退出\s*Apple\s*ID|屏幕使用时间密码|锁屏密码/;

/** C0/C1 控制符（保留 \t \n \r），§6.2 text 约束。 */
const CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/;

// ---------------------------------------------------------------------------
// 错误类型
// ---------------------------------------------------------------------------

class RunnerError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'RunnerError';
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// 注入接口（D3 注册表 / 截屏面 / WS / 定时器均可替换供单测）
// ---------------------------------------------------------------------------

/** 截屏面最小投影（与 D3 `CaptureSurface` 同形）。 */
export interface RunnerCaptureSurface {
  capture(format?: 'jpeg' | 'png'): Promise<{
    buffer: Buffer;
    width: number;
    height: number;
    format: 'jpeg' | 'png';
  }>;
  destroy(): void;
}

/** 截屏面工厂：生产用 `createCaptureSurface`；单测注入 fake。 */
export interface RunnerCaptureFactory {
  create(session: DeviceSessionInfo): RunnerCaptureSurface;
}

/** 主进程 WS 最小投影（`ws@8.23.1` 实例结构兼容）。 */
export interface RunnerWebSocket {
  readonly readyState: number;
  on(event: 'open' | 'close' | 'error' | 'message', handler: (...args: unknown[]) => void): void;
  send(data: string): void;
  close(): void;
  terminate(): void;
}

export type RunnerWsFactory = (
  url: string,
  options: { handshakeTimeout: number; maxPayload: number; perMessageDeflate: boolean },
) => RunnerWebSocket;

export interface RunnerTimers {
  setTimeout: (cb: () => void, ms: number) => NodeJS.Timeout;
  clearTimeout: (t: NodeJS.Timeout) => void;
}

export interface DeviceCommandRunnerOptions {
  /** 服务端通道客户端（D4 `client/device.ts`）。 */
  client: DeviceConnectorClient;
  /** 会话注册表（D3）；确保会话存在 / 复用。 */
  registry: SessionRegistry;
  /** 截屏面工厂（可选；缺省包 D3 `createCaptureSurface`）。 */
  captureFactory?: RunnerCaptureFactory;
  /** 本地开关与知情同意读取（可选；缺省视为开启且同意）。 */
  getSettings?: () => { enabled: boolean; aiConsent: boolean };
  /** 轮询间隔，默认 1000ms（§7.11.A）。 */
  pollingIntervalMs?: number;
  /** feature 未启用（409 agent_feature_unavailable）退避，默认 30000ms。 */
  featureUnavailableBackoffMs?: number;
  /** WS 握手 / 发送超时，默认 5000ms。 */
  wsTimeoutMs?: number;
  /** 定时器注入（单测用）。 */
  timers?: RunnerTimers;
  /** WS 工厂注入（单测用）。 */
  wsFactory?: RunnerWsFactory;
}

/** 本地审计条目（内存 ring buffer，最多 50 条；不含文本 / 截图）。 */
export interface RunnerAuditEntry {
  at: number;
  action: string;
  ok: boolean;
  errorCode: string;
}

// ---------------------------------------------------------------------------
// 校验（§6.2 桌面双层校验；服务端为主，这里兜底拒绝非法 payload）
// ---------------------------------------------------------------------------

type ValidationResult =
  | { ok: true; wsMessage: Record<string, unknown> }
  | { ok: false; code: string; message: string };

function invalid(message: string, code = 'device_invalid_args'): ValidationResult {
  return { ok: false, code, message };
}

function finite01(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function validateReason(payload: Record<string, unknown>): ValidationResult | null {
  if (payload.reason !== undefined && typeof payload.reason !== 'string') {
    return invalid('reason 需为字符串。');
  }
  return null;
}

function validateWriteAction(
  kind: DeviceActionKind,
  payload: Record<string, unknown>,
  platform: DevicePlatform,
): ValidationResult {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return invalid('命令载荷不是对象。');
  }
  switch (kind) {
    case 'tap': {
      const allowed = ['x', 'y', 'reason'];
      if (Object.keys(payload).some((k) => !allowed.includes(k))) return invalid('tap 含未知字段。');
      if (!finite01(payload.x) || !finite01(payload.y)) return invalid('tap 坐标需在 0–1 之间。');
      const reasonError = validateReason(payload);
      if (reasonError) return reasonError;
      return { ok: true, wsMessage: { type: 'tap', x: payload.x, y: payload.y } };
    }
    case 'swipe': {
      const allowed = ['x1', 'y1', 'x2', 'y2', 'duration_ms', 'reason'];
      if (Object.keys(payload).some((k) => !allowed.includes(k))) return invalid('swipe 含未知字段。');
      const { x1, y1, x2, y2, duration_ms } = payload;
      if (![x1, y1, x2, y2].every(finite01)) return invalid('swipe 坐标需在 0–1 之间。');
      const duration = typeof duration_ms === 'number' ? duration_ms : NaN;
      if (!Number.isSafeInteger(duration) || duration < 120 || duration > 1500) {
        return invalid('swipe duration_ms 需为 120–1500 整数。');
      }
      if (Math.hypot(Number(x2) - Number(x1), Number(y2) - Number(y1)) <= 0.01) {
        return invalid('swipe 起点与终点距离过小。');
      }
      const reasonError = validateReason(payload);
      if (reasonError) return reasonError;
      return { ok: true, wsMessage: { type: 'swipe', x1, y1, x2, y2, duration_ms: duration } };
    }
    case 'scroll': {
      const allowed = ['x', 'y', 'dx', 'dy', 'reason'];
      if (Object.keys(payload).some((k) => !allowed.includes(k))) return invalid('scroll 含未知字段。');
      const { x, y, dx, dy } = payload;
      if (!finite01(x) || !finite01(y)) return invalid('scroll 坐标需在 0–1 之间。');
      if (![-1, 0, 1].includes(dx as number) || ![-1, 0, 1].includes(dy as number)) {
        return invalid('scroll dx/dy 需为 -1/0/1。');
      }
      if (dx === 0 && dy === 0) return invalid('scroll dx 与 dy 不能同时为 0。');
      const reasonError = validateReason(payload);
      if (reasonError) return reasonError;
      return { ok: true, wsMessage: { type: 'scroll', x, y, dx, dy } };
    }
    case 'text': {
      const allowed = ['text', 'reason'];
      if (Object.keys(payload).some((k) => !allowed.includes(k))) return invalid('text 含未知字段。');
      const text = payload.text;
      if (typeof text !== 'string' || text.length < 1 || text.length > 200) {
        return invalid('text 长度需为 1–200。');
      }
      if (CONTROL_RE.test(text)) return invalid('text 含控制符。');
      if (HARD_FORBIDDEN_RE.test(text)) {
        return invalid('该文本命中设备硬禁区（凭据 / 支付类）。', 'device_hard_forbidden');
      }
      return { ok: true, wsMessage: { type: 'text', text } };
    }
    case 'key': {
      const allowed = ['name', 'repeat', 'reason'];
      if (Object.keys(payload).some((k) => !allowed.includes(k))) return invalid('key 含未知字段。');
      const name = payload.name;
      if (typeof name !== 'string' || !KEY_NAMES.has(name)) return invalid('未知按键名。');
      const unsupported = unsupportedDeviceActionMessage(platform, { type: 'key', name });
      if (unsupported) return invalid(unsupported, 'device_action_not_supported');
      const repeat = payload.repeat;
      if (repeat !== undefined && (typeof repeat !== 'number'
        || !Number.isSafeInteger(repeat) || repeat < 1 || repeat > 3)) {
        return invalid('key repeat 需为 1–3 整数。');
      }
      if (name === 'power' && typeof repeat === 'number' && repeat !== 1) {
        return invalid('power 键仅允许单次。', 'device_hard_forbidden');
      }
      const reasonError = validateReason(payload);
      if (reasonError) return reasonError;
      return { ok: true, wsMessage: { type: 'key', name } };
    }
    default:
      return invalid(`不支持的动作 ${kind}。`);
  }
}

/** 写后稳定等待：swipe = duration_ms + 300ms；tap/key/text/scroll/keyframe = 400ms（§7.6）。 */
function settleMs(kind: DeviceActionKind, message: Record<string, unknown>): number {
  if (kind === 'swipe') {
    const raw = message.duration_ms;
    const duration = typeof raw === 'number' ? raw : NaN;
    return (Number.isFinite(duration) ? duration : SETTLE_DEFAULT_MS) + SWIPE_SETTLE_EXTRA_MS;
  }
  return SETTLE_DEFAULT_MS;
}

// ---------------------------------------------------------------------------
// 回环地址校验（§9.3：本地 WS 无鉴权，只允许连 127.0.0.1 / ::1 / localhost）
// ---------------------------------------------------------------------------

function assertLoopbackWsUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new RunnerError('device_transport_error', 'WS 地址无效。');
  }
  if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new RunnerError('device_transport_error', '仅允许 WS 回环地址。');
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  const loopback = host === 'localhost' || host === '::1' || host === '127.0.0.1' || host === '::ffff:127.0.0.1';
  if (!loopback) {
    throw new RunnerError('device_transport_error', '拒绝连接非回环 WS 地址。');
  }
}

function truncateMessage(message: string): string {
  return message.slice(0, ERROR_MESSAGE_LIMIT);
}

// ---------------------------------------------------------------------------
// 执行器
// ---------------------------------------------------------------------------

const defaultCaptureFactory: RunnerCaptureFactory = {
  create(session) {
    return createCaptureSurface(session);
  },
};

function defaultWsFactory(
  url: string,
  options: { handshakeTimeout: number; maxPayload: number; perMessageDeflate: boolean },
): RunnerWebSocket {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const WebSocket = require('ws');
  return new WebSocket(url, options);
}

/**
 * 命令执行器。由 manager 持有并按本地开关 / 登录态启停；不注册 IPC、不碰渲染器。
 * 轮询串行：单次最多领取 1 条，处理完立刻进入下一轮（§7.11.A）。
 */
export class DeviceCommandRunner {
  private readonly client: DeviceConnectorClient;
  private readonly registry: SessionRegistry;
  private readonly captureFactory: RunnerCaptureFactory;
  private readonly getSettings: () => { enabled: boolean; aiConsent: boolean };
  private readonly timers: RunnerTimers;
  private readonly wsFactory: RunnerWsFactory;
  private readonly pollingIntervalMs: number;
  private readonly featureBackoffMs: number;
  private readonly wsTimeoutMs: number;

  private stopped = false;
  private inFlight = false;
  private loopTimer: NodeJS.Timeout | null = null;
  private readonly activeWs = new Set<RunnerWebSocket>();
  private readonly audit: RunnerAuditEntry[] = [];

  constructor(options: DeviceCommandRunnerOptions) {
    this.client = options.client;
    this.registry = options.registry;
    this.captureFactory = options.captureFactory ?? defaultCaptureFactory;
    this.getSettings = options.getSettings ?? (() => ({ enabled: true, aiConsent: true }));
    this.timers = options.timers ?? {
      setTimeout: (cb, ms) => setTimeout(cb, ms),
      clearTimeout: (t) => clearTimeout(t),
    };
    this.wsFactory = options.wsFactory ?? defaultWsFactory;
    this.pollingIntervalMs = options.pollingIntervalMs ?? POLLING_INTERVAL_MS;
    this.featureBackoffMs = options.featureUnavailableBackoffMs ?? FEATURE_UNAVAILABLE_BACKOFF_MS;
    this.wsTimeoutMs = options.wsTimeoutMs ?? WS_TIMEOUT_MS;
  }

  /** 启动轮询循环（幂等）。 */
  start(): void {
    if (this.loopTimer || this.stopped) return;
    this.scheduleNext();
  }

  /** 停止循环、关闭活跃 WS 引用，避免常驻泄漏。 */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.loopTimer) {
      this.timers.clearTimeout(this.loopTimer);
      this.loopTimer = null;
    }
    for (const ws of this.activeWs) {
      try {
        ws.terminate();
      } catch {
        // 连接可能已关闭，忽略。
      }
    }
    this.activeWs.clear();
  }

  /** 释放资源（与 stop 同语义，供 manager dispose 接线）。 */
  async dispose(): Promise<void> {
    await this.stop();
  }

  /** 最近本地审计（只读副本；不含文本 / 截图）。 */
  getAudit(): RunnerAuditEntry[] {
    return [...this.audit];
  }

  /** 立即处理一条命令（单测 / manager 主动触发用；不经过轮询队列）。 */
  async executeOnce(command: DevicePendingCommand): Promise<void> {
    await this.handleCommand(command);
  }

  // ---- 轮询循环 ----

  private scheduleNext(): void {
    if (this.stopped) return;
    this.loopTimer = this.timers.setTimeout(() => {
      this.loopTimer = null;
      void this.runOnce();
    }, this.pollingIntervalMs);
    this.loopTimer.unref?.();
  }

  private async runOnce(): Promise<void> {
    if (this.stopped || this.inFlight) return;
    if (!this.getSettings().enabled) {
      this.scheduleNext();
      return;
    }
    this.inFlight = true;
    try {
      const { commands } = await this.client.listPendingDeviceCommands();
      if (commands.length > 0) {
        // 串行：单次领 1 条（§7.11.A）；队列其余条目下一轮处理。
        await this.handleCommand(commands[0]);
      }
    } catch (err) {
      const { code } = classifyDeviceError(err);
      this.recordAudit('poll', false, code);
      if (code === 'agent_feature_unavailable') {
        // §7.11.A：feature 关 409 退避 30s。
        await this.sleep(this.featureBackoffMs);
      }
    } finally {
      this.inFlight = false;
      this.scheduleNext();
    }
  }

  private async handleCommand(cmd: DevicePendingCommand): Promise<void> {
    let ok = false;
    let errorCode = '';
    try {
      // CAS 派发（§5.2⑧）：generation 冲突 / 已被其他端领取 → 不执行、不重试。
      const dispatch = await this.client.dispatchDeviceCommand(cmd.id, cmd.generation);
      if (!dispatch.claimed) {
        throw new RunnerError('device_approval_conflict', '命令已被其他端领取。');
      }
      if (cmd.action_kind === 'observe') {
        await this.handleObserve(cmd);
      } else {
        await this.handleWrite(cmd);
      }
      ok = true;
    } catch (err) {
      const mapped = this.classifyRunnerError(err);
      errorCode = mapped.code;
      await this.safeReceipt(cmd.id, this.failureReceipt(mapped.code, mapped.message));
    } finally {
      this.recordAudit(cmd.action_kind, ok, errorCode);
    }
  }

  // ---- observe（截屏面取 JPEG → 回执） ----

  private async handleObserve(cmd: DevicePendingCommand): Promise<void> {
    if (!this.getSettings().aiConsent) {
      await this.safeReceipt(cmd.id, this.failureReceipt(
        'device_policy_denied',
        '未开启 AI 知情同意，不能观察设备画面。',
      ));
      return;
    }
    const session = await this.ensureSessionFromCommand(cmd);
    const started = Date.now();
    const surface = this.captureFactory.create(session);
    let snapshot: { buffer: Buffer; width: number; height: number };
    try {
      const result = await surface.capture('jpeg');
      snapshot = { buffer: result.buffer, width: result.width, height: result.height };
    } catch (err) {
      throw this.captureError(err);
    } finally {
      surface.destroy();
    }
    const rotation = session.rotation ?? 0;
    await this.safeReceipt(cmd.id, {
      ok: true,
      result: {
        width: snapshot.width,
        height: snapshot.height,
        rotation,
        duration_ms: Date.now() - started,
      },
      screenshot_base64: snapshot.buffer.toString('base64'),
      width: snapshot.width,
      height: snapshot.height,
      error_code: '',
      error_message: '',
    });
  }

  // ---- 写类（WS 注入 → 稳定等待 → 可选后快照 sha256 → 回执） ----

  private async handleWrite(cmd: DevicePendingCommand): Promise<void> {
    const validation = validateWriteAction(cmd.action_kind, cmd.payload, cmd.device.platform);
    if (!validation.ok) {
      await this.safeReceipt(cmd.id, this.failureReceipt(validation.code, validation.message));
      return;
    }
    const session = await this.ensureSessionFromCommand(cmd);
    const started = Date.now();
    const ws = await this.openSocket(session.wsUrl);
    let postSha256: string | undefined;
    let controlRejected = '';
    ws.on('message', (data: unknown, isBinary?: unknown) => {
      if (isBinary) return;
      try {
        const raw = typeof data === 'string' ? data : Buffer.isBuffer(data) ? data.toString('utf8') : '';
        const msg = JSON.parse(raw) as { type?: string; message?: string; reason?: string };
        if (msg.type === 'control_rejected') controlRejected = msg.message || msg.reason || 'not_controller';
      } catch {
        // 非 JSON 文本帧忽略。
      }
    });
    try {
      try {
        ws.send(JSON.stringify(WS_TAKEOVER_MESSAGE));
        ws.send(JSON.stringify(validation.wsMessage));
      } catch {
        throw new RunnerError('device_transport_error', 'WS 消息发送失败。');
      }
      await this.sleep(settleMs(cmd.action_kind, validation.wsMessage));
      if (controlRejected) {
        throw new RunnerError('device_action_failed', `设备控制权未获取：${truncateMessage(controlRejected)}`);
      }
      // 写后可选快照（§7.6）：取 JPEG 帧并计算摘要；快照失败不回写 sha256，不阻断已成功的动作。
      postSha256 = await this.capturePostSnapshot(session);
    } finally {
      ws.close();
      this.activeWs.delete(ws);
    }
    await this.safeReceipt(cmd.id, {
      ok: true,
      result: { duration_ms: Date.now() - started, post_snapshot_sha256: postSha256 },
      error_code: '',
      error_message: '',
    });
  }

  /** 写后快照：返回 JPEG 摘要；截屏面不可用时返回 undefined（非致命）。 */
  private async capturePostSnapshot(session: DeviceSessionInfo): Promise<string | undefined> {
    const surface = this.captureFactory.create(session);
    try {
      const snap = await surface.capture('jpeg');
      return createHash('sha256').update(snap.buffer).digest('hex');
    } catch {
      return undefined;
    } finally {
      surface.destroy();
    }
  }

  // ---- 会话 / WS 连接 ----

  private async ensureSession(device: { platform: DevicePlatform; externalId: string }): Promise<DeviceSessionInfo> {
    return this.registry.startSession({ platform: device.platform, externalId: device.externalId });
  }

  private async ensureSessionFromCommand(cmd: DevicePendingCommand): Promise<DeviceSessionInfo> {
    try {
      return await this.ensureSession({ platform: cmd.device.platform, externalId: cmd.device.external_id });
    } catch (err) {
      throw this.registryFailure(err);
    }
  }

  /** 会话启动失败：RegistryError 透传其 device_* 码；其余归 device_runtime_unavailable（§7.6）。 */
  private registryFailure(err: unknown): RunnerError {
    if (err instanceof RegistryError) {
      return new RunnerError(
        err.code.startsWith('device_') ? err.code : 'device_runtime_unavailable',
        err.message,
      );
    }
    return new RunnerError(
      'device_runtime_unavailable',
      err instanceof Error ? err.message : String(err),
    );
  }

  private openSocket(url: string): Promise<RunnerWebSocket> {
    assertLoopbackWsUrl(url);
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = this.wsFactory(url, {
        handshakeTimeout: this.wsTimeoutMs,
        maxPayload: WS_MAX_PAYLOAD_BYTES,
        perMessageDeflate: false,
      });
      const timer = this.timers.setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.terminate(); } catch { /* noop */ }
        reject(new RunnerError('device_timeout', 'WS 连接超时。'));
      }, this.wsTimeoutMs);
      const fail = (code: string, message: string): void => {
        if (settled) return;
        settled = true;
        this.timers.clearTimeout(timer);
        try { ws.terminate(); } catch { /* noop */ }
        reject(new RunnerError(code, message));
      };
      ws.on('open', () => {
        if (settled) return;
        settled = true;
        this.timers.clearTimeout(timer);
        this.activeWs.add(ws);
        resolve(ws);
      });
      ws.on('error', (err: unknown) => fail(
        'device_transport_error',
        err instanceof Error ? err.message : 'WS 连接失败。',
      ));
      ws.on('close', () => {
        this.activeWs.delete(ws);
      });
      // 入站二进制帧 / 状态帧不在执行器解码（§7.6：显示面与截屏面各自消费）。
      ws.on('message', () => undefined);
    });
  }

  // ---- 回执 / 审计 / 错误分类 ----

  private async safeReceipt(commandId: string, body: DeviceReceiptBody): Promise<void> {
    try {
      await this.client.postDeviceCommandReceipt(commandId, body);
    } catch (err) {
      // 回执失败不重试（§7.6）；记审计后不再向上抛。
      this.recordAudit('receipt', false, classifyDeviceError(err).code);
    }
  }

  private failureReceipt(code: string, message: string): DeviceReceiptBody {
    return {
      ok: false,
      result: {},
      error_code: code,
      error_message: truncateMessage(message),
    };
  }

  private captureError(err: unknown): RunnerError {
    if (err instanceof CaptureSurfaceError) {
      // 出帧 / 加载失败按 observe 超时口径（§7.5）；其余归动作失败。
      const code = err.code === 'capture_load_failed' || err.code === 'capture_window_failed'
        || err.code === 'capture_empty'
        ? 'device_timeout'
        : 'device_action_failed';
      return new RunnerError(code, err.message);
    }
    if (err instanceof RunnerError) return err;
    return new RunnerError('device_action_failed', err instanceof Error ? err.message : String(err));
  }

  private classifyRunnerError(err: unknown): { code: string; message: string } {
    if (err instanceof RunnerError) {
      return { code: err.code, message: truncateMessage(err.message) };
    }
    if (err instanceof RegistryError) {
      const code = err.code.startsWith('device_') ? err.code : 'device_runtime_unavailable';
      return { code, message: truncateMessage(err.message) };
    }
    const { code } = classifyDeviceError(err);
    return {
      code,
      message: truncateMessage(err instanceof Error ? err.message : String(err)),
    };
  }

  private recordAudit(action: string, ok: boolean, errorCode: string): void {
    this.audit.push({ at: Date.now(), action, ok, errorCode });
    if (this.audit.length > AUDIT_LIMIT) this.audit.shift();
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => this.timers.setTimeout(resolve, ms));
  }
}

/** 工厂：供 manager / D6 接线，签名稳定。 */
export function createDeviceCommandRunner(options: DeviceCommandRunnerOptions): DeviceCommandRunner {
  return new DeviceCommandRunner(options);
}
