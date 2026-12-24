import { type BrowserWindow, type IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import WebSocket from 'ws';
import { PhoneBeamTransport } from '../device-connector/phonebeam-transport';
import { DeviceSettingsStore } from '../device-connector/settings-store';
import { createSessionRegistry, type SessionRegistry } from '../device-connector/session-registry';
import {
  createDeviceConnectorManager,
  type DeviceConnectorManager,
  type DeviceServerChannel,
} from '../device-connector/manager';
import {
  createDeviceCommandRunner,
  type DeviceCommandRunner,
} from '../device-connector/command-runner';
import {
  DeviceConnectorClient,
  type DeviceGatewayRequest,
} from '../client/device';
import type { DeviceInputAction } from '../device-connector/types';
import type { LicenseInfo, RuntimeCheckResult } from '../device-connector/runtime-check';

// DEV-DC04-D6（docs/45 §7.8 / §7.11）：设备连接器主进程接线。
// 组装 DeviceConnectorManager + DeviceCommandRunner + DeviceConnectorClient +
// SessionRegistry + settings store + runtime-check；把 §7.8 固定 IPC 通道接到 manager。
// 只暴露单条动作入口，不提供任何批量操作；参数逐项校验；错误码稳定；
// 本机绝对路径 / serial / UDID / 密钥不进渲染器。

export const DEVICE_GET_SETTINGS_CHANNEL = 'device:get-settings';
export const DEVICE_SET_SETTINGS_CHANNEL = 'device:set-settings';
export const DEVICE_RUNTIME_STATUS_CHANNEL = 'device:runtime-status';
export const DEVICE_LIST_CHANNEL = 'device:list';
export const DEVICE_START_SESSION_CHANNEL = 'device:start-session';
export const DEVICE_RELEASE_SESSION_CHANNEL = 'device:release-session';
export const DEVICE_STOP_SESSION_CHANNEL = 'device:stop-session';
export const DEVICE_SESSION_STATE_CHANNEL = 'device:session-state';
export const DEVICE_SEND_INPUT_CHANNEL = 'device:send-input';
export const DEVICE_SESSION_EVENT_CHANNEL = 'device:on-session-event';
export const DEVICE_SAVE_SCREENSHOT_CHANNEL = 'device:save-screenshot';
export const DEVICE_PICK_RUNTIME_EXE_CHANNEL = 'device:pick-runtime-exe';
export const DEVICE_LOCAL_AUDIT_CHANNEL = 'device:local-audit';
export const DEVICE_GET_LICENSE_CHANNEL = 'device:get-license';

type DeviceIpcFailure = { ok: false; code: string; message: string };

function failure(code: string, message: string): DeviceIpcFailure {
  return { ok: false, code, message };
}

function asRecord(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

function asString(raw: unknown, max: number): string | null {
  return typeof raw === 'string' && raw.length > 0 && raw.length <= max ? raw : null;
}

const SESSION_ID = /^[a-zA-Z0-9:_-]{1,128}$/;
const DEVICE_KEY = /^[a-z0-9]{1,64}$/;

function isValidSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION_ID.test(value);
}

function isValidDeviceKey(value: unknown): value is string {
  return typeof value === 'string' && DEVICE_KEY.test(value);
}

// ---------------------------------------------------------------------------
// 运行时组装
// ---------------------------------------------------------------------------

export interface DeviceRuntimeDialogs {
  saveDialog: (defaultName: string) => Promise<{ canceled: boolean; filePath: string }>;
  pickExeDialog: () => Promise<string | undefined>;
}

export interface DeviceRuntimeDeps extends DeviceRuntimeDialogs {
  /** 服务端签名通道适配；缺省时网络相关调用降级为不可用（本地链路仍可用）。 */
  gateway?: DeviceGatewayRequest;
  /** 是否已登录（§7.11.A 租约轮询启停条件）。 */
  isAuthenticated: () => boolean;
}

export interface DeviceConnectorRuntime {
  manager: DeviceConnectorManager;
  runner: DeviceCommandRunner;
  dispose(): Promise<void>;
}

const unavailableGateway: DeviceGatewayRequest = async () => {
  throw new Error('device_channel_unavailable');
};

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

/**
 * 兜底 iframe 路径的 WS 发送器（§7.4.5 / §7.11.C）。只允许回环地址；
 * 会话不存在 / 地址非法即拒绝；不携带 reason 等内部字段。
 */
function createFallbackInputSender(registry: SessionRegistry) {
  return async (sessionId: string, action: DeviceInputAction): Promise<void> => {
    const entry = registry.getEntry(sessionId);
    if (!entry) throw new Error('device_session_not_found');
    let url: URL;
    try {
      url = new URL(entry.info.wsUrl);
    } catch {
      throw new Error('device_invalid_args');
    }
    if (!LOOPBACK_HOSTS.has(url.hostname)) throw new Error('device_invalid_args');

    const ws = new WebSocket(url.toString(), {
      handshakeTimeout: 5000,
      maxPayload: 1_048_576,
      perMessageDeflate: false,
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        try { ws.terminate(); } catch { /* 连接已关闭 */ }
        reject(new Error('device_action_failed'));
      }, 5000);
      ws.once('open', () => { clearTimeout(timer); resolve(); });
      ws.once('error', () => { clearTimeout(timer); reject(new Error('device_action_failed')); });
    });
    try {
      // PhoneBeam 0.1.17 起单控制端租约：先接管再发动作，避免内嵌 iframe 持有租约时被 control_rejected。
      ws.send(JSON.stringify({ type: 'takeover' }));
      ws.send(JSON.stringify(action));
    } finally {
      try { ws.close(); } catch { /* 连接已关闭 */ }
    }
  };
}

