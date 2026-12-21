import { test, expect } from '@playwright/test'
import { registerAccount } from './support'

// B-16：复盘指标 count 单位双端同步（桌面形态回归）。
// 手工补录表单把阅读/分享口径选择为「计数」后，保存请求必须提交 read_unit='count' / share_unit='count'；
// 口径不可比（unknown / users 与 times 混用）时前端不做数值合并，率值保持缺失。
// 注意：本 spec 需在 renderer/playwright.config.ts 的 desktopOnly（或对应项目）testMatch 登记后才会被 runner 收集；
// 该文件在 B-16 独占写集之外，登记动作列为接线请求。

test('手工补录：阅读/分享口径选择「计数」并随保存请求提交 count 单位', async ({ page }) => {
  const account = await registerAccount(page)
  const row = {
    id: 'b16-work-one',
    title: 'B16 口径验收作品',
    status: 'published',
    published_at: '2026-12-14T09:00:00Z',
    d7: null,
    nodes: [1],
    points: 1,
  }
  await page.route(`**/api/v1/accounts/${account.id}/board`, (route) => route.fulfill({ status: 200, json: [row] }))
  await page.route('**/api/v1/ai/status', (route) => route.fulfill({ status: 200, json: { ready: true, vision_route: true, image_route: false, tokens_today: 0 } }))
  await page.route('**/api/v1/accounts/*/reviews', (route) => route.request().method() === 'GET'
    ? route.fulfill({ status: 200, json: [] })
    : route.continue())
  await page.route(`**/api/v1/works/${row.id}/metrics`, (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ status: 200, json: [] })
    const body = route.request().postDataJSON()
    return route.fulfill({ status: 200, json: { id: 'b16-metric-1', work_id: row.id, ...body, source: 'manual', day_offset: 1, merged: false } })
  })
  await page.route('**/api/v1/accounts/*/metrics/screenshots', (route) => route.fulfill({ status: 200, json: { id: 'b16-shot', rows: [] } }))

  // 桌面形态（Electron UA）下复盘页才渲染 desktop-review-table；与既有桌面复盘用例同一注入口径。
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
  })
  await page.goto(`/a/${account.id}/review`)
  await expect(page.getByTestId('desktop-review-table')).toBeVisible()

  const saved = page.waitForRequest((request) => request.url().endsWith(`/api/v1/works/${row.id}/metrics`) && request.method() === 'POST')
  await page.getByRole('button', { name: '录入数据', exact: true }).click()
  const drawer = page.getByRole('dialog', { name: row.title, exact: true })
  await expect(drawer).toBeVisible()

  await drawer.locator('input[type="number"]').first().fill('300')
  const selects = drawer.locator('select')
  await selects.nth(0).selectOption({ label: '计数' })
  await selects.nth(1).selectOption({ label: '计数' })
  await drawer.getByRole('button', { name: '保存', exact: true }).click()

  const req = await saved
  const body = req.postDataJSON()
  expect(body).toMatchObject({ reads: 300, read_unit: 'count', share_unit: 'count' })
  await drawer.getByRole('button', { name: '关闭', exact: true }).click()
})
