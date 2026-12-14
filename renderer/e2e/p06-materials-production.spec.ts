import { test, expect } from '@playwright/test'
import { api, registerAccount } from './support'

/**
 * P06 生产版主路径：列表、类型筛选、详情、从长文提炼入口。
 * 旧 desktop-materials-restoration.spec.ts 保留原有列表/范围/搜索/编辑/收件箱覆盖，
 * 本文件只补生产深链 `?extract=1` 与逐条存入，不替代、不删除旧覆盖。
 */
test('P06 素材库生产主路径与长文提炼入口', async ({ page }) => {
  const account = await registerAccount(page)
  await api(page, 'POST', '/materials', {
    account_id: account.id, kind: 'experience',
    content: 'P06 生产主路径：每次写完长文，先把可复用的段落摘出来。', source: '写作记录', tags: ['提炼'], valid_until: '2027-01-01',
  })
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
  })
  await page.route('**/api/v1/materials/extract', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        items: [{ kind: 'data', content: '长文提炼出的生产主路径素材', source_hint: 'P06 长文', tags: ['提炼'] }],
        ai_call_id: 'p06-extract-call',
      }),
    })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/a/${account.id}/materials`)

  await expect(page.getByTestId('desktop-materials-layout')).toBeVisible()
  await expect(page.getByTestId('desktop-material-list')).toContainText('P06 生产主路径')
  await page.getByRole('tablist', { name: '素材类型' }).getByRole('tab', { name: '经历' }).click()
  await expect(page.getByTestId('desktop-material-list')).toContainText('P06 生产主路径')
  await page.getByTestId('desktop-material-list').getByRole('button', { name: /P06 生产主路径/ }).click()
  await expect(page.getByTestId('desktop-material-details')).toContainText('写作记录')
  await expect(page.getByTestId('desktop-material-details')).toContainText('有效期')
  await expect(page.getByTestId('desktop-material-details')).toContainText('有效至 2027-01-01')

  await page.goto(`/a/${account.id}/materials?extract=1`)
  const drawer = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '从长文提炼素材' }) })
  await expect(drawer).toBeVisible()
  await expect(drawer.getByRole('button', { name: '开始提炼' })).toBeDisabled()
  await drawer.locator('textarea').first().fill('这是一篇已经写过的长文，里面包含可以复用的数据与案例。')
  await expect(drawer.getByRole('button', { name: '开始提炼' })).toBeEnabled()
  await drawer.getByRole('button', { name: '开始提炼' }).click()
  await expect(drawer).toContainText('长文提炼出的生产主路径素材')
  await drawer.getByRole('button', { name: '存入', exact: true }).click()
  await expect(drawer.getByText('已存入', { exact: true })).toBeVisible()
})

// DV2-73：桌面常驻「提炼素材」入口在筛选工具栏，点击复用 ?extract=1 的同一个抽屉与逐条存入流程。
test('P06 桌面常驻提炼素材入口复用长文提炼流程', async ({ page }) => {
  const account = await registerAccount(page)
  await api(page, 'POST', '/materials', {
    account_id: account.id, kind: 'experience', content: '常驻入口回归基线：列表里先有一条素材。', source: '写作记录', tags: ['基线'],
  })
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
  })
  await page.route('**/api/v1/materials/extract', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        items: [{ kind: 'case', content: '常驻入口提炼出的案例素材', source_hint: '工具栏长文', tags: ['入口'] }],
        ai_call_id: 'p06-extract-entry-call',
      }),
    })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/a/${account.id}/materials`)
  await expect(page.getByTestId('desktop-materials-layout')).toBeVisible()

  const entry = page.getByTestId('materials-p06-extract-entry')
  await expect(entry).toBeVisible()
  await expect(page.getByRole('button', { name: '提炼素材', exact: true })).toBeVisible()
  // 入口必须在筛选工具栏，不能漂回页头大按钮区。
  await expect(page.locator('.desktop-materials-filterbar').getByTestId('materials-p06-extract-entry')).toHaveCount(1)

  await entry.click()
  const drawer = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '从长文提炼素材' }) })
  await expect(drawer).toBeVisible()
  // 与 ?extract=1 复用同一状态：点击不改 URL，不产生第二套路由。
  expect(new URL(page.url()).searchParams.get('extract')).toBeNull()
  await expect(drawer.getByRole('button', { name: '开始提炼' })).toBeDisabled()
  await drawer.locator('textarea').first().fill('这是一篇从工具栏入口粘贴的长文，包含可拆成案例的真实经历。')
  await expect(drawer.getByRole('button', { name: '开始提炼' })).toBeEnabled()
  await drawer.getByRole('button', { name: '开始提炼' }).click()
  await expect(drawer).toContainText('常驻入口提炼出的案例素材')
  await drawer.getByRole('button', { name: '存入', exact: true }).click()
  await expect(drawer.getByText('已存入', { exact: true })).toBeVisible()

  await page.locator('.desktop-drawer-overlay').getByRole('button', { name: '关闭', exact: true }).click()
  await expect(page.getByTestId('desktop-material-list')).toContainText('常驻入口提炼出的案例素材')
})

// DV2-67：列表查询失败时必须显示错误卡与重试，不能把 500 伪装成「素材库还是空的」。
test('P06 列表请求失败显示错误卡与重试', async ({ page }) => {
  const account = await registerAccount(page)
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
  })
  await page.route('**/api/v1/materials?*', async (route) => {
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { message: '500 Internal Server Error' } }) })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/a/${account.id}/materials`)
  const errorCard = page.getByTestId('desktop-materials-error')
  await expect(errorCard).toBeVisible({ timeout: 30_000 })
  await expect(errorCard).toContainText('加载失败')
  await expect(errorCard).toContainText('500')
  await expect(page.getByTestId('desktop-material-list')).not.toContainText('素材库还是空的')

  await page.unroute('**/api/v1/materials?*')
  await errorCard.getByRole('button', { name: '重试' }).click()
  await expect(page.getByTestId('desktop-material-list')).toContainText('素材库还是空的')
})

// DV2-69：相似素材抽屉按「第 N 组 / 共 X 条，保留其中一条」分组，与 P06 设计稿 §6 补全项一致。
test('P06 相似素材分组头', async ({ page }) => {
  const account = await registerAccount(page)
  const content = '同一段经历被重复录入了两次，用来验证相似素材分组头。'.repeat(4)
  await api(page, 'POST', '/materials', { account_id: account.id, kind: 'experience', content, tags: [] })
  await api(page, 'POST', '/materials', { account_id: account.id, kind: 'experience', content, tags: [] })
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/a/${account.id}/materials`)
  await page.getByRole('button', { name: '逐组查看', exact: true }).click()
  const drawer = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '相似素材', exact: true }) })
  await expect(drawer).toBeVisible()
  await expect(drawer).toContainText('第 1 组')
  await expect(drawer).toContainText('共 2 条，保留其中一条')
})
