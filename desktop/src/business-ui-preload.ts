import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import type { DesktopClientHealth, PlatformIntentResult } from './ui-intents';

// Sandboxed preloads can only require Electron built-ins; keep these strings aligned with ui-intents.ts.
const CLIENT_HEALTH_CHANNEL = 'desktop-ui:client-health';
const PLATFORM_INTENT_RESULT_CHANNEL = 'desktop-ui:platform-intent-result';
const CX_LONG_IMAGE_CAPTURE_CHANNEL = 'cx-long-image:capture';
// OPT-U03（docs/43 §4）：小红书人工接管包的有序图片导出通道（参数与结果都在本侧先校验）。
const PUBLISH_PACK_XHS_IMAGES_CHANNEL = 'publish-pack:open-xhs-images';
// B-06 / D-238：对话导出 PDF 通道（主进程 webContents.printToPDF 落盘；只读离线 HTML）。
const CONVERSATION_EXPORT_PDF_CHANNEL = 'conversation-share:export-pdf';
// D-01 / UD-01-4：本机视频导入通道（选文件→探测→哈希→关键帧→云端登记元数据→本机加密索引）。
const LOCAL_VIDEO_IMPORT_CHANNEL = 'media-local-video:import';
// OPT-U04（docs/43 §4）：平台重登与本机设置面板的固定意图通道（不再依赖 window.open）。
const DESKTOP_UI_OPEN_PLATFORM_LOGIN_CHANNEL = 'desktop-ui:open-platform-login';
const DESKTOP_UI_SETTINGS_PANEL_CHANNEL = 'desktop-ui:settings-panel';
// OPT-E02（docs/43 §5）：版本更新检查——状态推送 + 读状态/立即检查/打开受信任下载页。
const DESKTOP_UI_UPDATE_STATUS_CHANNEL = 'desktop-ui:update-status';
const DESKTOP_UI_GET_UPDATE_STATUS_CHANNEL = 'desktop-ui:get-update-status';
const DESKTOP_UI_CHECK_UPDATE_CHANNEL = 'desktop-ui:check-update';
const DESKTOP_UI_OPEN_UPDATE_DOWNLOAD_CHANNEL = 'desktop-ui:open-update-download';
// POLISH-02（docs/43 §4 第 3.2 条）：本机连接/运行/版本诊断——只读摘要 + 脱敏导出（均无参）。
const DESKTOP_UI_GET_CLIENT_DIAGNOSTICS_CHANNEL = 'desktop-ui:get-client-diagnostics';
const DESKTOP_UI_EXPORT_CLIENT_DIAGNOSTICS_CHANNEL = 'desktop-ui:export-client-diagnostics';
// E-06 / UE-06-1（docs/46 E-06）：客户端状态卡——服务端延迟实测、本机缓存统计与固定目录清理（均无参）。
const DESKTOP_UI_SERVER_LATENCY_CHANNEL = 'desktop-ui:server-latency';
const DESKTOP_UI_LOCAL_CACHE_STATS_CHANNEL = 'desktop-ui:local-cache-stats';
const DESKTOP_UI_LOCAL_CACHE_CLEAR_CHANNEL = 'desktop-ui:local-cache-clear';
// DEV-DC02-R0 / DEV-DC04-D6（docs/45 §7.8）：手机设备连接器固定意图白名单通道。
// 只暴露契约方法，禁止通用透传；通道名与主进程 ipc/device.ts 逐字对齐。
const DEVICE_GET_SETTINGS_CHANNEL = 'device:get-settings';
const DEVICE_SET_SETTINGS_CHANNEL = 'device:set-settings';
const DEVICE_RUNTIME_STATUS_CHANNEL = 'device:runtime-status';
const DEVICE_LIST_CHANNEL = 'device:list';
const DEVICE_START_SESSION_CHANNEL = 'device:start-session';
const DEVICE_RELEASE_SESSION_CHANNEL = 'device:release-session';
const DEVICE_STOP_SESSION_CHANNEL = 'device:stop-session';
const DEVICE_SESSION_STATE_CHANNEL = 'device:session-state';
const DEVICE_SEND_INPUT_CHANNEL = 'device:send-input';
const DEVICE_SESSION_EVENT_CHANNEL = 'device:on-session-event';
const DEVICE_SAVE_SCREENSHOT_CHANNEL = 'device:save-screenshot';
const DEVICE_PICK_RUNTIME_EXE_CHANNEL = 'device:pick-runtime-exe';
const DEVICE_LOCAL_AUDIT_CHANNEL = 'device:local-audit';
const DEVICE_GET_LICENSE_CHANNEL = 'device:get-license';

type LocalSettingsState = { dirty: boolean; busy: boolean };
type SettingsOpenListener = () => void;
type LocalSettingsStateListener = (state: LocalSettingsState) => void;
type PlatformIntentResultListener = (result: PlatformIntentResult) => void;
type ClientHealthListener = (health: DesktopClientHealth) => void;

// B-06 / D-238：对话导出 PDF 入参/结果（与 ipc/conversation-share.ts 契约一致）。
type ConversationExportPdfInput = { title: string; html: string };
type ConversationExportPdfResult = {
  ok: boolean;
  path?: string;
  code?: string;
  message?: string;
};

// D-01 / UD-01-4：本机视频导入结果（与 ipc/media-local-video.ts 契约一致；本机路径不进渲染器）。
type LocalVideoImportFrame = {
  index: number;
  dataUrl: string;
  width: number | null;
  height: number | null;
};
type LocalVideoImportResult =
  | { ok: false; code: string; message: string }
  | {
      ok: true;
      assetId: string;
      role: string;
      fileName: string;
      storageMode: 'desktop_local';
      sha256: string | null;
      durationMs: number | null;
      width: number | null;
      height: number | null;
      fps: number | null;
      degraded: boolean;
      warning: string;
      frames: LocalVideoImportFrame[];
      duplicate: boolean;
    };

// OPT-E02（docs/43 §5）：更新状态固定 9 键。preload 对推送与 invoke 返回值都做
// 键集合 + 类型白名单收敛，多余键整份拒绝；渲染器拿不到未校验的下载地址。
type DesktopUpdateStatusKind = 'idle' | 'checking' | 'update-available' | 'up-to-date' | 'unconfigured' | 'error';
type DesktopUpdateStatus = {
  status: DesktopUpdateStatusKind;
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseNotes: string;
  downloadUrl: string;
  sha256: string;
  checkedAt: number | null;
  error: string;
};
type DesktopUpdateStatusResult =
  | { ok: false; code: string; message: string }
  | { ok: true; status: DesktopUpdateStatus };
type DesktopUpdateOpenResult = { ok: false; code: string; message: string } | { ok: true };

// POLISH-02（docs/43 §4 第 3.2 条）：本机诊断摘要严格 16 键。字段名与主进程
// DesktopClientDiagnostics 完全一致；apiKey/token/cookie/deviceId/filePath 等一概不在白名单内。
type DesktopClientDiagnostics = {
  appVersion: string;
  electronVersion: string;
  platform: string;
  arch: string;
  connectionState: 'online' | 'offline' | 'unknown';
  mode: 'server' | 'desktop';
  channelState: 'disconnected' | 'connecting' | 'ready' | 'error';
  channelMessage: string;
  routeRevision: number;
  signedIn: boolean;
  reauthRequired: boolean;
  storageAvailable: boolean;
  localConfigAvailable: boolean;
  deviceRegistered: boolean | null;
  modelCount: number | null;
  activeModelRequests: number;
};
type DesktopClientDiagnosticsResult =
  | { ok: false; code: string; message: string }
  | { ok: true; diagnostics: DesktopClientDiagnostics };
type DesktopClientDiagnosticsExportResult =
  | { ok: false; code: string; message: string }
  | { ok: true; canceled: boolean };
// E-06 / UE-06-1：延迟只回往返毫秒；缓存统计/清理只回占用字节与文件数，本机路径不进渲染器。
type ServerLatencyResult =
  | { ok: false; code: string; message: string }
  | { ok: true; latencyMs: number };
type LocalCacheStatsResult =
  | { ok: false; code: string; message: string }
  | { ok: true; cacheBytes: number; fileCount: number };
type LocalCacheClearResult =
  | { ok: false; code: string; message: string }
  | { ok: true; cacheBytes: number; fileCount: number };
type DesktopUpdateStatusListener = (status: DesktopUpdateStatus) => void;
type CXLongImageCaptureResult =
  | { ok: false; code: string; message: string }
  | {
    ok: true;
    buildId: string;
    sourceHash: string;
    png: Uint8Array;
    width: number;
    height: number;
    heightCss: number;
    dpr: number;
    viewportWidth: number;
    viewportHeight: number;
    segments: number;
    captureEngine: string;
    captureEngineVersion: string;
    captureCheckScope: string;
    capturedAt: string;
    fontFamily: string;
  };

// OPT-U03（docs/43 §4）：人工接管包图片导出。结果只允许 {ok,count,fileNames} 或
// {ok:false,code,message}——本机绝对路径永远不进渲染器。
type XhsManualImageFileInput = { ext: string; bytes: Uint8Array };
type XhsManualImageExportResult =
  | { ok: false; code: string; message: string }
  | { ok: true; count: number; fileNames: string[] };

// OPT-U04（docs/43 §4）：桌面平台登录 / 本机设置面板的固定意图。返回值只允许
// {ok:true} 或 {ok:false,code,message}；本机路径、窗口句柄等多余键一律不进渲染器。
type DesktopUiPlatform = 'wechat_mp' | 'xhs' | 'toutiao' | 'bilibili' | 'wechat_channels';
type DesktopUiSettingsAction = 'connection' | 'ai' | 'account-device' | 'diagnostics' | 'detach' | 'close';
type DesktopUiActionResult = { ok: false; code: string; message: string } | { ok: true };
type DesktopPlatformLoginInput = { accountId: string; platform: DesktopUiPlatform };

// DEV-AI27-17（W17b，A12）：本机选窗结果。handle 不透明，标题只在业务窗口内使用。
type ComputerWindowView = { pid: number; handle: string; process: string; title: string; forbidden: boolean };
type ComputerWindowListResult =
  | { ok: false; code: string; message: string }
  | { ok: true; windows: ComputerWindowView[] };

// DT-04（W17c / 27 §11.5.2）：UIA 控件树视图。C09 脱敏口径——逐控件只允许
// id/type/name/value 四键，任何多余键（如 process_path/hwnd/class_name）整批拒绝；
// 树上限 200 项与 worker 侧一致。
type ComputerUiaControl = { id: string; type: string; name: string; value: string };
type ComputerUiaViewResult =
  | { ok: false; code: string; message: string }
  | { ok: true; window: string; controls: ComputerUiaControl[] };
type ComputerUiaInvokeResult =
  | { ok: false; code: string; message: string }
  | { ok: true; action: string };

