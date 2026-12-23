import { BrowserWindow, ipcMain } from 'electron';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import * as path from 'node:path';

// DEV-AI27-02 W02 技术验证：OPS 桌面浏览器桥。
// 回环 TCP(8765, NDJSON) <-> native-host <-> Chrome 扩展。
// 配对（短码人工核对）→ HMAC 会话 → 登记动作派发 → 命令账本（幂等/超时 unknown_outcome）。
// A30b（用户拍板：常驻启动）：产品路径由 main.ts 经 ensureProductBridge 启动并常驻；
// 端口被占等启动失败时如实降级（不崩溃）。诊断模式（DIAG=1）复用同一实例只补开诊断窗。

export const PROTOCOL_VERSION = 1;
// A14-6（27 §14）：信封加密版本。v1 = 会话根密钥直接作 HMAC 密钥；v2 = 按配对随机 salt
// 用 HKDF-SHA256 派生用途限定子密钥。两版共存，按 hello 声明的能力协商，旧扩展仍走 v1。
export const CRYPTO_VERSION_V1 = 1;
export const CRYPTO_VERSION_V2 = 2;
export const SUPPORTED_CRYPTO_VERSIONS = [CRYPTO_VERSION_V1, CRYPTO_VERSION_V2];
const HKDF_INFO = 'ops-browser-bridge/v2/hmac';
export const BRIDGE_PORT = 8765;
export const CONTROL_PORT = 8766;
export const PAIRING_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_ACTION_TIMEOUT_MS = 30 * 1000;
const MAX_LINE = 4 * 1024 * 1024;

export type BridgeState = 'unpaired' | 'pairing' | 'paired' | 'revoked';
export type LedgerState = 'queued' | 'dispatched' | 'succeeded' | 'failed' | 'cancelled' | 'unknown_outcome';
const TRUSTED_TYPES = new Set([
  'hello',
  'pairing_start',
  'pairing_confirm',
  'pairing_confirmed',
  'result',
  'revoke',
  'ping',
  'pong',
  'error',
  // B-01：人工接管完成（扩展上行，固定信封；不进入命令账本）。
  'handoff_complete',
]);

export interface BridgeEnvelope {
  v: number;
  type: string;
  request_id?: string;
  generation?: number;
  issued_at?: number;
  deadline_at?: number;
  nonce?: string;
  action?: string;
  payload?: unknown;
  payload_hash?: string;
  seq?: number;
  hmac?: string;
}

export interface LedgerEntry {
  request_id: string;
  action: string;
  input_hash: string;
  state: LedgerState;
  created_at: number;
  dispatched_at?: number;
  deadline_at?: number;
  result?: unknown;
  error_code?: string;
}

// 27 §13.5/§15.1：元数据信封建议上限 256KiB，图片/大文本走分块/附件通道（W09），不在命令体内。
export const MAX_METADATA_BYTES = 256 * 1024;
// 27 §15.1：登记动作集；桥侧前置白名单，扩展侧登记表为第二道校验。
// BR-09：activate_tab 只由用户“查看操作”经本机 IPC 派发，服务端 Agent 动作白名单不含它。
export const ALLOWED_ACTIONS = new Set(['tabs_list', 'observe', 'observe_frames', 'navigate', 'click', 'type', 'scroll', 'click_at', 'type_at', 'scroll_at', 'extract', 'screenshot', 'handoff_request', 'activate_tab']);
// B-07：只读采集会话的动作集。activate_tab 只是把已有 tab 切到前台供人查看，不改页面。
export const READ_ONLY_ACTIONS = new Set(['tabs_list', 'observe', 'observe_frames', 'extract', 'screenshot', 'activate_tab', 'scroll']);

// B-08：永不允许的浏览器能力（对齐 browse `guardrails.rs#ALWAYS_BLOCKED` + 额外三类限制）。
// 桥本身不接受 CDP，这里只做“防未来新增动作时误开”的硬编码清单与审计锚点；
// 任何一项都不得进入 ALLOWED_ACTIONS，也不得在扩展 ACTIONS / 服务端 browserCommandActions 登记。
//   clear_cookies / clear_cache / delete_cookies / clear_storage：会把用户所有站点登出或抹掉站点数据；
//   close_browser：关闭用户浏览器；
//   grant_permissions / set_permission / reset_permissions：替用户授予/修改/重置站点权限；
//   webauthn：驱动 WebAuthn 或注入虚拟认证器；
//   bring_to_front：抢占用户前台（OPS 用显式 activate_tab 且仅本机用户触发，见 BR-09）；
//   load_network_resource：带用户凭据绕过同源策略读取任意资源。
export const HARD_FORBIDDEN_BROWSER_CAPABILITIES = [
  'clear_cookies',
  'clear_cache',
  'delete_cookies',
  'clear_storage',
  'close_browser',
  'grant_permissions',
  'set_permission',
  'reset_permissions',
  'webauthn',
  'bring_to_front',
  'load_network_resource',
] as const;
// 27 §13.5：时钟异常停止派发（wall clock 与单调时钟漂移超限即拒绝，直至恢复）。
const CLOCK_TOLERANCE_MS = 5000;

// 稳定错误码（对齐 27 §13.7 的本机子集）。
export type BridgeErrorCode =
  | 'browser_not_paired'
  | 'browser_action_unsupported'
  | 'browser_payload_limit'
  | 'browser_clock_unstable'
  | 'browser_request_conflict'
  | 'browser_origin_not_allowed'
  | 'browser_read_only';

// A14-5（27 §14）：信封 HMAC 材料扩展到 seq.type.nonce.payload_hash.payload——
// 只覆盖 seq+type+payload 无法绑定「这次派发」的 nonce 与载荷摘要，重放窗口更宽。
// 与旧格式不兼容：会话密钥每次配对重新生成（pairing_confirm 新 key），无跨代负担；
// result 信封带 nonce/payload_hash，其余类型两参为空串。
function hmacSign(key: Buffer, seq: number, type: string, payload: unknown, nonce = '', payloadHash = ''): string {
  return crypto.createHmac('sha256', key)
    .update(`${seq}.${type}.${nonce}.${payloadHash}.${JSON.stringify(payload ?? null)}`)
    .digest('base64');
}

// A14-6：v2 的 HMAC 密钥 = HKDF-SHA256(ikm=会话根密钥, salt=本次配对随机盐, info=用途)。
// 根密钥只参与派生、不再直接进入签名路径；同一配对的 salt 由桥生成并随 pairing_confirm 下发。
export function deriveMessageKey(sessionKey: Buffer, salt: Buffer): Buffer {
  return Buffer.from(crypto.hkdfSync('sha256', sessionKey, salt, HKDF_INFO, 32));
}

function verifyHmac(key: Buffer, seq: number, type: string, payload: unknown, got: string, nonce = '', payloadHash = ''): boolean {
  const expect = Buffer.from(hmacSign(key, seq, type, payload, nonce, payloadHash));
  const actual = Buffer.from(got);
  return expect.length === actual.length && crypto.timingSafeEqual(expect, actual);
}

function inputHash(action: string, payload: unknown): string {
  return crypto.createHash('sha256').update(`${action}.${JSON.stringify(payload ?? null)}`).digest('hex');
}

/** B-07：把白名单项归一化为 origin；裸 host 按 https 处理，非 http(s) 丢弃。 */
function normalizeOrigin(value: unknown): string {
  const raw = String(value ?? '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw.includes('://') ? raw : `https://${raw}`);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.origin.toLowerCase();
  } catch {
    return '';
  }
}

