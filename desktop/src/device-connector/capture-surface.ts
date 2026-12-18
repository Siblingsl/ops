/**
 * 截屏面（docs/45 §7.5）。
 *
 * 为有 AI 租约（或手动截图）的会话创建/复用一个隐藏离屏 BrowserWindow：
 *  - 只加载本机 `http://127.0.0.1:<port>/?embed=1`（phonebeam 自带页面，iframe 兜底形态）；
 *  - `will-navigate` / `setWindowOpenHandler` 一律拒绝外部导航；
 *  - 就绪判定：200ms 轮询 `/health` ≤8s，直到 `frames`/`decoded` 相比起算值增加 ≥2；
 *    health 无计数时退化为两次 `capturePage` 字节比对；另等待 400ms 稳定；
 *  - `capturePage()` → `toJPEG(80)`；>1.5MB 降质 65 重试一次；校验长边 200–2048；
 *  - 手动截图走 `toPNG()`，临时窗口用完即销（§7.5 `captureOnDemand`）。
 *
 * 安全设置：`show:false, offscreen:true, sandbox:true, contextIsolation:true,
 * nodeIntegration:false, backgroundThrottling:false`；不注入 OPS 业务脚本。
 *
 * 单测经 `windowFactory` / `fetchHealth` 注入，不启动真实 Electron；真机 capturePage
 * 归 Q1 / DEV-DC06 验收（§10.6），本文件不伪造真机截图结果。
 */

import type { DeviceSessionInfo } from './types';

export type CaptureFormat = 'jpeg' | 'png';

/** `/health` 响应投影（字段以 P0-5 实测为准；缺计数走字节比对兜底）。 */
export interface CaptureHealth {
  codec?: string;
  width?: number;
  height?: number;
  rotation?: number;
  frames?: number;
  decoded?: number;
  fps?: number;
  state?: string;
  error?: string | null;
}

export interface CaptureResult {
  buffer: Buffer;
  width: number;
  height: number;
  format: CaptureFormat;
}

/** 截屏面错误（code 分类供命令执行器回执映射）。 */
export class CaptureSurfaceError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'CaptureSurfaceError';
    this.code = code;
  }
}

/** Electron NativeImage 最小投影（fake / 真机同形）。 */
export interface CaptureImage {
  toJPEG(quality: number): Buffer;
  toPNG(): Buffer;
  /** Electron NativeImage 官方 API。 */
  getSize?(): { width: number; height: number };
  /** 兼容既有 fake 投影。 */
  size?(): { width: number; height: number };
}

/** 可注入 webContents 最小接口（单测 fake 实现）。 */
export interface CaptureWebContents {
  capturePage(): Promise<CaptureImage>;
  on(
    event: 'will-navigate',
    handler: (event: { preventDefault(): void }, url: string) => void,
  ): void;
  setWindowOpenHandler(handler: (details: { url: string }) => { action: 'deny' }): void;
  destroy(): void;
  isDestroyed(): boolean;
}

/** 可注入隐藏窗口最小接口。 */
export interface CaptureWindow {
  webContents: CaptureWebContents;
  loadURL(url: string): Promise<void>;
  destroy(): void;
  isDestroyed(): boolean;
}

export interface CaptureWindowOptions {
  show: boolean;
  width: number;
  height: number;
  useContentSize: boolean;
  webPreferences: {
    offscreen: boolean;
    sandbox: boolean;
    contextIsolation: boolean;
    nodeIntegration: boolean;
    backgroundThrottling: boolean;
  };
}

/** 窗口工厂（默认懒加载 Electron BrowserWindow；单测注入 fake）。 */
export type WindowFactory = (options: CaptureWindowOptions) => CaptureWindow;

/** 健康探测（默认走全局 fetch；单测注入）。 */
export type HealthFetcher = (healthUrl: string) => Promise<CaptureHealth>;

const DEFAULT_MAX_EDGE = 720;
const MIN_MAX_EDGE = 540;
const MAX_MAX_EDGE = 1024;
const DEFAULT_HEALTH_POLL_MS = 200;
const DEFAULT_HEALTH_TIMEOUT_MS = 8000;
const DEFAULT_STABLE_DELAY_MS = 400;
const JPEG_QUALITY = 80;
const JPEG_RETRY_QUALITY = 65;
const MAX_JPEG_BYTES = 1_572_864; // 1.5 MB
const MIN_EDGE = 200;
const MAX_EDGE = 2048;
const FALLBACK_WIDTH = 540;
const FALLBACK_HEIGHT = 1170;

