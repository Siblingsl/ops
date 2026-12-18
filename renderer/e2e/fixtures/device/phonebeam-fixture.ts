/**
 * 夹具，不是真机；不得用于真机验收。
 *
 * DEV-DC02-Q0 E2E 辅助：定位 phonebeam-mock 可执行夹具、组装钩子环境变量、
 * 读取夹具 `/__log` 输入记录与 `/health` 状态，供 Q1 E2E（docs/45 §10.5）断言。
 *
 * 夹具本体在 `desktop/test/fixtures/phonebeam-mock/`；本文件只做路径与 HTTP 读取，
 * 不启动进程、不引用业务代码。Playwright runner 的 `process.cwd()` 为仓库根 `renderer/`，
 * 仓库根按 `resolve(process.cwd(), '..')` 定位。
 */

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { platform } from 'node:os'

/** 夹具记录到 `/__log` 的一条输入（字段随输入类型变化）。 */
export interface FixtureInput {
  type: string
  x?: number
  y?: number
  x1?: number
  y1?: number
  x2?: number
  y2?: number
  dx?: number
  dy?: number
  name?: string
  text?: string
  at: number
  [key: string]: unknown
}

/** `/health` 状态体（对齐 docs/45 附录 A、§7.5）。 */
export interface FixtureHealth {
  codec: string
  width: number
  height: number
  frames: number
  fps: number
  decoded: number
  idle: boolean
  state: string
  platform: string
  device: string
  config: unknown
  error: unknown
}

/** 夹具测试钩子（映射到 `PB_MOCK_*` 环境变量）。 */
export interface FixtureHooks {
  /** 拒绝启动：退出码 2 + stderr（PB_MOCK_REJECT） */
  reject?: boolean
  /** ready 前延迟毫秒数（PB_MOCK_READY_DELAY_MS） */
  readyDelayMs?: number
  /** /embed.js 返回 404（PB_MOCK_EMBED_404） */
  embed404?: boolean
  /** /ws 建立后短时间断开（PB_MOCK_WS_DROP） */
  wsDrop?: boolean
  /** 指定假帧率，默认 30（PB_MOCK_FPS） */
  fps?: number
  /** 列表模式：default|none|android-offline|ios-unpaired（PB_MOCK_DEVICE_MODE） */
  deviceMode?: string
  /** 覆盖 android 列表 state（PB_MOCK_ANDROID_STATE） */
  androidState?: string
  /** 覆盖 ios 列表 state（PB_MOCK_IOS_STATE） */
  iosState?: string
}

function repoRoot(): string {
  return resolve(process.cwd(), '..')
}

/**
 * 返回 phonebeam-mock 可执行夹具绝对路径。
 * Windows 下 phonebeam 客户端裸 spawn `.cmd` 在 Node 22 会 EINVAL（Q1 实测），
 * 因此用 Go 编写的 `launcher/main.go` 生成真实 `.exe` 垫片（首次缺失时自动 go build，
 * 产物被 .gitignore 忽略）；其它环境回退 `.cjs`（需由调用方用 process.execPath 启动）。
 */
export function phonebeamMockExe(): string {
  const dir = join(repoRoot(), 'desktop', 'test', 'fixtures', 'phonebeam-mock')
  if (platform() !== 'win32') return join(dir, 'phonebeam-mock.cjs')
  const exe = join(dir, 'phonebeam-mock.exe')
  if (!existsSync(exe)) {
    execFileSync('go', ['build', '-o', exe, '.'], { cwd: join(dir, 'launcher'), stdio: 'pipe' })
  }
  return exe
}

/** 把钩子组装成注入子进程的环境变量表（未设置的项不写入）。 */
export function fixtureEnv(hooks: FixtureHooks = {}): Record<string, string> {
  const env: Record<string, string> = {}
  if (hooks.reject) env.PB_MOCK_REJECT = '1'
  if (hooks.readyDelayMs != null) env.PB_MOCK_READY_DELAY_MS = String(hooks.readyDelayMs)
  if (hooks.embed404) env.PB_MOCK_EMBED_404 = '1'
  if (hooks.wsDrop) env.PB_MOCK_WS_DROP = '1'
  if (hooks.fps != null) env.PB_MOCK_FPS = String(hooks.fps)
  if (hooks.deviceMode) env.PB_MOCK_DEVICE_MODE = hooks.deviceMode
  if (hooks.androidState) env.PB_MOCK_ANDROID_STATE = hooks.androidState
  if (hooks.iosState) env.PB_MOCK_IOS_STATE = hooks.iosState
  return env
}

/** 由会话 URL（ready.embed / health 地址均可）推导 `/__log` 地址。 */
export function fixtureLogUrl(baseUrl: string): string {
  return new URL('/__log', baseUrl).href
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`fixture GET ${url} -> ${res.status}`)
  return (await res.json()) as T
}

/** 读取夹具已记录的输入（供 E2E 断言 tap/key/text 等是否到达）。 */
export function readFixtureInputLog(
  baseUrl: string,
): Promise<{ session: unknown; inputs: FixtureInput[] }> {
  return getJson(fixtureLogUrl(baseUrl))
}

/** 读取夹具 `/health` 状态（fps、frames、decoded、宽高等）。 */
export function readFixtureHealth(baseUrl: string): Promise<FixtureHealth> {
  return getJson(new URL('/health', baseUrl).href)
}