/** 构造设备连接器运行时：manager / runner / client / registry / store 共用同一实例。 */
export function createDeviceConnectorRuntime(deps: DeviceRuntimeDeps): DeviceConnectorRuntime {
  const settingsStore = new DeviceSettingsStore();
  // 高级覆盖 exe 每次调用实时读本地设置（DEV-DC06 D-11）：此前 `new PhoneBeamTransport()` 未接线，
  // 设置页「高级：覆盖运行时路径」写入的 exePath 对设备发现/会话启动从未生效（仅自检显示 override）。
  const transport = new PhoneBeamTransport({
    getOverrideExe: () => settingsStore.getSettings().exePath || undefined,
  });
  const registry = createSessionRegistry({ transport });
  const client = new DeviceConnectorClient(deps.gateway ?? unavailableGateway);

  const runner = createDeviceCommandRunner({
    client,
    registry,
    getSettings: () => {
      const settings = settingsStore.getSettings();
      return { enabled: settings.enabled, aiConsent: settings.aiConsent };
    },
  });

  // D1 client 与 D5 manager 各自声明同构的服务端通道形状（分层各自声明，与 browser/computer 同口径）；
  // 接线边界做一次窄化，运行时只走 DeviceServerChannel 列出的三个方法。
  const manager = createDeviceConnectorManager({
    transport,
    settings: settingsStore,
    registry,
    channel: client as unknown as DeviceServerChannel,
    isAuthenticated: deps.isAuthenticated,
    saveDialog: deps.saveDialog,
    pickExeDialog: deps.pickExeDialog,
    inputSender: createFallbackInputSender(registry),
  });

  manager.start();
  runner.start();

  return {
    manager,
    runner,
    async dispose() {
      await runner.dispose().catch(() => undefined);
      await manager.dispose().catch(() => undefined);
    },
  };
}

// ---------------------------------------------------------------------------
// 结果投影（主进程内部结构 → §7.8 / desktop-presentation.d.ts 视图契约）
// ---------------------------------------------------------------------------

function projectRuntimeStatus(result: RuntimeCheckResult) {
  return {
    ok: true,
    runtime: {
      ok: result.runtime.ok,
      path: result.runtime.pathMasked || result.runtime.path,
      version: result.runtime.version,
      source: result.runtime.source,
      versionSupported: result.runtime.versionSupported,
      license: result.runtime.license,
      sourceUrl: result.runtime.sourceUrl,
    },
    android: { ok: result.adb.ok, detail: result.adb.detail },
    ios: { ok: result.amds.ok, detail: result.amds.detail },
    devices: [],
  };
}

type AuditEntryLike = { at: number; action: string; ok: boolean; errorCode: string };

function projectAudit(managerEntries: AuditEntryLike[], runnerEntries: AuditEntryLike[]) {
  const merged = [...managerEntries, ...runnerEntries]
    .sort((a, b) => a.at - b.at)
    .slice(-10);
  return {
    ok: true,
    entries: merged.map((entry) => ({
      time: new Date(entry.at).toISOString(),
      action: entry.action,
      success: entry.ok,
      error_code: entry.errorCode,
    })),
  };
}

function projectLicense(info: LicenseInfo) {
  return {
    ok: true,
    name: info.name,
    version: info.version,
    license: info.license,
    sourceUrl: info.sourceUrl,
    text: info.text,
    // 本机 LICENSE 路径只回 basename，绝对路径不进渲染器（§7.10 脱敏口径）。
    noticesPath: info.found ? path.basename(info.noticesPath) : '',
  };
}

