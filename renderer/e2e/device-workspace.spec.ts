/**
 * DEV-DC05-Q1 · §10.5.2 / §8.3.B / §8.9 设备工作台（/agent/devices）E2E。
 *
 * 夹具，不是真机：PHONEBEAM_EXE 指向 phonebeam-mock；断言只覆盖列表、舞台承载、
 * iframe 兜底（P0-12 实测默认 embedMode='iframe'）、控制条输入到达夹具、空态与组件加载失败态。
 * 真机画面 / 帧率 / 反控手势验收归 §10.6 R-2～R-5（DEV-DC06）。
 */
import { expect, test, type Page } from '@playwright/test'
import { readFixtureHealth, readFixtureInputLog } from './fixtures/device/phonebeam-fixture'
import {
  apiEvaluate,
  enableDeviceFeature,
  enableLocalDeviceConnector,
  gotoElectron,
  launchDeviceElectron,
  loginElectron,
  saveDeviceShot,
  setLocalDeviceQuality,
  setViewport,
  type DeviceElectron,
} from './fixtures/device/device-launch'

async function openWorkspace(page: Page, baseURL: string) {
  await gotoElectron(page, baseURL, '/agent/devices')
  await expect(page.getByTestId('devices-page')).toBeVisible({ timeout: 20_000 })
}