export interface CaptureSurfaceOptions {
  /** 截图最长边目标（§7.5 默认 720，范围 540–1024）。 */
  maxEdge?: number;
  healthPollMs?: number;
  healthTimeoutMs?: number;
  stableDelayMs?: number;
  /** 窗口工厂（注入 fake；缺省懒加载 Electron）。 */
  windowFactory?: WindowFactory;
  /** 健康探测（注入 fake；缺省全局 fetch）。 */
  fetchHealth?: HealthFetcher;
  /** 可注入定时器（测试用）。 */
  timers?: {
    setTimeout: (cb: () => void, ms: number) => NodeJS.Timeout;
    clearTimeout: (t: NodeJS.Timeout) => void;
  };
}

function defaultWindowFactory(options: CaptureWindowOptions): CaptureWindow {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { BrowserWindow } = require('electron');
  return new BrowserWindow(options);
}

async function defaultFetchHealth(healthUrl: string): Promise<CaptureHealth> {
  const res = await fetch(healthUrl, { signal: AbortSignal.timeout(2000) });
  if (!res.ok) throw new CaptureSurfaceError('capture_load_failed', `health 状态码 ${res.status}`);
  return (await res.json()) as CaptureHealth;
}

/** 按 health 宽高（旋转后）等比缩到最长边 maxEdge（clamp 540–1024）。 */
export function surfaceSize(
  health: Pick<CaptureHealth, 'width' | 'height' | 'rotation'>,
  maxEdge: number,
): { width: number; height: number } {
  const target = Math.min(MAX_MAX_EDGE, Math.max(MIN_MAX_EDGE, maxEdge));
  let w = Number(health.width) || FALLBACK_WIDTH;
  let h = Number(health.height) || FALLBACK_HEIGHT;
  if (health.rotation === 90 || health.rotation === 270) {
    [w, h] = [h, w];
  }
  const longest = Math.max(w, h);
  if (longest > target) {
    const scale = target / longest;
    w = Math.round(w * scale);
    h = Math.round(h * scale);
  }
  return { width: w, height: h };
}

/** 截屏面：绑定一个会话 embed 页，复用同一隐藏窗口完成多次观察取图。 */
export class CaptureSurface {
  private readonly session: DeviceSessionInfo;
  private readonly maxEdge: number;
  private readonly healthPollMs: number;
  private readonly healthTimeoutMs: number;
  private readonly stableDelayMs: number;
  private readonly windowFactory: WindowFactory;
  private readonly fetchHealth: HealthFetcher;
  private readonly timers: NonNullable<CaptureSurfaceOptions['timers']>;
  private window?: CaptureWindow;
  private disposed = false;

  constructor(session: DeviceSessionInfo, options: CaptureSurfaceOptions = {}) {
    this.session = session;
    this.maxEdge = options.maxEdge ?? DEFAULT_MAX_EDGE;
    this.healthPollMs = options.healthPollMs ?? DEFAULT_HEALTH_POLL_MS;
    this.healthTimeoutMs = options.healthTimeoutMs ?? DEFAULT_HEALTH_TIMEOUT_MS;
    this.stableDelayMs = options.stableDelayMs ?? DEFAULT_STABLE_DELAY_MS;
    this.windowFactory = options.windowFactory ?? defaultWindowFactory;
    this.fetchHealth = options.fetchHealth ?? defaultFetchHealth;
    this.timers = options.timers ?? {
      setTimeout: (cb, ms) => setTimeout(cb, ms),
      clearTimeout: (t) => clearTimeout(t),
    };
  }

  /** 取一帧。默认 JPEG；`format:'png'` 用于手动截图（§7.5）。 */
  async capture(format: CaptureFormat = 'jpeg'): Promise<CaptureResult> {
    await this.ensureWindow();
    await this.waitForFrame();
    await this.sleep(this.stableDelayMs);

    if (!this.window || this.window.isDestroyed()) {
      throw new CaptureSurfaceError('capture_window_failed', '截屏面窗口已销毁。');
    }
    const image = await this.window.webContents.capturePage();
    if (!image) throw new CaptureSurfaceError('capture_empty', 'capturePage 返回空画面。');

    const size = typeof image.getSize === 'function' ? image.getSize() : image.size?.();
    if (!size) throw new CaptureSurfaceError('capture_empty', 'capturePage 返回的画面缺少尺寸。');
    this.validateSize(size.width, size.height);

    if (format === 'png') {
      return { buffer: image.toPNG(), width: size.width, height: size.height, format };
    }

    let jpeg = image.toJPEG(JPEG_QUALITY);
    if (jpeg.length > MAX_JPEG_BYTES) {
      jpeg = image.toJPEG(JPEG_RETRY_QUALITY);
    }
    if (jpeg.length > MAX_JPEG_BYTES) {
      throw new CaptureSurfaceError(
        'capture_payload_too_large',
        `JPEG 体积 ${jpeg.length} 字节超过 1.5MB 上限。`,
      );
    }
    return { buffer: jpeg, width: size.width, height: size.height, format: 'jpeg' };
  }

