import { expect, test, type Page } from '@playwright/test'
import { registerAccount } from './support'

async function enableDesktopPresentation(page: Page) {
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
  })
}

async function proxyRemoteOrigin(page: Page, remoteOrigin: string, localOrigin: string) {
  await page.route(`${remoteOrigin}/**`, async (route) => {
    const target = new URL(route.request().url())
    target.protocol = 'http:'
    target.host = new URL(localOrigin).host
    if (target.pathname.endsWith('/notifications/stream')) {
      await route.fulfill({ status: 200, headers: { 'Content-Type': 'text/event-stream' }, body: 'retry: 60000\n\n' })
      return
    }
    const response = await route.fetch({ url: target.toString() })
    await route.fulfill({ response })
  })
}

// S02：从单测升到页面级 E2E，锁定执行位置切换与远程后端回环地址警告。
test('S02 模型供应商弹窗切换执行位置并提示远程后端回环地址', async ({ page }) => {
  const baseURL = test.info().project.use.baseURL as string
  const remoteOrigin = `http://remote.test:${new URL(baseURL).port}`
  await proxyRemoteOrigin(page, remoteOrigin, baseURL)
  await registerAccount(page, '图文笔记', 'xhs', undefined, remoteOrigin)
  await enableDesktopPresentation(page)
  await page.goto(`${remoteOrigin}/settings/models`)
  await expect(page.getByTestId('desktop-settings-window')).toBeVisible()
  // AI-31 等价更新：AI-27 后空态下页头与供应商区各有一个「手动添加」（同一 onAdd 弹窗），
  // 已播种供应商时仅页头保留；统一取 DOM 顺序首个（PageHeader，先于供应商区），
  // 既避免 strict mode 多元素冲突，也不依赖空态；弹窗/回环/跳转断言全部不变。
  await page.getByRole('button', { name: '手动添加', exact: true }).first().click()

  const dialog = page.getByRole('dialog', { name: '添加模型供应商', exact: true })
  await expect(dialog).toBeVisible()
  const locationSwitch = dialog.getByTestId('model-dialog-execution-switch')
  await expect(locationSwitch).toBeVisible()
  await expect(locationSwitch.locator('[aria-pressed="true"]')).toContainText('后端服务器执行')
  await expect(locationSwitch.getByRole('button', { name: /本机客户端执行/ })).toHaveAttribute('aria-pressed', 'false')

  await dialog.getByLabel(/接口地址/).fill('http://127.0.0.1:3425/v1')
  await expect(dialog.getByTestId('model-loopback-warning')).toBeVisible()
  await expect(dialog.getByTestId('model-loopback-warning')).toContainText('connection refused')
  await expect(dialog.getByTestId('model-loopback-warning')).toContainText('本机 AI 配置')

  await dialog.getByRole('button', { name: /本机客户端执行/ }).click()
  await expect(page).toHaveURL(/\/settings\/local\/ai$/)
  await expect(page.getByRole('dialog', { name: '添加模型供应商', exact: true })).toHaveCount(0)
  await page.unrouteAll({ behavior: 'ignoreErrors' })
})