// DEV-CU P3-7（§4.12 / §P3-7）：observe 输出与 act 结果的白名单类型。
// 键集合严格按 §4.12 表：新增字段只允许追加；C09 禁止字段（process_path/
// hwnd/class_name/完整标题/进程路径）一律整批拒绝。
type ComputerUiaObserveNode = {
  role: string;
  name: string;
  value: string;
  ref_id: string;
  available_actions: string[];
  states: string[];
  bounds: { x: number; y: number; w: number; h: number };
  children: ComputerUiaObserveNode[];
  children_count: number;
  depth: number;
};
type ComputerUiaObserveResult =
  | { ok: false; code: string; message: string }
  | {
    ok: true;
    snapshot_id: string;
    revision: number;
    ref_count: number;
    complete: boolean;
    nodes_observed: number;
    truncated?: boolean;
    identity_unproven?: boolean;
    tree: ComputerUiaObserveNode;
  };
type ComputerUiaActResult =
  | { ok: false; code: string; message: string }
  | {
    ok: true;
    action: string;
    snapshot_id?: string;
    ref?: string;
    disposition: { delivery: string; retry: string };
    verification_scope?: string;
    verification_reason?: string;
    steps?: Array<{ label: string; outcome: string; mechanism: string }>;
  };
type ComputerUiaInvalidateResult =
  | { ok: false; code: string; message: string }
  | { ok: true; cleared: number };

// DEV-AI27-A30：本机标签枚举结果（选标签授权弹窗）。origin 已由扩展按页面 URL 归一。
type BrowserTabView = { tab_id: number; title: string; origin: string; window_id: number; active: boolean };
type BrowserTabListResult =
  | { ok: false; code: string; message: string }
  | { ok: true; tabs: BrowserTabView[] };

// BR-09：用户主动“查看操作”的本机结果；只含标签句柄，不含前台窗口等系统信息。
type BrowserTabFocusResult =
  | { ok: false; code: string; message: string }
  | { ok: true; tab_id: number };

// DEV-AI27-A30b：桥配对快照——短码核对与组装服务端 confirm 所需的最小集合。
// 快照白名单四键；pairing 白名单三键；任何多余键（如 session_key/hkdf_salt）整份拒绝，
// 会话密钥零泄漏断言在 preload 层成立（源头 pairingSnapshot 也不含）。
type BrowserPairingSnapshot = {
  state: 'unpaired' | 'pairing' | 'paired' | 'revoked';
  pairing: { code: string; expires_at: number; expired: boolean } | null;
  extension_instance_id: string | null;
  host_pid: number | null;
};
type BrowserPairingStateResult =
  | { ok: false; code: string; message: string }
  | { ok: true; snapshot: BrowserPairingSnapshot };
type BrowserPairingConfirmResult =
  | { ok: false; code: string; message: string }
  | { ok: true; extension_instance_id: string | null };

// DEV-AI27-A3 第一片：MCP 验证结果——目录只含工具名/哈希/schema，不含任何秘密。
type McpValidateInput = {
  connection_id: string;
  transport: 'stdio' | 'http';
  command?: string;
  args?: string[];
  cwd?: string;
  url?: string;
};
type McpToolDescriptorView = { name: string; description_hash: string; input_schema: unknown; output_schema?: unknown };
type McpValidateResult =
  | { ok: false; code: string; message: string }
  | { ok: true; catalog: { tools: McpToolDescriptorView[]; server_info: { name: string; version: string; protocol_version: string }; catalog_revision: string } };

// DEV-AI27-A3 第二片：OAuth 状态摘要——永不包含令牌明文（state/expires_at/has_refresh）。
type McpOAuthStatus = { state: 'unauthorized' | 'authorizing' | 'authorized' | 'needs_reauth'; expires_at: string | null; has_refresh: boolean };
type McpOAuthStartResult = { ok: boolean; state: string; reason: string };

const OPEN_SETTINGS_CHANNEL = 'desktop-ui:open-settings';
const LOCAL_SETTINGS_STATE_CHANNEL = 'desktop-ui:local-settings-state';
const openSettingsListeners = new Set<SettingsOpenListener>();
const localSettingsStateListeners = new Set<LocalSettingsStateListener>();
const platformIntentResultListeners = new Set<PlatformIntentResultListener>();
const clientHealthListeners = new Set<ClientHealthListener>();
const updateStatusListeners = new Set<DesktopUpdateStatusListener>();
const deviceSessionEventListeners = new Set<DeviceSessionEventListener>();
let pendingOpenSettings = false;
let latestLocalSettingsState: LocalSettingsState | null = null;
let latestClientHealth: DesktopClientHealth | null = null;
let latestUpdateStatus: DesktopUpdateStatus | null = null;

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
// OPT-U04：桌面平台登录 / 本机设置面板的固定白名单（与主进程 ipc/desktop-ui.ts 同口径）。
const DESKTOP_UI_PLATFORMS = new Set<DesktopUiPlatform>(['wechat_mp', 'xhs', 'toutiao', 'bilibili', 'wechat_channels']);
const DESKTOP_UI_SETTINGS_ACTIONS = new Set<DesktopUiSettingsAction>([
  'connection', 'ai', 'account-device', 'diagnostics', 'detach', 'close',
]);
const PLATFORM_LOGIN_KEYS = 'accountId,platform';

function asRecord(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  return raw as Record<string, unknown>;
}

// DEV-DC04-D6：设备连接器入参本机校验（非法即回 invalid_argument，不发 IPC）。
const DEVICE_KEY_PATTERN = /^[a-z0-9]{1,64}$/;
const DEVICE_SESSION_ID_PATTERN = /^[a-zA-Z0-9:_-]{1,128}$/;
const DEVICE_INPUT_TYPES = new Set(['tap', 'swipe', 'scroll', 'text', 'key', 'keyframe']);
const DEVICE_QUALITIES = new Set(['smooth', 'balanced', 'sharp']);

type DeviceSessionEventView = { kind: string; sessionId?: string; state?: unknown };
type DeviceSessionEventListener = (event: DeviceSessionEventView) => void;

function parseDeviceAction(raw: unknown): Record<string, unknown> | null {
  const value = asRecord(raw);
  if (!value || typeof value.type !== 'string' || !DEVICE_INPUT_TYPES.has(value.type)) return null;
  const num = (key: string): boolean => typeof value[key] === 'number' && Number.isFinite(value[key]);
  switch (value.type) {
    case 'tap':
      return num('x') && num('y') ? value : null;
    case 'swipe':
      return num('x1') && num('y1') && num('x2') && num('y2') && typeof value.duration_ms === 'number' ? value : null;
    case 'scroll':
      return num('x') && num('y') && num('dx') && num('dy') ? value : null;
    case 'text':
      return typeof value.text === 'string' ? value : null;
    case 'key':
      return typeof value.name === 'string' ? value : null;
    case 'keyframe':
      return value;
    default:
      return null;
  }
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

function parseCXLongImageCaptureResult(raw: unknown): CXLongImageCaptureResult | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) {
    return typeof value.code === 'string' && value.code.length <= 40
      && typeof value.message === 'string' && value.message.length <= 200
      ? { ok: false, code: value.code, message: value.message }
      : null;
  }
  const png = value.png instanceof Uint8Array ? value.png : value.png instanceof ArrayBuffer ? new Uint8Array(value.png) : null;
  if (!isUuid(value.buildId) || typeof value.sourceHash !== 'string' || !/^[0-9a-f]{64}$/i.test(value.sourceHash)
    || !png || png.byteLength < 24 || png.byteLength > 64 * 1024 * 1024
    || value.width !== 780 || !Number.isSafeInteger(value.height) || (value.height as number) < 1 || (value.height as number) > 60_000
    || !Number.isSafeInteger(value.heightCss) || (value.heightCss as number) < 1 || (value.heightCss as number) > 30_000
    || value.dpr !== 2 || value.viewportWidth !== 390 || value.viewportHeight !== 844
    || !Number.isSafeInteger(value.segments) || (value.segments as number) < 1 || (value.segments as number) > 8
    || value.captureEngine !== 'chromium-cdp' || typeof value.captureEngineVersion !== 'string' || value.captureEngineVersion.length > 128
    || typeof value.captureCheckScope !== 'string' || value.captureCheckScope.length > 256
    || typeof value.capturedAt !== 'string' || Number.isNaN(Date.parse(value.capturedAt))
    || typeof value.fontFamily !== 'string' || value.fontFamily.length > 256) return null;
  return {
    ok: true,
    buildId: value.buildId,
    sourceHash: value.sourceHash,
    png,
    width: value.width,
    height: value.height as number,
    heightCss: value.heightCss as number,
    dpr: value.dpr,
    viewportWidth: value.viewportWidth,
    viewportHeight: value.viewportHeight,
    segments: value.segments as number,
    captureEngine: value.captureEngine,
    captureEngineVersion: value.captureEngineVersion,
    captureCheckScope: value.captureCheckScope,
    capturedAt: value.capturedAt,
    fontFamily: value.fontFamily
  };
}

// OPT-U03：人工接管包的入参本机校验（非法参数不发 IPC）。与主进程同口径：
// workId ^[a-zA-Z0-9_-]{1,64}$、1–18 张、扩展名 png/jpg/webp/gif、单张 1B–20MB、总量 ≤100MB。
const XHS_MANUAL_PACK_WORK_ID = /^[a-zA-Z0-9_-]{1,64}$/;
const XHS_MANUAL_PACK_MAX_FILES = 18;
const XHS_MANUAL_PACK_MAX_FILE_BYTES = 20 * 1024 * 1024;
const XHS_MANUAL_PACK_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const XHS_MANUAL_PACK_ALLOWED_EXT = new Set(['png', 'jpg', 'webp', 'gif']);
const XHS_MANUAL_PACK_FILE_NAME = /^(?:0[1-9]|1[0-8])(?:_封面)?\.(?:png|jpg|webp|gif)$/;

function parseXhsManualImageInput(raw: unknown): { workId: string; files: XhsManualImageFileInput[] } | null {
  const value = asRecord(raw);
  if (!value || Object.keys(value).sort().join(',') !== 'files,workId') return null;
  if (typeof value.workId !== 'string' || !XHS_MANUAL_PACK_WORK_ID.test(value.workId)) return null;
  if (!Array.isArray(value.files) || value.files.length === 0 || value.files.length > XHS_MANUAL_PACK_MAX_FILES) return null;
  const files: XhsManualImageFileInput[] = [];
  let totalBytes = 0;
  for (const item of value.files) {
    const file = asRecord(item);
    if (!file || Object.keys(file).sort().join(',') !== 'bytes,ext') return null;
    if (typeof file.ext !== 'string' || !XHS_MANUAL_PACK_ALLOWED_EXT.has(file.ext)) return null;
    const bytes = file.bytes instanceof Uint8Array ? file.bytes : null;
    if (!bytes || bytes.byteLength < 1 || bytes.byteLength > XHS_MANUAL_PACK_MAX_FILE_BYTES) return null;
    totalBytes += bytes.byteLength;
    files.push({ ext: file.ext, bytes });
  }
  if (totalBytes > XHS_MANUAL_PACK_MAX_TOTAL_BYTES) return null;
  return { workId: value.workId, files };
}

