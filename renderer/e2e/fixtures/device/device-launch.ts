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
    // 主进程在首窗创建后异步 loadBusinessPage；等首次导航落地，避免随后的 goto 被覆盖或一直等待旧 load。
    await page.waitForURL(/^https?:\/\//, { timeout: 30_000 }).catch(() => undefined)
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
  // 主进程启动后首次 loadBusinessPage 与首窗导航可能并发；偶发 ERR_ABORTED / 冷启动超时则重试。
  for (let attempt = 0; ; attempt++) {
    try {
      await page.goto(baseURL + '/login', { waitUntil: 'domcontentloaded', timeout: 45_000 })
      break
    } catch (error) {
      if (attempt >= 2 || !/ERR_ABORTED|Timeout/i.test(String(error))) throw error
      await page.waitForTimeout(500)
    }
  }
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

/**
 * 打开本机设备连接器开关（等价设置页总开关），让主进程启动发现/租约/命令轮询。
 * 租约 ack 与命令回执必须由主进程走桌面证明，页面 fetch 不会带证明头。
 */
export async function enableLocalDeviceConnector(page: Page): Promise<void> {
  const result = await page.evaluate(async () => {
    const api = (window as unknown as {
      opsDesktopUI?: {
        deviceSetSettings?: (patch: Record<string, unknown>) => Promise<{
          ok?: boolean
          code?: string
          message?: string
          settings?: { enabled?: boolean }
        }>
      }
    }).opsDesktopUI
    if (!api?.deviceSetSettings) return { ok: false, message: 'opsDesktopUI.deviceSetSettings 不可用' }
    return api.deviceSetSettings({ enabled: true })
  })
  if (!result || result.ok !== true || result.settings?.enabled !== true) {
    throw new Error(`启用本机设备连接器失败：${JSON.stringify(result)}`)
  }
}

export async function setLocalDeviceQuality(
  page: Page,
  quality: 'smooth' | 'balanced' | 'sharp',
): Promise<void> {
  const result = await page.evaluate(async (preset) => {
    const api = (window as unknown as {
      opsDesktopUI?: {
        deviceSetSettings?: (patch: Record<string, unknown>) => Promise<{
          ok?: boolean
          code?: string
          message?: string
          settings?: { quality?: string }
        }>
      }
    }).opsDesktopUI
    if (!api?.deviceSetSettings) return { ok: false, message: 'opsDesktopUI.deviceSetSettings 不可用' }
    return api.deviceSetSettings({ quality: preset })
  }, quality)
  if (!result || result.ok !== true || result.settings?.quality !== quality) {
    throw new Error(`设置设备画质失败：${JSON.stringify(result)}`)
  }
}

/** 等主进程对账把指定租约推进到目标状态（真实桌面证明 ack）。 */
export async function waitForGrantState(
  page: Page,
  conversationId: string,
  grantId: string,
  state: 'pending' | 'active' | 'revoked' | 'expired',
): Promise<void> {
  await expect.poll(async () => {
    const response = await apiEvaluate<{ grants?: Array<{ id: string; state: string }> }>(
      page,
      'GET',
      `/agent/conversations/${conversationId}/device-grants`,
    )
    return response.body?.grants?.find((grant) => grant.id === grantId)?.state ?? ''
  }, { timeout: 15_000 }).toBe(state)
}

/**
 * 清理同一测试账号此前遗留的 pending/active 设备租约。
 * 服务端限制同一用户同时只能有一个活动 act 租约；E2E 复用固定账号与共享库，
 * 若上一次运行在授权后中断，后续用例会被 device_foreground_busy 拒绝。
 */
export async function revokeStaleDeviceGrants(page: Page): Promise<void> {
  const list = await apiEvaluate<{ items?: Array<{ id: string }> }>(
    page,
    'GET',
    '/agent/conversations?limit=100',
  )
  for (const conversation of list.body?.items ?? []) {
    const response = await apiEvaluate<{ grants?: Array<{ id: string; state: string }> }>(
      page,
      'GET',
      `/agent/conversations/${conversation.id}/device-grants`,
    )
    for (const grant of response.body?.grants ?? []) {
      if (grant.state === 'pending' || grant.state === 'active') {
        await apiEvaluate(page, 'DELETE', `/agent/device-grants/${grant.id}`)
      }
    }
  }
}

/** 确保截图目录存在并落盘（全页截图，便于逐张留档空态/错误态/深色态）。 */
export async function saveDeviceShot(page: Page, name: string) {
  mkdirSync(resolve(process.cwd(), '../.playwright-results/desktop-renderer/device'), { recursive: true })
  await page.screenshot({ path: deviceShotPath(name), fullPage: true })
}

/**
 * 让当前账号具备可用模型（与 a6-agent-roles 等既有桌面 E2E 同口径）：
 * 创建指向 ops-e2e 模拟模型的 provider，绑定 agent_chat 路由，并完成一次能力自检。
 * 未自检时桌面输入框 disabled（「请先完成模型能力自检」），无法驱动对话内确认卡用例。
 */
export async function prepareUsableModel(page: Page): Promise<void> {
  const base = process.env.OPS_E2E_MOCK_BASE_URL ?? 'http://127.0.0.1:8297/v1'
  const created = await apiEvaluate<{ id: string }>(page, 'POST', '/model-providers', {
    name: 'DC05-Q1 设备验收模拟模型',
    base_url: base,
    api_key: 'local-dc05-q1-e2e-key',
    models: ['mock-agent-tested'],
  })
  if (!created.body?.id) throw new Error(`创建模拟模型失败：HTTP ${created.status}`)
  await apiEvaluate(page, 'PUT', '/model-routes', [
    { task_type: 'agent_chat', provider_id: created.body.id, model: 'mock-agent-tested' },
  ])
  const tested = await apiEvaluate(page, 'POST', `/model-providers/${created.body.id}/selftest`, { model: 'mock-agent-tested' })
  if (tested.status >= 400) throw new Error(`模型能力自检失败：HTTP ${tested.status}`)
}

/**
 * UI 级模拟「服务端未启用 device_connector」：拦截 bootstrap 特性位与能力快照。
 * 仅用于验证设置页/设备页/对话坞的关闭态呈现；服务端 flag 的真实拦截由 Go TestDevice 覆盖。
 */
export async function mockDeviceFeatureOff(page: Page): Promise<void> {
  await page.route('**/api/v1/agent/device/capabilities*', (route) => route.fulfill({
    status: 409,
    contentType: 'application/json',
    body: JSON.stringify({
      error: { code: 'agent_feature_unavailable', message: '设备连接器尚未启用' },
    }),
  }))
  await page.route('**/api/v1/agent/bootstrap*', async (route) => {
    const response = await route.fetch()
    const data = await response.json() as { features?: Record<string, boolean> }
    if (data.features) data.features.device_connector = false
    await route.fulfill({ response, json: data })
  })
}

/** 切换视口尺寸（§8.7 断点：1440 / 1024 / 960）。 */
export async function setViewport(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height })
}
