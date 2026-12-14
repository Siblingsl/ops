import { expect, test } from '@playwright/test'
import { registerAccount } from './support'

// S04T03：导出范围选择、账号范围与真实下载文件名，不再只靠设置统一用例间接覆盖。
test('S04T03 数据导出按范围切换文件口径并下载对应文件名', async ({ page }) => {
  const account = await registerAccount(page)
  let exportBody: Record<string, unknown> | null = null
  await page.route('**/api/v1/exports', async (route) => {
    exportBody = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'text/csv; charset=utf-8' },
      body: '账号,标题\n浏览器验收号,S04T03 导出样本\n',
    })
  })

  await page.goto('/settings/export')
  await expect(page.getByRole('heading', { name: '数据导出', exact: true })).toBeVisible()
  const selects = page.locator('select')
  await expect(selects.nth(1)).toBeVisible()
  await selects.nth(1).selectOption({ index: 1 })
  await expect(page.getByTestId('export-file-scope')).toContainText('works.csv')
  await expect(page.getByTestId('export-file-scope')).toContainText('9 列')

  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '导出', exact: true }).click(),
  ])
  expect(download.suggestedFilename()).toBe('works.csv')
  expect(exportBody).toEqual({ kind: 'works', account_id: account.id })
  await expect(page.getByText('已开始下载', { exact: true })).toBeVisible()

  await selects.nth(0).selectOption('materials')
  const scope = page.getByTestId('export-file-scope')
  await expect(scope).toContainText('materials.csv')
  await expect(scope).toContainText('5 列')
  await expect(scope).toContainText('当前工作区全部账号')
})