// 返回值白名单收敛：只允许 count + 安全文件名（纯 basename），路径/目录等多余键整份拒绝。
function parseXhsManualImageExportResult(raw: unknown): XhsManualImageExportResult | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) {
    return typeof value.code === 'string' && value.code.length <= 40
      && typeof value.message === 'string' && value.message.length <= 200
      ? { ok: false, code: value.code, message: value.message }
      : null;
  }
  if (Object.keys(value).sort().join(',') !== 'count,fileNames,ok') return null;
  const count = value.count;
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > XHS_MANUAL_PACK_MAX_FILES) return null;
  if (!Array.isArray(value.fileNames) || value.fileNames.length !== count) return null;
  const fileNames: string[] = [];
  for (const name of value.fileNames) {
    // 只接受 01_封面.<ext> / 02.<ext> 这类纯文件名；带分隔符即视为路径泄漏。
    if (typeof name !== 'string' || name.length > 64 || !XHS_MANUAL_PACK_FILE_NAME.test(name)) return null;
    fileNames.push(name);
  }
  return { ok: true, count, fileNames };
}

// D-01 / UD-01-4：本机视频导入结果白名单收敛——只接受固定字段；本机绝对路径/内部键不进渲染器。
function parseLocalVideoImportFrame(raw: unknown): LocalVideoImportFrame | null {
  const v = asRecord(raw);
  if (!v || typeof v.index !== 'number' || typeof v.dataUrl !== 'string') return null;
  const num = (x: unknown): number | null => typeof x === 'number' && Number.isFinite(x) ? x : null;
  return { index: Math.round(v.index), dataUrl: v.dataUrl.slice(0, 1_000_000), width: num(v.width), height: num(v.height) };
}

function parseLocalVideoImportResult(raw: unknown): LocalVideoImportResult | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) {
    return typeof value.code === 'string' && value.code.length <= 40
      && typeof value.message === 'string' && value.message.length <= 200
      ? { ok: false, code: value.code, message: value.message }
      : null;
  }
  if (typeof value.assetId !== 'string' || !value.assetId) return null;
  const frames = Array.isArray(value.frames)
    ? value.frames.map(parseLocalVideoImportFrame).filter((f): f is LocalVideoImportFrame => f !== null)
    : [];
  const numOrNull = (x: unknown): number | null => typeof x === 'number' && Number.isFinite(x) ? x : null;
  return {
    ok: true,
    assetId: value.assetId,
    role: typeof value.role === 'string' ? value.role : 'primary_video',
    fileName: typeof value.fileName === 'string' ? value.fileName : '',
    storageMode: 'desktop_local',
    sha256: typeof value.sha256 === 'string' ? value.sha256 : null,
    durationMs: numOrNull(value.durationMs),
    width: numOrNull(value.width),
    height: numOrNull(value.height),
    fps: numOrNull(value.fps),
    degraded: value.degraded === true,
    warning: typeof value.warning === 'string' ? value.warning : '',
    frames,
    duplicate: value.duplicate === true,
  };
}

// OPT-U04：返回值白名单收敛——只允许 {ok:true} 或 {ok:false,code,message}，多余键整份拒绝。
function parseDesktopUiActionResult(raw: unknown): DesktopUiActionResult | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) {
    return typeof value.code === 'string' && value.code.length <= 40
      && typeof value.message === 'string' && value.message.length <= 200
      ? { ok: false, code: value.code, message: value.message }
      : null;
  }
  return Object.keys(value).length === 1 ? { ok: true } : null;
}

// OPT-E02（docs/43 §5）：更新状态白名单——严格 9 键、枚举合法、字符串长度受限；
// 下载链接只接受空串或 https 开头，SHA-256 只接受空串或 64 位十六进制。
function parseDesktopUpdateStatus(raw: unknown): DesktopUpdateStatus | null {
  const value = asRecord(raw);
  if (!value) return null;
  if (Object.keys(value).sort().join(',') !==
    'checkedAt,currentVersion,downloadUrl,error,latestVersion,releaseNotes,sha256,status,updateAvailable') return null;
  if (!['idle', 'checking', 'update-available', 'up-to-date', 'unconfigured', 'error']
    .includes(String(value.status))) return null;
  if (typeof value.updateAvailable !== 'boolean') return null;
  if (value.checkedAt !== null
    && (typeof value.checkedAt !== 'number' || !Number.isSafeInteger(value.checkedAt) || value.checkedAt < 0)) return null;
  const bounded = (key: string, max: number): string | null => {
    const item = value[key];
    return typeof item === 'string' && item.length <= max ? item : null;
  };
  const currentVersion = bounded('currentVersion', 64);
  const latestVersion = bounded('latestVersion', 64);
  const releaseNotes = typeof value.releaseNotes === 'string' && Array.from(value.releaseNotes).length <= 2000
    ? value.releaseNotes
    : null;
  const downloadUrl = bounded('downloadUrl', 4096);
  const sha256 = bounded('sha256', 64);
  const error = bounded('error', 200);
  if (currentVersion === null || latestVersion === null || releaseNotes === null
    || downloadUrl === null || sha256 === null || error === null) return null;
  if (downloadUrl !== '' && !downloadUrl.startsWith('https://')) return null;
  if (sha256 !== '' && !/^[0-9a-f]{64}$/.test(sha256)) return null;
  return {
    status: value.status as DesktopUpdateStatusKind,
    currentVersion,
    latestVersion,
    updateAvailable: value.updateAvailable,
    releaseNotes,
    downloadUrl,
    sha256,
    checkedAt: value.checkedAt as number | null,
    error,
  };
}

function parseDesktopUpdateStatusResult(raw: unknown): DesktopUpdateStatusResult | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) {
    return typeof value.code === 'string' && value.code.length <= 40
      && typeof value.message === 'string' && value.message.length <= 200
      ? { ok: false, code: value.code, message: value.message }
      : null;
  }
  if (Object.keys(value).sort().join(',') !== 'ok,status') return null;
  const status = parseDesktopUpdateStatus(value.status);
  return status ? { ok: true, status } : null;
}

function parseDesktopUpdateOpenResult(raw: unknown): DesktopUpdateOpenResult | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) {
    return typeof value.code === 'string' && value.code.length <= 40
      && typeof value.message === 'string' && value.message.length <= 200
      ? { ok: false, code: value.code, message: value.message }
      : null;
  }
  return Object.keys(value).length === 1 ? { ok: true } : null;
}

// POLISH-02（docs/43 §4 第 3.2 条）：16 键摘要的严格白名单——键集合必须完全相等，
// 多余键（apiKey/filePath/deviceId/...）整份拒绝；枚举、布尔、非负安全整数逐项校验。
const DESKTOP_CLIENT_DIAGNOSTICS_KEYS =
  'activeModelRequests,appVersion,arch,channelMessage,channelState,connectionState,deviceRegistered,electronVersion,localConfigAvailable,mode,modelCount,platform,reauthRequired,routeRevision,signedIn,storageAvailable';

function parseDesktopClientDiagnostics(raw: unknown): DesktopClientDiagnostics | null {
  const value = asRecord(raw);
  if (!value || Object.keys(value).sort().join(',') !== DESKTOP_CLIENT_DIAGNOSTICS_KEYS) return null;
  const bounded = (key: string, max: number): string | null => {
    const item = value[key];
    return typeof item === 'string' && item.length <= max ? item : null;
  };
  const appVersion = bounded('appVersion', 64);
  const electronVersion = bounded('electronVersion', 64);
  const platform = bounded('platform', 32);
  const arch = bounded('arch', 32);
  const channelMessage = bounded('channelMessage', 200);
  if (appVersion === null || electronVersion === null || platform === null
    || arch === null || channelMessage === null) return null;
  const connectionState = value.connectionState;
  if (!['online', 'offline', 'unknown'].includes(String(connectionState))) return null;
  const mode = value.mode;
  if (!['server', 'desktop'].includes(String(mode))) return null;
  const channelState = value.channelState;
  if (!['disconnected', 'connecting', 'ready', 'error'].includes(String(channelState))) return null;
  for (const key of ['signedIn', 'reauthRequired', 'storageAvailable', 'localConfigAvailable']) {
    if (typeof value[key] !== 'boolean') return null;
  }
  if (value.deviceRegistered !== null && typeof value.deviceRegistered !== 'boolean') return null;
  for (const key of ['routeRevision', 'activeModelRequests']) {
    const item = value[key];
    if (typeof item !== 'number' || !Number.isSafeInteger(item) || item < 0) return null;
  }
  if (value.modelCount !== null
    && (typeof value.modelCount !== 'number' || !Number.isSafeInteger(value.modelCount) || value.modelCount < 0)) return null;
  return {
    appVersion,
    electronVersion,
    platform,
    arch,
    connectionState: connectionState as DesktopClientDiagnostics['connectionState'],
    mode: mode as DesktopClientDiagnostics['mode'],
    channelState: channelState as DesktopClientDiagnostics['channelState'],
    channelMessage,
    routeRevision: value.routeRevision as number,
    signedIn: value.signedIn as boolean,
    reauthRequired: value.reauthRequired as boolean,
    storageAvailable: value.storageAvailable as boolean,
    localConfigAvailable: value.localConfigAvailable as boolean,
    deviceRegistered: value.deviceRegistered as boolean | null,
    modelCount: value.modelCount as number | null,
    activeModelRequests: value.activeModelRequests as number,
  };
}

function parseDesktopClientDiagnosticsResult(raw: unknown): DesktopClientDiagnosticsResult | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) {
    return typeof value.code === 'string' && value.code.length <= 40
      && typeof value.message === 'string' && value.message.length <= 200
      ? { ok: false, code: value.code, message: value.message }
      : null;
  }
  if (Object.keys(value).sort().join(',') !== 'diagnostics,ok') return null;
  const diagnostics = parseDesktopClientDiagnostics(value.diagnostics);
  return diagnostics ? { ok: true, diagnostics } : null;
}

function parseDesktopClientDiagnosticsExportResult(raw: unknown): DesktopClientDiagnosticsExportResult | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) {
    return typeof value.code === 'string' && value.code.length <= 40
      && typeof value.message === 'string' && value.message.length <= 200
      ? { ok: false, code: value.code, message: value.message }
      : null;
  }
  if (Object.keys(value).sort().join(',') !== 'canceled,ok') return null;
  return typeof value.canceled === 'boolean' ? { ok: true, canceled: value.canceled } : null;
}

function parseOkFailure(raw: unknown): { ok: false; code: string; message: string } | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) {
    return typeof value.code === 'string' && value.code.length <= 40
      && typeof value.message === 'string' && value.message.length <= 200
      ? { ok: false, code: value.code, message: value.message }
      : null;
  }
  return null;
}

function parseServerLatencyResult(raw: unknown): ServerLatencyResult | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) return parseOkFailure(raw);
  if (Object.keys(value).sort().join(',') !== 'latencyMs,ok') return null;
  const latencyMs = value.latencyMs;
  if (typeof latencyMs !== 'number' || !Number.isFinite(latencyMs) || latencyMs < 0) return null;
  return { ok: true, latencyMs: Math.round(latencyMs) };
}

function parseLocalCacheStatsResult(raw: unknown): LocalCacheStatsResult | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) return parseOkFailure(raw);
  if (Object.keys(value).sort().join(',') !== 'cacheBytes,fileCount,ok') return null;
  const cacheBytes = value.cacheBytes;
  const fileCount = value.fileCount;
  if (typeof cacheBytes !== 'number' || !Number.isFinite(cacheBytes) || cacheBytes < 0) return null;
  if (typeof fileCount !== 'number' || !Number.isInteger(fileCount) || fileCount < 0) return null;
  return { ok: true, cacheBytes: Math.round(cacheBytes), fileCount };
}

