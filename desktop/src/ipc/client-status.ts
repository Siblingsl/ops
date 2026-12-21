import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';

// E-06 / UE-06-1（docs/46 E-06）：客户端状态卡的三条固定通道。
//  - desktop-ui:server-latency      对本地 API /healthz 实测往返毫秒；
//  - desktop-ui:local-cache-stats   只读统计客户端自有缓存目录的占用字节与文件数；
//  - desktop-ui:local-cache-clear   只清空固定缓存目录内容，拒绝任意路径入参。
// 与 ipc/client-diagnostics.ts 同口径：只有业务窗口主框架可调；所有失败收敛为
// 结构化 { ok:false, code, message }，不抛栈、不回传本机绝对路径。二次确认由前端负责。

export const DESKTOP_UI_SERVER_LATENCY_CHANNEL = 'desktop-ui:server-latency';
export const DESKTOP_UI_LOCAL_CACHE_STATS_CHANNEL = 'desktop-ui:local-cache-stats';
export const DESKTOP_UI_LOCAL_CACHE_CLEAR_CHANNEL = 'desktop-ui:local-cache-clear';

const LATENCY_TIMEOUT_MS = 4_000;

export type ServerLatencyResult =
  | { ok: false; code: string; message: string }
  | { ok: true; latencyMs: number };

export type LocalCacheStatsResult =
  | { ok: false; code: string; message: string }
  | { ok: true; cacheBytes: number; fileCount: number };

export type LocalCacheClearResult =
  | { ok: false; code: string; message: string }
  | { ok: true; cacheBytes: number; fileCount: number };

export type ClientStatusIpcDeps = {
  ipcHandle: <T>(channel: string, handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => T | Promise<T>) => void;
  businessWindow: () => BrowserWindow | null;
  isBusinessUrl: (url: string) => boolean;
  getApiOrigin: () => string;
  /** 客户端自有缓存目录（固定）；模块内只统计/清空该目录，绝不接受渲染器传入路径。 */
  clientCacheDir: () => string;
};

type Failure = { ok: false; code: string; message: string };

function failure<T extends Failure>(code: string, message: string): T {
  return { ok: false, code, message } as T;
}

/** 业务窗口来源守卫：与 ipc/client-diagnostics.ts、ipc/update.ts 完全同口径。 */
function isTrustedBusinessSender(
  event: IpcMainInvokeEvent,
  host: BrowserWindow | null,
  isBusinessUrl: (url: string) => boolean,
): host is BrowserWindow {
  const senderFrame = event.senderFrame;
  return Boolean(host && !host.isDestroyed() && event.sender === host.webContents
    && senderFrame && senderFrame === event.sender.mainFrame && isBusinessUrl(senderFrame.url)
    && isBusinessUrl(event.sender.getURL()));
}

function isEnoent(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as NodeJS.ErrnoException).code === 'ENOENT');
}

async function collectCacheEntries(dir: string): Promise<{ files: number; bytes: number }> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (isEnoent(error)) return { files: 0, bytes: 0 };
    throw error;
  }
  let files = 0;
  let bytes = 0;
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = await collectCacheEntries(full);
      files += sub.files;
      bytes += sub.bytes;
    } else if (entry.isFile()) {
      const stat = await fs.stat(full).catch(() => null);
      if (stat) {
        files += 1;
        bytes += stat.size;
      }
    }
  }
  return { files, bytes };
}

async function clearCacheDir(dir: string): Promise<void> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (isEnoent(error)) return;
    throw error;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    // 只清目录内容；目录本身保留。单项失败不中断其余清理，避免半成功状态被误报。
    await fs.rm(full, { recursive: true, force: true }).catch(() => undefined);
  }
}

async function probeLatency(origin: string): Promise<number> {
  const base = origin.replace(/\/+$/, '');
  if (!base) throw new Error('service_unavailable');
  const url = `${base}/healthz`;
  const started = Date.now();
  const response = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(LATENCY_TIMEOUT_MS), redirect: 'follow' });
  const latencyMs = Math.max(0, Date.now() - started);
  if (response.status >= 500) throw new Error('server_error');
  return latencyMs;
}

export function registerClientStatusIpcHandlers(deps: ClientStatusIpcDeps): void {
  const { ipcHandle, businessWindow, isBusinessUrl, getApiOrigin, clientCacheDir } = deps;

  ipcHandle(DESKTOP_UI_SERVER_LATENCY_CHANNEL, async (event): Promise<ServerLatencyResult> => {
    // 固定通道无参：忽略调用方传入的任何参数。
    if (!isTrustedBusinessSender(event, businessWindow(), isBusinessUrl)) {
      return failure('not_business_window', '不允许此窗口读取服务端延迟。');
    }
    let latencyMs: number;
    try {
      latencyMs = await probeLatency(getApiOrigin());
    } catch {
      return failure('latency_failed', '服务端延迟测量失败，请稍后重试。');
    }
    return { ok: true, latencyMs };
  });

  ipcHandle(DESKTOP_UI_LOCAL_CACHE_STATS_CHANNEL, async (event): Promise<LocalCacheStatsResult> => {
    if (!isTrustedBusinessSender(event, businessWindow(), isBusinessUrl)) {
      return failure('not_business_window', '不允许此窗口读取本机缓存占用。');
    }
    try {
      const { files, bytes } = await collectCacheEntries(clientCacheDir());
      return { ok: true, cacheBytes: bytes, fileCount: files };
    } catch {
      return failure('cache_stats_failed', '读取本机缓存占用失败，请稍后重试。');
    }
  });

  ipcHandle(DESKTOP_UI_LOCAL_CACHE_CLEAR_CHANNEL, async (event): Promise<LocalCacheClearResult> => {
    // 固定通道无参：入参一律忽略；主进程只清空固定缓存目录，拒绝任意路径。
    if (!isTrustedBusinessSender(event, businessWindow(), isBusinessUrl)) {
      return failure('not_business_window', '不允许此窗口清理本机缓存。');
    }
    try {
      await clearCacheDir(clientCacheDir());
      const { files, bytes } = await collectCacheEntries(clientCacheDir());
      return { ok: true, cacheBytes: bytes, fileCount: files };
    } catch {
      return failure('cache_clear_failed', '清理本机缓存失败，请稍后重试。');
    }
  });
}
