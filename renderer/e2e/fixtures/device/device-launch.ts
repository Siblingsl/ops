/**
 * DEV-DC05-Q1 E2E 共享启动辅助（docs/45 §10.5 / §8.9）。
 *
 * 夹具，不是真机；本辅助启动真实 Electron 主进程，经 `PHONEBEAM_EXE` 指向
 * `desktop/test/fixtures/phonebeam-mock/` 本地夹具，不代表真机兼容性，真机验收见 §10.6 R-1～R-12。
 *
 * 边界（与 renderer/e2e 边界守卫一致）：
 * - 路径相对 renderer/ 解析，上溯一级到仓库根；不写仓库根 output/ 根层。
 * - 不引用业务源码；只做 Electron 启动、登录、特性开关（best effort）与截图路径。
 */
import { _electron, expect, type ElectronApplication, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { phonebeamMockExe, fixtureEnv, type FixtureHooks } from './phonebeam-fixture'

export interface DeviceElectron {
  app: ElectronApplication
  page: Page
  profile: string
  stop: () => Promise<void>
}

/** Electron 可执行文件与主进程入口（相对 renderer/ 解析，与既有 Electron 用例一致）。 */
function electronPaths() {
  return {
    executable: resolve(process.cwd(), '../desktop/node_modules/electron/dist/electron.exe'),
    main: resolve(process.cwd(), '../desktop/.build/main.js'),
  }
}

/** 截图落盘目录（.playwright-results/desktop-renderer/device/），证据索引在 README 登记。 */
export function deviceShotPath(name: string): string {
  return resolve(process.cwd(), '../.playwright-results/desktop-renderer/device', name)
}

/**
 * 启动真实 Electron 窗口，夹具运行时经 PHONEBEAM_EXE 注入。
 * @param baseURL 开发服务器地址（OPS_DESKTOP_DEV_URL）
 * @param hooks 夹具钩子（列表模式 / embed 404 / 假帧率等）
 * @param tag 临时 profile 标签，便于清理与定位
 */
export async function launchDeviceElectron(
  baseURL: string,
  opts: { hooks?: FixtureHooks; tag: string },
): Promise<DeviceElectron> {
  const profile = await mkdtemp(join(tmpdir(), `ops-device-q1-${opts.tag}-`))
  let app: ElectronApplication | undefined
  const paths = electronPaths()
  try {
    app = await _electron.launch({
      executablePath: paths.executable,
      args: [`--user-data-dir=${profile}`, paths.main],
      env: {
        ...process.env,
        PHONEBEAM_EXE: phonebeamMockExe(),
        ...fixtureEnv(opts.hooks ?? {}),
        OPS_DESKTOP_DEV_URL: baseURL,
      },
      timeout: 60_000,
    })
    const page = await app.firstWindow()
    const stop = async () => {
      try {
        execFileSync('taskkill', ['/PID', String(app!.process().pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      } catch {
        // 进程可能已退出；只结束本用例启动的 Electron。
      }
      await Promise.race([app!.close().catch(() => undefined), new Promise((done) => setTimeout(done, 2_000))])
      if (resolve(profile).startsWith(resolve(tmpdir()) + '\\') && profile.includes(`ops-device-q1-${opts.tag}-`)) {
        await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined)
      }
    }
    return { app, page, profile, stop }
  } catch (error) {
    if (app) {
      try {
        execFileSync('taskkill', ['/PID', String(app.process().pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true })
      } catch {
        // 忽略清理失败。
      }
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined)
    throw error
  }
}

/** Electron 窗口内登录（账号口令与既有 E2E 用例一致；不写入真实密钥）。 */
export async function loginElectron(page: Page, baseURL: string, username: string, password: string) {
  await page.goto(baseURL + '/login')
  await page.getByLabel('用户名', { exact: true }).fill(username)
  await page.getByLabel('密码', { exact: true }).fill(password)
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expectLoggedIn(page)
}

/** Electron 窗口绝对地址跳转（Electron 首窗为 about:blank，相对路径无法解析）。 */
export async function gotoElectron(page: Page, baseURL: string, path: string) {
  await page.goto(baseURL + path)
}

export async function expectLoggedIn(page: Page) {
  await expect.poll(async () => page.evaluate(async () => (await fetch('/api/v1/auth/me')).status)).toBe(200)
}

/**
 * 同源 API 调用（Electron 页面内 fetch，携带登录态与 CSRF；page.request 在 Electron 下无 baseURL）。
 */
export async function apiEvaluate<T = unknown>(
  page: Page,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; body: T | null }> {
  return page.evaluate(async ({ method, path, body }) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' }
    try {
      const me = await fetch('/api/v1/auth/me').then((response) => response.json()) as { csrf_token?: string }
      if (me.csrf_token) headers['X-CSRF-Token'] = me.csrf_token
    } catch {
      // 未登录时无 CSRF，继续发出请求由服务端拒绝。
    }
    const response = await fetch('/api/v1' + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: response.status, body: await response.json().catch(() => null) }
  }, { method, path, body })
}

/**
 * 经超管接口尝试开启 device_connector。
 * 注意：服务端在 `OPS_AGENT_WORKBENCH_FEATURES` 非空时读路径以 env 为准（runtime_gates.go），
 * DB 覆盖会被忽略；该情况下本调用返回 200 但特性仍关，属配置层阻塞，见证据 README 阻塞项。
 */
export async function enableDeviceFeature(page: Page): Promise<number> {
  const response = await apiEvaluate(page, 'PUT', '/admin/system-settings', {
    agent_feature: { name: 'device_connector', enabled: true },
  })
  return response.status
}

/** 确保截图目录存在并落盘（全页截图，便于逐张留档空态/错误态/深色态）。 */
export async function saveDeviceShot(page: Page, name: string) {
  mkdirSync(resolve(process.cwd(), '../.playwright-results/desktop-renderer/device'), { recursive: true })
  await page.screenshot({ path: deviceShotPath(name), fullPage: true })
}

/** 切换视口尺寸（§8.7 断点：1440 / 1024 / 960）。 */
export async function setViewport(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height })
}