// OPT-U04：平台登录入参本机校验（非法即回 invalid_argument 且不发 IPC）。
function parseDesktopPlatformLoginInput(raw: unknown): DesktopPlatformLoginInput | null {
  const value = asRecord(raw);
  if (!value || Object.keys(value).sort().join(',') !== PLATFORM_LOGIN_KEYS) return null;
  const accountId = value.accountId;
  const platform = value.platform;
  if (!isUuid(accountId)) return null;
  if (typeof platform !== 'string' || !DESKTOP_UI_PLATFORMS.has(platform as DesktopUiPlatform)) return null;
  return { accountId, platform: platform as DesktopUiPlatform };
}

// OPT-U04：本机设置面板入参本机校验（只接受六个固定动作字符串；非法即回 invalid_argument 且不发 IPC）。
function parseDesktopSettingsAction(raw: unknown): DesktopUiSettingsAction | null {
  if (typeof raw !== 'string' || !DESKTOP_UI_SETTINGS_ACTIONS.has(raw as DesktopUiSettingsAction)) return null;
  return raw as DesktopUiSettingsAction;
}

function parseComputerWindowListResult(raw: unknown): ComputerWindowListResult | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) {
    return typeof value.code === 'string' && value.code.length <= 60
      && typeof value.message === 'string' && value.message.length <= 200
      ? { ok: false, code: value.code, message: value.message }
      : null;
  }
  if (!Array.isArray(value.windows) || value.windows.length > 200) return null;
  const windows: ComputerWindowView[] = [];
  for (const item of value.windows) {
    const win = asRecord(item);
    if (!win || typeof win.handle !== 'string' || !/^[0-9a-f]{32}$/.test(win.handle)) return null;
    // DEV-CU P5-2（用户选定方案①）：窗口列表补 pid——观察/动作意图必填 pid，而 handle 是不可逆
    // 摘要无法反解。pid 只在本机渲染器↔主进程之间流动，不进服务端、不进模型上下文；
    // C09 仍禁 process_path / hwnd / class_name / 完整标题全集，越界字段不进构造结果。
    if (!Number.isInteger(win.pid) || (win.pid as number) <= 0) return null;
    if (typeof win.process !== 'string' || win.process.length > 120) return null;
    if (typeof win.title !== 'string' || win.title.length > 256) return null;
    if (typeof win.forbidden !== 'boolean') return null;
    windows.push({ pid: win.pid as number, handle: win.handle, process: win.process, title: win.title, forbidden: win.forbidden });
  }
  return { ok: true, windows };
}

// DT-04：UIA 读取结果白名单。worker 失败时返回 {ok:false,error}，映射为 code 透出。
function parseComputerUiaViewResult(raw: unknown): ComputerUiaViewResult | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) {
    return typeof value.error === 'string' && value.error.length <= 60
      ? { ok: false, code: value.error, message: 'UIA 读取失败。' }
      : null;
  }
  if (typeof value.window !== 'string' || value.window.length > 256) return null;
  if (!Array.isArray(value.controls) || value.controls.length > 200) return null;
  const controls: ComputerUiaControl[] = [];
  for (const item of value.controls) {
    const c = asRecord(item);
    if (!c) return null;
    // C09：逐控件四键白名单——进程路径/句柄/类名等越界字段整批拒绝。
    if (Object.keys(c).sort().join(',') !== 'id,name,type,value') return null;
    if (typeof c.id !== 'string' || c.id.length > 200) return null;
    if (typeof c.type !== 'string' || c.type.length > 60) return null;
    if (typeof c.name !== 'string' || c.name.length > 500) return null;
    if (typeof c.value !== 'string' || c.value.length > 4000) return null;
    controls.push({ id: c.id, type: c.type, name: c.name, value: c.value });
  }
  return { ok: true, window: value.window, controls };
}

// DT-04：UIA 单控件动作结果白名单。
function parseComputerUiaInvokeResult(raw: unknown): ComputerUiaInvokeResult | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) {
    return typeof value.error === 'string' && value.error.length <= 60
      ? { ok: false, code: value.error, message: 'UIA 动作失败。' }
      : null;
  }
  return typeof value.action === 'string' && ['invoke', 'setvalue'].includes(value.action)
    ? { ok: true, action: value.action }
    : null;
}

// DEV-CU P3-7（步骤 2/3）：observe 节点递归校验。键集合整批拒绝；
// 长度上限逐项：name <=500、value <=4000、ref <=64、树深 <=50。
const COMPUTER_OBSERVE_NODE_KEYS = 'available_actions,bounds,children,children_count,depth,name,ref_id,role,states,value';
const COMPUTER_OBSERVE_ACTIONS = new Set([
  'Click', 'DoubleClick', 'RightClick', 'TripleClick', 'Hover', 'Drag', 'SetValue',
  'TypeText', 'Clear', 'Select', 'Expand', 'Collapse', 'Toggle', 'Check', 'Uncheck',
  'Scroll', 'ScrollTo', 'SetFocus', 'Observe',
]);
const COMPUTER_OBSERVE_STATES = new Set([
  'enabled', 'disabled', 'visible', 'offscreen', 'checked', 'unchecked',
  'indeterminate', 'expanded', 'collapsed', 'secure', 'focused', 'selected',
]);

// §4.12 控件上限 200：树形态下以「节点总数」落点（worker 侧节点上限同为 200）。
const COMPUTER_OBSERVE_NODE_LIMIT = 200;

type ObserveCounter = { nodes: number };

function parseComputerObserveNode(raw: unknown, depth: number, counter: ObserveCounter): ComputerUiaObserveNode | null {
  if (depth > 50) return null;
  counter.nodes += 1;
  if (counter.nodes > COMPUTER_OBSERVE_NODE_LIMIT) return null;
  const node = asRecord(raw);
  if (!node) return null;
  if (Object.keys(node).sort().join(',') !== COMPUTER_OBSERVE_NODE_KEYS) return null;
  if (typeof node.role !== 'string' || node.role.length === 0 || node.role.length > 40) return null;
  if (typeof node.name !== 'string' || node.name.length > 500) return null;
  if (typeof node.value !== 'string' || node.value.length > 4000) return null;
  if (typeof node.ref_id !== 'string' || node.ref_id.length > 64) return null;
  if (!Array.isArray(node.available_actions)) return null;
  const actions: string[] = [];
  for (const a of node.available_actions) {
    if (typeof a !== 'string' || !COMPUTER_OBSERVE_ACTIONS.has(a)) return null;
    actions.push(a);
  }
  if (!Array.isArray(node.states)) return null;
  const states: string[] = [];
  for (const st of node.states) {
    if (typeof st !== 'string' || !COMPUTER_OBSERVE_STATES.has(st)) return null;
    states.push(st);
  }
  const b = asRecord(node.bounds);
  if (!b) return null;
  for (const k of ['x', 'y', 'w', 'h']) {
    if (!Number.isFinite(b[k])) return null;
  }
  const childrenCount = node.children_count;
  const nodeDepth = node.depth;
  if (typeof childrenCount !== 'number' || !Number.isInteger(childrenCount) || childrenCount < 0) return null;
  if (typeof nodeDepth !== 'number' || !Number.isInteger(nodeDepth) || nodeDepth < 0) return null;
  if (!Array.isArray(node.children)) return null;
  const children: ComputerUiaObserveNode[] = [];
  for (const child of node.children) {
    const parsed = parseComputerObserveNode(child, depth + 1, counter);
    if (!parsed) return null;
    children.push(parsed);
  }
  return {
    role: node.role, name: node.name, value: node.value, ref_id: node.ref_id,
    available_actions: actions, states,
    bounds: { x: Number(b.x), y: Number(b.y), w: Number(b.w), h: Number(b.h) },
    children, children_count: childrenCount, depth: nodeDepth,
  };
}

function parseComputerUiaObserveResult(raw: unknown): ComputerUiaObserveResult | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) {
    return typeof value.error === 'string' && value.error.length <= 60
      ? { ok: false, code: value.error, message: 'UIA 观察失败。' }
      : null;
  }
  if (typeof value.snapshot_id !== 'string' || value.snapshot_id.length === 0 || value.snapshot_id.length > 64) return null;
  const revision = value.revision;
  const refCount = value.ref_count;
  const nodesObserved = value.nodes_observed;
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0) return null;
  if (typeof refCount !== 'number' || !Number.isInteger(refCount) || refCount < 0) return null;
  if (typeof value.complete !== 'boolean') return null;
  if (typeof nodesObserved !== 'number' || !Number.isInteger(nodesObserved) || nodesObserved < 0) return null;
  if (value.truncated !== undefined && typeof value.truncated !== 'boolean') return null;
  if (value.identity_unproven !== undefined && typeof value.identity_unproven !== 'boolean') return null;
  const tree = parseComputerObserveNode(value.tree, 0, { nodes: 0 });
  if (!tree) return null;
  const result: ComputerUiaObserveResult = {
    ok: true, snapshot_id: value.snapshot_id, revision,
    ref_count: refCount, complete: value.complete, nodes_observed: nodesObserved,
    tree,
  };
  if (value.truncated === true) result.truncated = true;
  if (value.identity_unproven === true) result.identity_unproven = true;
  return result;
}

const COMPUTER_ACT_DELIVERY_RETRY: Record<string, string> = {
  not_delivered: 'safe', delivery_uncertain: 'unsafe', delivered_unverified: 'unsafe',
  delivered_verified: 'unsafe', unknown: 'unknown',
};
function parseComputerUiaActResult(raw: unknown): ComputerUiaActResult | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) {
    return typeof value.error === 'string' && value.error.length <= 60
      ? { ok: false, code: value.error, message: 'UIA 动作失败。' }
      : null;
  }
  if (typeof value.action !== 'string' || value.action.length === 0 || value.action.length > 32) return null;
  const disp = asRecord(value.disposition);
  if (!disp) return null;
  const delivery = typeof disp.delivery === 'string' ? disp.delivery : '';
  const retry = typeof disp.retry === 'string' ? disp.retry : '';
  if (!delivery || COMPUTER_ACT_DELIVERY_RETRY[delivery] !== retry) return null;
  const result: ComputerUiaActResult = {
    ok: true, action: value.action, disposition: { delivery, retry },
  };
  if (value.snapshot_id !== undefined) {
    if (typeof value.snapshot_id !== 'string' || value.snapshot_id.length > 64) return null;
    result.snapshot_id = value.snapshot_id;
  }
  if (value.ref !== undefined) {
    if (typeof value.ref !== 'string' || value.ref.length > 64) return null;
    result.ref = value.ref;
  }
  if (value.verification_scope !== undefined) {
    if (typeof value.verification_scope !== 'string' || value.verification_scope.length > 32) return null;
    result.verification_scope = value.verification_scope;
  }
  if (value.verification_reason !== undefined) {
    if (typeof value.verification_reason !== 'string' || value.verification_reason.length > 64) return null;
    result.verification_reason = value.verification_reason;
  }
  if (value.steps !== undefined) {
    if (!Array.isArray(value.steps) || value.steps.length > 20) return null;
    const steps: Array<{ label: string; outcome: string; mechanism: string }> = [];
    for (const step of value.steps) {
      const st = asRecord(step);
      if (!st || typeof st.label !== 'string' || st.label.length === 0 || st.label.length > 80
        || typeof st.outcome !== 'string' || st.outcome.length > 24
        || typeof st.mechanism !== 'string' || st.mechanism !== 'semantic_api') return null;
      steps.push({ label: st.label, outcome: st.outcome, mechanism: st.mechanism });
    }
    result.steps = steps;
  }
  return result;
}

