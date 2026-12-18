/**
 * 会话注册表（docs/45 §7.3）。
 *
 * 职责：
 *  - 每设备最多 1 个会话，key = `${platform}:${externalId}`；
 *  - `viewers` 引用计数（Set<webContentsId>）：幂等 startSession 复用同一会话，
 *    视图卸载 / 切设备时 release；截屏面不计入 viewers；
 *  - 停止条件：viewers 空且无活动租约且空闲 ≥10 分钟；租约结束且 viewers 空（立即）；
 *    用户显式停止（有租约拒绝 `device_grant_active`）；应用退出；
 *  - ended / 子进程退出 → 置 disconnected，退避重启最多 2 次（1s、3s）；主动 stop 不重启；
 *  - 最大并发会话 3 个（超出拒绝 `device_budget_exceeded`）；
 *  - 事件 emitter：`session-state`（state: connecting/live/disconnected/ended）。
 *
 * 不做：不发现设备、不做租约对账、不持有 Electron 窗口；截屏面归 capture-surface.ts，
 * 命令执行归 command-runner.ts，IPC 接线归 DEV-DC04-D6。
 */

import { EventEmitter } from 'node:events';
import type {
  DevicePlatform,
  DeviceQualityPreset,
  DeviceSessionInfo,
  DeviceTransport,
} from './types';

/** 会话状态（§7.8 `deviceSessionState` 取值）。 */
export type RegistrySessionState = 'connecting' | 'live' | 'disconnected' | 'ended';

/** 注册表会话条目（内部形态；对外只读投影）。 */
export interface RegistrySessionEntry {
  sessionId: string;
  deviceKey: string;
  platform: DevicePlatform;
  externalId: string;
  deviceName: string;
  info: DeviceSessionInfo;
  viewers: Set<number>;
  lastReleasedAt: number | null;
  state: RegistrySessionState;
  activeGrant: boolean;
  /** 已完成的退避重启次数（上限 2，§7.3）。 */
  restarts: number;
  startedAt: number;
}

/** 注册表错误（code 与 §7.8 本地 IPC 错误码对齐）。 */
export class RegistryError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'RegistryError';
    this.code = code;
  }
}

/** 画质预设（§7.4.6；仅 Android 使用三参，iOS 忽略）。 */
export const QUALITY_PRESETS: Record<
  DeviceQualityPreset,
  { maxSize: number; fps: number; bitRate: number }
> = {
  smooth: { maxSize: 960, fps: 30, bitRate: 4_000_000 },
  balanced: { maxSize: 1280, fps: 60, bitRate: 8_000_000 },
  sharp: { maxSize: 1600, fps: 60, bitRate: 12_000_000 },
};

const DEFAULT_MAX_SESSIONS = 3;
const DEFAULT_IDLE_GRACE_MS = 10 * 60 * 1000;
const DEFAULT_RESTART_BACKOFFS_MS = [1000, 3000];
const MAX_RESTARTS = 2;

export interface SessionRegistryOptions {
  /** 可注入 transport（单测替换；生产用 PhoneBeamTransport）。 */
  transport: DeviceTransport;
  /** 最大并发会话数（§7.3 默认 3）。 */
  maxSessions?: number;
  /** viewers 空且无租约后的空闲停止宽限（默认 10 分钟；测试注入短毫秒）。 */
  idleGraceMs?: number;
  /** 退避重启延迟序列（默认 [1000, 3000]）。 */
  restartBackoffsMs?: number[];
  /** 可注入定时器（测试用）；缺省用 node:timers。 */
  timers?: {
    setTimeout: (cb: () => void, ms: number) => NodeJS.Timeout;
    clearTimeout: (t: NodeJS.Timeout) => void;
    now?: () => number;
  };
}

interface InternalEntry extends RegistrySessionEntry {
  /** 主动停止 / 已终结标记；置位后不再触发重启。 */
  ended: boolean;
  /** 同设备并发启动共享同一 Promise（去重）。 */
  startPromise?: Promise<DeviceSessionInfo>;
  /** 空闲回收定时器。 */
  idleTimer?: NodeJS.Timeout;
  /** 退避重启定时器。 */
  restartTimer?: NodeJS.Timeout;
  /** 启动时传入的画质参数（重启沿用）。 */
  startOpts: { maxSize?: number; fps?: number; bitRate?: number };
  lastError?: string;
}

