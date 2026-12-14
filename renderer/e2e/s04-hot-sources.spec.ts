import { expect, test } from '@playwright/test'
import { registerAccount } from './support'

// S04T08：热点来源预设一键填入并保存，单独锁定真实请求体。
test('S04T08 热点源预设可一键填入并保存为自定义 RSS', async ({ page }) => {
  await registerAccount(page)
  const preset = {
    key: 'e2e-preset',
    kind: 'rss',
    name: 'E2E 公开 RSS',
    url: 'https://example.com/e2e-feed.xml',
    category: '测试',
    description: '用于验证热点来源预设与保存。',
  }
  let savedBody: { sources?: string[]; rss?: { key: string; name: string; url: string }[] } | null = null
  await page.route(/\/api\/v1\/hot-sources$/, async (route) => {
    if (route.request().method() === 'PUT') {
      savedBody = route.request().postDataJSON()
      await route.fulfill({ status: 200, json: {} })
      return
    }
    await route.fulfill({
      status: 200,
      json: { sources: [], selected: [], enabled: true, presets: [preset] },
    })
  })

  await page.goto('/settings/hot-sources')
  await expect(page.getByRole('heading', { name: '热点来源', exact: true })).toBeVisible()
  const presets = page.getByTestId('hot-source-presets')
  await expect(presets).toContainText('E2E 公开 RSS')
  await expect(presets).toContainText('1 个可选')

  await presets.getByRole('button', { name: '一键填入', exact: true }).click()
  await expect(page.getByLabel('订阅地址')).toHaveValue(preset.url)
  await expect(page.getByLabel('名称')).toHaveValue(preset.name)

  const saved = page.waitForResponse((response) => response.url().endsWith('/api/v1/hot-sources') && response.request().method() === 'PUT')
  await page.getByRole('button', { name: '保存来源', exact: true }).click()
  expect((await saved).status()).toBe(200)
  await expect(page.getByText('热点来源已保存', { exact: true })).toBeVisible()
  expect(savedBody).toEqual({
    sources: [],
    rss: [{ key: '', name: preset.name, url: preset.url }],
  })
})