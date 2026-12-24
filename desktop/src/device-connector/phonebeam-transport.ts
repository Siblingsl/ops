/**
 * PhoneBeam Transport（docs/45 §7.1 / §7.2 / §7.10）。
 *
 * 本文件是全仓库唯一 `require('phonebeam')` 的地方：
 *  - `listPhoneDevices({ exe })`：设备发现，外层 6s 超时包装，串行调用；
 *  - `startPhoneBeam(platform, { exe, serial, port: 0, maxSize, fps, bitRate })`：
 *    启动会话，不传 `window/open`（不弹 Chrome --app 窗口）；外层 25s 超时只做提示，
 *    超时后不立即重启（由 manager / 注册表先查 `/health` 与 `listPhoneDevices()`）；
 *  - `resolveExe(exe)`：显式 exe → `PHONEBEAM_EXE` / `PHONE_BRIDGE_EXE` → 包内二进制 → PATH。
 *
 * 会话句柄（PhoneBeamSession 引用、embed/ws/health、ended/exit 回调）由本类持有，
 * 会话注册表（viewers 租约、退避重启）归 DEV-DC02-D3，不在本文件内。
 */

import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { app } from 'electron';
import {
  type PhoneBeamSession,
  type PhoneBeamStartOptions,
  type PhoneDevice,
} from 'phonebeam';
import type {
  DeviceConnection,
  DevicePlatform,
  DeviceSessionInfo,
  DeviceState,
  DeviceSummary,
  DeviceTransport,
  RuntimeSource,
  RuntimeStatus,
} from './types';

/** 期望的 PhoneBeam 包版本（§7.2；非 0.1.17 记 `versionSupported=false`，只读降级提示）。 */
export const EXPECTED_VERSION = '0.1.17';

const RUNTIME_LICENSE = 'GPL-3.0-only';
const RUNTIME_SOURCE_URL = 'https://github.com/Siblingsl/phonebeam';
const LIST_TIMEOUT_MS = 6000;
const START_TIMEOUT_MS = 25000;

/** PhoneBeam npm 包装可注入接口（单测可替换为 Q0 夹具 mock-runtime，保证契约一致）。 */
export interface PhoneBeamRuntimeAdapter {
  listPhoneDevices(options?: { exe?: string }): Promise<{ devices: PhoneDevice[] }>;
  startPhoneBeam(platform: DevicePlatform, options?: PhoneBeamStartOptions): Promise<PhoneBeamSession>;
  resolveExe(exe?: string): string;
}

/** 全仓库唯一对 `phonebeam` 包的 require；类型导入在编译期擦除。 */
function defaultRuntimeAdapter(): PhoneBeamRuntimeAdapter {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const pb = require('phonebeam');
  return {
    listPhoneDevices: (options) => pb.listPhoneDevices(options),
    startPhoneBeam: (platform, options) => pb.startPhoneBeam(platform, options),
    resolveExe: (exe) => pb.resolveExe(exe),
  };
}

/** Transport 层错误（错误码：exe 缺失 / 版本不符 / 列表超时 / 启动超时 / 启动失败）。 */
export class DeviceTransportError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'DeviceTransportError';
    this.code = code;
  }
}

/** 打包态 exe 相对 resourcesPath 的固定拼接（§7.10；forge asar.unpack 落位）。 */
export function packagedExePath(resourcesPath: string): string {
  return join(
    resourcesPath,
    'app.asar.unpacked',
    'node_modules',
    'phonebeam',
    'npm',
    'bin',
    'phonebeam.exe',
  );
}

/**
 * 打包态返回 `resourcesPath/app.asar.unpacked/node_modules/phonebeam/npm/bin/phonebeam.exe`；
 * 开发态返回 `undefined`（由包内 `resolveExe()` 回退到 `node_modules/phonebeam/npm/bin`）。
 */
export function packagedExe(): string | undefined {
  const runtimeApp = app as unknown as { isPackaged?: boolean } | undefined;
  if (!runtimeApp || !runtimeApp.isPackaged) return undefined;
  return packagedExePath(process.resourcesPath || '');
}

/**
 * 运行时 exe 解析（docs/45 §7.2 / §7.10 / §7.11 优先级）：高级覆盖 `deviceConnector.exePath`（排最前）→
 * 打包态随包 exe（`app.asar.unpacked`）→ 适配器 `resolveExe()`（env → 包内 npm/bin → 源码 target → PATH）。
 * DEV-DC06 D-11：旧实现 `packagedExe() ?? this.runtime.resolveExe(this.overrideExe)` 在打包态被随包路径短路，
 * 高级覆盖 `exePath` 对列表/启动完全不生效（`runtimeStatus` 却显示 override），故提为纯函数并让覆盖排最前。
 */
export function pickExePath(input: {
  overrideExe?: string;
  packaged?: string;
  resolveExe: () => string | undefined;
}): string | undefined {
  const override = typeof input.overrideExe === 'string' ? input.overrideExe.trim() : '';
  if (override) return override;
  if (input.packaged) return input.packaged;
  return input.resolveExe();
}