/** 会话注册表。工厂 `createSessionRegistry` 供单测注入 transport。 */
export class SessionRegistry extends EventEmitter {
  private readonly transport: DeviceTransport;
  private readonly maxSessions: number;
  private readonly idleGraceMs: number;
  private readonly restartBackoffsMs: number[];
  private readonly timers: NonNullable<SessionRegistryOptions['timers']>;
  private readonly entries = new Map<string, InternalEntry>();

  constructor(options: SessionRegistryOptions) {
    super();
    this.transport = options.transport;
    this.maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
    this.idleGraceMs = options.idleGraceMs ?? DEFAULT_IDLE_GRACE_MS;
    this.restartBackoffsMs = options.restartBackoffsMs ?? DEFAULT_RESTART_BACKOFFS_MS;
    this.timers = options.timers ?? {
      setTimeout: (cb, ms) => setTimeout(cb, ms),
      clearTimeout: (t) => clearTimeout(t),
    };
  }

  /** 稳定会话 key：`${platform}:${externalId}`（§7.3）。 */
  static deviceKey(platform: DevicePlatform, externalId: string): string {
    return `${platform}:${externalId}`;
  }

  /**
   * 幂等启动会话。已有同设备会话直接复用；并发启动共享同一 Promise；
   * 超出最大会话数拒绝 `device_budget_exceeded`。
   */
  async startSession(
    device: { platform: DevicePlatform; externalId: string },
    opts: { maxSize?: number; fps?: number; bitRate?: number } = {},
    viewerId?: number,
  ): Promise<DeviceSessionInfo> {
    if (!device.platform || !device.externalId) {
      throw new RegistryError('device_invalid_args', '设备平台与 externalId 不能为空。');
    }
    const key = SessionRegistry.deviceKey(device.platform, device.externalId);
    const existing = this.entries.get(key);
    if (existing && !existing.ended) {
      if (existing.startPromise) {
        const info = await existing.startPromise;
        if (viewerId !== undefined) this.addViewer(existing.sessionId, viewerId);
        return info;
      }
      if (viewerId !== undefined) this.addViewer(existing.sessionId, viewerId);
      return existing.info;
    }

    const activeCount = [...this.entries.values()].filter((e) => !e.ended).length;
    if (activeCount >= this.maxSessions) {
      throw new RegistryError(
        'device_budget_exceeded',
        `本地会话已达上限（${this.maxSessions}），请先关闭其他投屏。`,
      );
    }

    const entry: InternalEntry = {
      sessionId: '',
      deviceKey: key,
      platform: device.platform,
      externalId: device.externalId,
      deviceName: '',
      info: null as unknown as DeviceSessionInfo,
      viewers: new Set<number>(),
      lastReleasedAt: null,
      state: 'connecting',
      activeGrant: false,
      restarts: 0,
      startedAt: this.now(),
      ended: false,
      startOpts: { ...opts },
    };
    this.entries.set(key, entry);

    entry.startPromise = this.transport
      .startSession(device, opts)
      .then((info) => {
        entry.sessionId = info.sessionId;
        entry.deviceName = info.deviceName;
        entry.info = info;
        entry.state = 'live';
        entry.startPromise = undefined;
        this.transport.onExit(info.sessionId, (reason) => this.handleExit(entry, reason));
        if (viewerId !== undefined) entry.viewers.add(viewerId);
        this.emit('session-state', { sessionId: info.sessionId, state: 'live', reason: null });
        return info;
      })
      .catch((err: unknown) => {
        entry.ended = true;
        entry.startPromise = undefined;
        entry.state = 'ended';
        entry.lastError = err instanceof Error ? err.message : String(err);
        this.entries.delete(key);
        throw err;
      });

    return entry.startPromise;
  }

  /** 把调用方 webContentsId 计入 viewers（§7.3）。 */
  addViewer(sessionId: string, viewerId: number): void {
    const entry = this.findBySessionId(sessionId);
    if (!entry || entry.ended) return;
    entry.viewers.add(viewerId);
    this.clearIdleTimer(entry);
  }