function parseComputerUiaInvalidateResult(raw: unknown): ComputerUiaInvalidateResult | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) {
    return typeof value.error === 'string' && value.error.length <= 60
      ? { ok: false, code: value.error, message: '撤销失败。' }
      : null;
  }
  const cleared = value.cleared;
  if (typeof cleared !== 'number' || !Number.isInteger(cleared) || cleared < 0) return null;
  return { ok: true, cleared };
}

function parseBrowserTabListResult(raw: unknown): BrowserTabListResult | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) {
    return typeof value.code === 'string' && value.code.length <= 60
      && typeof value.message === 'string' && value.message.length <= 200
      ? { ok: false, code: value.code, message: value.message }
      : null;
  }
  if (!Array.isArray(value.tabs) || value.tabs.length > 200) return null;
  const tabs: BrowserTabView[] = [];
  for (const item of value.tabs) {
    const tab = asRecord(item);
    if (!tab || typeof tab.tab_id !== 'number' || !Number.isSafeInteger(tab.tab_id)) return null;
    if (typeof tab.title !== 'string' || tab.title.length > 120) return null;
    if (typeof tab.origin !== 'string' || tab.origin.length > 200) return null;
    if (typeof tab.window_id !== 'number' || !Number.isSafeInteger(tab.window_id)) return null;
    if (typeof tab.active !== 'boolean') return null;
    tabs.push({ tab_id: tab.tab_id, title: tab.title, origin: tab.origin, window_id: tab.window_id, active: tab.active });
  }
  return { ok: true, tabs };
}

function parseBrowserTabFocusResult(raw: unknown): BrowserTabFocusResult | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) {
    return typeof value.code === 'string' && value.code.length <= 60
      && typeof value.message === 'string' && value.message.length <= 200
      ? { ok: false, code: value.code, message: value.message }
      : null;
  }
  return typeof value.tab_id === 'number' && Number.isSafeInteger(value.tab_id) && value.tab_id > 0
    ? { ok: true, tab_id: value.tab_id }
    : null;
}

function parseBrowserPairingStateResult(raw: unknown): BrowserPairingStateResult | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) {
    return typeof value.code === 'string' && value.code.length <= 60
      && typeof value.message === 'string' && value.message.length <= 200
      ? { ok: false, code: value.code, message: value.message }
      : null;
  }
  const snap = asRecord(value.snapshot);
  if (!snap) return null;
  // 白名单键集合断言：任何多余键（如 session_key/hkdf_salt/hmac）整份拒绝。
  if (Object.keys(snap).sort().join(',') !== 'extension_instance_id,host_pid,pairing,state') return null;
  if (!['unpaired', 'pairing', 'paired', 'revoked'].includes(String(snap.state))) return null;
  if (snap.extension_instance_id !== null
    && (typeof snap.extension_instance_id !== 'string' || snap.extension_instance_id.length > 64)) return null;
  if (snap.host_pid !== null && (typeof snap.host_pid !== 'number' || !Number.isSafeInteger(snap.host_pid))) return null;
  let pairing: BrowserPairingSnapshot['pairing'] = null;
  if (snap.pairing !== null) {
    const p = asRecord(snap.pairing);
    if (!p) return null;
    if (Object.keys(p).sort().join(',') !== 'code,expired,expires_at') return null;
    // 桥生成短码固定 6 位数字（crypto.randomInt + padStart）；形态不符即拒绝。
    if (typeof p.code !== 'string' || !/^[0-9]{6}$/.test(p.code)) return null;
    if (typeof p.expires_at !== 'number' || !Number.isSafeInteger(p.expires_at)) return null;
    if (typeof p.expired !== 'boolean') return null;
    pairing = { code: p.code, expires_at: p.expires_at, expired: p.expired };
  }
  return {
    ok: true,
    snapshot: {
      state: snap.state as BrowserPairingSnapshot['state'],
      pairing,
      extension_instance_id: snap.extension_instance_id as string | null,
      host_pid: snap.host_pid as number | null,
    },
  };
}

function parseBrowserPairingConfirmResult(raw: unknown): BrowserPairingConfirmResult | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) {
    return typeof value.code === 'string' && value.code.length <= 60
      && typeof value.message === 'string' && value.message.length <= 200
      ? { ok: false, code: value.code, message: value.message }
      : null;
  }
  if (Object.keys(value).sort().join(',') !== 'extension_instance_id,ok') return null;
  if (value.extension_instance_id !== null
    && (typeof value.extension_instance_id !== 'string' || value.extension_instance_id.length > 64)) return null;
  return { ok: true, extension_instance_id: value.extension_instance_id as string | null };
}

function parseMcpValidateResult(raw: unknown): McpValidateResult | null {
  const value = asRecord(raw);
  if (!value || typeof value.ok !== 'boolean') return null;
  if (!value.ok) {
    return typeof value.code === 'string' && value.code.length <= 40
      && typeof value.message === 'string' && value.message.length <= 300
      ? { ok: false, code: value.code, message: value.message }
      : null;
  }
  const catalog = asRecord(value.catalog);
  if (!catalog) return null;
  const server = asRecord(catalog.server_info);
  if (!server || typeof server.name !== 'string' || typeof server.version !== 'string'
    || typeof server.protocol_version !== 'string') return null;
  if (!Array.isArray(catalog.tools) || catalog.tools.length > 500) return null;
  const tools: McpToolDescriptorView[] = [];
  for (const item of catalog.tools) {
    const tool = asRecord(item);
    if (!tool || typeof tool.name !== 'string' || tool.name.length > 200) return null;
    if (typeof tool.description_hash !== 'string' || !/^[0-9a-f]{16}$/.test(tool.description_hash)) return null;
    if (typeof tool.input_schema !== 'object' || tool.input_schema === null) return null;
    tools.push({ name: tool.name, description_hash: tool.description_hash, input_schema: tool.input_schema, ...(tool.output_schema !== undefined ? { output_schema: tool.output_schema } : {}) });
  }
  if (typeof catalog.catalog_revision !== 'string' || catalog.catalog_revision.length > 64) return null;
  return { ok: true, catalog: { tools, server_info: { name: server.name, version: server.version, protocol_version: server.protocol_version }, catalog_revision: catalog.catalog_revision } };
}

function parseMcpOAuthStatus(raw: unknown): McpOAuthStatus | null {
  const value = asRecord(raw);
  if (!value) return null;
  // 白名单字段：任何多余键（如 access_token/refresh_token）都视为非法——令牌零泄漏断言。
  if (Object.keys(value).sort().join(',') !== 'expires_at,has_refresh,state') return null;
  if (!['unauthorized', 'authorizing', 'authorized', 'needs_reauth'].includes(String(value.state))) return null;
  if (value.expires_at !== null && (typeof value.expires_at !== 'string' || value.expires_at.length > 40 || Number.isNaN(Date.parse(value.expires_at)))) return null;
  if (typeof value.has_refresh !== 'boolean') return null;
  return { state: value.state as McpOAuthStatus['state'], expires_at: value.expires_at as string | null, has_refresh: value.has_refresh };
}

function parseMcpOAuthStartResult(raw: unknown): McpOAuthStartResult | null {
  const value = asRecord(raw);
  if (!value || Object.keys(value).sort().join(',') !== 'ok,reason,state') return null;
  if (typeof value.ok !== 'boolean' || typeof value.state !== 'string' || typeof value.reason !== 'string' || value.reason.length > 200) return null;
  return { ok: value.ok, state: value.state, reason: value.reason };
}

function parsePlatformIntentResult(raw: unknown): PlatformIntentResult | null {  const value = asRecord(raw);
  if (!value || !isUuid(value.requestId) || !isUuid(value.accountId)) return null;
  if (!['platform-account-sync', 'platform-metrics-refresh', 'platform-sync-resume'].includes(String(value.kind))) return null;
  if (!['queued', 'existing', 'no_targets', 'failed'].includes(String(value.status))) return null;
  if (value.message !== undefined && (typeof value.message !== 'string' || value.message.length > 200)) return null;
  if (value.operationId !== undefined && !isUuid(value.operationId)) return null;
  if (value.errorCode !== undefined && (typeof value.errorCode !== 'string' || !/^(platform_|ipc_)[a-z_]+$/.test(value.errorCode))) return null;
  if (value.nextAllowedAt !== undefined) {
    if (typeof value.nextAllowedAt !== 'string' || value.nextAllowedAt.length === 0 || value.nextAllowedAt.length > 40
      || !Number.isFinite(Date.parse(value.nextAllowedAt))) return null;
  }

  const kind = value.kind as PlatformIntentResult['kind'];
  const status = value.status as PlatformIntentResult['status'];
  if (kind === 'platform-sync-resume' && (status !== 'queued' && status !== 'failed' || !isUuid(value.operationId))) return null;
  const nextAllowedAt = typeof value.nextAllowedAt === 'string' ? new Date(value.nextAllowedAt).toISOString() : undefined;

  return {
    kind,
    requestId: value.requestId,
    accountId: value.accountId,
    status,
    ...(isUuid(value.operationId) ? { operationId: value.operationId } : {}),
    ...(typeof value.message === 'string' ? { message: value.message } : {}),
    ...(typeof value.errorCode === 'string' ? { errorCode: value.errorCode } : {}),
    ...(nextAllowedAt ? { nextAllowedAt } : {})
  };
}

function parseClientHealth(raw: unknown): DesktopClientHealth | null {
  const value = asRecord(raw);
  if (!value || Object.keys(value).sort().join(',') !== 'channelMessage,channelState,collection,presence') return null;
  if (!['disconnected', 'connecting', 'ready', 'error'].includes(String(value.channelState))
    || typeof value.channelMessage !== 'string' || value.channelMessage.length > 200) return null;
  const collection = asRecord(value.collection);
  const presence = asRecord(value.presence);
  if (!collection || Object.keys(collection).sort().join(',') !== 'message,status,updatedAt'
    || !['idle', 'running', 'partial', 'failed'].includes(String(collection.status))
    || typeof collection.message !== 'string' || collection.message.length > 200
    || !(collection.updatedAt === null || (typeof collection.updatedAt === 'number' && Number.isSafeInteger(collection.updatedAt) && collection.updatedAt >= 0))) return null;
  if (!presence || Object.keys(presence).sort().join(',') !== 'message,status,updatedAt'
    || !['unknown', 'online', 'offline', 'error'].includes(String(presence.status))
    || typeof presence.message !== 'string' || presence.message.length > 200
    || !(presence.updatedAt === null || (typeof presence.updatedAt === 'number' && Number.isSafeInteger(presence.updatedAt) && presence.updatedAt >= 0))) return null;
  return {
    channelState: value.channelState as DesktopClientHealth['channelState'],
    channelMessage: value.channelMessage,
    collection: {
      status: collection.status as DesktopClientHealth['collection']['status'],
      message: collection.message,
      updatedAt: collection.updatedAt as number | null
    },
    presence: {
      status: presence.status as DesktopClientHealth['presence']['status'],
      message: presence.message,
      updatedAt: presence.updatedAt as number | null
    }
  };
}

