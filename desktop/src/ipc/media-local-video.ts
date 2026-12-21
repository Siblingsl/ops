import { dialog, type BrowserWindow, type IpcMainInvokeEvent, type OpenDialogOptions } from 'electron';
import { promises as fs } from 'node:fs';
import {
  LocalVideoImporter,
  type KeyFrame,
  type MediaIndexEntry,
} from '../media/local-video';

// D-01 / UD-01-4：本机视频导入桌面 IPC。
// 流程：选择本机文件 → ffprobe（不可用降级基础元数据）→ 流式 SHA-256 → 抽 3–5 张关键帧
// → 会话鉴权登记云端元数据（大文件本体不上送）→ 本机加密路径索引。
// 渲染器只拿结构化事实与关键帧 dataUrl；本机绝对路径不进渲染器、不进服务端。

export const LOCAL_VIDEO_IMPORT_CHANNEL = 'media-local-video:import';

const WORK_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const ALLOWED_ROLES = new Set([
  'primary_video',
  'cover_landscape',
  'cover_portrait',
  'cover_ab_variant',
  'subtitle_track',
  'audio_temp',
]);
const VIDEO_EXTENSIONS = ['mp4', 'mov', 'webm', 'mkv', 'avi'];
const MAX_FRAME_COUNT = 5;
const MIN_FRAME_COUNT = 3;
const DEFAULT_FRAME_COUNT = 3;

export interface LocalVideoImportInput {
  workId: string;
  role: string;
  languageCode: string | null;
  frameCount: number;
}

export interface LocalVideoImportFrame {
  index: number;
  dataUrl: string;
  width: number | null;
  height: number | null;
}

export type LocalVideoImportResult =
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

/** 云端登记网关：生产走 desktopClient 会话鉴权 REST；测试可注入替身。 */
export type RegisterAssetGateway = (
  workId: string,
  payload: Record<string, unknown>,
) => Promise<Record<string, unknown>>;

/** 文件选择对话框：生产走 dialog.showOpenDialog；测试可注入替身。 */
export type FilePicker = (host: BrowserWindow | null) => Promise<{ canceled: boolean; filePath: string | null }>;

export interface MediaLocalVideoDeps {
  ipcHandle: <T>(channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => T | Promise<T>) => void;
  businessWindow: () => BrowserWindow | null;
  isBusinessUrl: (url: string) => boolean;
  importer: LocalVideoImporter;
  registerAsset: RegisterAssetGateway;
  pickFile?: FilePicker;
}

/** 业务窗口来源守卫：与 ipc/cx.ts、ipc/publish-pack.ts 同口径。 */
function isTrustedBusinessSender(
  event: IpcMainInvokeEvent,
  host: BrowserWindow | null,
  isBusinessUrl: (url: string) => boolean,
): boolean {
  const senderFrame = event.senderFrame;
  return Boolean(host && !host.isDestroyed() && event.sender === host.webContents
    && senderFrame && senderFrame === event.sender.mainFrame && isBusinessUrl(senderFrame.url)
    && isBusinessUrl(event.sender.getURL()));
}

function describeError(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 300) : '本机视频导入失败，请重试。';
}

function parseInput(raw: unknown): LocalVideoImportInput | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const v = raw as Record<string, unknown>;
  if (typeof v.workId !== 'string' || !WORK_ID_PATTERN.test(v.workId)) return null;
  const role = typeof v.role === 'string' && ALLOWED_ROLES.has(v.role) ? v.role : 'primary_video';
  const languageCode = typeof v.languageCode === 'string' && v.languageCode.trim().length > 0
    && v.languageCode.trim().length <= 16
    ? v.languageCode.trim()
    : null;
  let frameCount = DEFAULT_FRAME_COUNT;
  if (v.frameCount !== undefined && v.frameCount !== null) {
    if (typeof v.frameCount !== 'number' || !Number.isInteger(v.frameCount)
      || v.frameCount < MIN_FRAME_COUNT || v.frameCount > MAX_FRAME_COUNT) {
      return null;
    }
    frameCount = v.frameCount;
  }
  return { workId: v.workId, role, languageCode, frameCount };
}

