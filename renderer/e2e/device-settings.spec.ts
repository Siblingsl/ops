/**
 * DEV-DC05-Q1 · §10.5.1 / §8.3.A / §8.9 设置 → 手机设备面板 E2E。
 *
 * 夹具，不是真机：PHONEBEAM_EXE 指向 desktop/test/fixtures/phonebeam-mock/，
 * 下列断言只证明本机运行时自检、许可信息、设备列表与投屏入口的界面机制；
 * 真机发现/授权/投屏验收归 §10.6 R-1～R-12（DEV-DC06），不得用本夹具结果替代。
 *
 * 覆盖：
 * - 功能开关关闭态：如实提示「服务端未启用 device_connector」，总开关/AI 同意开关禁用，无设备行；
 * - 功能开启态：运行时 / ADB / Apple 服务自检行、许可与源码链接、设备行与「开始投屏」入口；
 * - 空态：无设备时的指引文案；
 * - 视觉：1440 light/dark、1024、960 视口截图（§8.9）。
 */
import { expect, test, type Page } from '@playwright/test'
import { toggleDesktopTheme } from './support'
import {
  enableDeviceFeature,
  gotoElectron,
  launchDeviceElectron,
  loginElectron,
  mockDeviceFeatureOff,
  saveDeviceShot,
  setViewport,
  type DeviceElectron,
} from './fixtures/device/device-launch'

const ADMIN_USER = 'skyeder'
const ADMIN_PASS = 'local-e2e-admin-pass-456'

async function openDevicesPage(page: Page, baseURL: string) {
  await gotoElectron(page, baseURL, '/settings/local/devices')
  await expect(page.getByTestId('local-devices-page')).toBeVisible({ timeout: 20_000 })
}

async function closeSettings(page: Page) {
  await page.getByRole('button', { name: '关闭设置' }).click()
  await expect(page.getByTestId('desktop-settings-window')).toHaveCount(0)
}

test.describe('DEV-DC05-Q1 设置页 · 手机设备', () => {
  test('开关关闭态：如实提示、开关禁用、不渲染设备行', async ({ page, baseURL }) => {
    test.skip(process.platform !== 'win32', '真实 Electron 验收需要 Windows')
    let client: DeviceElectron | undefined
    try {
      client = await launchDeviceElectron(baseURL!, { tag: 'off' })
      await loginElectron(client.page, baseURL!, ADMIN_USER, ADMIN_PASS)
      // 主 E2E 服务进程开启了 device_connector；关闭态在 UI 层拦截 bootstrap 特性位与能力快照验证。
      await mockDeviceFeatureOff(client.page)
      await openDevicesPage(client.page, baseURL!)

      // §8.6 文案：服务端 flag 关时设置页如实提示。
      await expect(client.page.getByText('服务端未启用 device_connector')).toBeVisible()
      // §8.3.A 第 4 张卡默认折叠（§8.6 折叠规则），先展开 AI 操作权限卡。
      await client.page.getByTestId('device-ai-card').locator('button.device-card-head').click()
      await expect(client.page.getByTestId('device-enabled-toggle')).toBeDisabled()
      await expect(client.page.getByTestId('device-ai-consent-toggle')).toBeDisabled()
      // 关闭态不应出现任何设备行与投屏入口。
      await expect(client.page.locator('[data-testid^="device-row-"]')).toHaveCount(0)
      await expect(client.page.locator('[data-testid^="device-start-"]')).toHaveCount(0)

      await saveDeviceShot(client.page, 'device-settings-off-1440-light.png')
    } finally {
      await client?.stop()
    }
  })

  test('开启态：自检行 / 许可链接 / 设备列表与投屏入口渲染', async ({ page, baseURL }) => {
    test.skip(process.platform !== 'win32', '真实 Electron 验收需要 Windows')
    let client: DeviceElectron | undefined
    try {
      client = await launchDeviceElectron(baseURL!, { tag: 'on' })
      await loginElectron(client.page, baseURL!, ADMIN_USER, ADMIN_PASS)
      // best effort：非空 env 下服务端读路径以 env 为准，DB 覆盖可能被忽略（见 README 阻塞项）。
      await enableDeviceFeature(client.page)
      await openDevicesPage(client.page, baseURL!)

      // §8.3.A 环境自检三行。
      await expect(client.page.getByTestId('device-runtime-status')).toBeVisible()
      await expect(client.page.getByTestId('device-adb-status')).toBeVisible()
      await expect(client.page.getByTestId('device-ios-service-status')).toBeVisible()
      // 许可与源码链接。
      await expect(client.page.getByRole('button', { name: '查看许可', exact: true })).toBeVisible()
      await expect(client.page.getByRole('link', { name: '源码仓库', exact: true })).toBeVisible()
      // 刷新入口与设备行（夹具默认模式：android 已连接 + ios 未授权）。
      await expect(client.page.getByTestId('device-refresh')).toBeVisible()
      const rows = client.page.locator('[data-testid^="device-row-"]')
      await expect(rows.first()).toBeVisible({ timeout: 15_000 })
      const firstRow = rows.first()
      await expect(firstRow).toContainText('Android')
      await expect(firstRow.getByTestId(/^device-start-/)).toBeVisible()

      // §8.9 视觉：1440 light / dark、1024、960。
      await saveDeviceShot(client.page, 'device-settings-on-1440-light.png')
      // 设置面板打开时用户菜单被模态遮住；先关闭设置再切主题，重新进入设备页截图。
      await closeSettings(client.page)
      await toggleDesktopTheme(client.page, '深色')
      await openDevicesPage(client.page, baseURL!)
      await saveDeviceShot(client.page, 'device-settings-on-1440-dark.png')
      await closeSettings(client.page)
      await toggleDesktopTheme(client.page, '浅色')
      await openDevicesPage(client.page, baseURL!)
      await setViewport(client.page, 1024, 768)
      await saveDeviceShot(client.page, 'device-settings-on-1024-light.png')
      await setViewport(client.page, 960, 640)
      await saveDeviceShot(client.page, 'device-settings-on-960-light.png')
    } finally {
      await client?.stop()
    }
  })

  test('空态：无设备时展示指引文案', async ({ baseURL }) => {
    test.skip(process.platform !== 'win32', '真实 Electron 验收需要 Windows')
    let client: DeviceElectron | undefined
    try {
      client = await launchDeviceElectron(baseURL!, { tag: 'empty', hooks: { deviceMode: 'none' } })
      await loginElectron(client.page, baseURL!, ADMIN_USER, ADMIN_PASS)
      await enableDeviceFeature(client.page)
      await openDevicesPage(client.page, baseURL!)

      await expect(client.page.locator('[data-testid^="device-row-"]')).toHaveCount(0)
      await expect(client.page.getByText('把手机用数据线连到电脑')).toBeVisible()
      await saveDeviceShot(client.page, 'device-settings-empty-1440-light.png')
    } finally {
      await client?.stop()
    }
  })
})
