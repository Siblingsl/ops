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

test('P10 风格样本 Tab 正常渲染，读取失败后可重试恢复', async ({ page }) => {
  const account = await registerAccount(page)
  let failing = true
  let sampleCalls = 0
  await page.route(`**/api/v1/accounts/${account.id}/style-samples`, (route) => {
    sampleCalls++
    if (failing) return route.fulfill({ status: 500, json: { message: '模拟风格样本读取失败' } })
    return route.fulfill({
      status: 200,
      json: [{
        id: 'sample-e2e-1',
        title: 'E2E 风格样本',
        content_md: '这是一段用来验证风格样本列表的正文。',
        char_count: 18,
        created_at: '2026-12-14T08:00:00+08:00',
      }],
    })
  })

  await page.goto(`/a/${account.id}/profile?tab=samples`)
  const panel = page.getByTestId('profile-samples-tab')
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('alert')).toContainText('加载失败')
  await expect(panel.getByRole('button', { name: '重试' })).toBeVisible()
  expect(sampleCalls).toBeGreaterThanOrEqual(1)

  failing = false
  await panel.getByRole('button', { name: '重试' }).click()
  await expect(panel.getByText('E2E 风格样本', { exact: true })).toBeVisible()
  await expect(panel.getByText('18 字', { exact: true })).toBeVisible()
  await expect(panel.getByText('这是一段用来验证风格样本列表的正文。', { exact: true })).toBeVisible()
  await expect(panel.getByText('1 篇', { exact: true })).toBeVisible()
  await expect(panel.getByRole('alert')).toHaveCount(0)
  expect(sampleCalls).toBeGreaterThanOrEqual(2)
})

test('P10 角色 Tab 正常渲染，读取失败后可重试恢复', async ({ page }) => {
  const account = await registerAccount(page, '漫画', 'xhs')
  let failing = true
  let characterCalls = 0
  await page.route(`**/api/v1/accounts/${account.id}/characters`, (route) => {
    characterCalls++
    if (failing) return route.fulfill({ status: 500, json: { message: '模拟角色卡读取失败' } })
    return route.fulfill({
      status: 200,
      json: [{
        id: 'character-e2e-1',
        account_id: account.id,
        name: 'E2E 角色小周',
        appearance: '短发、圆框眼镜',
        personality: '冷静、直接',
        catchphrase: '先把问题拆开。',
        ref_asset_id: null,
        created_at: '2026-12-14T08:00:00+08:00',
        updated_at: '2026-12-14T08:00:00+08:00',
      }],
    })
  })

  await page.goto(`/a/${account.id}/profile?tab=characters`)
  const panel = page.getByTestId('profile-characters-tab')
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('alert')).toContainText('加载失败')
  await expect(panel.getByRole('button', { name: '重试' })).toBeVisible()
  expect(characterCalls).toBeGreaterThanOrEqual(1)

  failing = false
  await panel.getByRole('button', { name: '重试' }).click()
  await expect(panel.getByText('E2E 角色小周', { exact: true })).toBeVisible()
  await expect(panel.getByText(/短发、圆框眼镜 · 冷静、直接/)).toBeVisible()
  await expect(panel.getByText('口头禅：先把问题拆开。', { exact: true })).toBeVisible()
  await expect(panel.getByRole('alert')).toHaveCount(0)
  expect(characterCalls).toBeGreaterThanOrEqual(2)
})
