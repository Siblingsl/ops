import { expect, test, type Page } from '@playwright/test'
import { api, registerAccount } from './support'

async function enableDesktopPresentation(page: Page) {
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
  })
}

const editor = (page: Page) => page.getByRole('dialog', { name: '技能编辑', exact: true })
const rowOf = (page: Page, name: string) => page.locator('div.flex.items-start.gap-3.px-5', { hasText: name })

// S03：从单测升到页面级 E2E，锁定技能详情打开、编辑取消与保存。
test('S03 技能详情可打开，编辑支持取消与保存', async ({ page }) => {
  await registerAccount(page)
  await enableDesktopPresentation(page)
  await page.goto('/settings/skills')
  await expect(page.getByTestId('desktop-settings-window')).toBeVisible()

  await page.getByRole('button', { name: '新建技能', exact: true }).click()
  const create = editor(page)
  await expect(create).toBeVisible()
  await create.getByLabel(/^名称/).fill('S03 详情技能')
  await create.getByLabel(/^用途（summary）/).fill('初始用途')
  await create.getByLabel(/^触发说明/).fill('S03 页面级验证触发')
  await create.getByLabel(/^完整指令正文/).fill('这是 S03 详情技能的可读正文。')
  const created = page.waitForResponse((response) => response.url().endsWith('/api/v1/skills') && response.request().method() === 'POST')
  await create.getByRole('button', { name: '创建技能', exact: true }).click()
  const skillId = (await (await created).json()).skill.id as string
  await expect(page.getByText('S03 详情技能', { exact: true })).toBeVisible()

  const row = rowOf(page, 'S03 详情技能')
  await row.getByRole('button', { name: '查看详情', exact: true }).click()
  const detail = page.getByRole('dialog', { name: '技能详情', exact: true })
  await expect(detail.getByTestId('s03-skill-detail')).toContainText('S03 详情技能')
  await expect(detail.getByTestId('s03-skill-detail')).toContainText('初始用途')
  await expect(detail.getByTestId('s03-skill-detail')).toContainText('这是 S03 详情技能的可读正文。')
  await detail.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(detail).toHaveCount(0)

  await row.getByTitle('编辑').click()
  const cancelEditor = editor(page)
  await expect(cancelEditor).toBeVisible()
  const save = cancelEditor.getByRole('button', { name: '保存修改', exact: true })
  await expect(save).toBeEnabled()
  await cancelEditor.getByLabel(/^用途（summary）/).fill('取消不应保存')
  await cancelEditor.getByRole('button', { name: '取消', exact: true }).click()
  const discard = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '放弃未保存的技能？', exact: true }) })
  await expect(discard).toBeVisible()
  await discard.getByRole('button', { name: '放弃修改', exact: true }).click()
  await expect(cancelEditor).toHaveCount(0)
  expect((await api(page, 'GET', `/skills/${skillId}`)).summary).toBe('初始用途')

  await row.getByTitle('编辑').click()
  const saveEditor = editor(page)
  await expect(saveEditor).toBeVisible()
  const saveAgain = saveEditor.getByRole('button', { name: '保存修改', exact: true })
  await expect(saveAgain).toBeEnabled()
  await saveEditor.getByLabel(/^用途（summary）/).fill('保存后的用途')
  const saved = page.waitForResponse((response) => response.url().endsWith(`/api/v1/skills/${skillId}`) && response.request().method() === 'PUT')
  await saveAgain.click()
  expect((await saved).ok()).toBeTruthy()
  await expect(page.getByText('技能已保存', { exact: false })).toBeVisible()
  await expect(page.getByText('保存后的用途', { exact: true })).toBeVisible()
  expect((await api(page, 'GET', `/skills/${skillId}`)).summary).toBe('保存后的用途')
})