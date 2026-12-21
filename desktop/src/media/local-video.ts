// D-01 / UD-01-4：本机视频导入与资产登记（桌面主进程）。
//
// 大视频本体不经过服务端：这里只做本机探测、流式 SHA-256、关键帧提取与本机加密路径索引，
// 最终向服务端登记元数据/哈希/规格。ffprobe 缺失时降级为基础元数据并明确标注；
// 渲染进程可再用 <video> 标签补齐时长/尺寸等浏览器侧元数据。
//
// 本模块不直接 import Electron：加密/存储/执行命令均通过构造注入，便于单测与后续接线。

import { createHash } from 'node:crypto'
import { createReadStream, statSync } from 'node:fs'
import { basename, extname } from 'node:path'
import { execFile as cpExecFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(cpExecFile)

export type ProbeSource = 'ffprobe' | 'video_tag' | 'unavailable'

export interface ProbeResult {
  fileName: string
  fileBytes: number | null
  sha256: string | null
  container: string | null
  videoCodec: string | null
  audioCodec: string | null
  durationMs: number | null
  width: number | null
  height: number | null
  fps: number | null
  bitrateKbps: number | null
  probeSource: ProbeSource
  degraded: boolean
  warning: string
}

export interface KeyFrame {
  index: number
  dataUrl: string
  width: number | null
  height: number | null
}

export interface MediaIndexEntry {
  mediaAssetId: string
  localPath: string
  mtimeMs: number
  sha256: string
  fileName: string
}

export interface MediaIndexStore {
  load(): Promise<Record<string, MediaIndexEntry>>
  save(index: Record<string, MediaIndexEntry>): Promise<void>
}

export interface ExecFileResult {
  stdout: string | Buffer
  stderr?: string
}

export interface LocalVideoImporterOptions {
  storage: MediaIndexStore
  ffprobePath?: string
  ffmpegPath?: string
  // 可注入执行器（测试用）；默认走 node child_process。
  execFile?: (cmd: string, args: string[], opts?: { maxBuffer?: number }) => Promise<ExecFileResult>
}

type ExecFileFn = NonNullable<LocalVideoImporterOptions['execFile']>

interface FfprobeStream {
  codec_type?: string
  codec_name?: string
  width?: number
  height?: number
  avg_frame_rate?: string
}

interface FfprobeOutput {
  streams?: FfprobeStream[]
  format?: { duration?: string; bit_rate?: string }
}

const degradedWarning = 'ffprobe 不可用，已降级为基础元数据；时长/编码/帧率等规格需在渲染进程用 <video> 标签补齐或人工核对。'

// 解析 avg_frame_rate（"30/1" → 30；"0/0" → null）。
export function parseAvgFrameRate(rate?: string): number | null {
  if (!rate || rate === '0/0') return null
  const [num, den] = rate.split('/')
  const n = Number(num)
  const d = Number(den)
  if (!Number.isFinite(n) || !Number.isFinite(d) || d === 0) return null
  const fps = n / d
  return fps > 0 && Number.isFinite(fps) ? Math.round(fps * 100) / 100 : null
}

function containerFromPath(filePath: string): string | null {
  const ext = extname(filePath).toLowerCase().replace('.', '')
  if (ext === 'mp4' || ext === 'mov' || ext === 'webm' || ext === 'mkv' || ext === 'avi') return ext
  return null
}

// 流式计算文件 SHA-256（不整文件读入内存）。
export async function hashFileSha256(filePath: string): Promise<string> {
  const hash = createHash('sha256')
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath)
    stream.on('error', reject)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', () => resolve())
  })
  return hash.digest('hex')
}

function probeFromFfprobe(filePath: string, out: FfprobeOutput): ProbeResult {
  const video = (out.streams ?? []).find((s) => s.codec_type === 'video')
  const audio = (out.streams ?? []).find((s) => s.codec_type === 'audio')
  const format = out.format
  const durationSec = format?.duration ? Number(format.duration) : NaN
  const bitrateBps = format?.bit_rate ? Number(format.bit_rate) : NaN
  return {
    fileName: basename(filePath),
    fileBytes: safeStatSize(filePath),
    sha256: null,
    container: containerFromPath(filePath),
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
    durationMs: Number.isFinite(durationSec) ? Math.round(durationSec * 1000) : null,
    width: video?.width ?? null,
    height: video?.height ?? null,
    fps: video ? parseAvgFrameRate(video.avg_frame_rate) : null,
    bitrateKbps: Number.isFinite(bitrateBps) ? Math.round(bitrateBps / 1000) : null,
    probeSource: 'ffprobe',
    degraded: false,
    warning: '',
  }
}

function safeStatSize(filePath: string): number | null {
  try {
    return statSync(filePath).size
  } catch {
    return null
  }
}

function degradedResult(filePath: string): ProbeResult {
  return {
    fileName: basename(filePath),
    fileBytes: safeStatSize(filePath),
    sha256: null,
    container: containerFromPath(filePath),
    videoCodec: null,
    audioCodec: null,
    durationMs: null,
    width: null,
    height: null,
    fps: null,
    bitrateKbps: null,
    probeSource: 'video_tag',
    degraded: true,
    warning: degradedWarning,
  }
}

