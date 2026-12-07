import { test, expect } from '@playwright/test'
import { resolve } from 'node:path'

// DV2-09：零活跃账号欢迎页的失败分支必须保留真实错误，不能在点击后静默失败。
test('冷启动进入示例失败时显示可重试的真实错误横幅', async ({ page }) => {
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  const registered = await page.request.post('/api/v1/auth/register', {
    data: { username: `cold-start-${Date.now()}-${test.info().workerIndex}`, password: 'local-e2e-password-123' },
  })
  expect(registered.ok()).toBeTruthy()
  await page.goto('/')
  await expect(page.getByTestId('cold-start-welcome')).toBeVisible()

  await page.route('**/api/v1/demo', (route) => route.abort('failed'))
  await page.getByTestId('cold-start-enter-demo').click()
  const banner = page.getByTestId('cold-start-error-banner')
  await expect(banner).toBeVisible()
  await expect(banner).toHaveAttribute('role', 'alert')
  await expect(banner).toContainText('示例工作区创建失败')
  await expect(banner).toContainText('示例工作区未创建，不会产生任何示例数据')
  await expect(page.getByTestId('cold-start-enter-demo')).toBeEnabled()
  await page.screenshot({ path: resolve(process.cwd(), '../output/playwright/p02c-cold-start-error-1440.png') })
})