  /** 把调用方 webContentsId 移出 viewers；记 lastReleasedAt，必要时进入空闲回收。 */
  removeViewer(sessionId: string, viewerId: number): void {
    const entry = this.findBySessionId(sessionId);
    if (!entry || entry.ended) return;
    entry.viewers.delete(viewerId);
    entry.lastReleasedAt = this.now();
    this.scheduleIdleStop(entry);
  }

  /** 渲染器崩溃 / 刷新 / 导航：按 webContentsId 从所有会话清除（§7.3）。 */
  releaseWebContents(viewerId: number): void {
    for (const entry of this.entries.values()) {
      if (entry.ended) continue;
      if (entry.viewers.delete(viewerId)) {
        entry.lastReleasedAt = this.now();
        this.scheduleIdleStop(entry);
      }
    }
  }

  /** 标记某会话存在 / 解除活动 AI 租约（§7.3、§7.6）。 */
  async setGrantActive(sessionId: string, active: boolean): Promise<void> {
    const entry = this.findBySessionId(sessionId);
    if (!entry || entry.ended) return;
    entry.activeGrant = active;
    if (active) {
      this.clearIdleTimer(entry);
    } else if (entry.viewers.size === 0) {
      // 租约结束且 viewers 空 → 立即回收（§7.3）。
      await this.stopSession(entry.sessionId, { force: true });
    }
  }

  /** 该会话是否存在活动租约。 */
  hasGrant(sessionId: string): boolean {
    const entry = this.findBySessionId(sessionId);
    return Boolean(entry && !entry.ended && entry.activeGrant);
  }

  /**
   * 显式停止会话。存在活动租约且未 force 时拒绝 `device_grant_active`；
   * 无租约先 `session.stop()`，注册表清空 viewers 与条目。
   * 3s 后仍存活的进程兜底 taskkill 由 main.ts 生命周期接线（§7.3 进程清理）。
   */
  async stopSession(
    sessionId: string,
    options: { force?: boolean } = {},
  ): Promise<{ ok: true } | { ok: false; code: string; message: string }> {
    const entry = this.findBySessionId(sessionId);
    if (!entry) return { ok: true };
    if (entry.activeGrant && !options.force) {
      return {
        ok: false,
        code: 'device_grant_active',
        message: 'AI 正在使用这台手机，请先停止或人工接管。',
      };
    }
    this.clearTimers(entry);
    entry.viewers.clear();
    entry.ended = true;
    try {
      await this.transport.stopSession(entry.sessionId);
    } catch {
      // 进程可能已退出；停止链路不抛错。
    }
    this.entries.delete(entry.deviceKey);
    this.emit('session-state', { sessionId: entry.sessionId, state: 'ended', reason: 'stopped' });
    return { ok: true };
  }

  /** 会话状态投影（§7.8 `deviceSessionState`）。 */
  sessionState(sessionId: string): {
    state: RegistrySessionState;
    error?: string;
  } | null {
    const entry = this.findBySessionId(sessionId);
    if (!entry) return null;
    return { state: entry.state, error: entry.lastError };
  }

  /** 按 sessionId 取条目（只读）。 */
  getEntry(sessionId: string): RegistrySessionEntry | null {
    const entry = this.findBySessionId(sessionId);
    return entry
      ? {
          sessionId: entry.sessionId,
          deviceKey: entry.deviceKey,
          platform: entry.platform,
          externalId: entry.externalId,
          deviceName: entry.deviceName,
          info: entry.info,
          viewers: new Set(entry.viewers),
          lastReleasedAt: entry.lastReleasedAt,
          state: entry.state,
          activeGrant: entry.activeGrant,
          restarts: entry.restarts,
          startedAt: entry.startedAt,
        }
      : null;
  }

  /** 全部会话条目（只读投影）。 */
  listEntries(): RegistrySessionEntry[] {
    return [...this.entries.values()].map((e) => this.getEntry(e.sessionId) as RegistrySessionEntry);
  }

  /** 应用退出 / 资源释放：强制停止全部会话（§7.3 进程清理）。 */
  async dispose(): Promise<void> {
    for (const entry of [...this.entries.values()]) {
      this.clearTimers(entry);
      entry.ended = true;
      try {
        await this.transport.stopSession(entry.sessionId);
      } catch {
        // 退出链路吞错。
      }
    }
    this.entries.clear();
  }

  // ---- 内部监督 ----

