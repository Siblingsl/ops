import { expect, test } from '@playwright/test'
import { api, registerAccount } from './support'

// W17 E-03（O11，选项 A）：
// - 账户菜单（桌面用户菜单）在 agent_roles 开启时提供执行角色选择，选择在会话内共享；
// - `/agent` 输入台 AddMenu「例行任务」入口在 routines 开启时可见可达；
// - 浮层 Escape 可关闭。行为守卫另由 renderer/tests/e03-account-role-menu.test.mjs 静态断言。

test('E-03：账户菜单执行角色选择与 AddMenu 例行任务入口可见可达', async ({ page }) => {
  test.setTimeout(60_000)
  // 注册走普通 Web 表单；Electron UA 注入在注册完成后再做（与既有桌面用例同序）。
  await registerAccount(page)
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
  })

  const provider = await api(page, 'POST', '/model-providers', {
    name: 'E-03 角色验收模型',
    base_url: 'http://127.0.0.1:8297/v1',
    api_key: 'local-e2e-key',
    models: ['mock-agent-tested'],
  })
  await api(page, 'PUT', '/model-routes', [{ task_type: 'agent_chat', provider_id: provider.id, model: 'mock-agent-tested' }])
  await api(page, 'POST', `/model-providers/${provider.id}/selftest`, {})

  await page.goto('/agent')
  const privacy = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '智能体隐私说明', exact: true }) })
  await privacy.getByRole('button', { name: '我知道了', exact: true }).click({ timeout: 5_000 }).catch(() => undefined)

  // 账户菜单：执行角色区在 agent_roles 开启时出现，至少有内置角色可选。
  await page.getByRole('button', { name: /用户菜单/ }).click()
  const roleSection = page.getByTestId('desktop-user-role-section')
  await expect(roleSection).toBeVisible()
  const roleSelect = roleSection.getByRole('combobox')
  await expect(roleSelect.locator('option:not([value=""])').first()).toBeAttached()
  const firstRole = await roleSelect.locator('option:not([value=""])').first().getAttribute('value') ?? ''
  await roleSelect.selectOption(firstRole)
  expect(await roleSelect.inputValue()).toBe(firstRole)

  // 关闭菜单后重开，共享会话选择仍在（不依赖刷新服务端）。
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /用户菜单/ }).click()
  await expect(page.getByTestId('desktop-user-role-section').getByRole('combobox')).toHaveValue(firstRole)
  await page.keyboard.press('Escape')

  // AddMenu：触发按钮点开列表，例行任务项可见可达；Escape 关闭列表。
  const trigger = page.getByTestId('desktop-agent-add-menu-trigger')
  await expect(trigger).toBeVisible()
  await trigger.click()
  const list = page.getByTestId('desktop-agent-add-menu-list')
  await expect(list).toBeVisible()
  await expect(list.getByRole('menuitem', { name: /例行任务/ })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(list).toHaveCount(0)
})
