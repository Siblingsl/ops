/**
 * 设备连接器编排管理器（docs/45 §7.3 / §7.8 / §7.11 / §8.10；DEV-DC02-D5）。
 *
 * 单一 DeviceManager 编排：
 *  - 设置读取 / 更新（开关变更立即生效：停 / 启发现轮询与会话）；
 *  - 发现轮询：活跃 2s / 空闲 10s（`pollWhileIdle=false` 时空闲不轮询）；
 *    `listDevices` 6s 超时串行；失败保留上次结果并记错误标记，不上报 external_id；
 *  - 设备列表合并：本地发现 + 服务端已连接（服务端匹配由渲染器按 short_id 完成）；
 *  - sync 上报：设备清单或运行时 / 同意状态变化才上报（§7.11.A 节流口径）；
 *  - 租约对账：1.5s 轮询；新 pending → 找本地设备起会话 → ack active；
 *    revoking → 销毁截屏面 → ack revoked；`active_grants` diff 释放不再活跃会话；
 *  - 会话 start / stop / release / state（viewerId 引用计数，幂等复用）；
 *  - 本地审计队列（脱敏：不记 text 原文 / UDID / serial / 截图）；
 *  - 许可信息、runtime status 缓存；app 退出 dispose 清理全部会话与截屏面。
 *
 * 不做：不注册 IPC（归 DEV-DC04-D6）；不实现命令 pending 轮询（归 DEV-DC04-D4）；
 * 不写设置原生页。所有网络 / 传输 / 设置 / 时钟依赖均可经工厂注入，便于单测。
 */

import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import {
  type DeviceInputAction,
  type DevicePlatform,
  type DeviceSessionInfo,
  type DeviceSettings,
  type DeviceSummary,
  type DeviceTransport,
  type RuntimeStatus,
} from './types';
import { DeviceSettingsStore, qualityParams } from './settings-store';
import {
  SessionRegistry,
  createSessionRegistry,
  type RegistrySessionState,
} from './session-registry';
import {
  getLicenseInfo,
  runRuntimeCheck,
  type LicenseInfo,
  type RuntimeCheckResult,
} from './runtime-check';
import { createCaptureSurface, type CaptureSurface } from './capture-surface';
import { unsupportedDeviceActionMessage } from './action-policy';

// ---- 轮询与节流常量（§7.11.A，冻结值） ----

const DISCOVERY_ACTIVE_MS = 2000;
const DISCOVERY_IDLE_MS = 10000;
const GRANT_POLL_MS = 1500;
// 心跳保活：服务端以「最近 sync ≤20s」判定桌面在线（deviceDesktopSyncMaxAge）；
// 设备清单无变化时也须定期重报，否则 App 启动 20s 后建租约恒 409 device_offline（DEV-DC06 D-6）。
const SYNC_KEEPALIVE_MS = 8000;
const ACTIVE_WINDOW_MS = 60_000;
const LIST_TIMEOUT_MS = 6000;
const GRANT_BACKOFF_MAX_MS = 10_000;
const AUDIT_RING_LIMIT = 50;
const AUDIT_EXPOSE_LIMIT = 10;
const MAX_SYNC_DEVICES = 20;

// ---- 服务端通道契约（D4 `client/device.ts` 实现；manager 仅依赖此抽象） ----

/** 租约设备（桌面待处理端点回传；含 external_id，仅限本机对账，不外发 UI / 日志）。 */
export interface DeviceGrantDevice {
  external_id: string;
  platform: DevicePlatform;
  name: string;
}

/** 待 ack 租约记录（§5.2④ grantView 投影）。 */
export interface PendingGrantRecord {
  id: string;
  conversation_id: string;
  run_id: string | null;
  device_id: string;
  device_name: string;
  platform: DevicePlatform;
  short_id: string;
  scope: 'act' | 'observe';
  state: 'pending' | 'revoking';
  generation: number;
  device_ack_pending: boolean;
  created_at: string;
  expires_at: string;
  device?: DeviceGrantDevice;
}

/** 活动租约记录（§5.2④ `active_grants` 元素）。 */
export interface ActiveGrantRecord {
  id: string;
  conversation_id: string;
  scope: 'act' | 'observe';
  generation: number;
  expires_at: string;
  device: DeviceGrantDevice;
}

/** `GET /agent/device-grants/pending` 响应投影（§5.2④）。 */
export interface DevicePendingGrantsResponse {
  grants: PendingGrantRecord[];
  active_grants: ActiveGrantRecord[];
}

/** sync 上报设备元素（§5.2①）。 */
export interface DeviceSyncDevice {
  platform: DevicePlatform;
  external_id: string;
  name: string;
  state: string;
  connection: string;
  os_version: string;
}

/** sync 上报体（§5.2①）。 */
export interface DeviceSyncBody {
  runtime: {
    name: string;
    version: string;
    available: boolean;
    source: string;
    ai_consent: boolean;
  };
  devices: DeviceSyncDevice[];
}