/** D-243（EXT-01 保守边界）：绑定来源归一化；与桥内 navigate 白名单同一口径，导出供守卫测试复用。 */
export const normalizeBindingOrigin = normalizeOrigin;

/** 合法 chrome-extension 来源：`chrome-extension://<32 个 a-p 字母>/`（扩展 ID 形态）。 */
export function isChromeExtensionOrigin(value: unknown): boolean {
  return /^chrome-extension:\/\/[a-p]{32}\/?$/i.test(String(value ?? '').trim());
}

/** 来源是否在绑定白名单内；空白名单 = 不限制（沿用既有旧行为，不擅自收紧）。 */
export function isAllowedBindingOrigin(origin: string, allowlist: ReadonlySet<string> | string[]): boolean {
  if (!origin) return false;
  const set = allowlist instanceof Set
    ? allowlist
    : new Set(Array.from(allowlist, normalizeBindingOrigin).filter(Boolean));
  return set.has(origin);
}

/**
 * D-243：本地控制端口的来源守卫。浏览器侧带 `Origin` 时只放行回环来源；
 * 不带 Origin（本机 curl / 本机 IPC 转发）按既有行为放行；其余 web 来源拒绝。
 */
export function isControlOriginAllowed(origin: unknown): boolean {
  const raw = String(origin ?? '').trim();
  if (!raw || raw === 'null') return true;
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
  } catch {
    return false;
  }
}

const REDACTED_LOG_VALUE = '[redacted]';
// D-243：进日志前必须剔除的敏感字段名（会话密钥/派生盐/令牌/签名材料/一次性值等）。
const SECRET_LOG_FIELD = /(^|[^a-z])(session[_-]?key|hkdf[_-]?salt|secret|token|password|passwd|passcode|pwd|otp|api[_-]?key|access[_-]?key|refresh[_-]?key|signature|sig|hmac|nonce|cookie|credential|csrf|xsrf|auth(orization)?)([^a-z]|$)/i;

/**
 * D-243：错误/诊断载荷进日志前脱敏。密钥字段与长 base64/hex 串替换为 `[redacted]`；
 * 普通文案原样保留。递归深度封顶，避免超大载荷展开。
 */
export function redactBridgeLogValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return REDACTED_LOG_VALUE;
  if (Array.isArray(value)) return value.map((item) => redactBridgeLogValue(item, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SECRET_LOG_FIELD.test(key) ? REDACTED_LOG_VALUE : redactBridgeLogValue(item, depth + 1);
    }
    return out;
  }
  if (typeof value === 'string' && /^(?:[A-Za-z0-9+/]{40,}={0,2}|[0-9a-f]{32,})$/i.test(value)) {
    return REDACTED_LOG_VALUE;
  }
  return value;
}

/** 命令账本：request_id 幂等、状态单向推进、JSON 文件持久化。 */
export class CommandLedger {
  private entries = new Map<string, LedgerEntry>();

  constructor(private readonly filePath: string | null) {
    if (filePath) this.load();
  }

  private load(): void {
    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath as string, 'utf8')) as LedgerEntry[];
      for (const e of raw) this.entries.set(e.request_id, e);
    } catch {
      /* 首次无账本 */
    }
  }

  private persist(): void {
    if (!this.filePath) return;
    try {
      const dir = path.dirname(this.filePath);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(`${this.filePath}.tmp`, JSON.stringify([...this.entries.values()]));
      fs.renameSync(`${this.filePath}.tmp`, this.filePath);
    } catch {
      /* 持久化失败不阻断内存账本 */
    }
  }

  /** 同 id 同载荷返回既有条目（幂等）；同 id 异载荷返回冲突。 */
  record(requestId: string, action: string, hash: string, now: number): { entry: LedgerEntry } | { conflict: true } {
    const existing = this.entries.get(requestId);
    if (existing) {
      if (existing.input_hash !== hash) return { conflict: true };
      return { entry: existing };
    }
    const entry: LedgerEntry = { request_id: requestId, action, input_hash: hash, state: 'queued', created_at: now };
    this.entries.set(requestId, entry);
    this.persist();
    return { entry };
  }

  get(requestId: string): LedgerEntry | undefined {
    return this.entries.get(requestId);
  }

  transition(requestId: string, to: LedgerState, patch: Partial<LedgerEntry> = {}): LedgerEntry | null {
    const entry = this.entries.get(requestId);
    if (!entry) return null;
    const allowed: Record<LedgerState, LedgerState[]> = {
      queued: ['dispatched', 'cancelled'],
      dispatched: ['succeeded', 'failed', 'unknown_outcome'],
      succeeded: [],
      failed: [],
      cancelled: [],
      unknown_outcome: [],
    };
    if (!allowed[entry.state].includes(to)) return null;
    entry.state = to;
    Object.assign(entry, patch);
    this.persist();
    return entry;
  }

  /** 超时未回执的 dispatched 条目标记 unknown_outcome（不重放）。 */
  sweepUnknown(now: number): LedgerEntry[] {
    const out: LedgerEntry[] = [];
    for (const entry of this.entries.values()) {
      if (entry.state === 'dispatched' && entry.deadline_at && now > entry.deadline_at + 2000) {
        entry.state = 'unknown_outcome';
        out.push(entry);
      }
    }
    if (out.length) this.persist();
    return out;
  }

  list(): LedgerEntry[] {
    return [...this.entries.values()].sort((a, b) => a.created_at - b.created_at);
  }
}

export interface BridgeEvent {
  kind: 'state' | 'pairing' | 'dispatch' | 'result' | 'revoke' | 'log' | 'handoff';
  message: string;
  at: number;
}

// B-01：一次人工接管的等待结果。completed 只是「人点了完成卡片」，不是平台登录成功；
// 调用方仍须以平台页面真实状态为准（清单 §1.6）。
export interface HandoffResult {
  completed: boolean;
  handoff_id: string;
  tab_id: number;
  origin: string;
  completed_at?: number;
  timedOut?: boolean;
}

export interface HandoffCompletePayload {
  handoff_id: string;
  tab_id: number;
  origin: string;
  completed_at: number;
}

export interface BridgeOptions {
  port?: number;
  controlPort?: number | null;
  ledgerPath?: string | null;
  /** A14-2：lastSeqIn 持久化文件（null = 不持久化，测试用）。 */
  seqStatePath?: string | null;
  autoPair?: boolean;
  actionTimeoutMs?: number;
  /** B-07：只读会话（采集）只允许读动作；写动作在桥与扩展两道拒绝。 */
  readOnly?: boolean;
  /** B-07：允许导航到的 origin 精确集合（空集 = 不限制，保持旧行为）。 */
  allowedOrigins?: string[];
  /** B-02A：人类化输入（轨迹/逐字键入/滚动分帧）；默认关闭，保持旧行为。 */
  humanInput?: boolean;
  /** B-02B：可信输入（chrome.debugger Input 域）；默认关闭，需扩展可选权限。 */
  debuggerInput?: boolean;
  log?: (line: string) => void;
}

export class BrowserBridge {
  readonly generation = { n: 0 };
  state: BridgeState = 'unpaired';
  // D-243（EXT-01 保守边界）：consumedAt 非空即表示该短码已被一次性消费，不可再次确认。
  pairing: { id: string; code: string; expires_at: number; consumedAt: number | null } | null = null;
  hostInfo: { host_instance_id: string; pid: number; connected_at: number } | null = null;
  // A30b：扩展实例 ID（来自扩展 hello 经 native host JSON 透传；配对确认时随
  // pairingSnapshot 交给渲染器组装服务端 binding）。会话密钥绝不在此暴露。
  extensionInstanceId: string | null = null;

