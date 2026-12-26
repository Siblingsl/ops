// TP-D06 / docs/48 §9.5：本机媒体索引只读查询（供 publish-loop / publish-page 上传前取本机视频路径）。
//
// 约束：
// - 绝不 import main.ts（main.ts 已 import 发布循环，反向 import 会造成循环依赖）；
// - 只读加载 userData/media-local-index.bin（与 main.ts 完全相同的文件名与 safeStorage 口径），
//   writeRaw 固定抛错，绝不写回索引，绝不删除/移动/覆盖用户的 localPath 原文件；
// - Electron 的 app / safeStorage 延迟到默认参数缺省时再 require，纯 Node 单测可通过注入
//   filePath/userDataDir + decrypt 在不启动 Electron 的情况下测试。

import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  encryptedFileIndexStore,
  hashFileSha256,
  type MediaIndexEntry,
  type MediaIndexStore,
} from './local-video';

export { hashFileSha256 };
export type { MediaIndexEntry };

export const LOCAL_MEDIA_INDEX_FILENAME = 'media-local-index.bin';
export const READ_ONLY_MEDIA_INDEX_ERROR = 'read-only media index';

export interface ReadLocalMediaIndexOptions {
  // 直接指定索引文件绝对路径（优先级最高）。
  filePath?: string;
  // 指定 userData 目录，拼出 <userDataDir>/media-local-index.bin。
  userDataDir?: string;
  // 解密函数（生产默认 safeStorage.decryptString，测试注入假 decrypt）。
  decrypt?: (ciphertext: Buffer) => string;
  // 原始密文读取（测试可注入内存 Buffer）。
  readRaw?: () => Buffer | null;
}

interface ElectronSafeStorageLike {
  decryptString(blob: Buffer): string;
}

interface ElectronAppLike {
  getPath(name: string): string;
}

function loadElectronApp(): ElectronAppLike {
  // 延迟 require：避免纯 Node 环境 import 本模块时拿不到 app 或触发 Electron 路径字符串解构。
  const electronMod = require('electron') as { app?: ElectronAppLike } | string;
  const app = (electronMod as { app?: ElectronAppLike }).app;
  if (!app || typeof app.getPath !== 'function') {
    throw new Error('Electron app 不可用，请通过 options.filePath 或 options.userDataDir 指定索引位置');
  }
  return app;
}

function loadElectronSafeStorage(): ElectronSafeStorageLike {
  const electronMod = require('electron') as { safeStorage?: ElectronSafeStorageLike } | string;
  const safeStorage = (electronMod as { safeStorage?: ElectronSafeStorageLike }).safeStorage;
  if (!safeStorage || typeof safeStorage.decryptString !== 'function') {
    throw new Error('Electron safeStorage 不可用，请通过 options.decrypt 注入解密函数');
  }
  return safeStorage;
}

export function localMediaIndexFilePath(userDataDir: string): string {
  return path.join(userDataDir, LOCAL_MEDIA_INDEX_FILENAME);
}

// 创建与 main.ts 相同格式的只读 MediaIndexStore：writeRaw 永远抛错，杜绝覆盖并发导入写入。
export function createReadOnlyLocalMediaIndexStore(
  options: ReadLocalMediaIndexOptions = {},
): MediaIndexStore {
  const filePath = options.filePath
    ?? localMediaIndexFilePath(options.userDataDir ?? loadElectronApp().getPath('userData'));
  const decrypt = options.decrypt ?? ((blob: Buffer) => loadElectronSafeStorage().decryptString(blob));
  const readRaw = options.readRaw ?? (() => {
    try {
      return readFileSync(filePath);
    } catch {
      return null;
    }
  });
  return encryptedFileIndexStore(
    (plaintext) => Buffer.from(plaintext, 'utf8'),
    decrypt,
    readRaw,
    () => {
      throw new Error(READ_ONLY_MEDIA_INDEX_ERROR);
    },
  );
}

// 纯函数查找：无 Electron 依赖；索引非对象、id 非自有键或条目结构异常时均返回 null。
export function findEntryInIndex(
  index: Record<string, MediaIndexEntry> | null | undefined,
  id: string,
): MediaIndexEntry | null {
  if (!index || typeof index !== 'object' || Array.isArray(index)) return null;
  if (typeof id !== 'string' || id.length === 0) return null;
  if (!Object.prototype.hasOwnProperty.call(index, id)) return null;
  const entry = (index as Record<string, unknown>)[id];
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const localPath = (entry as { localPath?: unknown }).localPath;
  if (typeof localPath !== 'string' || localPath.length === 0) return null;
  return entry as MediaIndexEntry;
}

// 只读加载整份索引：文件不存在、跨设备解密失败或 JSON 损坏时返回 {}（不抛未捕获异常）。
export async function readLocalMediaIndex(
  options: ReadLocalMediaIndexOptions = {},
): Promise<Record<string, MediaIndexEntry>> {
  try {
    const store = createReadOnlyLocalMediaIndexStore(options);
    const index = await store.load();
    if (!index || typeof index !== 'object' || Array.isArray(index)) return {};
    return index;
  } catch {
    return {};
  }
}

// §9.5 约定签名：按 work_media_asset.id 读取本机索引条目；未命中/跨设备/损坏索引返回 null。
export async function readLocalMediaIndexEntry(
  mediaAssetId: string,
  options: ReadLocalMediaIndexOptions = {},
): Promise<MediaIndexEntry | null> {
  try {
    const index = await readLocalMediaIndex(options);
    return findEntryInIndex(index, mediaAssetId);
  } catch {
    return null;
  }
}