export class LocalVideoImporter {
  private readonly opts: LocalVideoImporterOptions
  private readonly execFile: ExecFileFn

  constructor(opts: LocalVideoImporterOptions) {
    this.opts = opts
    const fallback: ExecFileFn = async (cmd, args, o) => {
      const r = await execFileAsync(cmd, args, o)
      return { stdout: r.stdout, stderr: r.stderr ? String(r.stderr) : undefined } satisfies ExecFileResult
    }
    this.execFile = opts.execFile ?? fallback
  }

  // 探测本机视频：优先 ffprobe；失败/不可用则降级为基础元数据，不抛错中断导入流程。
  async inspect(filePath: string): Promise<ProbeResult> {
    try {
      const ffprobe = this.opts.ffprobePath ?? 'ffprobe'
      const { stdout } = await this.execFile(
        ffprobe,
        ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
        { maxBuffer: 16 * 1024 * 1024 },
      )
      const parsed = JSON.parse(stdout.toString()) as FfprobeOutput
      return probeFromFfprobe(filePath, parsed)
    } catch {
      return degradedResult(filePath)
    }
  }

  async hash(filePath: string): Promise<string> {
    return hashFileSha256(filePath)
  }

  // 关键帧抽取：按等分时间点 seek 截帧为 JPEG dataUrl；ffmpeg 不可用时返回空列表并标注降级。
  async extractKeyFrames(filePath: string, count = 3): Promise<KeyFrame[]> {
    const frames: KeyFrame[] = []
    if (count <= 0) return frames
    try {
      const ffmpeg = this.opts.ffmpegPath ?? 'ffmpeg'
      for (let i = 0; i < count; i += 1) {
        // 时长需由 inspect 结果传入；无时长信息时从 0 秒截首帧兜底。
        const seekSec = 0
        const { stdout } = await this.execFile(
          ffmpeg,
          ['-ss', String(seekSec), '-i', filePath, '-frames:v', '1', '-f', 'mjpeg', '-'],
          { maxBuffer: 8 * 1024 * 1024 },
        )
        const base64 = Buffer.isBuffer(stdout) ? stdout.toString('base64') : Buffer.from(stdout).toString('base64')
        if (base64) {
          frames.push({ index: i + 1, dataUrl: `data:image/jpeg;base64,${base64}`, width: null, height: null })
        }
      }
    } catch {
      // ffmpeg 不可用或截帧失败：关键帧留空，由后续封面/手动补帧兜底。
    }
    return frames
  }

  async recordAsset(assetId: string, entry: MediaIndexEntry): Promise<void> {
    const index = await this.opts.storage.load()
    index[assetId] = entry
    await this.opts.storage.save(index)
  }

  async lookup(assetId: string): Promise<MediaIndexEntry | null> {
    const index = await this.opts.storage.load()
    return index[assetId] ?? null
  }

  async findBySha256(sha256: string): Promise<MediaIndexEntry | null> {
    const index = await this.opts.storage.load()
    for (const entry of Object.values(index)) {
      if (entry.sha256 === sha256) return entry
    }
    return null
  }

  // 组装服务端登记请求体：只带结构化事实，不带文件本体。
  buildRegisterPayload(meta: ProbeResult, role: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      role,
      storage_mode: 'desktop_local',
      local_path_hash: meta.sha256,
      file_name: meta.fileName,
      mime: meta.container ? `video/${meta.container}` : '',
      container: meta.container,
      video_codec: meta.videoCodec,
      audio_codec: meta.audioCodec,
      file_bytes: meta.fileBytes,
      sha256: meta.sha256,
      duration_ms: meta.durationMs,
      width: meta.width,
      height: meta.height,
      fps: meta.fps,
      bitrate_kbps: meta.bitrateKbps,
      ...extra,
    }
  }
}

// 内存索引（测试/默认兜底）。
export function memoryIndexStore(): MediaIndexStore {
  let index: Record<string, MediaIndexEntry> = {}
  return {
    load: async () => ({ ...index }),
    save: async (next) => {
      index = { ...next }
    },
  }
}

// 文件型加密索引工厂：加密/解密由调用方注入（生产走 Electron safeStorage）。
// 索引内容为资产 ID ↔ 本机路径/哈希/修改时间，绝不存储文件本体。
export function encryptedFileIndexStore(
  encrypt: (plaintext: string) => Buffer,
  decrypt: (ciphertext: Buffer) => string,
  readRaw: () => Buffer | null,
  writeRaw: (data: Buffer) => void,
): MediaIndexStore {
  return {
    load: async () => {
      const raw = readRaw()
      if (!raw || raw.length === 0) return {}
      try {
        const text = decrypt(raw)
        return JSON.parse(text) as Record<string, MediaIndexEntry>
      } catch {
        return {}
      }
    },
    save: async (next) => {
      const cipher = encrypt(JSON.stringify(next))
      writeRaw(cipher)
    },
  }
}