ipcRenderer.on(OPEN_SETTINGS_CHANNEL, () => {
  if (openSettingsListeners.size === 0) {
    pendingOpenSettings = true;
    return;
  }
  for (const listener of openSettingsListeners) listener();
});

ipcRenderer.on(LOCAL_SETTINGS_STATE_CHANNEL, (_event: IpcRendererEvent, state: LocalSettingsState) => {
  if (!state || typeof state.dirty !== 'boolean' || typeof state.busy !== 'boolean') return;
  latestLocalSettingsState = { dirty: state.dirty, busy: state.busy };
  for (const listener of localSettingsStateListeners) listener(latestLocalSettingsState);
});

ipcRenderer.on(PLATFORM_INTENT_RESULT_CHANNEL, (_event: IpcRendererEvent, raw: unknown) => {
  const result = parsePlatformIntentResult(raw);
  if (!result) return;
  for (const listener of platformIntentResultListeners) listener(result);
});

ipcRenderer.on(CLIENT_HEALTH_CHANNEL, (_event: IpcRendererEvent, raw: unknown) => {
  const health = parseClientHealth(raw);
  if (!health) return;
  latestClientHealth = health;
  for (const listener of clientHealthListeners) listener(health);
});

ipcRenderer.on(DESKTOP_UI_UPDATE_STATUS_CHANNEL, (_event: IpcRendererEvent, raw: unknown) => {
  const status = parseDesktopUpdateStatus(raw);
  if (!status) return;
  latestUpdateStatus = status;
  for (const listener of updateStatusListeners) listener(status);
});

ipcRenderer.on(DEVICE_SESSION_EVENT_CHANNEL, (_event: IpcRendererEvent, raw: unknown) => {
  const value = asRecord(raw);
  if (!value || typeof value.kind !== 'string') return;
  const event: DeviceSessionEventView = { kind: value.kind };
  if (typeof value.sessionId === 'string') event.sessionId = value.sessionId;
  if (value.state !== undefined) event.state = value.state;
  for (const listener of deviceSessionEventListeners) listener(event);
});