function readPackageVersion(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const pkg = require('phonebeam/package.json') as { version?: unknown };
    return typeof pkg.version === 'string' ? pkg.version : '';
  } catch {
    return '';
  }
}

/**
 * 运行时定位与环境自检（§7.2 运行时行）。
 * 来源分类：`override`（高级覆盖 exePath）→ `env`（PHONEBEAM_EXE / PHONE_BRIDGE_EXE）→
 * `bundled`（包内二进制）→ `missing`（解析不到或文件不存在）。
 */
export function resolveRuntime(overrideExe?: string): RuntimeStatus {
  return resolveRuntimeWith(defaultRuntimeAdapter(), overrideExe);
}

function resolveRuntimeWith(runtime: PhoneBeamRuntimeAdapter, overrideExe?: string): RuntimeStatus {
  const version = readPackageVersion();
  const versionSupported = version === EXPECTED_VERSION;

  const explicit = overrideExe && overrideExe.trim() ? overrideExe.trim() : undefined;
  let exe: string | undefined;
  let source: RuntimeSource;

  if (explicit) {
    exe = explicit;
    source = existsSync(exe) ? 'override' : 'missing';
  } else {
    exe = runtime.resolveExe();
    const fromEnv = Boolean(process.env.PHONEBEAM_EXE || process.env.PHONE_BRIDGE_EXE);
    if (fromEnv) {
      source = existsSync(exe) ? 'env' : 'missing';
    } else {
      source = exe && existsSync(exe) ? 'bundled' : 'missing';
    }
  }

  const ok = source !== 'missing' && versionSupported;
  return {
    ok,
    path: source !== 'missing' && exe ? exe : '',
    version,
    source,
    license: RUNTIME_LICENSE,
    versionSupported,
    sourceUrl: RUNTIME_SOURCE_URL,
  };
}

function withTimeout<T>(promise: Promise<T>, ms: number, code: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DeviceTransportError(code, timeoutMessage(code))), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function timeoutMessage(code: string): string {
  switch (code) {
    case 'device_list_timeout':
      return 'PhoneBeam 设备列表获取超时（6s），请检查设备连接后重试。';
    case 'device_start_timeout':
      return 'PhoneBeam 会话启动超时（25s）；未自动重启，请先检查设备连接与运行时健康状态。';
    default:
      return 'PhoneBeam 运行时调用超时。';
  }
}

function classifyStartError(err: unknown): DeviceTransportError {
  if (err instanceof DeviceTransportError) return err;
  const message = err instanceof Error && err.message ? err.message : String(err);
  // reject 透传 stderr 尾部：包内 reject message 已带退出码 + stderr 尾部 20 行。
  return new DeviceTransportError('device_start_failed', message);
}

/**
 * phonebeam 的外层设备状态 → OPS 契约状态（docs/45 §7.1 DeviceSummary.state）。
 * 实测 phonebeam@0.1.17：Android 已授权报 `device`，iOS 已连接报 `usb`（未信任报 `unpaired`）。
 * 若原样透传 `usb`，服务端 device sync 会按枚举校验整包 422 `device_invalid_args`，
 * 导致 agent_device 为空、选择器置灰（DEV-DC06 D-3）。
 */
export function normalizeDeviceState(raw: unknown): DeviceState {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  switch (value) {
    case 'device':
    case 'usb':
      return 'device';
    case 'unauthorized':
      return 'unauthorized';
    case 'unpaired':
      return 'unpaired';
    case 'offline':
      return 'offline';
    default:
      return 'unknown';
  }
}

function toSummary(device: PhoneDevice): DeviceSummary {
  return {
    platform: device.platform,
    externalId: device.id,
    name: device.name,
    state: normalizeDeviceState(device.state),
    connection: (device.connection || 'unknown') as DeviceConnection,
  };
}

interface SessionHandle {
  session: PhoneBeamSession;
  info: DeviceSessionInfo;
  endedCbs: Array<(reason: string) => void>;
  exited: boolean;
}

export interface PhoneBeamTransportOptions {
  /** 高级覆盖 exe 路径（对应本地设置 `exePath`，排障用；正常留空）。 */
  overrideExe?: string;
  /**
   * 动态读取高级覆盖 exe（生产接本地设置 `deviceConnector.exePath` 的实时值，排最前，DEV-DC06 D-11）。
   * 给出时优先于构造期 `overrideExe`，`listDevices` / `startSession` / `runtimeStatus` 每次调用重新读取。
   */
  getOverrideExe?: () => string | undefined;
  /** 可注入的 runtime 适配器（单测替换；生产用默认 phonebeam 包装）。 */
  adapter?: PhoneBeamRuntimeAdapter;
  listTimeoutMs?: number;
  startTimeoutMs?: number;
}

/** `DeviceTransport` 的 PhoneBeam 唯一实现（§7.1）。 */
export class PhoneBeamTransport implements DeviceTransport {
  readonly name = 'phonebeam' as const;

  private readonly runtime: PhoneBeamRuntimeAdapter;
  private readonly overrideExe?: string;
  private readonly getOverrideExe?: () => string | undefined;
  private readonly listTimeoutMs: number;
  private readonly startTimeoutMs: number;
  private readonly sessions = new Map<string, SessionHandle>();