/** 从舞台 iframe src 推导夹具服务基址（会话 ready 行的 embed/health 同源）。 */
async function fixtureBaseUrl(page: Page): Promise<string> {
  const iframe = page.locator('[data-testid="device-screen"] iframe').first()
  await expect(iframe).toBeAttached({ timeout: 15_000 })
  await expect.poll(async () => (await iframe.getAttribute('src')) ?? '', { timeout: 15_000 })
    .toMatch(/^https?:\/\/127\.0\.0\.1:\d+\//)
  const src = await iframe.getAttribute('src')
  if (!src) throw new Error('夹具 iframe 缺少 src')
  return new URL('/', src).href
}

test.describe('DEV-DC05-Q1 设备工作台', () => {
  test('在线设备列表 + iframe 兜底 + 控制条按键到达夹具 + 会话信息', async ({ baseURL }) => {
    test.skip(process.platform !== 'win32', '真实 Electron 验收需要 Windows')
    let client: DeviceElectron | undefined
    try {
      client = await launchDeviceElectron(baseURL!, { tag: 'ws' })
      await loginElectron(client.page, baseURL!, 'skyeder', 'local-e2e-admin-pass-456')
      await enableDeviceFeature(client.page)
      await enableLocalDeviceConnector(client.page)
      // 默认 balanced 为 60fps；切到「流畅」30fps 以验证画质预设真实传入手机会话。
      await setLocalDeviceQuality(client.page, 'smooth')
      await openWorkspace(client.page, baseURL!)

      // §8.3.B 左栏列表。
      await expect(client.page.getByTestId('devices-list')).toBeVisible()
      const rows = client.page.locator('[data-testid^="device-row-"]')
      await expect(rows.first()).toBeVisible({ timeout: 15_000 })
      await expect(rows.first()).toContainText('Android')

      // 中栏舞台与画面承载（默认 iframe 兜底；不挂 <phone-beam>）。
      await expect(client.page.getByTestId('device-stage')).toBeVisible()
      await expect(client.page.getByTestId('device-screen-shell')).toBeVisible()
      const embedHost = client.page.getByTestId('device-screen')
      await expect(embedHost).toBeVisible()
      await expect(embedHost.locator('iframe')).toHaveCount(1)
      // DEV-DC06 D-1 回归：帧导航守卫放行本机回环会话源后，iframe 必须真正加载出画面页，
      // 而不是被拦成 about:blank（旧守卫只豁免 businessOrigin）。
      await expect(
        client.page.frameLocator('[data-testid="device-screen"] iframe').locator('body'),
      ).toContainText('夹具占位画面', { timeout: 15_000 })

      // 右栏会话信息与主/次按钮。
      await expect(client.page.getByTestId('device-session-info')).toBeVisible()
      await expect(client.page.getByTestId('device-ask-ai')).toBeVisible()
      await expect(client.page.getByTestId('device-stop-mirror')).toBeVisible()

      // 控制条：Android 全量按键中的基础键存在。
      const bar = client.page.getByTestId('device-control-bar')
      await expect(bar).toBeVisible()
      for (const key of ['home', 'back', 'recents']) {
        await expect(bar.getByTestId(`device-control-${key}`)).toBeVisible()
      }

      // 夹具健康：默认假帧率 30。
      const base = await fixtureBaseUrl(client.page)
      const health = await readFixtureHealth(base)
      expect(health.fps).toBe(30)

      // 点按主页键 → 夹具 /__log 收到 key=home（WS 兜底链路）。
      await bar.getByTestId('device-control-home').click()
      const log = await readFixtureInputLog(base)
      expect(log.inputs.some((input) => input.type === 'key' && input.name === 'home')).toBeTruthy()

      // §8.9 视觉：1440 light/dark、1024、960。
      await saveDeviceShot(client.page, 'device-workspace-1440-light.png')
      await setViewport(client.page, 1024, 768)
      await saveDeviceShot(client.page, 'device-workspace-1024-light.png')
      await setViewport(client.page, 960, 640)
      await saveDeviceShot(client.page, 'device-workspace-960-light.png')
    } finally {
      await client?.stop()
    }
  })

  test('空态：无任何设备时展示「还没有连接手机」指引', async ({ baseURL }) => {
    test.skip(process.platform !== 'win32', '真实 Electron 验收需要 Windows')
    let client: DeviceElectron | undefined
    try {
      client = await launchDeviceElectron(baseURL!, { tag: 'ws-empty', hooks: { deviceMode: 'none' } })
      await loginElectron(client.page, baseURL!, 'skyeder', 'local-e2e-admin-pass-456')
      await enableDeviceFeature(client.page)
      await openWorkspace(client.page, baseURL!)

      await expect(client.page.locator('[data-testid^="device-row-"]')).toHaveCount(0)
      await expect(client.page.getByTestId('devices-empty')).toBeVisible()
      await expect(client.page.getByText('还没有连接手机')).toBeVisible()
      await saveDeviceShot(client.page, 'device-workspace-empty-1440-light.png')
    } finally {
      await client?.stop()
    }
  })

  test('DEV-DC06 D-3 回归：iOS 设备 state=usb 时 sync 成功并出现在服务端 /agent/devices', async ({ baseURL }) => {
    test.skip(process.platform !== 'win32', '真实 Electron 验收需要 Windows')
    let client: DeviceElectron | undefined
    try {
      // phonebeam 实测 iOS 已连接态为 usb；归一化后应能整包通过服务端枚举校验并登记两机。
      client = await launchDeviceElectron(baseURL!, { tag: 'ws-sync-usb', hooks: { iosState: 'usb' } })
      await loginElectron(client.page, baseURL!, 'skyeder', 'local-e2e-admin-pass-456')
      await enableDeviceFeature(client.page)
      await enableLocalDeviceConnector(client.page)
      await openWorkspace(client.page, baseURL!)

      await expect.poll(async () => {
        const res = await apiEvaluate<{
          devices?: Array<{ platform: string; online?: boolean; desktop_online?: boolean }>
        }>(client!.page, 'GET', '/agent/devices')
        // 只取当前桌面最近 sync（desktop_online）且在线（online）的登记行：历史 profile 的旧行会保留为离线。
        const fresh = (res.body?.devices ?? []).filter((d) => d.online && d.desktop_online)
        return [...new Set(fresh.map((d) => d.platform))].sort()
      }, { timeout: 20_000 }).toEqual(['android', 'ios'])
    } finally {
      await client?.stop()
    }
  })

  test('DEV-DC06 D-2 回归：iOS 控制条不显示 rotate，桌面桥下发 rotate 返回 device_action_not_supported', async ({ baseURL }) => {
    test.skip(process.platform !== 'win32', '真实 Electron 验收需要 Windows')
    let client: DeviceElectron | undefined
    try {
      client = await launchDeviceElectron(baseURL!, { tag: 'ws-ios-rotate' })
      await loginElectron(client.page, baseURL!, 'skyeder', 'local-e2e-admin-pass-456')
      await enableDeviceFeature(client.page)
      await enableLocalDeviceConnector(client.page)
      await openWorkspace(client.page, baseURL!)

      const iosRow = client.page.locator('[data-testid^="device-row-"]').filter({ hasText: 'Mock iPhone' }).first()
      await expect(iosRow).toBeVisible({ timeout: 15_000 })
      await iosRow.click()
      await expect(client.page.getByTestId('device-control-bar')).toBeVisible({ timeout: 20_000 })
      await expect(client.page.getByTestId('device-control-rotate')).toHaveCount(0)

      const result = await client.page.evaluate(async () => {
        const api = (window as unknown as {
          opsDesktopUI: {
            deviceList: () => Promise<{ ok?: boolean; devices?: Array<{ platform: string; deviceKey: string }> }>
            deviceStartSession: (key: string) => Promise<{ ok?: boolean; sessionId?: string; code?: string }>
            deviceSendInput: (sessionId: string, action: unknown) => Promise<{ ok?: boolean; code?: string }>
          }
        }).opsDesktopUI
        const list = await api.deviceList()
        const ios = (list.devices ?? []).find((d) => d.platform === 'ios')
        if (!ios) return { ok: true, code: 'ios_missing' }
        const started = await api.deviceStartSession(ios.deviceKey)
        if (!started.sessionId) return { ok: true, code: started.code ?? 'start_failed' }
        return api.deviceSendInput(started.sessionId, { type: 'key', name: 'rotate' })
      })
      expect(result.ok).toBe(false)
      expect(result.code).toBe('device_action_not_supported')
    } finally {
      await client?.stop()
    }
  })

  test('embed.js 404：组件加载失败态文案与重连入口', async ({ baseURL }) => {
    test.skip(process.platform !== 'win32', '真实 Electron 验收需要 Windows')
    let client: DeviceElectron | undefined
    try {
      // PB_MOCK_EMBED_404=1：夹具 /embed.js 返回 404；切 component 模式走组件加载分支。
      client = await launchDeviceElectron(baseURL!, { tag: 'ws-404', hooks: { embed404: true } })
      await loginElectron(client.page, baseURL!, 'skyeder', 'local-e2e-admin-pass-456')
      await enableDeviceFeature(client.page)
      await client.page.evaluate(async () => {
        await (window as unknown as { opsDesktopUI: { deviceSetSettings: (p: Record<string, unknown>) => Promise<unknown> } })
          .opsDesktopUI.deviceSetSettings({ embedMode: 'component' })
      })
      await openWorkspace(client.page, baseURL!)

      // §8.6：内嵌组件加载失败（embed.js 失败/超时）文案。
      await expect(client.page.getByText('画面组件加载失败，请重新连接手机。')).toBeVisible({ timeout: 15_000 })
      await expect(client.page.getByTestId('device-embed-retry')).toBeVisible()
      await expect(client.page.getByRole('button', { name: '重新连接', exact: true })).toBeVisible()
      await saveDeviceShot(client.page, 'device-workspace-embed-404-1440-light.png')
    } finally {
      await client?.stop()
    }
  })
})