contextBridge.exposeInMainWorld('opsDesktopUI', {
  onOpenSettings(listener: SettingsOpenListener) {
    openSettingsListeners.add(listener);
    if (pendingOpenSettings) {
      pendingOpenSettings = false;
      listener();
    }
    return () => openSettingsListeners.delete(listener);
  },
  onLocalSettingsState(listener: LocalSettingsStateListener) {
    localSettingsStateListeners.add(listener);
    if (latestLocalSettingsState) listener(latestLocalSettingsState);
    return () => localSettingsStateListeners.delete(listener);
  },
  onPlatformIntentResult(listener: PlatformIntentResultListener) {
    platformIntentResultListeners.add(listener);
    return () => platformIntentResultListeners.delete(listener);
  },
  onClientHealth(listener: ClientHealthListener) {
    clientHealthListeners.add(listener);
    if (latestClientHealth) listener(latestClientHealth);
    return () => clientHealthListeners.delete(listener);
  },
  // OPT-E02（docs/43 §5）：更新状态推送——与 onClientHealth 同模式，新订阅者若有缓存立即回放。
  onUpdateStatus(listener: DesktopUpdateStatusListener) {
    updateStatusListeners.add(listener);
    if (latestUpdateStatus) listener(latestUpdateStatus);
    return () => updateStatusListeners.delete(listener);
  },
  async getUpdateStatus(): Promise<DesktopUpdateStatusResult> {
    let raw: unknown;
    try {
      raw = await ipcRenderer.invoke(DESKTOP_UI_GET_UPDATE_STATUS_CHANNEL);
    } catch {
      return { ok: false, code: 'desktop_update_unavailable', message: '本机客户端更新状态暂不可用，请重试。' };
    }
    return parseDesktopUpdateStatusResult(raw)
      ?? { ok: false, code: 'desktop_update_invalid', message: 'Electron 返回的更新状态无效。' };
  },
  async checkUpdate(): Promise<DesktopUpdateStatusResult> {
    let raw: unknown;
    try {
      raw = await ipcRenderer.invoke(DESKTOP_UI_CHECK_UPDATE_CHANNEL);
    } catch {
      return { ok: false, code: 'desktop_update_unavailable', message: '本机客户端更新检查暂不可用，请重试。' };
    }
    return parseDesktopUpdateStatusResult(raw)
      ?? { ok: false, code: 'desktop_update_invalid', message: 'Electron 返回的更新状态无效。' };
  },
  async openUpdateDownload(): Promise<DesktopUpdateOpenResult> {
    let raw: unknown;
    try {
      raw = await ipcRenderer.invoke(DESKTOP_UI_OPEN_UPDATE_DOWNLOAD_CHANNEL);
    } catch {
      return { ok: false, code: 'desktop_update_unavailable', message: '本机下载页打开暂不可用，请重试。' };
    }
    return parseDesktopUpdateOpenResult(raw)
      ?? { ok: false, code: 'desktop_update_invalid', message: 'Electron 返回的下载结果无效。' };
  },
  // POLISH-02（docs/43 §4 第 3.2 条）：本机诊断——只读摘要（无参）与脱敏导出（无参）。
  // 结果在进入渲染器之前完成 16 键白名单收敛；导出只回取消与否。
  async getClientDiagnostics(): Promise<DesktopClientDiagnosticsResult> {
    let raw: unknown;
    try {
      raw = await ipcRenderer.invoke(DESKTOP_UI_GET_CLIENT_DIAGNOSTICS_CHANNEL);
    } catch {
      return { ok: false, code: 'desktop_diagnostics_unavailable', message: '本机客户端诊断状态暂不可用，请重试。' };
    }
    return parseDesktopClientDiagnosticsResult(raw)
      ?? { ok: false, code: 'desktop_diagnostics_invalid', message: 'Electron 返回的客户端诊断状态无效。' };
  },
  async exportClientDiagnostics(): Promise<DesktopClientDiagnosticsExportResult> {
    let raw: unknown;
    try {
      raw = await ipcRenderer.invoke(DESKTOP_UI_EXPORT_CLIENT_DIAGNOSTICS_CHANNEL);
    } catch {
      return { ok: false, code: 'desktop_diagnostics_unavailable', message: '本机诊断信息导出暂不可用，请重试。' };
    }
    return parseDesktopClientDiagnosticsExportResult(raw)
      ?? { ok: false, code: 'desktop_diagnostics_invalid', message: 'Electron 返回的诊断导出结果无效。' };
  },
  // E-06 / UE-06-1：延迟实测 / 缓存统计 / 固定目录清理。均为无参固定意图，不接受路径入参；
  // 主进程失败已收敛为 { ok:false, code, message }，本侧再做键集合与类型白名单收敛。
  async getServerLatency(): Promise<ServerLatencyResult> {
    let raw: unknown;
    try {
      raw = await ipcRenderer.invoke(DESKTOP_UI_SERVER_LATENCY_CHANNEL);
    } catch {
      return { ok: false, code: 'desktop_latency_unavailable', message: '本机服务端延迟暂不可用，请重试。' };
    }
    return parseServerLatencyResult(raw)
      ?? { ok: false, code: 'desktop_latency_invalid', message: 'Electron 返回的延迟结果无效。' };
  },
  async getLocalCacheStats(): Promise<LocalCacheStatsResult> {
    let raw: unknown;
    try {
      raw = await ipcRenderer.invoke(DESKTOP_UI_LOCAL_CACHE_STATS_CHANNEL);
    } catch {
      return { ok: false, code: 'desktop_cache_unavailable', message: '本机缓存占用暂不可用，请重试。' };
    }
    return parseLocalCacheStatsResult(raw)
      ?? { ok: false, code: 'desktop_cache_invalid', message: 'Electron 返回的缓存占用结果无效。' };
  },
  async clearLocalCache(): Promise<LocalCacheClearResult> {
    let raw: unknown;
    try {
      raw = await ipcRenderer.invoke(DESKTOP_UI_LOCAL_CACHE_CLEAR_CHANNEL);
    } catch {
      return { ok: false, code: 'desktop_cache_unavailable', message: '本机缓存清理暂不可用，请重试。' };
    }
    return parseLocalCacheStatsResult(raw)
      ?? { ok: false, code: 'desktop_cache_invalid', message: 'Electron 返回的缓存清理结果无效。' };
  },
  async captureLongImage(buildId: string): Promise<CXLongImageCaptureResult> {
    if (!isUuid(buildId)) return { ok: false, code: 'invalid_input', message: '长图构建参数无效。' };
    const result = parseCXLongImageCaptureResult(await ipcRenderer.invoke(CX_LONG_IMAGE_CAPTURE_CHANNEL, { buildId }));
    return result ?? { ok: false, code: 'long_image_invalid', message: 'Electron 返回的长图结果无效。' };
  },
  // OPT-U03（docs/43 §4）：小红书人工接管包——按序把本作品图片导出到本机临时目录并打开文件夹。
  // 业务页只给 workId 与图片字节；参数本机校验后转发，返回值只留张数与安全文件名。
  async openXhsManualImageFolder(rawInput: { workId: string; files: XhsManualImageFileInput[] }): Promise<XhsManualImageExportResult> {
    const input = parseXhsManualImageInput(rawInput);
    if (!input) {
      return { ok: false, code: 'invalid_argument', message: '图片导出参数无效：请确认作品标识与 1–18 张 png/jpg/webp/gif 图片的大小限制。' };
    }
    let raw: unknown;
    try {
      raw = await ipcRenderer.invoke(PUBLISH_PACK_XHS_IMAGES_CHANNEL, input);
    } catch {
      return { ok: false, code: 'publish_pack_unavailable', message: '本机图片导出暂不可用，请重试。' };
    }
    return parseXhsManualImageExportResult(raw) ?? { ok: false, code: 'publish_pack_invalid', message: 'Electron 返回的图片导出结果无效。' };
  },
  // OPT-U04（docs/43 §4）：平台重登走固定 IPC——主进程直接打开平台登录窗并派发设置面板，
  // 不再依赖 window.open（桌面 dev 构建会返回 null）。入口非法时本侧直接拒绝、不发 IPC。
  async openPlatformLogin(rawInput: DesktopPlatformLoginInput): Promise<DesktopUiActionResult> {
    const input = parseDesktopPlatformLoginInput(rawInput);
    if (!input) return { ok: false, code: 'invalid_argument', message: '平台登录参数无效。' };
    let raw: unknown;
    try {
      raw = await ipcRenderer.invoke(DESKTOP_UI_OPEN_PLATFORM_LOGIN_CHANNEL, input);
    } catch {
      return { ok: false, code: 'desktop_ui_unavailable', message: '本机平台登录暂不可用，请重试。' };
    }
    return parseDesktopUiActionResult(raw) ?? { ok: false, code: 'desktop_ui_invalid', message: 'Electron 返回的平台登录结果无效。' };
  },
  // OPT-U04（docs/43 §4）：本机设置面板（连接 / AI / 账号设备 / 诊断 / 脱离 / 关闭）同口径。
  // 渲染器按平台登录同一入口传单个动作字符串，本侧转成 { action } 后才发 IPC。
  async setLocalSettingsPanel(rawAction: DesktopUiSettingsAction): Promise<DesktopUiActionResult> {
    const action = parseDesktopSettingsAction(rawAction);
    if (!action) return { ok: false, code: 'invalid_argument', message: '本机设置面板参数无效。' };
    let raw: unknown;
    try {
      raw = await ipcRenderer.invoke(DESKTOP_UI_SETTINGS_PANEL_CHANNEL, { action });
    } catch {
      return { ok: false, code: 'desktop_ui_unavailable', message: '本机设置面板暂不可用，请重试。' };
    }
    return parseDesktopUiActionResult(raw) ?? { ok: false, code: 'desktop_ui_invalid', message: 'Electron 返回的本机设置结果无效。' };
  },
  // DEV-AI27-17（W17b，A12）：本机窗口枚举——只在本机执行，渲染器拿到的是不透明 handle。
  async listComputerWindows(): Promise<ComputerWindowListResult> {
    const result = parseComputerWindowListResult(await ipcRenderer.invoke('computer:list-windows'));
    return result ?? { ok: false, code: 'computer_windows_invalid', message: 'Electron 返回的窗口列表无效。' };
  },
  // DT-04（W17c）：UIA 主链路固定意图——参数本机校验后转发主进程；结果按
  // C09 白名单逐项校验，越界字段整批拒绝，进程路径/截图不进渲染器。
  async readComputerUIA(input: { pid: number; target_summary: string }): Promise<ComputerUiaViewResult> {
    if (!Number.isInteger(input?.pid) || (input as { pid: number }).pid <= 0
      || typeof input?.target_summary !== 'string') {
      return { ok: false, code: 'computer_uia_invalid', message: 'UIA 参数无效。' };
    }
    const result = parseComputerUiaViewResult(await ipcRenderer.invoke('computer:uia-read', { pid: input.pid, target_summary: input.target_summary.slice(0, 256) }));
    return result ?? { ok: false, code: 'computer_uia_invalid', message: 'Electron 返回的 UIA 读取结果无效。' };
  },
  async invokeComputerUIA(input: { pid: number; automation_id: string; value?: string | null; target_summary: string }): Promise<ComputerUiaInvokeResult> {
    if (!Number.isInteger(input?.pid) || (input as { pid: number }).pid <= 0
      || typeof input?.automation_id !== 'string' || input.automation_id.length === 0 || input.automation_id.length > 200
      || typeof input?.target_summary !== 'string') {
      return { ok: false, code: 'computer_uia_invalid', message: 'UIA 参数无效。' };
    }
    const value = input.value === undefined || input.value === null ? null : String(input.value).slice(0, 32768);
    const result = parseComputerUiaInvokeResult(await ipcRenderer.invoke('computer:uia-invoke', { pid: input.pid, automation_id: input.automation_id, value, target_summary: input.target_summary.slice(0, 256) }));
    return result ?? { ok: false, code: 'computer_uia_invalid', message: 'Electron 返回的 UIA 动作结果无效。' };
  },
  // DEV-CU P3-7（步骤 4）：observe/act/invalidate 三个固定意图——参数本机校验后
  // 转发主进程；observe 结果按 §4.12 白名单递归校验（native_id 等内部字段不可枚举，
  // 出现即整批拒绝），act 结果校验 disposition 双字段一致性。
  async observeComputerUIA(input: { pid: number; target_summary: string; grant_id: string; generation: number; max_depth?: number; root_ref?: string; interactive_only?: boolean; compact?: boolean }): Promise<ComputerUiaObserveResult> {
    if (!Number.isInteger(input?.pid) || (input as { pid: number }).pid <= 0
      || typeof input?.target_summary !== 'string'
      || typeof input?.grant_id !== 'string' || input.grant_id.length === 0 || input.grant_id.length > 64
      || !Number.isInteger(input?.generation) || input.generation < 0) {
      return { ok: false, code: 'computer_uia_invalid', message: 'UIA 观察参数无效。' };
    }
    const payload: Record<string, unknown> = {
      pid: input.pid, target_summary: input.target_summary.slice(0, 256),
      grant_id: input.grant_id, generation: input.generation,
    };
    if (input.max_depth !== undefined) {
      if (!Number.isInteger(input.max_depth) || input.max_depth < 0 || input.max_depth > 50) {
        return { ok: false, code: 'computer_uia_invalid', message: 'UIA 观察参数无效。' };
      }
      payload.max_depth = input.max_depth;
    }
    if (input.root_ref !== undefined) {
      // root_ref 与 act.ref 同口径：必须 @<snapshot_id>:e<N>（裸 e1 / 0 序号拒，§4.4）。
      if (typeof input.root_ref !== 'string'
        || !/^@[A-Za-z0-9_-]{3,64}:e[1-9][0-9]{0,9}$/.test(input.root_ref)) {
        return { ok: false, code: 'computer_uia_invalid', message: 'UIA 观察参数无效。' };
      }
      payload.root_ref = input.root_ref;
    }
    if (input.interactive_only !== undefined) payload.interactive_only = input.interactive_only === true;
    if (input.compact !== undefined) payload.compact = input.compact === true;
    const result = parseComputerUiaObserveResult(await ipcRenderer.invoke('computer:uia-observe', payload));
    return result ?? { ok: false, code: 'computer_uia_invalid', message: 'Electron 返回的 UIA 观察结果无效。' };
  },
  async actComputerUIA(input: { pid: number; ref: string; grant_id: string; generation: number; action: string; value?: string | null; target_summary: string }): Promise<ComputerUiaActResult> {
    if (!Number.isInteger(input?.pid) || (input as { pid: number }).pid <= 0
      || typeof input?.ref !== 'string' || !/^@[A-Za-z0-9_-]{3,64}:e[1-9][0-9]{0,9}$/.test(input.ref)
      || typeof input?.grant_id !== 'string' || input.grant_id.length === 0 || input.grant_id.length > 64
      || !Number.isInteger(input?.generation) || input.generation < 0
      || typeof input?.action !== 'string' || input.action.length === 0 || input.action.length > 32
      || typeof input?.target_summary !== 'string') {
      return { ok: false, code: 'computer_uia_invalid', message: 'UIA 动作参数无效。' };
    }
    const value = input.value === undefined || input.value === null ? null : String(input.value).slice(0, 32768);
    const result = parseComputerUiaActResult(await ipcRenderer.invoke('computer:uia-act', {
      pid: input.pid, ref: input.ref, grant_id: input.grant_id, generation: input.generation,
      action: input.action, value, target_summary: input.target_summary.slice(0, 256),
    }));
    return result ?? { ok: false, code: 'computer_uia_invalid', message: 'Electron 返回的 UIA 动作结果无效。' };
  },
  async invalidateComputerUIA(grantId: string): Promise<ComputerUiaInvalidateResult> {
    if (typeof grantId !== 'string' || grantId.length === 0 || grantId.length > 64) {
      return { ok: false, code: 'computer_uia_invalid', message: '撤销参数无效。' };
    }
    const result = parseComputerUiaInvalidateResult(await ipcRenderer.invoke('computer:uia-invalidate', { grant_id: grantId }));
    return result ?? { ok: false, code: 'computer_uia_invalid', message: 'Electron 返回的撤销结果无效。' };
  },
  // DEV-AI27-A30：本机标签枚举（选标签授权弹窗）——枚举在本机，桥未启动/未配对时如实报错。
  async listBrowserTabs(): Promise<BrowserTabListResult> {
    const result = parseBrowserTabListResult(await ipcRenderer.invoke('browser:list-tabs'));
    return result ?? { ok: false, code: 'browser_tabs_invalid', message: 'Electron 返回的标签列表无效。' };
  },
  // BR-09：用户主动“查看操作”。只把 Agent 正在操作的标签切到前台；不供 Agent 调用。
  async focusBrowserTab(tabId: number): Promise<BrowserTabFocusResult> {
    const result = parseBrowserTabFocusResult(await ipcRenderer.invoke('browser:focus-tab', tabId));
    return result ?? { ok: false, code: 'browser_tab_focus_invalid', message: 'Electron 返回的标签切换结果无效。' };
  },
  // DEV-AI27-A30b：配对统一——读桥侧配对快照 / 确认桥侧配对（一次动作两产物的本机一半；
  // 服务端绑定由渲染器持扩展实例 ID 自行调用服务端 API 完成）。
  async getBrowserPairingState(): Promise<BrowserPairingStateResult> {
    const result = parseBrowserPairingStateResult(await ipcRenderer.invoke('browser:pairing-state'));
    return result ?? { ok: false, code: 'browser_pairing_state_invalid', message: 'Electron 返回的配对状态无效。' };
  },
  async confirmBrowserPairing(): Promise<BrowserPairingConfirmResult> {
    const result = parseBrowserPairingConfirmResult(await ipcRenderer.invoke('browser:confirm-pairing'));
    return result ?? { ok: false, code: 'browser_pairing_confirm_invalid', message: 'Electron 返回的配对确认结果无效。' };
  },
  // DEV-AI27-A3 第一片：MCP 验证——真实握手后返回目录；失败原样透出（不伪造已验证）。
  async validateMcpConnection(input: McpValidateInput): Promise<McpValidateResult> {
    const result = parseMcpValidateResult(await ipcRenderer.invoke('mcp:validate', input));
    return result ?? { ok: false, code: 'mcp_validate_invalid', message: 'Electron 返回的验证结果无效。' };
  },
  // DEV-AI27-A3 第二片：OAuth 授权生命周期——start 走系统浏览器（阻塞至完成/超时），
  // status/revoke 只返回状态摘要，令牌明文不出 IPC。
  async startMcpOAuth(input: { connection_id: string; server_url: string; client_id?: string; scopes?: string[] }): Promise<McpOAuthStartResult> {
    const result = parseMcpOAuthStartResult(await ipcRenderer.invoke('mcp:oauth-start', input));
    return result ?? { ok: false, state: 'needs_reauth', reason: 'Electron 返回的授权结果无效。' };
  },
  async getMcpOAuthStatus(input: { connection_id: string; server_url: string; client_id?: string; scopes?: string[] }): Promise<McpOAuthStatus> {
    const result = parseMcpOAuthStatus(await ipcRenderer.invoke('mcp:oauth-status', input));
    return result ?? { state: 'unauthorized', expires_at: null, has_refresh: false };
  },
  async revokeMcpOAuth(input: { connection_id: string; server_url: string; client_id?: string; scopes?: string[] }): Promise<{ ok: boolean }> {
    const value = asRecord(await ipcRenderer.invoke('mcp:oauth-revoke', input));
    return value && value.ok === true ? { ok: true } : { ok: false };
  },
  // DEV-AI27-08（W08）：内置浏览视图固定意图（白名单通道；渲染器无 view 对象）。
  async invokeInBrowse(channel: string, payload?: unknown): Promise<unknown> {
    const allowed = ['inbrowse:snapshot', 'inbrowse:set-bounds', 'inbrowse:navigate', 'inbrowse:back', 'inbrowse:forward', 'inbrowse:reload', 'inbrowse:stop', 'inbrowse:close', 'inbrowse:open-tab', 'inbrowse:switch-tab', 'inbrowse:close-tab', 'inbrowse:reorder-tab', 'inbrowse:visibility', 'inbrowse:screenshot', 'inbrowse:rebuild', 'inbrowse:pick-element', 'inbrowse:pick-cancel', 'inbrowse:pick-clear', 'inbrowse:capture-reddit-signal', 'inbrowse:data-stats', 'inbrowse:clear-data', 'voice:realtime-status', 'voice:realtime-start', 'voice:realtime-append', 'voice:realtime-commit', 'voice:realtime-interrupt', 'voice:realtime-stop'];
    if (!allowed.includes(channel)) throw new Error(`不允许的内置浏览意图：${channel}`);
    return ipcRenderer.invoke(channel, payload);
  },
  onInBrowseSnapshot(listener: (snapshot: unknown) => void) {
    const wrapped = (_event: unknown, snapshot: unknown) => listener(snapshot);
    ipcRenderer.on('desktop-ui:inbrowse-snapshot', wrapped);
    return () => { ipcRenderer.removeListener('desktop-ui:inbrowse-snapshot', wrapped); };
  },
  // DEV-AI27-16 第六批（A2）：realtime 桥事件（audio_delta/transcript_delta/error 等信封）。
  onRealtimeEvent(listener: (event: unknown) => void) {
    const wrapped = (_event: unknown, ev: unknown) => listener(ev);
    ipcRenderer.on('desktop-ui:realtime-event', wrapped);
    return () => { ipcRenderer.removeListener('desktop-ui:realtime-event', wrapped); };
  },
  // DEV-AI27-10（W10b）：侧栏草稿/停止事件（主进程桥转发）。
  onSidepanelDraft(listener: (draft: { text: string }) => void) {
    const wrapped = (_event: unknown, draft: unknown) => listener(draft as { text: string });
    ipcRenderer.on('desktop-ui:sidepanel-draft', wrapped);
    return () => { ipcRenderer.removeListener('desktop-ui:sidepanel-draft', wrapped); };
  },
  onSidepanelStop(listener: () => void) {
    const wrapped = () => listener();
    ipcRenderer.on('desktop-ui:sidepanel-stop', wrapped);
    return () => { ipcRenderer.removeListener('desktop-ui:sidepanel-stop', wrapped); };
  },
  // DEV-DC04-D6（docs/45 §7.8）：手机设备连接器固定意图白名单。
  // 参数本机校验后转发固定通道；不提供批量入口；invoke 失败统一收敛为 device_unavailable。
  async deviceGetSettings() {
    try {
      return await ipcRenderer.invoke(DEVICE_GET_SETTINGS_CHANNEL);
    } catch {
      return { ok: false, code: 'device_unavailable', message: '设备连接器暂不可用，请重试。' };
    }
  },
  async deviceSetSettings(patch: Record<string, unknown>) {
    const input = asRecord(patch);
    if (!input) return { ok: false, code: 'invalid_argument', message: '设置参数无效。' };
    try {
      return await ipcRenderer.invoke(DEVICE_SET_SETTINGS_CHANNEL, input);
    } catch {
      return { ok: false, code: 'device_unavailable', message: '设备连接器暂不可用，请重试。' };
    }
  },
  async deviceRuntimeStatus(force?: boolean) {
    try {
      return await ipcRenderer.invoke(DEVICE_RUNTIME_STATUS_CHANNEL, { force: force === true });
    } catch {
      return { ok: false, code: 'device_unavailable', message: '设备连接器暂不可用，请重试。' };
    }
  },
  async deviceList() {
    try {
      return await ipcRenderer.invoke(DEVICE_LIST_CHANNEL);
    } catch {
      return { ok: false, code: 'device_unavailable', message: '设备连接器暂不可用，请重试。' };
    }
  },
  async deviceStartSession(deviceKey: string, opts?: { quality?: string }) {
    if (typeof deviceKey !== 'string' || !DEVICE_KEY_PATTERN.test(deviceKey)) {
      return { ok: false, code: 'invalid_argument', message: '设备标识无效。' };
    }
    if (opts !== undefined) {
      if (typeof opts.quality !== 'undefined' && !DEVICE_QUALITIES.has(opts.quality)) {
        return { ok: false, code: 'invalid_argument', message: '画质预设无效。' };
      }
    }
    try {
      return await ipcRenderer.invoke(DEVICE_START_SESSION_CHANNEL, deviceKey, opts);
    } catch {
      return { ok: false, code: 'device_unavailable', message: '设备连接器暂不可用，请重试。' };
    }
  },
  async deviceReleaseSession(sessionId: string) {
    if (typeof sessionId !== 'string' || !DEVICE_SESSION_ID_PATTERN.test(sessionId)) {
      return { ok: false, code: 'invalid_argument', message: '会话标识无效。' };
    }
    try {
      return await ipcRenderer.invoke(DEVICE_RELEASE_SESSION_CHANNEL, sessionId);
    } catch {
      return { ok: false, code: 'device_unavailable', message: '设备连接器暂不可用，请重试。' };
    }
  },
  async deviceStopSession(sessionId: string) {
    if (typeof sessionId !== 'string' || !DEVICE_SESSION_ID_PATTERN.test(sessionId)) {
      return { ok: false, code: 'invalid_argument', message: '会话标识无效。' };
    }
    try {
      return await ipcRenderer.invoke(DEVICE_STOP_SESSION_CHANNEL, sessionId);
    } catch {
      return { ok: false, code: 'device_unavailable', message: '设备连接器暂不可用，请重试。' };
    }
  },
  async deviceSessionState(sessionId: string) {
    if (typeof sessionId !== 'string' || !DEVICE_SESSION_ID_PATTERN.test(sessionId)) {
      return { ok: false, code: 'invalid_argument', message: '会话标识无效。' };
    }
    try {
      return await ipcRenderer.invoke(DEVICE_SESSION_STATE_CHANNEL, sessionId);
    } catch {
      return { ok: false, code: 'device_unavailable', message: '设备连接器暂不可用，请重试。' };
    }
  },
  async deviceSendInput(sessionId: string, action: Record<string, unknown>) {
    if (typeof sessionId !== 'string' || !DEVICE_SESSION_ID_PATTERN.test(sessionId)) {
      return { ok: false, code: 'invalid_argument', message: '会话标识无效。' };
    }
    const parsed = parseDeviceAction(action);
    if (!parsed) return { ok: false, code: 'invalid_argument', message: '输入动作参数无效。' };
    try {
      return await ipcRenderer.invoke(DEVICE_SEND_INPUT_CHANNEL, sessionId, parsed);
    } catch {
      return { ok: false, code: 'device_unavailable', message: '设备连接器暂不可用，请重试。' };
    }
  },
  deviceOnSessionEvent(listener: DeviceSessionEventListener) {
    deviceSessionEventListeners.add(listener);
    return () => { deviceSessionEventListeners.delete(listener); };
  },
  async deviceSaveScreenshot(sessionId: string) {
    if (typeof sessionId !== 'string' || !DEVICE_SESSION_ID_PATTERN.test(sessionId)) {
      return { ok: false, code: 'invalid_argument', message: '会话标识无效。' };
    }
    try {
      return await ipcRenderer.invoke(DEVICE_SAVE_SCREENSHOT_CHANNEL, sessionId);
    } catch {
      return { ok: false, code: 'device_unavailable', message: '设备连接器暂不可用，请重试。' };
    }
  },
  async devicePickRuntimeExe() {
    try {
      return await ipcRenderer.invoke(DEVICE_PICK_RUNTIME_EXE_CHANNEL);
    } catch {
      return { ok: false, code: 'device_unavailable', message: '设备连接器暂不可用，请重试。' };
    }
  },
  async deviceLocalAudit() {
    try {
      return await ipcRenderer.invoke(DEVICE_LOCAL_AUDIT_CHANNEL);
    } catch {
      return { ok: false, code: 'device_unavailable', message: '设备连接器暂不可用，请重试。' };
    }
  },
  async deviceGetLicense() {
    try {
      return await ipcRenderer.invoke(DEVICE_GET_LICENSE_CHANNEL);
    } catch {
      return { ok: false, code: 'device_unavailable', message: '设备连接器暂不可用，请重试。' };
    }
  }
});

