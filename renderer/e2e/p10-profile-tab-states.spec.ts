import { expect, test } from '@playwright/test'
import { registerAccount } from './support'

// P10 §14.3：每个 Tab 的 loading/error/empty 必须真实可见。
// 这里用 AI 记忆 Tab 覆盖“失败 → 错误可见 → 重试成功 → 空态”的完整路径。
test('P10 记忆 Tab 读取失败显示错误并可重试恢复', async ({ page }) => {
  const account = await registerAccount(page)
  let failing = true
  let memoryCalls = 0
  await page.route(`**/api/v1/accounts/${account.id}/memories`, (route) => {
    memoryCalls++
    if (failing) return route.fulfill({ status: 500, json: { message: '模拟读取失败' } })
    return route.fulfill({ status: 200, json: [] })
  })

  await page.goto(`/a/${account.id}/profile?tab=memory`)
  const panel = page.getByTestId('profile-memory-tab')
  await expect(panel).toBeVisible()
  const error = panel.getByRole('alert')
  await expect(error).toContainText('加载失败')
  await expect(error).toContainText('重试')
  expect(memoryCalls).toBeGreaterThanOrEqual(1)

  failing = false
  await error.getByRole('button', { name: '重试' }).click()
  await expect(panel.getByText('还没有记忆')).toBeVisible()
  await expect(panel.getByRole('alert')).toHaveCount(0)
  expect(memoryCalls).toBeGreaterThanOrEqual(4)
})
