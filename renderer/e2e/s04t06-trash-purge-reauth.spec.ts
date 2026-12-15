import { expect, test } from '@playwright/test'
import { api, registerAccount } from './support'

/**
 * DV2-92：彻底删除必须二次确认 + 输入当前密码；服务端 reauth 通过后才真正删除。
 * 取消不删除，确认后行消失且回收站刷新。
 */
test('DV2-92 彻底删除需密码再验证，取消保留、确认后移除', async ({ page }) => {
  const account = await registerAccount(page)
  const work = await api(page, 'POST', `/accounts/${account.id}/works`, { title: 'DV2-92 待彻底删除' }) as { id: string }
  await api(page, 'DELETE', `/works/${work.id}`)

  await page.goto('/settings/trash')
  const row = page.locator('li').filter({ hasText: 'DV2-92 待彻底删除' })
  await expect(row).toBeVisible()

  // 取消：打开二次确认与密码输入，取消后内容仍在。
  await row.getByRole('button', { name: '彻底删除', exact: true }).click()
  // footer 的“取消/彻底删除”与 data-testid 内容容器是兄弟节点，弹层范围必须取 role=dialog。
  const dialog = page.getByRole('dialog').filter({ has: page.getByTestId('trash-purge-dialog') })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('将被永久删除')
  await expect(dialog).toContainText('无法恢复')
  await expect(dialog.getByTestId('trash-purge-password')).toHaveAttribute('placeholder', '当前登录密码')
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  await expect(row).toBeVisible()

  // 确认：先 POST /auth/reauth，再 DELETE confirm=true，成功后行消失。
  await row.getByRole('button', { name: '彻底删除', exact: true }).click()
  const again = page.getByRole('dialog').filter({ has: page.getByTestId('trash-purge-dialog') })
  await expect(again).toBeVisible()
  await again.getByTestId('trash-purge-password').fill('local-e2e-password-123')

  const reauth = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/v1/auth/reauth' && response.request().method() === 'POST')
  const purge = page.waitForResponse((response) =>
    new URL(response.url()).pathname === `/api/v1/trash/work/${work.id}` && response.request().method() === 'DELETE')
  await again.getByRole('button', { name: '彻底删除', exact: true }).click()
  expect((await reauth).status()).toBe(200)
  expect((await purge).status()).toBe(200)
  await expect(again).toHaveCount(0)
  await expect(row).toHaveCount(0)
})