/**
 * 服务端通道抽象（D4 `desktop/src/client/device.ts` 实现，§7.11.B）。
 * manager 不直接 `desktopGet/Post`，便于单测注入 fake。
 */
export interface DeviceServerChannel {
  syncDeviceConnectors(body: DeviceSyncBody): Promise<unknown>;
  listPendingDeviceGrants(): Promise<DevicePendingGrantsResponse>;
  ackDeviceGrant(
    id: string,
    ack: 'active' | 'revoked',
    generation: number,
    errorCode?: string,
  ): Promise<unknown>;
}

// ---- 审计条目（脱敏） ----

/** 本地审计条目（§7.8 `deviceLocalAudit`；不含文本 / serial / UDID / 截图）。 */
export interface DeviceAuditEntry {
  at: number;
  action: string;
  ok: boolean;
  errorCode: string;
}

// ---- 设备键掩码（§7.8） ----

function sha256Hex(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

/** `deviceKey = sha256(platform + ':' + externalId)` 前 16 位 hex（本机不透明键）。 */
export function deviceKeyOf(platform: DevicePlatform, externalId: string): string {
  return sha256Hex(`${platform}:${externalId}`).slice(0, 16);
}

/** `maskedId` = 同串 sha256 前 8 位 hex，与服务端 `short_id` 对齐。 */
export function maskedIdOf(platform: DevicePlatform, externalId: string): string {
  return sha256Hex(`${platform}:${externalId}`).slice(0, 8);
}

/** 对外设备视图（掩码后；渲染器不拿完整 serial / UDID）。 */
export interface MaskedDevice {
  deviceKey: string;
  platform: DevicePlatform;
  name: string;
  maskedId: string;
  state: DeviceSummary['state'];
  connection: DeviceSummary['connection'];
}

// ---- 输入动作白名单（§6.2 桌面侧双层校验；无 reason） ----

const KEY_NAMES = new Set([
  'home',
  'back',
  'recents',
  'power',
  'volume_up',
  'volume_down',
  'mute',
  'rotate',
  'notifications',
  'quick_settings',
  'keyboard',
  'wake',
  'paste',
  'enter',
  'delete',
]);

function inUnitRange(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

/** 校验兜底输入动作；返回错误码（§7.8 `device_invalid_args`）。 */
export function validateDeviceAction(action: unknown): string | null {
  if (typeof action !== 'object' || action === null) return 'device_invalid_args';
  const a = action as DeviceInputAction;
  switch (a.type) {
    case 'tap':
      if (!inUnitRange(a.x) || !inUnitRange(a.y)) return 'device_invalid_args';
      return null;
    case 'swipe':
      if (
        !inUnitRange(a.x1) || !inUnitRange(a.y1) || !inUnitRange(a.x2) || !inUnitRange(a.y2)
      ) {
        return 'device_invalid_args';
      }
      if (
        !Number.isInteger(a.duration_ms) || a.duration_ms < 120 || a.duration_ms > 1500
      ) {
        return 'device_invalid_args';
      }
      return null;
    case 'scroll':
      if (!inUnitRange(a.x) || !inUnitRange(a.y)) return 'device_invalid_args';
      if (![-1, 0, 1].includes(a.dx) || ![-1, 0, 1].includes(a.dy)) return 'device_invalid_args';
      if (a.dx === 0 && a.dy === 0) return 'device_invalid_args';
      return null;
    case 'text':
      if (typeof a.text !== 'string' || a.text.length < 1 || a.text.length > 200) {
        return 'device_invalid_args';
      }
      return null;
    case 'key':
      if (typeof a.name !== 'string' || !KEY_NAMES.has(a.name)) return 'device_invalid_args';
      return null;
    case 'keyframe':
      return null;
    default:
      return 'device_invalid_args';
  }
}

// ---- 管理器工厂选项 ----

export interface DeviceConnectorManagerOptions {
  /** 传输抽象（生产用 PhoneBeamTransport；测试注入 fake）。 */
  transport: DeviceTransport;
  /** 设置仓（测试可注入临时目录内存替身）。 */
  settings?: DeviceSettingsStore;
  /** 会话注册表（测试可注入）。 */
  registry?: SessionRegistry;
  /** 服务端通道（缺省时跳过网络，便于离线单测）。 */
  channel?: DeviceServerChannel;
  /** 可注入定时器 / 时钟（测试用假时钟；缺省 node:timers）。 */
  timers?: {
    setTimeout: (cb: () => void, ms: number) => NodeJS.Timeout;
    clearTimeout: (t: NodeJS.Timeout) => void;
    now?: () => number;
  };
  /** 是否已登录（§7.11.A 租约轮询启停条件）；缺省视为已登录。 */
  isAuthenticated?: () => boolean;
  /**
   * 兜底 iframe 路径的 WS 发送器（D4 command-runner 接线；§7.4.5 / §7.11.C）。
   * 缺省时 `sendInput` 返回 `device_invalid_args`，不直连 WS。
   */
  inputSender?: (sessionId: string, action: DeviceInputAction) => Promise<void>;
  /** 手动截图保存对话框（D6 注入 Electron `dialog.showSaveDialog`）。 */
  saveDialog?: (defaultName: string) => Promise<{ canceled: boolean; filePath: string }>;
  /** 运行时 exe 选择对话框（D6 注入 `dialog.showOpenDialog`）。 */
  pickExeDialog?: () => Promise<string | undefined>;
  /** 截屏面工厂（测试注入 fake；生产用 `createCaptureSurface`）。 */
  captureSurfaceFactory?: (session: DeviceSessionInfo) => CaptureSurface;
  /** 初始 runtime 缓存（测试注入；缺省按需自检）。 */
  runtimeCache?: RuntimeCheckResult;
}

type ManagerEvent = 'session-state' | 'devices-changed' | 'runtime-changed';

/**
 * 设备连接器编排管理器。持有 transport / settings / registry / runtime-check，
 * 对上（D6 IPC）暴露结构化 `{ok, ...}` 结果，对下编排会话、发现、租约对账与审计。
 */
export class DeviceConnectorManager extends EventEmitter {
  private readonly transport: DeviceTransport;
  private readonly settingsStore: DeviceSettingsStore;
  private readonly registry: SessionRegistry;
  private readonly channel: DeviceServerChannel | undefined;
  private readonly timers: NonNullable<DeviceConnectorManagerOptions['timers']>;
  private readonly isAuthenticated: () => boolean;
  private readonly inputSender: DeviceConnectorManagerOptions['inputSender'];
  private readonly saveDialog: DeviceConnectorManagerOptions['saveDialog'];
  private readonly pickExeDialog: DeviceConnectorManagerOptions['pickExeDialog'];
  private readonly captureSurfaceFactory: (session: DeviceSessionInfo) => CaptureSurface;

  private audit: DeviceAuditEntry[] = [];
  private lastDevices: DeviceSummary[] = [];
  private lastRuntimeKey = '';
  /** 最近一次成功上报到服务端的快照签名；失败不推进，保证登录/网络恢复后能补报。 */
  private lastSyncKey = '';
  private lastActivityAt = 0;
  private discoveryTimer: NodeJS.Timeout | null = null;
  private syncTimer: NodeJS.Timeout | null = null;
  private grantTimer: NodeJS.Timeout | null = null;
  private lastRuntime: RuntimeStatus | null = null;
  private grantBackoffMs = GRANT_POLL_MS;
  private activeGrants = new Map<string, ActiveGrantRecord>();
  /** 本轮对账刚 ack active 的租约；不参与“消失”diff（服务端 active_grants 下一轮才回带）。 */
  private ackedActiveThisRound = new Set<string>();
  private surfaces = new Map<string, CaptureSurface>();
  private runtimeCache: RuntimeCheckResult | null;
  private disposed = false;

  constructor(options: DeviceConnectorManagerOptions) {
    super();
    this.transport = options.transport;
    this.settingsStore = options.settings ?? new DeviceSettingsStore();
    this.registry =
      options.registry ?? createSessionRegistry({ transport: this.transport });
    this.channel = options.channel;
    this.timers = options.timers ?? {
      setTimeout: (cb, ms) => setTimeout(cb, ms),
      clearTimeout: (t) => clearTimeout(t),
    };
    this.isAuthenticated = options.isAuthenticated ?? (() => true);
    this.inputSender = options.inputSender;
    this.saveDialog = options.saveDialog;
    this.pickExeDialog = options.pickExeDialog;
    this.captureSurfaceFactory =
      options.captureSurfaceFactory ?? ((session) => createCaptureSurface(session));
    this.runtimeCache = options.runtimeCache ?? null;

    this.registry.on('session-state', (payload) => this.emit('session-state', payload));
  }

  // ---- 生命周期 ----

  /** 启动编排（主进程构造后调用；仅当本地开关开启时挂轮询）。 */
  start(): void {
    if (this.disposed) return;
    if (this.settingsStore.getSettings().enabled) {
      this.scheduleDiscovery();
      this.scheduleGrant();
      this.scheduleSyncKeepalive();
    }
  }

  /** 应用退出 / 资源释放：清理全部会话与截屏面，停止定时器。 */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    if (this.discoveryTimer) this.timers.clearTimeout(this.discoveryTimer);
    if (this.syncTimer) this.timers.clearTimeout(this.syncTimer);
    if (this.grantTimer) this.timers.clearTimeout(this.grantTimer);
    this.discoveryTimer = null;
    this.syncTimer = null;
    this.grantTimer = null;
    for (const surface of this.surfaces.values()) {
      try {
        surface.destroy();
      } catch {
        // 退出链路吞错。
      }
    }
    this.surfaces.clear();
    this.activeGrants.clear();
    await this.registry.dispose();
    this.removeAllListeners();
  }

  // ---- 设置 ----

  getSettings(): DeviceSettings {
    return this.settingsStore.getSettings();
  }

  /**
   * 更新设置（白名单键校验归 settings-store）。开关变更立即生效：
   * `enabled=true` 启动发现 / 租约轮询；`enabled=false` 停止全部轮询与会话。
   */
  setSettings(
    raw: unknown,
  ): { ok: boolean; settings: DeviceSettings; rejected: string[] } {
    const before = this.settingsStore.getSettings();
    const result = this.settingsStore.updateSettings(raw);
    const after = result.settings;
    this.runtimeCache = null;
    this.recordAudit('settings_update', true, '');

    if (after.enabled && !before.enabled) {
      this.scheduleDiscovery();
      this.scheduleGrant();
      this.scheduleSyncKeepalive();
    } else if (after.enabled && after.aiConsent !== before.aiConsent) {
      // 知情同意变化需立即重同步到服务端，否则首次授权会因服务端仍是旧的 ai_consent=false 被 403。
      void this.listDevices();
    } else if (!after.enabled && before.enabled) {
      this.stopPolling();
      void this.registry.dispose();
      for (const surface of this.surfaces.values()) {
        try {
          surface.destroy();
        } catch {
          // 忽略。
        }
      }
      this.surfaces.clear();
      this.activeGrants.clear();
    }
    return { ok: result.rejected.length === 0, settings: after, rejected: result.rejected };
  }

  // ---- 运行时自检（缓存） ----

  /** 读取 runtime 自检结果；`force=true` 重新自检。 */
  async runtimeStatus(force = false): Promise<RuntimeCheckResult> {
    if (this.runtimeCache && !force) return this.runtimeCache;
    const settings = this.settingsStore.getSettings();
    const result = await runRuntimeCheck({
      overrideExe: settings.exePath || undefined,
      licenseAcknowledged: settings.aiConsent,
    });
    this.runtimeCache = result;
    this.lastActivityAt = this.now();
    this.emit('runtime-changed', result);
    return result;
  }

  // ---- 设备发现与列表 ----

  /** 掩码设备列表（本地发现；服务端已连接由渲染器按 short_id 合并）。 */
  async listDevices(): Promise<MaskedDevice[]> {
    this.lastActivityAt = this.now();
    let devices: DeviceSummary[];
    try {
      devices = await this.withListTimeout(this.transport.listDevices());
      await this.applyDevices(devices);
    } catch {
      // 失败保留上次结果 + 错误标记（§7.2）；不抛给渲染器列表调用。
      devices = this.lastDevices;
      this.recordAudit('discover', false, 'device_list_timeout');
    }
    return devices.map((d) => ({
      deviceKey: deviceKeyOf(d.platform, d.externalId),
      platform: d.platform,
      name: d.name,
      maskedId: maskedIdOf(d.platform, d.externalId),
      state: d.state,
      connection: d.connection,
    }));
  }

  /** 本地设备按 deviceKey 解析（只读；不回传 externalId）。 */
  private findLocalDevice(deviceKey: string): DeviceSummary | null {
    return (
      this.lastDevices.find((d) => deviceKeyOf(d.platform, d.externalId) === deviceKey) ??
      null
    );
  }

  // ---- 会话编排 ----

  /**
   * 幂等启动 / 复用会话：同设备复用同一 sessionId，调用方 webContents 计入 viewers。
   * 返回 embedUrl / wsUrl / healthUrl 等（§7.8 `deviceStartSession`）。
   */
  async startSession(
    deviceKey: string,
    opts?: { maxSize?: number; fps?: number; bitRate?: number },
    webContentsId?: number,
  ): Promise<
    | {
        ok: true;
        sessionId: string;
        embedUrl: string;
        wsUrl: string;
        healthUrl: string;
        platform: DevicePlatform;
        name: string;
        embedMode: DeviceSettings['embedMode'];
      }
    | { ok: false; code: string; message: string }
  > {
    const device = this.findLocalDevice(deviceKey);
    if (!device) {
      return { ok: false, code: 'device_local_not_found', message: '未在本机找到该设备。' };
    }
    this.lastActivityAt = this.now();
    const settings = this.settingsStore.getSettings();
    const quality = qualityParams(settings.quality);
    const startOpts = {
      maxSize: opts?.maxSize ?? quality.maxSize,
      fps: opts?.fps ?? quality.fps,
      bitRate: opts?.bitRate ?? quality.bitRate,
    };
    try {
      const info = await this.registry.startSession(
        { platform: device.platform, externalId: device.externalId },
        startOpts,
        webContentsId,
      );
      this.recordAudit('session_start', true, '');
      return {
        ok: true,
        sessionId: info.sessionId,
        embedUrl: info.embedUrl,
        wsUrl: info.wsUrl,
        healthUrl: info.healthUrl,
        platform: info.platform,
        name: info.deviceName,
        embedMode: settings.embedMode,
      };
    } catch (err) {
      const code =
        err instanceof Error && 'code' in err ? String((err as { code: unknown }).code) : 'device_start_timeout';
      this.recordAudit('session_start', false, code);
      return { ok: false, code, message: err instanceof Error ? err.message : '会话启动失败。' };
    }
  }

  /** 释放调用方 viewer 引用（不杀进程，进程由注册表规则回收）。 */
  releaseSession(sessionId: string, webContentsId?: number): { ok: boolean } {
    const entry = this.registry.getEntry(sessionId);
    if (!entry) return { ok: false };
    if (webContentsId !== undefined) this.registry.removeViewer(sessionId, webContentsId);
    this.recordAudit('session_release', true, '');
    return { ok: true };
  }

  /** 显式停止会话；存在活动租约时注册表拒绝 `device_grant_active`。 */
  async stopSession(
    sessionId: string,
  ): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
    const entry = this.registry.getEntry(sessionId);
    if (!entry) return { ok: false, code: 'device_session_not_found', message: '会话不存在。' };
    const result = await this.registry.stopSession(sessionId);
    if (result.ok) {
      this.destroySurface(sessionId);
      this.recordAudit('session_stop', true, '');
    } else {
      this.recordAudit('session_stop', false, result.code);
    }
    return result;
  }

  /** 会话状态投影（§7.8 `deviceSessionState`）。 */
  sessionState(sessionId: string): {
    ok: boolean;
    state?: RegistrySessionState;
    error?: string;
  } {
    const state = this.registry.sessionState(sessionId);
    if (!state) return { ok: false };
    return { ok: true, state: state.state, error: state.error };
  }

  /**
   * 兜底输入（§7.4.5 / §7.11.C）：仅 iframe 兜底路径经 D4 runner WS 发送；
   * 白名单同 §6.2，不带 reason。正常路径渲染器直接调 `<phone-beam>` 组件方法。
   */
  async sendInput(
    sessionId: string,
    action: unknown,
  ): Promise<{ ok: boolean; code?: string; message?: string }> {
    const session = this.registry.getEntry(sessionId);
    if (!session) return { ok: false, code: 'device_session_not_found', message: '会话不存在。' };
    const invalid = validateDeviceAction(action);
    if (invalid) return { ok: false, code: invalid, message: '输入动作参数无效。' };
    // iOS 不支持的动作（rotate）在桌面桥就按契约拒绝，不能返回 ok:true 却设备侧无效（DEV-DC06 D-2）。
    const unsupported = unsupportedDeviceActionMessage(session.platform, action);
    if (unsupported) {
      this.recordAudit('send_input', false, 'device_action_not_supported');
      return { ok: false, code: 'device_action_not_supported', message: unsupported };
    }
    if (!this.inputSender) {
      return { ok: false, code: 'device_invalid_args', message: '输入通道未启用。' };
    }
    try {
      await this.inputSender(sessionId, action as DeviceInputAction);
      this.recordAudit('send_input', true, '');
      return { ok: true };
    } catch (err) {
      const code =
        err instanceof Error && 'code' in err ? String((err as { code: unknown }).code) : 'device_action_failed';
      this.recordAudit('send_input', false, code);
      return { ok: false, code, message: err instanceof Error ? err.message : '输入发送失败。' };
    }
  }

  /** 手动截图：截屏面 PNG + 保存对话框（不要求存在 AI 租约）。 */
  async saveScreenshot(sessionId: string): Promise<{ ok: boolean; path?: string; code?: string; message?: string }> {
    const entry = this.registry.getEntry(sessionId);
    if (!entry) return { ok: false, code: 'device_session_not_found', message: '会话不存在。' };
    if (!this.saveDialog) {
      return { ok: false, code: 'device_invalid_args', message: '保存对话框未接线。' };
    }
    const surface = this.captureSurfaceFactory(entry.info);
    try {
      const result = await surface.captureOnDemand();
      const stamp = new Date(this.now()).toISOString().slice(0, 19).replace(/[-:T]/g, '');
      const defaultName = `ops-device-${entry.deviceName || 'device'}-${stamp}.png`;
      const picked = await this.saveDialog(defaultName);
      if (picked.canceled || !picked.filePath) {
        this.recordAudit('screenshot', false, 'device_invalid_args');
        return { ok: false, code: 'device_invalid_args', message: '已取消保存。' };
      }
      this.recordAudit('screenshot', true, '');
      return { ok: true, path: picked.filePath };
    } catch (err) {
      const code =
        err instanceof Error && 'code' in err ? String((err as { code: unknown }).code) : 'device_action_failed';
      this.recordAudit('screenshot', false, code);
      return { ok: false, code, message: err instanceof Error ? err.message : '截图失败。' };
    }
  }

  /** 选择高级覆盖运行时 exe（仅文件对话框；写入 exePath 高级覆盖）。 */
  async pickRuntimeExe(): Promise<{ ok: boolean; path?: string; code?: string }> {
    if (!this.pickExeDialog) return { ok: false, code: 'device_invalid_args' };
    const picked = await this.pickExeDialog();
    if (!picked) return { ok: false, code: 'device_invalid_args' };
    this.settingsStore.updateSettings({ exePath: picked });
    this.runtimeCache = null;
    this.recordAudit('pick_runtime_exe', true, '');
    return { ok: true, path: picked };
  }

  // ---- 审计 ----

  /** 最近 10 条本机执行摘要（不含截图 / 文本内容 / serial）。 */
  localAudit(): { ok: boolean; entries: DeviceAuditEntry[] } {
    return { ok: true, entries: this.audit.slice(-AUDIT_EXPOSE_LIMIT) };
  }

  /** 许可信息（§7.8 `deviceGetLicense` / §7.10）。 */
  getLicense(): LicenseInfo {
    return getLicenseInfo();
  }

  // ---- 事件转发 ----

  /** 订阅会话 / 设备 / 运行时事件；回调固定收到 (kind, payload)；返回取消订阅函数。 */
  onEvent(cb: (event: ManagerEvent, payload?: unknown) => void): () => void {
    // EventEmitter 监听器只收到 emit 的 payload，不会收到事件名；必须显式包一层把 kind 传给回调，
    // 否则 IPC 层会把 payload 当作 kind，`typeof kind !== 'string'` 被渲染器 preload 丢弃。
    const onSessionState = (payload?: unknown) => cb('session-state', payload);
    const onDevicesChanged = (payload?: unknown) => cb('devices-changed', payload);
    const onRuntimeChanged = (payload?: unknown) => cb('runtime-changed', payload);
    this.on('session-state', onSessionState);
    this.on('devices-changed', onDevicesChanged);
    this.on('runtime-changed', onRuntimeChanged);
    return () => {
      this.off('session-state', onSessionState);
      this.off('devices-changed', onDevicesChanged);
      this.off('runtime-changed', onRuntimeChanged);
    };
  }

  // ---- 内部：发现轮询 ----

  private scheduleDiscovery(): void {
    if (this.discoveryTimer || this.disposed) return;
    this.discoveryTimer = this.timers.setTimeout(() => void this.runDiscovery(), DISCOVERY_ACTIVE_MS);
  }

  private async runDiscovery(): Promise<void> {
    this.discoveryTimer = null;
    if (this.disposed || !this.settingsStore.getSettings().enabled) return;
    try {
      const devices = await this.withListTimeout(this.transport.listDevices());
      this.applyDevices(devices);
      this.recordAudit('discover', true, '');
    } catch {
      this.recordAudit('discover', false, 'device_list_timeout');
    } finally {
      if (this.disposed || !this.settingsStore.getSettings().enabled) return;
      const active = this.now() - this.lastActivityAt < ACTIVE_WINDOW_MS;
      const idlePoll = this.settingsStore.getSettings().pollWhileIdle;
      if (active || idlePoll) {
        this.discoveryTimer = this.timers.setTimeout(
          () => void this.runDiscovery(),
          active ? DISCOVERY_ACTIVE_MS : DISCOVERY_IDLE_MS,
        );
      }
    }
  }

  private withListTimeout<T>(promise: Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = this.timers.setTimeout(() => reject(new Error('device_list_timeout')), LIST_TIMEOUT_MS);
      promise.then(
        (value) => {
          this.timers.clearTimeout(timer);
          resolve(value);
        },
        (err) => {
          this.timers.clearTimeout(timer);
          reject(err instanceof Error ? err : new Error('device_list_timeout'));
        },
      );
    });
  }

  /** 比对本地发现结果；变化（或运行时 / 同意状态变化）才上报 sync；另由心跳定时器按 8s 保活重报。 */
  private async applyDevices(devices: DeviceSummary[]): Promise<void> {
    const runtime = await this.transport.runtimeStatus();
    this.lastRuntime = runtime;
    const settings = this.settingsStore.getSettings();
    const runtimeKey = [runtime.ok, runtime.version, runtime.source, settings.aiConsent].join('|');

    const changed =
      this.lastDevices.length !== devices.length ||
      this.lastDevices.some(
        (d, i) =>
          d.platform !== devices[i].platform ||
          d.externalId !== devices[i].externalId ||
          d.name !== devices[i].name ||
          d.state !== devices[i].state ||
          d.connection !== devices[i].connection,
      ) ||
      runtimeKey !== this.lastRuntimeKey;

    const syncKey = JSON.stringify([
      runtimeKey,
      devices.map((d) => [d.platform, d.externalId, d.name, d.state, d.connection]),
    ]);
    this.lastDevices = devices;
    this.lastRuntimeKey = runtimeKey;
    if (syncKey !== this.lastSyncKey) {
      // listDevices 会等待本轮同步完成，确保渲染器随后拉取服务端设备列表时已能匹配 short_id。
      if (await this.syncDevices(runtime, devices)) this.lastSyncKey = syncKey;
    }
    if (changed) this.emit('devices-changed', { devices: this.maskDevices(devices) });
  }

  /** sync 心跳：设备清单无变化也每 8s 重报一次缓存快照，保证服务端「最近同步 ≤20s」在线判定不过期。 */
  private scheduleSyncKeepalive(): void {
    if (this.syncTimer || this.disposed) return;
    this.syncTimer = this.timers.setTimeout(() => void this.runSyncKeepalive(), SYNC_KEEPALIVE_MS);
  }

  private async runSyncKeepalive(): Promise<void> {
    this.syncTimer = null;
    if (this.disposed || !this.settingsStore.getSettings().enabled) return;
    try {
      if (this.isAuthenticated() && this.channel && this.lastRuntime) {
        await this.syncDevices(this.lastRuntime, this.lastDevices);
      }
    } finally {
      if (!this.disposed && this.settingsStore.getSettings().enabled) this.scheduleSyncKeepalive();
    }
  }

  private async syncDevices(runtime: RuntimeStatus, devices: DeviceSummary[]): Promise<boolean> {
    if (!this.channel) return false;
    const settings = this.settingsStore.getSettings();
    const body: DeviceSyncBody = {
      runtime: {
        name: 'phonebeam',
        version: runtime.version,
        available: runtime.ok,
        source: runtime.source,
        ai_consent: settings.aiConsent,
      },
      devices: devices.slice(0, MAX_SYNC_DEVICES).map((d) => ({
        platform: d.platform,
        external_id: d.externalId,
        name: d.name,
        state: d.state,
        connection: d.connection,
        os_version: d.osVersion ?? '',
      })),
    };
    try {
      await this.channel.syncDeviceConnectors(body);
      this.recordAudit('sync', true, '');
      return true;
    } catch (err) {
      const code =
        err instanceof Error && 'code' in err ? String((err as { code: unknown }).code) : 'device_transport_error';
      this.recordAudit('sync', false, code);
      return false;
    }
  }

  // ---- 内部：租约对账 ----

  private scheduleGrant(): void {
    if (this.grantTimer || this.disposed) return;
    this.grantTimer = this.timers.setTimeout(() => void this.runGrants(), this.grantBackoffMs);
  }

  private async runGrants(): Promise<void> {
    this.grantTimer = null;
    if (this.disposed || !this.settingsStore.getSettings().enabled || !this.isAuthenticated()) {
      this.scheduleGrant();
      return;
    }
    if (!this.channel) {
      this.scheduleGrant();
      return;
    }
    let response: DevicePendingGrantsResponse;
    try {
      response = await this.channel.listPendingDeviceGrants();
      this.grantBackoffMs = GRANT_POLL_MS;
    } catch (err) {
      const code =
        err instanceof Error && 'code' in err ? String((err as { code: unknown }).code) : 'device_transport_error';
      this.recordAudit('grant_poll', false, code);
      this.grantBackoffMs = Math.min(this.grantBackoffMs * 2, GRANT_BACKOFF_MAX_MS);
      this.scheduleGrant();
      return;
    }
    this.ackedActiveThisRound.clear();
    await this.reconcileGrants(response);
    this.scheduleGrant();
  }

  private async reconcileGrants(response: DevicePendingGrantsResponse): Promise<void> {
    const pending = response.grants ?? [];
    const active = response.active_grants ?? [];

    for (const grant of pending) {
      if (grant.state === 'revoking') {
        await this.handleRevokingGrant(grant);
      } else {
        await this.handlePendingGrant(grant);
      }
    }

    // active_grants diff：本地有而服务端消失的租约 → 释放会话 / 销毁截屏面。
    const serverActiveIds = new Set(active.map((g) => g.id));
    for (const [grantId, record] of this.activeGrants) {
      if (serverActiveIds.has(grantId)) continue;
      if (this.ackedActiveThisRound.has(grantId)) continue;
      const entry = this.registry.listEntries().find(
        (e) =>
          e.platform === record.device.platform && e.externalId === record.device.external_id,
      );
      if (entry) {
        this.destroySurface(entry.sessionId);
        await this.registry.setGrantActive(entry.sessionId, false);
        this.emit('session-state', { sessionId: entry.sessionId, state: entry.state, reason: 'grant-released' });
      }
      this.activeGrants.delete(grantId);
    }

    // 服务端活动租约本地尚未登记：按设备解析会话并补记租约标记。
    for (const record of active) {
      if (this.activeGrants.has(record.id)) continue;
      const entry = this.registry.listEntries().find(
        (e) =>
          e.platform === record.device.platform && e.externalId === record.device.external_id,
      );
      if (entry) {
        await this.registry.setGrantActive(entry.sessionId, true);
        this.ensureSurface(entry.sessionId, entry.info);
      }
      this.activeGrants.set(record.id, record);
    }
  }

  private async handlePendingGrant(grant: PendingGrantRecord): Promise<void> {
    const externalId = grant.device?.external_id ?? '';
    const platform = grant.device?.platform ?? grant.platform;
    const device = this.lastDevices.find(
      (d) => d.platform === platform && d.externalId === externalId,
    );
    if (!device) {
      await this.ackGrant(grant.id, 'revoked', grant.generation, 'device_offline');
      this.recordAudit('grant_pending', false, 'device_offline');
      return;
    }
    const settings = this.settingsStore.getSettings();
    const quality = qualityParams(settings.quality);
    try {
      const info = await this.registry.startSession(
        { platform: device.platform, externalId: device.externalId },
        { maxSize: quality.maxSize, fps: quality.fps, bitRate: quality.bitRate },
      );
      await this.registry.setGrantActive(info.sessionId, true);
      this.ensureSurface(info.sessionId, info);
      await this.ackGrant(grant.id, 'active', grant.generation);
      this.ackedActiveThisRound.add(grant.id);
      this.activeGrants.set(grant.id, {
        id: grant.id,
        conversation_id: grant.conversation_id,
        scope: grant.scope,
        generation: grant.generation,
        expires_at: grant.expires_at,
        device: {
          external_id: device.externalId,
          platform: device.platform,
          name: device.name,
        },
      });
      this.recordAudit('grant_ack_active', true, '');
    } catch (err) {
      const code =
        err instanceof Error && 'code' in err
          ? String((err as { code: unknown }).code)
          : 'device_runtime_unavailable';
      await this.ackGrant(grant.id, 'revoked', grant.generation, code);
      this.recordAudit('grant_pending', false, code);
    }
  }

  private async handleRevokingGrant(grant: PendingGrantRecord): Promise<void> {
    const record = this.activeGrants.get(grant.id);
    if (record) {
      const entry = this.registry.listEntries().find(
        (e) =>
          e.platform === record.device.platform && e.externalId === record.device.external_id,
      );
      if (entry) {
        this.destroySurface(entry.sessionId);
        await this.registry.setGrantActive(entry.sessionId, false);
      }
      this.activeGrants.delete(grant.id);
    }
    await this.ackGrant(grant.id, 'revoked', grant.generation);
    this.recordAudit('grant_ack_revoked', true, '');
  }

  private async ackGrant(
    id: string,
    ack: 'active' | 'revoked',
    generation: number,
    errorCode = '',
  ): Promise<void> {
    if (!this.channel) return;
    try {
      await this.channel.ackDeviceGrant(id, ack, generation, errorCode);
    } catch (err) {
      const code =
        err instanceof Error && 'code' in err ? String((err as { code: unknown }).code) : 'device_transport_error';
      this.recordAudit(`ack_${ack}`, false, code);
    }
  }

  // ---- 内部：截屏面生命周期 ----

  private ensureSurface(sessionId: string, info: DeviceSessionInfo): void {
    if (this.surfaces.has(sessionId)) return;
    this.surfaces.set(sessionId, this.captureSurfaceFactory(info));
  }

  private destroySurface(sessionId: string): void {
    const surface = this.surfaces.get(sessionId);
    if (!surface) return;
    try {
      surface.destroy();
    } catch {
      // 窗口可能已随会话退出销毁。
    }
    this.surfaces.delete(sessionId);
  }

  // ---- 内部：审计与时钟 ----

  private recordAudit(action: string, ok: boolean, errorCode: string): void {
    this.audit.push({ at: this.now(), action, ok, errorCode });
    if (this.audit.length > AUDIT_RING_LIMIT) {
      this.audit = this.audit.slice(-AUDIT_RING_LIMIT);
    }
  }

  private stopPolling(): void {
    if (this.discoveryTimer) this.timers.clearTimeout(this.discoveryTimer);
    if (this.syncTimer) this.timers.clearTimeout(this.syncTimer);
    if (this.grantTimer) this.timers.clearTimeout(this.grantTimer);
    this.discoveryTimer = null;
    this.syncTimer = null;
    this.grantTimer = null;
  }

  private now(): number {
    return this.timers.now ? this.timers.now() : Date.now();
  }

  private maskDevices(devices: DeviceSummary[]): MaskedDevice[] {
    return devices.map((d) => ({
      deviceKey: deviceKeyOf(d.platform, d.externalId),
      platform: d.platform,
      name: d.name,
      maskedId: maskedIdOf(d.platform, d.externalId),
      state: d.state,
      connection: d.connection,
    }));
  }
}

/** 工厂：注入 transport / 通道 / 定时器供单测；生产在 main.ts 构造。 */
export function createDeviceConnectorManager(
  options: DeviceConnectorManagerOptions,
): DeviceConnectorManager {
  return new DeviceConnectorManager(options);
}
