import { test, expect, type Page } from '@playwright/test'

async function electronPresentation(page: Page) {
  await page.addInitScript(() => {
    const agent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${agent} Electron/44.8.0` })
  })
}

async function loginAsSystemAdmin(page: Page) {
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill('skyeder')
  await page.getByLabel('密码', { exact: true }).fill('local-e2e-admin-pass-456')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect.poll(() => page.evaluate(async () => (await fetch('/api/v1/auth/me')).status)).toBe(200)
}

async function trackCount(page: Page, testId: string) {
  return page.getByTestId(testId).evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length)
}

// DV2-68：S04 §4.2「工具目录采用 3 列网格；1440 下 8 卡全部可见，窄视口降 2/1 列」。
test('S04 工具目录三列网格与保留入口', async ({ page }) => {
  await electronPresentation(page)
  await loginAsSystemAdmin(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/settings/tools')
  await expect(page.getByTestId('settings-tool-catalog')).toBeVisible()
  const grid = page.getByTestId('settings-tool-grid')
  await expect(grid).toBeVisible()
  await expect(grid.locator('button')).toHaveCount(8)
  expect(await trackCount(page, 'settings-tool-grid')).toBe(3)
  await expect(page.getByRole('heading', { name: '保留入口与冻结路由' })).toBeVisible()
  await expect(page.locator('.desktop-retained-card')).toHaveCount(3)
  await page.screenshot({ path: '../.playwright-results/dv2/s04-design-restoration/tools-1440.png' })

  await page.setViewportSize({ width: 960, height: 1000 })
  expect(await trackCount(page, 'settings-tool-grid')).toBe(2)
  await page.screenshot({ path: '../.playwright-results/dv2/s04-design-restoration/tools-960.png' })
})
