import { expect, test } from '@playwright/test'
import { registerAccount } from './support'

/**
 * DV2-93：提示词模板保存带 base_version 走服务端 CAS。
 * 第一次 PUT 用路由桩返回 409，验证提示语与「编辑内容不丢」；
 * 第二次 PUT 放行到真实服务端，确认正常保存流程不回归。
 */
test('DV2-93 模板保存带 base_version，409 后保留编辑内容并可重试', async ({ page }) => {
  await registerAccount(page)
  let firstPut: Record<string, unknown> | null = null
  const captured: { body?: Record<string, unknown> } = {}
  await page.route('**/api/v1/prompt-templates/*', async (route) => {
    if (route.request().method() !== 'PUT' || firstPut) return route.continue()
    firstPut = route.request().postDataJSON() as Record<string, unknown>
    captured.body = firstPut
    await route.fulfill({
      status: 409,
      json: { error: { code: 'version_conflict', message: '模板已被他人更新，请刷新后重试' } },
    })
  })

  await page.goto('/settings/prompts')
  const row = page.getByTestId('prompt-template-card').first()
  await expect(row).toBeVisible()
  const versionText = (await row.getByTestId('prompt-row-version').innerText()).trim()
  await row.getByRole('button', { name: '编辑', exact: true }).click()

  const textarea = page.locator('textarea')
  const edited = 'DV2-93：这段编辑内容在版本冲突后必须保留。'
  await textarea.fill(edited)
  await page.getByRole('button', { name: '保存', exact: true }).click()

  await expect(page.getByText('模板已被他人更新，请刷新后重试')).toBeVisible()
  expect(captured.body?.base_version).toBe(Number(versionText.replace(/^v/, '')))
  // 弹层不关闭、正文不被服务端内容覆盖。
  await expect(textarea).toHaveValue(edited)

  const saved = page.waitForResponse((response) =>
    new URL(response.url()).pathname.startsWith('/api/v1/prompt-templates/')
    && response.request().method() === 'PUT')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  expect((await saved).status()).toBe(200)
  await expect(page.getByText('已保存新版本（系统规则不可改）')).toBeVisible()
})