// B-06 / D-238：对话共享/导出桌面桥。Electron 业务窗口只能挂一个 preload，故该桥并入本文件；
// 独立的 conversation-share-preload.ts 仅作留存参考，业务窗口不再引用。只暴露固定意图，禁止通用 IPC 透传。
contextBridge.exposeInMainWorld('conversationShare', {
  exportPdf(input: ConversationExportPdfInput): Promise<ConversationExportPdfResult> {
    if (!input || typeof input.html !== 'string' || input.html.length === 0) {
      return Promise.resolve({ ok: false, code: 'invalid_input', message: '导出内容无效。' });
    }
    const payload: ConversationExportPdfInput = {
      title: typeof input.title === 'string' ? input.title.slice(0, 120) : '',
      html: input.html,
    };
    return ipcRenderer.invoke(CONVERSATION_EXPORT_PDF_CHANNEL, payload).catch(() => ({
      ok: false,
      code: 'conversation_share_unavailable',
      message: '本机对话导出暂不可用，请重试。',
    }));
  },
});

// D-01 / UD-01-4：本机视频导入桌面桥。固定意图：选文件→探测→哈希→关键帧→云端登记元数据→本机加密索引；
// 大文件本体不上送，本机绝对路径不进渲染器。invoke 抛错压成 media_local_video_unavailable。
contextBridge.exposeInMainWorld('desktopMedia', {
  async importLocalVideo(
    workId: string,
    opts?: { role?: string; languageCode?: string; frameCount?: number },
  ): Promise<LocalVideoImportResult> {
    if (typeof workId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(workId)) {
      return { ok: false, code: 'invalid_argument', message: '作品标识无效。' };
    }
    const payload: Record<string, unknown> = { workId };
    if (opts?.role !== undefined) {
      if (typeof opts.role !== 'string' || opts.role.length === 0) {
        return { ok: false, code: 'invalid_argument', message: '资产角色无效。' };
      }
      payload.role = opts.role;
    }
    if (opts?.languageCode !== undefined) {
      if (typeof opts.languageCode !== 'string' || opts.languageCode.trim().length === 0
        || opts.languageCode.trim().length > 16) {
        return { ok: false, code: 'invalid_argument', message: '语言代码无效。' };
      }
      payload.languageCode = opts.languageCode.trim();
    }
    if (opts?.frameCount !== undefined) {
      if (typeof opts.frameCount !== 'number' || !Number.isInteger(opts.frameCount)
        || opts.frameCount < 3 || opts.frameCount > 5) {
        return { ok: false, code: 'invalid_argument', message: '关键帧数量无效（3–5）。' };
      }
      payload.frameCount = opts.frameCount;
    }
    let raw: unknown;
    try {
      raw = await ipcRenderer.invoke(LOCAL_VIDEO_IMPORT_CHANNEL, payload);
    } catch {
      return { ok: false, code: 'media_local_video_unavailable', message: '本机视频导入暂不可用，请重试。' };
    }
    return parseLocalVideoImportResult(raw)
      ?? { ok: false, code: 'media_local_video_invalid', message: 'Electron 返回的本机视频导入结果无效。' };
  },
});