  private server: net.Server | null = null;
  private controlServer: http.Server | null = null;
  private socket: net.Socket | null = null;
  private sessionKey: Buffer | null = null;
  // A14-6：v2 协商结果与派生材料；v1 时保持 null（直接使用 sessionKey 签名）。
  private cryptoVersion: number = CRYPTO_VERSION_V1;
  private hkdfSalt: Buffer | null = null;
  private messageKey: Buffer | null = null;
  private seqOut = 0;
  private lastSeqIn = 0;
  private lineBuf = '';
  private events: BridgeEvent[] = [];
  private updateCbs = new Set<() => void>();
  private sweepTimer: NodeJS.Timeout | null = null;
  // 已派发未回执命令的 nonce/哈希（回执防错配/防伪造）。
  private pendingNonce = new Map<string, { nonce: string; payload_hash: string }>();
  // B-01：等待人工点击「我已完成」的接管请求；handoff_complete 不走命令账本。
  private pendingHandoffs = new Map<string, {
    tab_id: number;
    origin: string;
    startedAt: number;
    timer: NodeJS.Timeout;
    resolve: (result: HandoffResult) => void;
  }>();
  private handoffCbs = new Set<(result: HandoffResult) => void>();
  // 时钟漂移基线（27 §13.5 时钟异常停止派发）。
  private readonly startWallMs = Date.now();
  private readonly startMonoMs = Number(process.hrtime.bigint() / 1_000_000n);
  private readonly actionTimeoutMs: number;
  private readonly autoPair: boolean;
  private readonly seqStatePath: string | null;
  private readonly log: (line: string) => void;
  // B-07：来源白名单与只读模式。空集/ false 沿用旧行为；可由 setAccessMode 动态切换。
  private allowedOrigins = new Set<string>();
  private readOnly = false;
  // B-02A：人类化输入，默认关闭。
  private humanInput = false;
  // B-02B：可信输入，默认关闭。
  private debuggerInput = false;

  /** wall clock 相对单调时钟的漂移毫秒数。 */
  clockDriftMs(): number {
    const monoNow = Number(process.hrtime.bigint() / 1_000_000n);
    const expectedWall = this.startWallMs + (monoNow - this.startMonoMs);
    return Math.abs(Date.now() - expectedWall);
  }

  constructor(
    readonly ledger: CommandLedger,
    private readonly opts: BridgeOptions = {},
  ) {
    this.actionTimeoutMs = opts.actionTimeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS;
    this.autoPair = opts.autoPair ?? false;
    this.seqStatePath = opts.seqStatePath ?? null;
    this.log = opts.log ?? (() => {});
    this.readOnly = opts.readOnly ?? false;
    this.allowedOrigins = new Set((opts.allowedOrigins ?? []).map(normalizeOrigin).filter(Boolean));
    this.humanInput = opts.humanInput ?? false;
    this.debuggerInput = opts.debuggerInput ?? false;
  }

  /** B-07/B-02A/B-02B：动态设置来源白名单、只读、人类化与可信输入；已配对时立即下发扩展。 */
  setAccessMode(input: { readOnly?: boolean; allowedOrigins?: string[]; humanInput?: boolean; debuggerInput?: boolean }): { readOnly: boolean; allowedOrigins: string[]; humanInput: boolean; debuggerInput: boolean } {
    if (typeof input.readOnly === 'boolean') this.readOnly = input.readOnly;
    if (Array.isArray(input.allowedOrigins)) {
      this.allowedOrigins = new Set(input.allowedOrigins.map(normalizeOrigin).filter(Boolean));
    }
    if (typeof input.humanInput === 'boolean') this.humanInput = input.humanInput;
    if (typeof input.debuggerInput === 'boolean') this.debuggerInput = input.debuggerInput;
    this.emit('log', `access mode: readOnly=${this.readOnly} origins=${Array.from(this.allowedOrigins).join(',') || '*'} human=${this.humanInput} debugger=${this.debuggerInput}`);
    if (this.state === 'paired' && this.sessionKey) this.pushAccessMode();
    return this.accessMode();
  }

  accessMode(): { readOnly: boolean; allowedOrigins: string[]; humanInput: boolean; debuggerInput: boolean } {
    return { readOnly: this.readOnly, allowedOrigins: Array.from(this.allowedOrigins), humanInput: this.humanInput, debuggerInput: this.debuggerInput };
  }

  private pushAccessMode(): void {
    if (this.state !== 'paired' || !this.sessionKey) return;
    this.send({
      v: PROTOCOL_VERSION,
      type: 'page_status',
      payload: { op: 'mode', read_only: this.readOnly, allowed_origins: Array.from(this.allowedOrigins), human_input: this.humanInput, debugger_input: this.debuggerInput },
    });
  }

  onUpdate(cb: () => void): () => void {
    this.updateCbs.add(cb);
    return () => this.updateCbs.delete(cb);
  }

  emit(kind: BridgeEvent['kind'], message: string): void {
    this.events.push({ kind, message, at: Date.now() });
    this.events = this.events.slice(-200);
    this.log(`[bridge] ${kind}: ${message}`);
    for (const cb of this.updateCbs) cb();
  }

  snapshot() {
    return {
      state: this.state,
      pairing: this.pairing ? { code: this.pairing.code, expires_at: this.pairing.expires_at, expired: Date.now() > this.pairing.expires_at } : null,
      generation: this.generation.n,
      host: this.hostInfo,
      ledger: this.ledger.list().slice(-50),
      events: this.events.slice(-50),
    };
  }

  /** A30b：配对快照（工作台配对向导用）。只含人工核对与组装服务端 confirm 所需字段；
   * 绝不含会话密钥/HKDF 盐/签名材料——preload 白名单校验兜底，这里是源头约束。 */
  pairingSnapshot(): {
    state: BridgeState;
    pairing: { code: string; expires_at: number; expired: boolean } | null;
    extension_instance_id: string | null;
    host_pid: number | null;
  } {
    return {
      state: this.state,
      pairing: this.pairing
        ? { code: this.pairing.code, expires_at: this.pairing.expires_at, expired: Date.now() > this.pairing.expires_at }
        : null,
      extension_instance_id: this.extensionInstanceId,
      host_pid: this.hostInfo?.pid ?? null,
    };
  }

  start(): Promise<void> {
    const port = this.opts.port ?? BRIDGE_PORT;
    return new Promise((resolve, reject) => {
      const server = net.createServer((socket) => this.onConnection(socket));
      this.server = server;
      server.on('error', reject);
      server.listen(port, '127.0.0.1', () => {
        this.emit('log', `listening on 127.0.0.1:${port}`);
        this.sweepTimer = setInterval(() => this.sweep(), 3000);
        resolve();
      });
    });
  }

  startControl(port: number): Promise<void> {
    const server = http.createServer((req, res) => void this.onControl(req, res));
    this.controlServer = server;
    return new Promise((resolve, reject) => {
      server.on('error', reject);
      server.listen(port, '127.0.0.1', () => {
        this.emit('log', `verification control on 127.0.0.1:${port}`);
        resolve();
      });
    });
  }

  stop(): void {
    this.failAllHandoffs('bridge stopped');
    this.server?.close();
    this.controlServer?.close();
    this.socket?.destroy();
    this.socket = null;
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    this.emit('log', 'bridge stopped');
  }

