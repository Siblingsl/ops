/**
 * 设备连接器（docs/45 §7.1）桌面端共享类型。
 *
 * PhoneBeam 原生类型从 `phonebeam` 包 `npm/index.d.ts` 引入；本文件只做
 * OPS 侧契约投影，不引用渲染器 / 服务端，也不承载会话注册表或截屏面逻辑
 * （分别归 DEV-DC02-D3 / DEV-DC04-D4）。
 */

import type {
  PhoneBeamSession,
  PhoneBeamReady,
  PhoneBeamStartOptions,
  PhoneDevice,
  PhonePlatform,
} from 'phonebeam';

/** 设备平台（PhoneBeam 原生 `android | ios`）。 */
export type DevicePlatform = PhonePlatform;

/** 设备连接方式（§7.1）。 */
export type DeviceConnection = 'usb' | 'wireless' | 'unknown';

/** 设备状态（§7.1；与服务端 sync 的 state 取值对齐）。 */
export type DeviceState = 'device' | 'unauthorized' | 'unpaired' | 'offline' | 'unknown';

/** 本机设备摘要（externalId 仅本机使用，不上送模型 / UI 之外；上送服务端走 sync）。 */
export interface DeviceSummary {
  platform: DevicePlatform;
  /** adb serial（Android）或 UDID（iOS）。 */
  externalId: string;
  name: string;
  state: DeviceState;
  connection: DeviceConnection;
  osVersion?: string;
}

/** 输入动作（§7.1；坐标归一化 0..1，参数白名单由命令执行器 / 服务端双层校验）。 */
export type DeviceInputAction =
  | { type: 'tap'; x: number; y: number }
  | { type: 'swipe'; x1: number; y1: number; x2: number; y2: number; duration_ms: number }
  | { type: 'scroll'; x: number; y: number; dx: number; dy: number }
  | { type: 'text'; text: string }
  | { type: 'key'; name: string }
  | { type: 'keyframe' };

/** 运行时来源分类（§7.2 运行时行）。 */
export type RuntimeSource = 'bundled' | 'override' | 'env' | 'missing';

/** 运行时自检结果（§7.2 / §7.8 `deviceRuntimeStatus` 的 runtime 投影）。 */
export interface RuntimeStatus {
  ok: boolean;
  /** 解析到的 phonebeam 二进制路径；缺失时为空串。 */
  path: string;
  /** 包内 `package.json` 的 version；读不到为空串。 */
  version: string;
  source: RuntimeSource;
  license: string;
  /** 是否为期望的 0.1.17；非 0.1.17 为只读降级提示，不阻断自检展示。 */
  versionSupported: boolean;
  sourceUrl: string;
}

/** 命令动作类型（§6.2 / §4.2 `action_kind`）。 */
export type DeviceActionKind = 'observe' | 'tap' | 'swipe' | 'scroll' | 'text' | 'key';

/** 命令账本状态（§4.2 `state` 状态机）。 */
export type DeviceCommandState =
  | 'queued'
  | 'dispatched'
  | 'succeeded'
  | 'failed'
  | 'expired'
  | 'cancelled';

/** 命令执行回执结果（§5.2 ⑧；图片走 asset，回执不存明文 base64）。 */
export interface DeviceCommandResult {
  duration_ms?: number;
  post_snapshot_sha256?: string;
  snapshot_id?: string;
  width?: number;
  height?: number;
  rotation?: number;
}

/** 命令账本记录（§4.2 `agent_device_command` 的桌面侧投影；payload 不回传模型 / 渲染器列表）。 */
export interface DeviceCommand {
  id: string;
  grantId: string;
  conversationId: string;
  runId: string | null;
  requestId: string;
  cardId: string | null;
  approvalHash: string;
  actionKind: DeviceActionKind;
  payload: Record<string, unknown>;
  inputHash: string;
  state: DeviceCommandState;
  requiresConfirmation: boolean;
  generation: number;
  deadlineAt: string;
  dispatchedAt: string | null;
  result: DeviceCommandResult | null;
  errorCode: string;
  createdAt: string;
  updatedAt: string;
}

/** 命令列表视图（§5.2 ⑦ `deviceCommandView`；不含 payload 原文 / approval_hash / request_id）。 */
export interface DeviceCommandView {
  id: string;
  cardId: string | null;
  grantId: string;
  actionKind: DeviceActionKind;
  state: DeviceCommandState;
  summary: string;
  preSnapshotId: string | null;
  postSnapshotId: string | null;
  errorCode: string;
  errorMessage: string;
  result?: { duration_ms: number; post_snapshot_sha256: string };
  createdAt: string;
  updatedAt: string;
}

/** 画质预设（§7.7 `deviceConnector.quality`）。 */
export type DeviceQualityPreset = 'smooth' | 'balanced' | 'sharp';

/** 画面承载方式（§7.11.C `deviceConnector.embedMode`）。 */
export type DeviceEmbedMode = 'component' | 'iframe';

/** 本地设置项（§7.7 表；持久化与白名单校验归 DEV-DC01-D2）。 */
export interface DeviceSettings {
  enabled: boolean;
  exePath: string;
  quality: DeviceQualityPreset;
  aiConsent: boolean;
  pollWhileIdle: boolean;
  embedMode: DeviceEmbedMode;
}

/** 会话信息（§7.1；embed/ws/health 来自 PhoneBeam session）。 */
export interface DeviceSessionInfo {
  sessionId: string;
  platform: DevicePlatform;
  externalId: string;
  deviceName: string;
  port: number;
  /** http://127.0.0.1:<port>/?embed=1 —— iframe / 截屏面加载用（session.embed）。 */
  embedUrl: string;
  /** ws://127.0.0.1:<port>/ws —— 主进程 AI 指令 / 健康探测用（session.ws）。 */
  wsUrl: string;
  /** http://127.0.0.1:<port>/health（session.health）。 */
  healthUrl: string;
  width?: number;
  height?: number;
  codec?: string;
  rotation?: number;
}

/** Transport 抽象（§7.1）；PhoneBeamTransport 是唯一实现，未来 scrcpy 适配器只换实现。 */
export interface DeviceTransport {
  readonly name: 'phonebeam';
  runtimeStatus(): Promise<RuntimeStatus>;
  listDevices(): Promise<DeviceSummary[]>;
  startSession(
    device: { platform: DevicePlatform; externalId: string },
    opts: { maxSize?: number; fps?: number; bitRate?: number },
  ): Promise<DeviceSessionInfo>;
  stopSession(sessionId: string): Promise<void>;
  onExit(sessionId: string, cb: (reason: string) => void): void;
}

/** 从 phonebeam 包原生类型透出（避免下游重复 `require('phonebeam')`）。 */
export type { PhoneBeamSession, PhoneBeamReady, PhoneBeamStartOptions, PhoneDevice, PhonePlatform };
