import { expect, test } from '@playwright/test'
import { registerAccount } from './support'

// S04T01：用量报表不是只靠设置统一用例间接覆盖，单独锁定进度条数值与真实文案。
test('S04T01 用量报表显示真实进度条数值与区间合计', async ({ page }) => {
  await registerAccount(page)
  let usageCalls = 0
  await page.route(/\/api\/v1\/usage\?/, (route) => {
    usageCalls++
    return route.fulfill({
      status: 200,
      json: {
        group_by: 'day',
        from: '2026-12-01',
        to: '2026-12-14',
        rows: [{
          key: '2026-12-14',
          calls: 3,
          prompt_tokens: 300,
          completion_tokens: 200,
          failed: 0,
          cost: 0.012,
          accepted: 2,
          with_feedback: 3,
          adoption_rate: 0.6667,
        }],
        total: {
          key: 'total',
          calls: 3,
          prompt_tokens: 300,
          completion_tokens: 200,
          failed: 0,
          cost: 0.012,
          accepted: 2,
          with_feedback: 3,
          adoption_rate: 0.6667,
        },
        today_tokens: 500,
        limit: { enabled: true, daily_tokens: 1000 },
      },
    })
  })

  await page.goto('/settings/usage')
  await expect(page.getByTestId('usage-page')).toBeVisible()
  const panel = page.getByTestId('usage-panel')
  await expect(panel).toBeVisible()
  await expect(panel.getByText('上限 1,000 token · 已用 50%', { exact: true })).toBeVisible()

  const progress = panel.getByTestId('usage-limit-progress')
  await expect(progress).toBeVisible()
  await expect(progress.locator('div')).toHaveAttribute('style', /width:\s*50%/)

  const row = panel.getByTestId('usage-row')
  await expect(row).toHaveCount(1)
  await expect(row).toContainText('2026-12-14')
  await expect(row).toContainText('300')
  await expect(row).toContainText('200')
  await expect(row).toContainText('67%')
  await expect(panel.getByTestId('usage-table-footer')).toContainText('共 1 行')
  expect(usageCalls).toBeGreaterThanOrEqual(1)
})