  /** 手动截图：临时窗口取 PNG，用完即销（不要求存在 AI 租约）。 */
  async captureOnDemand(): Promise<CaptureResult> {
    try {
      return await this.capture('png');
    } finally {
      this.destroy();
    }
  }

  /** 销毁截屏面（租约 revoke/expired 或 30 分钟无命令后调用，§7.5）。 */
  destroy(): void {
    this.disposed = true;
    if (this.window && !this.window.isDestroyed()) {
      try {
        this.window.destroy();
      } catch {
        // 窗口可能已随会话退出销毁。
      }
    }
    this.window = undefined;
  }

  // ---- 内部 ----

  private async ensureWindow(): Promise<void> {
    if (this.disposed) throw new CaptureSurfaceError('capture_window_failed', '截屏面已销毁。');
    if (this.window && !this.window.isDestroyed()) return;

    let health: CaptureHealth = {};
    try {
      health = await this.fetchHealth(this.session.healthUrl);
    } catch {
      // 初始 health 不可达时用兜底尺寸；就绪判定阶段继续按超时口径重试。
    }
    const { width, height } = surfaceSize(health, this.maxEdge);

    let win: CaptureWindow;
    try {
      win = this.windowFactory({
        show: false,
        width,
        height,
        useContentSize: true,
        webPreferences: {
          offscreen: true,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          backgroundThrottling: false,
        },
      });
    } catch (err) {
      throw new CaptureSurfaceError(
        'capture_window_failed',
        err instanceof Error ? err.message : String(err),
      );
    }

    // 外部导航一律拒绝：只加载本机 phonebeam 页面，不开放 preload / 业务脚本注入。
    win.webContents.on('will-navigate', (event, url) => {
      event.preventDefault();
      // 记录可由下游审计接入；这里不阻止默认之外的行为。
      void url;
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

    try {
      await win.loadURL(this.session.embedUrl);
    } catch (err) {
      win.destroy();
      throw new CaptureSurfaceError(
        'capture_load_failed',
        err instanceof Error ? err.message : String(err),
      );
    }
    this.window = win;
  }

  private async waitForFrame(): Promise<void> {
    const deadline = Date.now() + this.healthTimeoutMs;
    const baseline = this.readCounter(await this.safeHealth());

    while (Date.now() < deadline) {
      const health = await this.safeHealth();
      const counter = this.readCounter(health);
      // 与起算值比较（不能每轮重置基线：每轮更新会让 +1 增速永远追不上阈值）。
      if (Number.isFinite(baseline) && Number.isFinite(counter) && counter >= baseline + 2) {
        return;
      }
      if (!Number.isFinite(counter)) {
        // health 无计数：退化为两次 capturePage 字节比对（§7.5）。
        if (await this.byteDiffReady()) return;
        break;
      }
      await this.sleep(this.healthPollMs);
    }
    throw new CaptureSurfaceError('capture_timeout', '截图面未在 8s 内出帧。');
  }

  private async safeHealth(): Promise<CaptureHealth> {
    try {
      return await this.fetchHealth(this.session.healthUrl);
    } catch {
      return {};
    }
  }

  private readCounter(health: CaptureHealth): number {
    const counter = health.frames ?? health.decoded;
    return counter === undefined ? NaN : Number(counter);
  }

  /** 无计数兜底：两次截图字节比对，不同即视为出帧。 */
  private async byteDiffReady(): Promise<boolean> {
    if (!this.window || this.window.isDestroyed()) return false;
    const first = await this.window.webContents.capturePage();
    if (!first) return false;
    await this.sleep(this.healthPollMs);
    const second = await this.window.webContents.capturePage();
    if (!second) return false;
    return !first.toPNG().equals(second.toPNG());
  }

  private validateSize(width: number, height: number): void {
    if (width < MIN_EDGE || height < MIN_EDGE || width > MAX_EDGE || height > MAX_EDGE) {
      throw new CaptureSurfaceError(
        'capture_size_invalid',
        `截图尺寸 ${width}×${height} 越出 ${MIN_EDGE}–${MAX_EDGE} 范围。`,
      );
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.timers.setTimeout(resolve, ms);
    });
  }
}

/** 工厂：注入窗口工厂 / 健康探测供单测；生产由 manager 持有。 */
export function createCaptureSurface(
  session: DeviceSessionInfo,
  options: CaptureSurfaceOptions = {},
): CaptureSurface {
  return new CaptureSurface(session, options);
}