  private onConnection(socket: net.Socket): void {
    if (socket.remoteAddress !== '127.0.0.1') {
      socket.destroy();
      return;
    }
    if (this.socket && !this.socket.destroyed) {
      this.emit('log', 'reject second host connection');
      socket.destroy();
      return;
    }
    this.socket = socket;
    socket.setNoDelay(true);
    this.emit('log', `host connection accepted peer=${socket.remotePort}`);
    socket.on('data', (chunk) => this.onData(chunk));
    socket.on('error', (err) => this.emit('log', `socket error: ${err.message}`));
    socket.on('close', () => {
      if (this.socket === socket) this.socket = null;
      this.emit('state', `host disconnected peer=${socket.remotePort}`);
    });
  }

  private onData(chunk: Buffer): void {
    this.lineBuf += chunk.toString('utf8');
    let idx: number;
    while ((idx = this.lineBuf.indexOf('\n')) >= 0) {
      const line = this.lineBuf.slice(0, idx);
      this.lineBuf = this.lineBuf.slice(idx + 1);
      if (!line.trim()) continue;
      if (line.length > MAX_LINE) {
        this.emit('log', 'line too large; drop');
        continue;
      }
      try {
        this.onEnvelope(JSON.parse(line) as BridgeEnvelope);
      } catch (err) {
        this.emit('log', `bad json from host: ${(err as Error).message}`);
      }
    }
    if (this.lineBuf.length > MAX_LINE) this.lineBuf = '';
  }

  /** A14-6：当前信封签名密钥。v2 用 HKDF 派生的子密钥，v1 直接用会话根密钥。 */
  private signKey(): Buffer | null {
    return this.cryptoVersion === CRYPTO_VERSION_V2 ? this.messageKey : this.sessionKey;
  }

  private checkEnvelope(msg: BridgeEnvelope): string | null {
    if (msg.v !== PROTOCOL_VERSION) return `protocol version mismatch: ${msg.v}`;
    if (!TRUSTED_TYPES.has(msg.type)) return `type not allowed: ${msg.type}`;
    // hello/pairing_start 是配对起点，永远免签；收到即视为重新配对（下方处理时重置会话）。
    const key = this.signKey();
    if (key && msg.type !== 'pairing_start' && msg.type !== 'hello') {
      if (typeof msg.seq !== 'number' || typeof msg.hmac !== 'string') return 'missing seq/hmac';
      // A14-5：签名材料含 nonce/payload_hash（result 信封带值，其余空串）。
      const nonce = typeof msg.nonce === 'string' ? msg.nonce : '';
      const payloadHash = typeof msg.payload_hash === 'string' ? msg.payload_hash : '';
      if (!verifyHmac(key, msg.seq, msg.type, msg.payload, msg.hmac, nonce, payloadHash)) return 'hmac verification failed';
      if (msg.seq <= this.lastSeqIn) return `replayed or out-of-order seq: ${msg.seq}`;
      this.lastSeqIn = msg.seq;
      this.persistSeqIn();
    }
    return null;
  }

  // A14-2：lastSeqIn 持久化（原子写；重启后拒绝重放更早 seq）。
  // 文件按 host 实例分键；写失败不阻断内存校验（重启后窗口重放会被账本幂等兜底）。
  private persistSeqIn(): void {
    if (!this.seqStatePath) return;
    try {
      fs.mkdirSync(path.dirname(this.seqStatePath), { recursive: true });
      fs.writeFileSync(`${this.seqStatePath}.tmp`, JSON.stringify({
        host_instance_id: this.hostInfo?.host_instance_id ?? '',
        last_seq_in: this.lastSeqIn,
        at: Date.now(),
      }));
      fs.renameSync(`${this.seqStatePath}.tmp`, this.seqStatePath);
    } catch { /* 持久化失败不阻断 */ }
  }