export function registerMediaLocalVideoIpcHandlers(deps: MediaLocalVideoDeps): void {
  const { ipcHandle, businessWindow, isBusinessUrl, importer, registerAsset, pickFile } = deps;

  const defaultPicker: FilePicker = async (host) => {
    const options: OpenDialogOptions = {
      title: '选择本机视频',
      filters: [{ name: '视频', extensions: VIDEO_EXTENSIONS }],
      properties: ['openFile'],
    };
    const { canceled, filePaths } = host
      ? await dialog.showOpenDialog(host, options)
      : await dialog.showOpenDialog(options);
    return { canceled, filePath: canceled || !filePaths[0] ? null : filePaths[0] };
  };
  const pick = pickFile ?? defaultPicker;

  ipcHandle(LOCAL_VIDEO_IMPORT_CHANNEL, async (event, raw): Promise<LocalVideoImportResult> => {
    if (!isTrustedBusinessSender(event, businessWindow(), isBusinessUrl)) {
      return { ok: false, code: 'not_business_window', message: '不允许此窗口导入本机视频。' };
    }
    const input = parseInput(raw);
    if (!input) {
      return { ok: false, code: 'invalid_argument', message: '导入参数无效：请确认作品标识与资产角色。' };
    }

    const picked = await pick(businessWindow());
    if (picked.canceled || !picked.filePath) {
      return { ok: false, code: 'canceled', message: '已取消导入。' };
    }
    const filePath = picked.filePath;

    let meta;
    try {
      meta = await importer.inspect(filePath);
      meta.sha256 = await importer.hash(filePath);
    } catch (error) {
      return { ok: false, code: 'inspect_failed', message: describeError(error) };
    }

    let frames: KeyFrame[] = [];
    try {
      frames = await importer.extractKeyFrames(filePath, input.frameCount);
    } catch {
      frames = [];
    }

    const extra: Record<string, unknown> = {};
    if (input.languageCode) extra.language_code = input.languageCode;
    const payload = importer.buildRegisterPayload(meta, input.role, extra);

    let record: Record<string, unknown>;
    try {
      record = await registerAsset(input.workId, payload);
    } catch (error) {
      return { ok: false, code: 'register_failed', message: describeError(error) };
    }

    const asset = record && typeof record === 'object' && 'asset' in record && record.asset
      && typeof record.asset === 'object' && record.asset !== null
      ? record.asset as Record<string, unknown>
      : record;
    const assetId = asset && typeof asset.id === 'string' ? asset.id : '';
    if (!assetId) {
      return { ok: false, code: 'register_failed', message: '服务端未返回资产标识，请刷新后重试。' };
    }
    const duplicate = record && typeof record === 'object'
      && (record as Record<string, unknown>).duplicate === true;

    let mtimeMs = 0;
    try {
      mtimeMs = (await fs.stat(filePath)).mtimeMs;
    } catch {
      mtimeMs = 0;
    }

    // 本机索引写入失败不回滚云端登记；下次同文件导入按哈希去重。
    try {
      const entry: MediaIndexEntry = {
        mediaAssetId: assetId,
        localPath: filePath,
        mtimeMs,
        sha256: meta.sha256 ?? '',
        fileName: meta.fileName,
      };
      await importer.recordAsset(assetId, entry);
    } catch {
      // 索引写入失败仅记录在内存/下一次导入重试，不阻断本次登记结果。
    }

    return {
      ok: true,
      assetId,
      role: input.role,
      fileName: meta.fileName,
      storageMode: 'desktop_local',
      sha256: meta.sha256,
      durationMs: meta.durationMs,
      width: meta.width,
      height: meta.height,
      fps: meta.fps,
      degraded: meta.degraded,
      warning: meta.warning,
      frames: frames.map((f) => ({ index: f.index, dataUrl: f.dataUrl, width: f.width, height: f.height })),
      duplicate,
    };
  });
}