  private handleExit(entry: InternalEntry, reason: string): void {
    if (entry.ended) return;
    // 同一会话可能先收到 session.onEnded，再收到 child exit（或反之）；只在首次退出进入监督，
    // 否则会并发注册多个退避定时器，重复拉起 phonebeam 进程。
    if (entry.state === 'disconnected') return;
    entry.state = 'disconnected';
    this.emit('session-state', { sessionId: entry.sessionId, state: 'disconnected', reason });

    if (reason === 'stopped') {
      entry.ended = true;
      return;
    }
    if (entry.restarts >= MAX_RESTARTS) {
      entry.state = 'ended';
      entry.ended = true;
      this.emit('session-state', { sessionId: entry.sessionId, state: 'ended', reason });
      return;
    }
    const backoff = this.restartBackoffsMs[entry.restarts] ?? this.restartBackoffsMs[this.restartBackoffsMs.length - 1];
    entry.restartTimer = this.timers.setTimeout(() => {
      entry.restartTimer = undefined;
      void this.restartEntry(entry);
    }, backoff);
  }

  private async restartEntry(entry: InternalEntry): Promise<void> {
    if (entry.ended || this.entries.get(entry.deviceKey) !== entry) return;
    try {
      const previousSessionId = entry.sessionId;
      try {
        // 先结束旧会话/旧子进程，避免同一 sessionId 在 transport 中残留旧句柄与新进程并存。
        await this.transport.stopSession(previousSessionId);
      } catch {
        // 旧会话可能已退出；清理失败不阻断重启。
      }
      if (entry.ended || this.entries.get(entry.deviceKey) !== entry) return;
      const info = await this.transport.startSession(
        { platform: entry.platform, externalId: entry.externalId },
        entry.startOpts,
      );
      entry.sessionId = info.sessionId;
      entry.deviceName = info.deviceName;
      entry.info = info;
      entry.state = 'live';
      entry.restarts += 1;
      this.transport.onExit(info.sessionId, (reason) => this.handleExit(entry, reason));
      this.emit('session-state', { sessionId: info.sessionId, state: 'live', reason: 'restarted' });
    } catch (err: unknown) {
      // R-9：adb transport 刚重连时 phonebeam 首次拉起可能因设备尚未就绪而失败；
      // 失败同样消耗一次退避尝试，未达上限则按下一档退避继续重试，而不是首次失败就落 ended。
      entry.restarts += 1;
      if (entry.restarts < MAX_RESTARTS) {
        const backoff =
          this.restartBackoffsMs[entry.restarts] ??
          this.restartBackoffsMs[this.restartBackoffsMs.length - 1];
        entry.restartTimer = this.timers.setTimeout(() => {
          entry.restartTimer = undefined;
          void this.restartEntry(entry);
        }, backoff);
        return;
      }
      entry.state = 'ended';
      entry.ended = true;
      entry.lastError = err instanceof Error ? err.message : String(err);
      this.emit('session-state', { sessionId: entry.sessionId, state: 'ended', reason: 'restart-failed' });
    }
  }

  private scheduleIdleStop(entry: InternalEntry): void {
    if (entry.ended || entry.activeGrant) return;
    this.clearIdleTimer(entry);
    entry.idleTimer = this.timers.setTimeout(() => {
      if (entry.ended || entry.activeGrant || entry.viewers.size > 0) return;
      void this.stopSession(entry.sessionId, { force: true });
    }, this.idleGraceMs);
  }

  private clearIdleTimer(entry: InternalEntry): void {
    if (entry.idleTimer) {
      this.timers.clearTimeout(entry.idleTimer);
      entry.idleTimer = undefined;
    }
  }

  private clearTimers(entry: InternalEntry): void {
    this.clearIdleTimer(entry);
    if (entry.restartTimer) {
      this.timers.clearTimeout(entry.restartTimer);
      entry.restartTimer = undefined;
    }
  }

  private findBySessionId(sessionId: string): InternalEntry | undefined {
    for (const entry of this.entries.values()) {
      if (entry.sessionId === sessionId) return entry;
    }
    return undefined;
  }

  private now(): number {
    return this.timers.now ? this.timers.now() : Date.now();
  }
}

/** 工厂：注入 transport 供单测；生产在 manager.ts 中构造 PhoneBeamTransport。 */
export function createSessionRegistry(options: SessionRegistryOptions): SessionRegistry {
  return new SessionRegistry(options);
}