  /** 配对确认/启动时恢复持久化的 lastSeqIn（同 host 才生效）。 */
  private restoreSeqIn(hostInstanceID: string): void {
    if (!this.seqStatePath) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.seqStatePath, 'utf8')) as { host_instance_id?: string; last_seq_in?: number };
      if (raw.host_instance_id === hostInstanceID && typeof raw.last_seq_in === 'number') {
        if (raw.last_seq_in > this.lastSeqIn) this.lastSeqIn = raw.last_seq_in;
      }
    } catch { /* 首次无状态 */ }
  }

  private send(msg: BridgeEnvelope): void {
    if (!this.socket || this.socket.destroyed) {
      this.emit('log', `send drop: socket=${Boolean(this.socket)} destroyed=${this.socket?.destroyed ?? 'n/a'} type=${msg.type}`);
      return;
    }
    const key = this.signKey();
    if (key && msg.type !== 'pairing_start') {
      this.seqOut += 1;
      msg.seq = this.seqOut;
      // A14-5：签名材料含 nonce/payload_hash（command/result 信封带值）。
      const nonce = typeof msg.nonce === 'string' ? msg.nonce : '';
      const payloadHash = typeof msg.payload_hash === 'string' ? msg.payload_hash : '';
      msg.hmac = hmacSign(key, this.seqOut, msg.type, msg.payload, nonce, payloadHash);
    }
    this.emit('log', `-> ${msg.type} seq=${msg.seq ?? '-'} peer=${this.socket.remotePort}`);
    this.socket.write(`${JSON.stringify(msg)}\n`);
  }

  private onEnvelope(msg: BridgeEnvelope): void {
    const err = this.checkEnvelope(msg);
    if (err) {
      this.emit('log', `reject envelope: ${err}`);
      return;
    }
    if (msg.type === 'hello') {
      const payload = (msg.payload ?? {}) as { host_instance_id?: string; pid?: number; protocol_version?: number; extension_instance_id?: string };
      // A30b：两种 hello 走两条路。扩展 hello（native host 透传，无 host_instance_id、
      // 带 extension_instance_id）只记录实例 ID，不重置配对——MV3 service worker 唤醒
      // 重连不该打断已建立的 HMAC 会话；配对流程由宿主 hello 驱动（既有语义不变）。
      if (!payload.host_instance_id && payload.extension_instance_id) {
        this.extensionInstanceId = String(payload.extension_instance_id).slice(0, 64) || null;
        this.emit('log', `extension hello: instance=${(this.extensionInstanceId ?? '').slice(0, 8)}`);
        return;
      }
      this.hostInfo = { host_instance_id: String(payload.host_instance_id ?? ''), pid: Number(payload.pid ?? 0), connected_at: Date.now() };
      this.extensionInstanceId = null;
      // A14-2：同一 host 实例重连（桥重启/新会话）恢复已见最大 seq；新实例从 0 起算。
      this.lastSeqIn = 0;
      if (this.hostInfo.host_instance_id) this.restoreSeqIn(this.hostInfo.host_instance_id);
      this.state = 'pairing';
      this.pairing = {
        id: crypto.randomUUID(),
        code: String(crypto.randomInt(0, 1_000_000)).padStart(6, '0'),
        expires_at: Date.now() + PAIRING_TTL_MS,
        consumedAt: null,
      };
      this.sessionKey = null;
      this.seqOut = 0;
      this.pendingNonce.clear();
      // A14-6：按宿主在 hello 里声明的能力协商信封加密版本。未声明（旧宿主）保持 v1。
      const versions = (payload as { crypto_versions?: unknown }).crypto_versions;
      this.cryptoVersion = Array.isArray(versions) && versions.includes(CRYPTO_VERSION_V2)
        ? CRYPTO_VERSION_V2
        : CRYPTO_VERSION_V1;
      this.hkdfSalt = null;
      this.messageKey = null;
      this.send({ v: PROTOCOL_VERSION, type: 'pairing_start', payload: { pairing_id: this.pairing.id, code: this.pairing.code, expires_at: this.pairing.expires_at } });
      // D-243：短码明文只留在受守卫的配对快照（pairingSnapshot）供人工核对；日志/事件不落短码。
      this.emit('pairing', `pairing started host=${payload.host_instance_id?.slice(0, 8)} pid=${payload.pid} crypto=v${this.cryptoVersion}`);
      if (this.autoPair) setTimeout(() => void this.confirmPairing(), 200);
      return;
    }
    if (msg.type === 'handoff_complete') {
      // 只有扩展内容脚本在 isTrusted 点击后、由后台签名上行才到这里；页面事件无法伪造。
      const payload = (msg.payload ?? {}) as Partial<HandoffCompletePayload>;
      const handoffId = String(payload.handoff_id ?? '');
      const tabId = Number(payload.tab_id ?? 0);
      const pending = this.pendingHandoffs.get(handoffId);
      if (!pending) {
        this.emit('log', `handoff_complete for unknown handoff ${handoffId.slice(0, 8)}; drop`);
        return;
      }
      if (pending.tab_id !== tabId) {
        this.emit('log', `handoff_complete tab mismatch ${tabId} != ${pending.tab_id}; drop`);
        return;
      }
      const result: HandoffResult = {
        completed: true,
        handoff_id: handoffId,
        tab_id: tabId,
        origin: String(payload.origin ?? pending.origin ?? '').slice(0, 200),
        completed_at: Number(payload.completed_at ?? Date.now()),
      };
      this.pendingHandoffs.delete(handoffId);
      clearTimeout(pending.timer);
      this.emit('handoff', `completed ${handoffId.slice(0, 8)} tab=${tabId} origin=${result.origin}`);
      pending.resolve(result);
      for (const cb of this.handoffCbs) {
        try { cb(result); } catch { /* 订阅方异常不阻断 */ }
      }
      return;
    }
    if (msg.type === 'result') {
      const requestId = String(msg.request_id ?? '');
      const entry = this.ledger.get(requestId);
      if (!entry) {
        this.emit('log', `result for unknown request ${requestId}; drop`);
        return;
      }
      // 回执必须对应一次真实派发且 nonce/payload_hash 一致（27 §13.5 防错配/防伪造回执）。
      const pending = this.pendingNonce.get(requestId);
      if (!pending) {
        this.emit('log', `result ${requestId} without pending dispatch; drop`);
        return;
      }
      if (typeof msg.nonce !== 'string' || msg.nonce !== pending.nonce) {
        this.emit('log', `result ${requestId} nonce mismatch; drop`);
        return;
      }
      if (typeof msg.payload_hash !== 'string' || msg.payload_hash !== pending.payload_hash) {
        this.emit('log', `result ${requestId} payload_hash mismatch; drop`);
        return;
      }
      this.pendingNonce.delete(requestId);
      const payload = (msg.payload ?? {}) as { ok?: boolean; error_code?: string };
      const to = payload.ok ? 'succeeded' : 'failed';
      const updated = this.ledger.transition(requestId, to, { result: msg.payload, error_code: payload.error_code });
      if (updated) this.emit('result', `${requestId} ${updated.action} -> ${updated.state}${payload.error_code ? ` (${payload.error_code})` : ''}`);
      return;
    }
    if (msg.type === 'revoke') {
      this.state = 'revoked';
      this.sessionKey = null;
      this.messageKey = null;
      this.hkdfSalt = null;
      this.cryptoVersion = CRYPTO_VERSION_V1;
      this.pairing = null;
      this.emit('revoke', 'host confirmed revoke');
    }
    if (msg.type === 'error') {
      // D-243：错误载荷进日志前脱敏（会话密钥/盐/令牌/签名材料等不落日志）。
      this.emit('log', `host/extension error: ${JSON.stringify(redactBridgeLogValue(msg.payload ?? null))}`);
      return;
    }
    // DEV-AI27-10（W10b）：侧栏草稿→原会话（27 §10.2：真实受理在 OPS 业务窗；
    // 桥只做深链转发到渲染器，由渲染器将草稿填入输入台待用户发送——无双执行入口）。
    if (msg.type === 'ping' && msg.payload && typeof msg.payload === 'object') {
      const p = msg.payload as { sidepanel?: string; text?: string };
      if (p.sidepanel === 'draft' && typeof p.text === 'string' && p.text.trim()) {
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed() && win.webContents.getURL().includes(businessUrlHint())) {
            win.webContents.send('desktop-ui:sidepanel-draft', { text: p.text.slice(0, 2000) });
            this.emit('log', `sidepanel draft forwarded (${p.text.length} chars)`);
            break;
          }
        }
      } else if (p.sidepanel === 'stop') {
        // 停止任务：转发业务窗（渲染器调用既有 run cancel API——与主界面停止同语义）。
        for (const win of BrowserWindow.getAllWindows()) {
          if (!win.isDestroyed() && win.webContents.getURL().includes(businessUrlHint())) {
            win.webContents.send('desktop-ui:sidepanel-stop');
            this.emit('log', 'sidepanel stop forwarded');
            break;
          }
        }
      }
      // 其他 ping（focus_ops 等）忽略。
    }
  }

  /** 人工核对短码后确认配对；仅 pairing 态、未过期、且短码未被一次性消费过。 */
  confirmPairing(): { ok: boolean; reason?: string } {
    if (this.state !== 'pairing' || !this.pairing) return { ok: false, reason: 'not pairing' };
    if (this.pairing.consumedAt != null) return { ok: false, reason: 'pairing_already_used' };
    if (Date.now() > this.pairing.expires_at) {
      this.pairing = null;
      this.state = 'unpaired';
      return { ok: false, reason: 'pairing expired' };
    }
    this.sessionKey = crypto.randomBytes(32);
    // A14-2 补丁（2026-11-16，R 真实旅程接线发现）：新配对即新 seq 纪元——扩展侧
    // pairing_start 时 seq_out 从 0 重发，桥若沿用上次会话持久化的 lastSeqIn 会把
    // 新会话全部回执误判为重放（实测 20 条 result 全部 reject）。新密钥建立时同步
    // 重置接收窗口；同会话重放防护仍由 HMAC+账本幂等兜底，语义不放宽。
    this.lastSeqIn = 0;
    // A14-6：v2 需要本次配对独有的 HKDF salt；根密钥只用于派生，不进入签名路径。
    const payload: Record<string, unknown> = {
      pairing_id: this.pairing.id,
      session_key: this.sessionKey.toString('base64'),
      crypto_version: this.cryptoVersion,
    };
    if (this.cryptoVersion === CRYPTO_VERSION_V2) {
      this.hkdfSalt = crypto.randomBytes(32);
      this.messageKey = deriveMessageKey(this.sessionKey, this.hkdfSalt);
      payload.hkdf_salt = this.hkdfSalt.toString('base64');
    } else {
      this.hkdfSalt = null;
      this.messageKey = null;
    }
    this.send({ v: PROTOCOL_VERSION, type: 'pairing_confirm', payload });
    // D-243：短码一次性消费——确认成功后标记已用，同一记录不得再次确认（state 守卫之外的第二道）。
    this.pairing = { ...this.pairing, consumedAt: Date.now() };
    this.state = 'paired';
    this.emit('state', 'paired');
    // B-07/B-02A：配置了只读/来源白名单/人类化时，配对建立后立即下发访问模式；默认旧行为不额外发信封。
    if (this.readOnly || this.allowedOrigins.size > 0 || this.humanInput || this.debuggerInput) this.pushAccessMode();
    return { ok: true };
  }

  /** 停止/撤销：generation 递增，旧命令永久失效；不回滚已派发动作。 */
  revoke(reason: string): void {
    this.generation.n += 1;
    this.failAllHandoffs(`revoked: ${reason}`);
    this.send({ v: PROTOCOL_VERSION, type: 'revoke', payload: { generation: this.generation.n, reason } });
    this.state = 'revoked';
    this.pairing = null;
    this.sessionKey = null;
    this.messageKey = null;
    this.hkdfSalt = null;
    this.cryptoVersion = CRYPTO_VERSION_V1;
    this.pendingNonce.clear();
    for (const entry of this.ledger.list()) {
      if (entry.state === 'queued') this.ledger.transition(entry.request_id, 'cancelled');
    }
    this.emit('revoke', `generation=${this.generation.n} ${reason}`);
  }

  /** 订阅人工接管完成事件（B-01）；返回取消订阅函数。 */
  onHandoff(cb: (result: HandoffResult) => void): () => void {
    this.handoffCbs.add(cb);
    return () => this.handoffCbs.delete(cb);
  }

  /** 下发卡片状态（attached/running/waiting/recording）。未配对时如实返回 false。 */
  setPageStatus(tabId: number, state: { state: 'attached' | 'running' | 'waiting' | 'recording'; handoffId?: string; message?: string }): boolean {
    if (this.state !== 'paired' || !this.sessionKey) return false;
    this.send({
      v: PROTOCOL_VERSION,
      type: 'page_status',
      payload: { op: 'set', tab_id: Number(tabId), state: { ...state, tabId: Number(tabId) } },
    });
    return true;
  }

  /** 清掉卡片与 agent tab 标记。未配对时如实返回 false。 */
  clearPageStatus(tabId: number): boolean {
    if (this.state !== 'paired' || !this.sessionKey) return false;
    this.send({ v: PROTOCOL_VERSION, type: 'page_status', payload: { op: 'clear', tab_id: Number(tabId) } });
    return true;
  }

  /** B-01：请求人工接管。卡片注入到指定 agent tab；等待 handoff_complete 或超时。
   * 完成只代表「人点了卡片」，调用方必须再以平台页面真实状态判定登录成功（清单 §1.6）。 */
  requestHandoff(input: { tab_id: number; message?: string; timeoutMs?: number }): Promise<HandoffResult & { error?: string }> {
    const tabId = Number(input.tab_id);
    const base = { handoff_id: '', tab_id: Number.isInteger(tabId) ? tabId : 0, origin: '' };
    if (!Number.isInteger(tabId) || tabId <= 0) {
      return Promise.resolve({ ...base, completed: false, error: 'tab_id_required' });
    }
    for (const pending of this.pendingHandoffs.values()) {
      if (pending.tab_id === tabId) {
        return Promise.resolve({ ...base, completed: false, error: 'handoff_already_pending' });
      }
    }
    if (this.state !== 'paired' || !this.sessionKey) {
      return Promise.resolve({ ...base, completed: false, error: 'browser_not_paired' });
    }
    const handoffId = crypto.randomUUID();
    const timeoutMs = Math.min(Math.max(Number(input.timeoutMs) || 180_000, 1_000), 15 * 60_000);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        const pending = this.pendingHandoffs.get(handoffId);
        if (!pending) return;
        this.pendingHandoffs.delete(handoffId);
        this.clearPageStatus(tabId);
        const result: HandoffResult = {
          completed: false,
          handoff_id: handoffId,
          tab_id: tabId,
          origin: pending.origin,
          timedOut: true,
        };
        this.emit('handoff', `timeout ${handoffId.slice(0, 8)} tab=${tabId} waited=${Date.now() - pending.startedAt}ms`);
        pending.resolve(result);
        for (const cb of this.handoffCbs) {
          try { cb(result); } catch { /* 订阅方异常不阻断 */ }
        }
      }, timeoutMs);
      this.pendingHandoffs.set(handoffId, {
        tab_id: tabId,
        origin: '',
        startedAt: Date.now(),
        timer,
        resolve: (result) => resolve({ ...result, error: undefined }),
      });
      const dispatched = this.dispatch('handoff_request', {
        tab_id: tabId,
        handoff_id: handoffId,
        message: String(input.message ?? '').slice(0, 200),
      });
      if (!dispatched.accepted) {
        this.pendingHandoffs.delete(handoffId);
        clearTimeout(timer);
        const result: HandoffResult = {
          completed: false,
          handoff_id: handoffId,
          tab_id: tabId,
          origin: '',
        };
        this.emit('handoff', `rejected ${handoffId.slice(0, 8)}: ${dispatched.error_code ?? dispatched.reason ?? 'unknown'}`);
        resolve({ ...result, error: dispatched.error_code ?? dispatched.reason ?? 'handoff_dispatch_rejected' });
      }
    });
  }

  /** 停止/撤销时结束所有等待中的接管：不回滚已发生的用户操作，只如实返回未完成。 */
  private failAllHandoffs(reason: string): void {
    for (const [handoffId, pending] of this.pendingHandoffs) {
      clearTimeout(pending.timer);
      this.pendingHandoffs.delete(handoffId);
      const result: HandoffResult = {
        completed: false,
        handoff_id: handoffId,
        tab_id: pending.tab_id,
        origin: pending.origin,
      };
      this.emit('handoff', `cancelled ${handoffId.slice(0, 8)}: ${reason}`);
      pending.resolve(result);
      for (const cb of this.handoffCbs) {
        try { cb(result); } catch { /* 订阅方异常不阻断 */ }
      }
    }
  }


  /** 派发登记动作。同 id 同载荷幂等返回既有状态；同 id 异载荷拒绝；未配对/已撤销拒绝。 */
  dispatch(action: string, payload: unknown, requestId?: string): { accepted: boolean; request_id?: string; state?: LedgerState; error_code?: BridgeErrorCode; reason?: string } {
    if (this.state !== 'paired' || !this.sessionKey) {
      return { accepted: false, error_code: 'browser_not_paired', reason: `bridge not paired (state=${this.state})` };
    }
    if (!ALLOWED_ACTIONS.has(action)) {
      // 桥侧前置白名单；扩展侧登记表是第二道校验（27 §12.2 双侧校验）。
      this.emit('log', `dispatch rejected: action not registered (${action})`);
      return { accepted: false, error_code: 'browser_action_unsupported', reason: `action not registered: ${action}` };
    }
    // B-07：只读会话在桥侧先拒绝写动作；扩展收到 mode 后还有第二道。
    if (this.readOnly && !READ_ONLY_ACTIONS.has(action)) {
      this.emit('log', `dispatch rejected: read-only session (${action})`);
      return { accepted: false, error_code: 'browser_read_only', reason: `read-only session rejects ${action}` };
    }
    if (action === 'navigate' && this.allowedOrigins.size > 0) {
      const target = normalizeBindingOrigin((payload as { url?: unknown } | null)?.url);
      if (!target || !isAllowedBindingOrigin(target, this.allowedOrigins)) {
        this.emit('log', `dispatch rejected: origin ${target || '(invalid)'} not in allowlist`);
        return { accepted: false, error_code: 'browser_origin_not_allowed', reason: `origin not allowed: ${target || '(invalid)'}` };
      }
    }
    if (this.clockDriftMs() > CLOCK_TOLERANCE_MS) {
      // 27 §13.5：时钟异常停止派发。
      this.emit('log', `dispatch rejected: clock drift ${this.clockDriftMs().toFixed(0)}ms exceeds ${CLOCK_TOLERANCE_MS}ms`);
      return { accepted: false, error_code: 'browser_clock_unstable', reason: 'wall clock unstable; dispatch paused' };
    }
    const bodyBytes = Buffer.byteLength(JSON.stringify(payload ?? null), 'utf8');
    if (bodyBytes > MAX_METADATA_BYTES) {
      this.emit('log', `dispatch rejected: payload ${bodyBytes}B > ${MAX_METADATA_BYTES}B`);
      return { accepted: false, error_code: 'browser_payload_limit', reason: `metadata payload exceeds ${MAX_METADATA_BYTES} bytes` };
    }
    const id = requestId ?? crypto.randomUUID();
    const hash = inputHash(action, payload);
    const rec = this.ledger.record(id, action, hash, Date.now());
    if ('conflict' in rec) {
      return { accepted: false, request_id: id, error_code: 'browser_request_conflict', reason: 'request_id conflict with different input' };
    }
    const entry = rec.entry;
    if (entry.state !== 'queued') {
      return { accepted: true, request_id: id, state: entry.state, reason: 'idempotent replay returns original state' };
    }
    const deadline = Date.now() + this.actionTimeoutMs;
    // 27 §13.5 信封完整化：issued_at/nonce/payload_hash；回执须原样带回以证明对应同一次派发。
    const nonce = crypto.randomBytes(16).toString('hex');
    const payloadHash = crypto.createHash('sha256').update(JSON.stringify(payload ?? null)).digest('hex');
    this.pendingNonce.set(id, { nonce, payload_hash: payloadHash });
    this.send({
      v: PROTOCOL_VERSION,
      type: 'command',
      request_id: id,
      generation: this.generation.n,
      issued_at: Date.now(),
      deadline_at: deadline,
      nonce,
      action,
      payload,
      payload_hash: payloadHash,
    });
    this.ledger.transition(id, 'dispatched', { dispatched_at: Date.now(), deadline_at: deadline });
    this.emit('dispatch', `${id} ${action} generation=${this.generation.n}`);
    return { accepted: true, request_id: id, state: 'dispatched' };
  }

  /** 定期把超时未回执的命令记为 unknown_outcome（先核对、不重放），并清理对应 nonce 待核记录。 */
  sweep(): void {
    for (const entry of this.ledger.sweepUnknown(Date.now())) {
      this.pendingNonce.delete(entry.request_id);
      this.emit('result', `${entry.request_id} ${entry.action} -> unknown_outcome (no receipt before deadline)`);
    }
  }

  /** A30：派发并等待回执——本机 UI 主动枚举用（选标签弹窗的 tabs_list），不进服务端账本。
   * 成功返回扩展动作 payload；失败/超时返回真实错误码，调用方如实提示，不伪造列表。 */
  dispatchAndWait(action: string, payload: unknown, timeoutMs = 15000): Promise<{ ok: true; result: unknown } | { ok: false; code: string; message?: string }> {
    return new Promise((resolve) => {
      const id = crypto.randomUUID();
      const deadline = Date.now() + timeoutMs;
      let done = false;
      const finish = (r: { ok: true; result: unknown } | { ok: false; code: string; message?: string }): void => {
        if (done) return;
        done = true;
        clearInterval(timer);
        resolve(r);
      };
      const timer = setInterval(() => {
        const entry = this.ledger.get(id);
        if (!entry) {
          if (Date.now() > deadline) finish({ ok: false, code: 'browser_dispatch_timeout' });
          return;
        }
        if (entry.state === 'succeeded') {
          const result = (entry.result ?? {}) as { payload?: unknown; error_code?: string };
          if (result.payload !== undefined) finish({ ok: true, result: result.payload });
          else finish({ ok: false, code: result.error_code ?? 'browser_action_failed' });
          return;
        }
        if (entry.state === 'failed') {
          const result = (entry.result ?? {}) as { error_code?: string; message?: string };
          finish({ ok: false, code: result.error_code ?? 'browser_action_failed', message: result.message });
          return;
        }
        // dispatched 未回执超过截止（含 sweep 容差）即视为 unknown_outcome；其余终态直报。
        if (entry.state === 'unknown_outcome' || entry.state === 'cancelled' || Date.now() > deadline + 2000) {
          finish({ ok: false, code: entry.state === 'dispatched' || entry.state === 'queued' ? 'browser_dispatch_timeout' : `browser_${entry.state}` });
        }
      }, 100);
      const dispatched = this.dispatch(action, payload, id);
      if (!dispatched.accepted) {
        finish({ ok: false, code: dispatched.error_code ?? 'browser_dispatch_rejected', message: dispatched.reason });
      }
    });
  }

  private async onControl(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    const reply = (code: number, body: unknown): void => {
      res.writeHead(code);
      res.end(JSON.stringify(body));
    };
    // D-243：控制端口只接受回环来源；浏览器发起且带非回环 Origin 的请求一律拒绝。
    if (!isControlOriginAllowed(req.headers.origin)) {
      reply(403, { error: 'origin not allowed' });
      return;
    }
    if (req.method === 'GET' && (req.url === '/state' || req.url === '/')) {
      reply(200, this.snapshot());
      return;
    }
    if (req.method === 'POST' && req.url === '/confirm-pairing') {
      reply(200, this.confirmPairing());
      return;
    }
    if (req.method === 'POST' && req.url === '/revoke') {
      this.revoke('control request');
      reply(200, { ok: true, generation: this.generation.n });
      return;
    }
    if (req.method === 'POST' && req.url === '/dispatch') {
      let body = '';
      for await (const chunk of req) body += chunk;
      let parsed: { action?: string; payload?: unknown; request_id?: string };
      try {
        parsed = JSON.parse(body);
      } catch {
        reply(400, { error: 'bad json' });
        return;
      }
      if (!parsed.action) {
        reply(400, { error: 'action required' });
        return;
      }
      reply(200, this.dispatch(parsed.action, parsed.payload ?? {}, parsed.request_id));
      return;
    }
    reply(404, { error: 'not found' });
  }
}