// ---------------------------------------------------------------------------
// IPC 注册
// ---------------------------------------------------------------------------

export interface DeviceIpcDeps {
  ipcHandle: <T>(channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => T | Promise<T>) => void;
  getRuntime: () => DeviceConnectorRuntime | null;
  businessWindow: () => BrowserWindow | null;
  isBusinessUrl: (url: string) => boolean;
}

/** 业务窗口来源守卫：与 ipc/desktop-ui.ts 同口径（宿主存活、同一 webContents、主框架、业务站内）。 */
function isTrustedBusinessSender(
  event: IpcMainInvokeEvent,
  host: BrowserWindow | null,
  isBusinessUrl: (url: string) => boolean,
): host is BrowserWindow {
  const senderFrame = event.senderFrame;
  return Boolean(
    host && !host.isDestroyed() && event.sender === host.webContents
      && senderFrame && senderFrame === event.sender.mainFrame
      && isBusinessUrl(senderFrame.url)
      && isBusinessUrl(event.sender.getURL()),
  );
}

export function registerDeviceIpcHandlers(deps: DeviceIpcDeps): void {
  const { ipcHandle, getRuntime, businessWindow, isBusinessUrl } = deps;

  // §7.11.A：主进程 → 渲染器会话事件（session-state / devices-changed / runtime-changed）。
  getRuntime()?.manager.onEvent((kind, payload) => {
    const win = businessWindow();
    if (!win || win.isDestroyed()) return;
    const event: { kind: string; sessionId?: string; state?: { ok: boolean; state: unknown; error?: string } } = { kind };
    if (kind === 'session-state') {
      const p = asRecord(payload);
      const sessionId = p && typeof p.sessionId === 'string' ? p.sessionId : undefined;
      if (sessionId) event.sessionId = sessionId;
      const state = p && typeof p.state === 'string' ? p.state : undefined;
      const error = p && typeof p.error === 'string' ? p.error : undefined;
      event.state = { ok: true, state, ...(error ? { error } : {}) };
    }
    win.webContents.send(DEVICE_SESSION_EVENT_CHANNEL, event);
  });

  const guard = (event: IpcMainInvokeEvent): boolean =>
    isTrustedBusinessSender(event, businessWindow(), isBusinessUrl);

  ipcHandle(DEVICE_GET_SETTINGS_CHANNEL, (event) => {
    if (!guard(event)) return failure('device_invalid_args', '不允许此窗口调用设备连接器。');
    const runtime = getRuntime();
    if (!runtime) return failure('device_internal', '设备连接器未初始化。');
    return { ok: true, settings: runtime.manager.getSettings() };
  });

  ipcHandle(DEVICE_SET_SETTINGS_CHANNEL, (event, rawPatch) => {
    if (!guard(event)) return failure('device_invalid_args', '不允许此窗口调用设备连接器。');
    const runtime = getRuntime();
    if (!runtime) return failure('device_internal', '设备连接器未初始化。');
    const patch = asRecord(rawPatch);
    if (!patch) return failure('device_invalid_args', '设置参数无效。');
    const result = runtime.manager.setSettings(patch);
    return { ok: result.ok, settings: result.settings };
  });

  ipcHandle(DEVICE_RUNTIME_STATUS_CHANNEL, async (event, rawForce) => {
    if (!guard(event)) return failure('device_invalid_args', '不允许此窗口调用设备连接器。');
    const runtime = getRuntime();
    if (!runtime) return failure('device_internal', '设备连接器未初始化。');
    const record = asRecord(rawForce);
    const force = rawForce === true || (record !== null && record.force === true);
    try {
      return projectRuntimeStatus(await runtime.manager.runtimeStatus(force));
    } catch {
      return failure('device_internal', '运行时自检失败。');
    }
  });

  ipcHandle(DEVICE_LIST_CHANNEL, async (event) => {
    if (!guard(event)) return failure('device_invalid_args', '不允许此窗口调用设备连接器。');
    const runtime = getRuntime();
    if (!runtime) return failure('device_internal', '设备连接器未初始化。');
    try {
      return { ok: true, devices: await runtime.manager.listDevices() };
    } catch {
      return failure('device_list_timeout', '本机设备列表获取超时，请重试。');
    }
  });

  ipcHandle(DEVICE_START_SESSION_CHANNEL, async (event, rawDeviceKey) => {
    if (!guard(event)) return failure('device_invalid_args', '不允许此窗口调用设备连接器。');
    const runtime = getRuntime();
    if (!runtime) return failure('device_internal', '设备连接器未初始化。');
    if (!isValidDeviceKey(rawDeviceKey)) return failure('device_invalid_args', '设备标识无效。');
    // 画质预设由设置仓内的 quality 决定（§7.4.6）；渲染器不直接传 maxSize/fps/bitRate。
    return runtime.manager.startSession(rawDeviceKey, undefined, event.sender.id);
  });

  ipcHandle(DEVICE_RELEASE_SESSION_CHANNEL, (event, rawSessionId) => {
    if (!guard(event)) return failure('device_invalid_args', '不允许此窗口调用设备连接器。');
    const runtime = getRuntime();
    if (!runtime) return failure('device_internal', '设备连接器未初始化。');
    if (!isValidSessionId(rawSessionId)) return failure('device_invalid_args', '会话标识无效。');
    return runtime.manager.releaseSession(rawSessionId, event.sender.id);
  });

  ipcHandle(DEVICE_STOP_SESSION_CHANNEL, async (event, rawSessionId) => {
    if (!guard(event)) return failure('device_invalid_args', '不允许此窗口调用设备连接器。');
    const runtime = getRuntime();
    if (!runtime) return failure('device_internal', '设备连接器未初始化。');
    if (!isValidSessionId(rawSessionId)) return failure('device_invalid_args', '会话标识无效。');
    return runtime.manager.stopSession(rawSessionId);
  });

  ipcHandle(DEVICE_SESSION_STATE_CHANNEL, (event, rawSessionId) => {
    if (!guard(event)) return failure('device_invalid_args', '不允许此窗口调用设备连接器。');
    const runtime = getRuntime();
    if (!runtime) return failure('device_internal', '设备连接器未初始化。');
    if (!isValidSessionId(rawSessionId)) return failure('device_invalid_args', '会话标识无效。');
    return runtime.manager.sessionState(rawSessionId);
  });

  ipcHandle(DEVICE_SEND_INPUT_CHANNEL, async (event, rawSessionId, rawAction) => {
    if (!guard(event)) return failure('device_invalid_args', '不允许此窗口调用设备连接器。');
    const runtime = getRuntime();
    if (!runtime) return failure('device_internal', '设备连接器未初始化。');
    if (!isValidSessionId(rawSessionId)) return failure('device_invalid_args', '会话标识无效。');
    const action = asRecord(rawAction);
    if (!action) return failure('device_invalid_args', '输入动作参数无效。');
    return runtime.manager.sendInput(rawSessionId, action);
  });

  ipcHandle(DEVICE_SAVE_SCREENSHOT_CHANNEL, async (event, rawSessionId) => {
    if (!guard(event)) return failure('device_invalid_args', '不允许此窗口调用设备连接器。');
    const runtime = getRuntime();
    if (!runtime) return failure('device_internal', '设备连接器未初始化。');
    if (!isValidSessionId(rawSessionId)) return failure('device_invalid_args', '会话标识无效。');
    const result = await runtime.manager.saveScreenshot(rawSessionId);
    if (result.ok && result.path) return { ok: true, path: path.basename(result.path) };
    return result;
  });

  ipcHandle(DEVICE_PICK_RUNTIME_EXE_CHANNEL, async (event) => {
    if (!guard(event)) return failure('device_invalid_args', '不允许此窗口调用设备连接器。');
    const runtime = getRuntime();
    if (!runtime) return failure('device_internal', '设备连接器未初始化。');
    const result = await runtime.manager.pickRuntimeExe();
    if (result.ok && result.path) return { ok: true, path: path.basename(result.path) };
    return result;
  });

  ipcHandle(DEVICE_LOCAL_AUDIT_CHANNEL, (event) => {
    if (!guard(event)) return failure('device_invalid_args', '不允许此窗口调用设备连接器。');
    const runtime = getRuntime();
    if (!runtime) return failure('device_internal', '设备连接器未初始化。');
    const managerAudit = runtime.manager.localAudit().entries;
    return projectAudit(managerAudit, runtime.runner.getAudit());
  });

  ipcHandle(DEVICE_GET_LICENSE_CHANNEL, (event) => {
    if (!guard(event)) return failure('device_invalid_args', '不允许此窗口调用设备连接器。');
    const runtime = getRuntime();
    if (!runtime) return failure('device_internal', '设备连接器未初始化。');
    return projectLicense(runtime.manager.getLicense());
  });
}