  constructor(options: PhoneBeamTransportOptions = {}) {
    this.runtime = options.adapter ?? defaultRuntimeAdapter();
    this.overrideExe = options.overrideExe;
    this.getOverrideExe = options.getOverrideExe;
    this.listTimeoutMs = options.listTimeoutMs ?? LIST_TIMEOUT_MS;
    this.startTimeoutMs = options.startTimeoutMs ?? START_TIMEOUT_MS;
  }

  /** 当前生效的高级覆盖 exe：动态来源（本地设置实时值）优先于构造期静态值；空白视同未设置。 */
  private currentOverrideExe(): string | undefined {
    const raw = this.getOverrideExe ? this.getOverrideExe() : this.overrideExe;
    const trimmed = typeof raw === 'string' ? raw.trim() : '';
    return trimmed || undefined;
  }

  async runtimeStatus(): Promise<RuntimeStatus> {
    return resolveRuntimeWith(this.runtime, this.currentOverrideExe());
  }

  async listDevices(): Promise<DeviceSummary[]> {
    const exe = this.resolveExePath();
    const { devices } = await withTimeout(
      this.runtime.listPhoneDevices({ exe }),
      this.listTimeoutMs,
      'device_list_timeout',
    );
    return devices.map(toSummary);
  }

  async startSession(
    device: { platform: DevicePlatform; externalId: string },
    opts: { maxSize?: number; fps?: number; bitRate?: number } = {},
  ): Promise<DeviceSessionInfo> {
    const runtime = resolveRuntimeWith(this.runtime, this.currentOverrideExe());
    if (runtime.source === 'missing') {
      throw new DeviceTransportError(
        'device_exe_missing',
        'PhoneBeam 运行时未找到（缺少 phonebeam 二进制或环境变量未指向可执行文件）。',
      );
    }
    if (!runtime.versionSupported) {
      throw new DeviceTransportError(
        'device_runtime_version',
        `PhoneBeam 版本不符（检测到 ${runtime.version || '未知'}），期望 ${EXPECTED_VERSION}。`,
      );
    }

    const exe = this.resolveExePath();
    const session = await withTimeout(
      this.runtime.startPhoneBeam(device.platform, {
        exe,
        serial: device.externalId,
        port: 0,
        maxSize: opts.maxSize,
        fps: opts.fps,
        bitRate: opts.bitRate,
      }),
      this.startTimeoutMs,
      'device_start_timeout',
    ).catch((err: unknown) => {
      throw classifyStartError(err);
    });

    const sessionId = session.id || `${device.platform}:${device.externalId}:${session.port}`;
    const info: DeviceSessionInfo = {
      sessionId,
      platform: device.platform,
      externalId: device.externalId,
      deviceName: session.device,
      port: session.port,
      embedUrl: session.embed,
      wsUrl: session.ws,
      healthUrl: session.health,
    };

    const handle: SessionHandle = { session, info, endedCbs: [], exited: false };
    // 回调绑定到本次启动的 handle 实例：sessionId 可能按设备固定复用（如 phonebeam.id=serial），
    // 重启覆盖同名条目后，旧进程的 onEnded/child exit 不能误触发新会话的退出。
    session.onEnded((reason) => this.markEndedHandle(handle, reason));
    session.child.once('exit', () => this.markEndedHandle(handle, 'child-exit'));
    const previous = this.sessions.get(sessionId);
    if (previous) {
      this.sessions.delete(sessionId);
      this.notifyEnded(previous, 'stopped');
      try {
        previous.session.stop();
      } catch {
        // 旧进程可能已退出；清理链路不抛错。
      }
    }
    this.sessions.set(sessionId, handle);
    return info;
  }

  async stopSession(sessionId: string): Promise<void> {
    const handle = this.sessions.get(sessionId);
    if (!handle) return;
    this.sessions.delete(sessionId);
    // 主动停止：先通知 onExit 监听者（注册表据此不触发退避重启），再结束子进程；
    // child 随后的 exit 事件因句柄已移除不会二次回调。
    this.notifyEnded(handle, 'stopped');
    try {
      handle.session.stop();
    } catch {
      // 进程可能已退出；停止链路不抛错。
    }
  }

  onExit(sessionId: string, cb: (reason: string) => void): void {
    const handle = this.sessions.get(sessionId);
    if (handle) handle.endedCbs.push(cb);
  }

  private resolveExePath(): string | undefined {
    return pickExePath({
      overrideExe: this.currentOverrideExe(),
      packaged: packagedExe(),
      resolveExe: () => this.runtime.resolveExe(),
    });
  }

  private markEndedHandle(handle: SessionHandle, reason: string): void {
    this.notifyEnded(handle, reason);
  }

  private notifyEnded(handle: SessionHandle, reason: string): void {
    if (handle.exited) return;
    handle.exited = true;
    for (const cb of handle.endedCbs) {
      try {
        cb(reason);
      } catch {
        // 退出回调异常不影响退出链路。
      }
    }
  }
}