// ---------------------------------------------------------------------------
// 启动入口（A30b：产品路径 ensureProductBridge 常驻启动；诊断模式只补开诊断窗）
// ---------------------------------------------------------------------------

let activeBridge: BrowserBridge | null = null;

/** 业务窗 URL 提示串（5173 开发/生产 origin 都覆盖；与 main.ts businessOrigin 对齐）。 */
function businessUrlHint(): string {
  return process.env.OPS_DESKTOP_DEV_URL ? 'localhost' : 'ops-desktop';
}

export function getActiveBridge(): BrowserBridge | null {
  return activeBridge;
}

/** DT-03（docs/33 §10.7）：应用退出统一清理的桥步骤——停止 8765 桥端口与控制端口
 * 监听并清空单例。此后浏览器协作 IPC 如实报「桥未运行」。重复调用幂等。 */
export function stopActiveBridge(): void {
  if (!activeBridge) return;
  activeBridge.stop();
  activeBridge = null;
}

/** 诊断 IPC 来源守卫签名：拒绝时抛错（invoke 直接 reject），与 main.ts 的
 * requireComputerCaller/requireRealtimeCaller 同构——只放行诊断窗主框架。 */
export type DiagnosticsCallerGuard = (event: { sender: unknown; senderFrame: { url: string } | null }) => void;

/** DT-02（docs/33 §10.3）：诊断通道注册。修复前 4 个 handler 忽略 event、无来源
 * 校验，而产品路径无条件注册——业务窗等任何 frame 都能 confirm/revoke/dispatch。
 * 现在 callerGuard 是必经守卫：未提供时按缺省严格语义一律拒绝，不允许无守卫注册。
 * revoke 返回值同步修正：桥未运行时如实 {ok:false,reason}，不再无条件 {ok:true}
 * （confirm-pairing/dispatch 未运行的拒绝语义保持既有口径）。 */
export function registerDiagnosticsIpc(callerGuard: DiagnosticsCallerGuard | undefined, getBridge: () => BrowserBridge | null = getActiveBridge): void {
  const guard = (event: unknown): void => {
    if (!callerGuard) throw new Error('不允许此窗口调用浏览器桥诊断意图。');
    callerGuard(event as Parameters<DiagnosticsCallerGuard>[0]);
  };
  ipcMain.handle('ops-bridge-diag:get-state', (event) => {
    guard(event);
    return getBridge()?.snapshot() ?? null;
  });
  ipcMain.handle('ops-bridge-diag:confirm-pairing', (event) => {
    guard(event);
    return getBridge()?.confirmPairing() ?? { ok: false, reason: 'bridge not running' };
  });
  ipcMain.handle('ops-bridge-diag:revoke', (event) => {
    guard(event);
    const bridge = getBridge();
    if (!bridge) return { ok: false as const, reason: 'bridge not running' };
    bridge.revoke('diagnostics window');
    return { ok: true as const, generation: bridge.generation.n };
  });
  ipcMain.handle('ops-bridge-diag:dispatch', (event, action: string, payload: unknown, requestId?: string) => {
    guard(event);
    return getBridge()?.dispatch(String(action), payload, requestId) ?? { accepted: false, reason: 'bridge not running' };
  });
}

/** 测试注入点：替换 ipcMain 与桥来源，锁定注册形状与守卫语义。与生产
 * registerDiagnosticsIpc 保持同一 guard 包装与返回值口径（改一处须同步另一处）。 */
export function registerDiagnosticsIpcForTest(
  ipcMainLike: Pick<typeof ipcMain, 'handle'>,
  callerGuard: DiagnosticsCallerGuard | undefined,
  getBridge: () => BrowserBridge | null,
): void {
  const guard = (event: unknown): void => {
    if (!callerGuard) throw new Error('不允许此窗口调用浏览器桥诊断意图。');
    callerGuard(event as Parameters<DiagnosticsCallerGuard>[0]);
  };
  ipcMainLike.handle('ops-bridge-diag:get-state', (event: unknown) => {
    guard(event);
    return getBridge()?.snapshot() ?? null;
  });
  ipcMainLike.handle('ops-bridge-diag:confirm-pairing', (event: unknown) => {
    guard(event);
    return getBridge()?.confirmPairing() ?? { ok: false, reason: 'bridge not running' };
  });
  ipcMainLike.handle('ops-bridge-diag:revoke', (event: unknown) => {
    guard(event);
    const bridge = getBridge();
    if (!bridge) return { ok: false as const, reason: 'bridge not running' };
    bridge.revoke('diagnostics window');
    return { ok: true as const, generation: bridge.generation.n };
  });
  ipcMainLike.handle('ops-bridge-diag:dispatch', (event: unknown, action: string, payload: unknown, requestId?: string) => {
    guard(event);
    return getBridge()?.dispatch(String(action), payload, requestId) ?? { accepted: false, reason: 'bridge not running' };
  });
}

function createBridge(): BrowserBridge {
  const ledgerPath = path.join(process.cwd(), '.tmp', 'browser-bridge-ledger.json');
  // 默认端口保持不变；测试/多实例可通过环境变量指定，避免抢占用户正在运行的桥。
  const portOverride = Number(process.env.OPS_DESKTOP_BRIDGE_PORT);
  const port = Number.isInteger(portOverride) && portOverride > 0 ? portOverride : BRIDGE_PORT;
  const controlPort = Number.isInteger(portOverride) && portOverride > 0 ? portOverride + 1 : CONTROL_PORT;
  return new BrowserBridge(new CommandLedger(ledgerPath), {
    // A14-2：lastSeqIn 持久化（重启后拒绝重放更早 seq）。
    seqStatePath: path.join(process.cwd(), '.tmp', 'browser-bridge-seq.json'),
    port,
    controlPort,
    autoPair: process.env.OPS_DESKTOP_BRIDGE_AUTO_PAIR === '1',
    // B-07：采集/只读会话开关（默认关闭，保持旧行为）。白名单逗号分隔 origin。
    readOnly: process.env.OPS_BROWSER_READ_ONLY === '1',
    allowedOrigins: String(process.env.OPS_BROWSER_ALLOWED_ORIGINS || '')
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean),
    // B-02A：人类化输入默认关闭；OPS_BROWSER_HUMAN_INPUT=1 显式开启。
    humanInput: process.env.OPS_BROWSER_HUMAN_INPUT === '1',
    // B-02B：可信输入默认关闭；OPS_BROWSER_DEBUGGER_INPUT=1 且扩展可选权限已授权才生效。
    debuggerInput: process.env.OPS_BROWSER_DEBUGGER_INPUT === '1',
    log: (line) => console.log(line),
  });
}

/** 桥就绪后的公共接线：控制端口、诊断窗推送。 */
async function wireBridge(bridge: BrowserBridge): Promise<void> {
  try {
    await bridge.startControl(CONTROL_PORT);
  } catch (err) {
    bridge.emit('log', `control port unavailable: ${(err as Error).message}`);
  }
  bridge.onUpdate(() => {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed() && win.webContents.getURL().includes('diagnostics.html')) {
        win.webContents.send('ops-bridge-diag:update', bridge.snapshot());
      }
    }
  });
}

/** A30b（用户拍板：常驻启动）：产品路径启动浏览器桥并常驻监听 127.0.0.1:8765。
 * 启动失败（典型：端口被占用）时如实降级——不崩溃、不重试轰炸、返回 false，
 * 调用方记录一条日志即可；浏览器协作相关 IPC 会如实报"桥未运行"。 */
export async function ensureProductBridge(): Promise<boolean> {
  if (activeBridge) return true;
  const bridge = createBridge();
  try {
    await bridge.start();
  } catch (err) {
    bridge.stop();
    console.log(`[browser-bridge] 桥启动失败（端口可能被占用）：${(err as Error).message}`);
    return false;
  }
  activeBridge = bridge;
  registerDiagnosticsIpc(diagnosticsCallerGuard);
  await wireBridge(bridge);
  return true;
}

/** 生产诊断来源守卫：只放行 URL 含 diagnostics.html 的窗口主框架。诊断窗由
 * startBrowserBridgeDiagnostics 创建，其 preload 只暴露固定意图；业务窗与其它
 * frame 一律拒绝。诊断窗尚未创建时同样拒绝（守卫按 URL 判定，无需窗口引用）。 */
const diagnosticsCallerGuard: DiagnosticsCallerGuard = (event) => {
  const url = String(event.senderFrame?.url ?? '');
  if (!url.includes('diagnostics.html')) {
    throw new Error('不允许此窗口调用浏览器桥诊断意图。');
  }
};

/** A30b：诊断模式。桥已由 ensureProductBridge 常驻启动时复用同一实例，只补开诊断窗；
 * 桥未运行（如端口被占）时仍开窗如实显示"桥未运行"，保留 W02 调试语义。 */
export async function startBrowserBridgeDiagnostics(): Promise<BrowserBridge | null> {
  const bridge = getActiveBridge();
  const win = new BrowserWindow({
    width: 860,
    height: 640,
    title: 'OPS 浏览器桥诊断（W02 验证）',
    webPreferences: {
      preload: path.join(__dirname, 'diagnostics-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  await win.loadFile(path.join(__dirname, 'browser-bridge', 'diagnostics.html'));
  return bridge;
}
