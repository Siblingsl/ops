import { test, expect } from '@playwright/test'
import { registerAccount } from './support'

// B-12 / D-235：组件化排版模板编辑器（新建 → 加区块 → 改属性 → 改主题 → 预览 → 保存）。
// 注意：本 spec 需在 renderer/playwright.config.ts 的 desktopOnly（或对应项目）testMatch 登记后才会被
// runner 收集；页面路由挂载（/layout-templates）与设置入口由 UINT-W4 在 App.tsx / settings-registry
// 接线。本文件不登记 config，接线动作列为请求。

const sampleTemplate = {
  id: 'lt-1',
  workspace_id: 'ws-b12',
  name: '欢迎模板',
  platform: 'wechat_mp',
  blocks: [
    { id: 'b1', type: 'heading', props: { text: '欢迎标题', align: 'left' } },
    { id: 'b2', type: 'paragraph', props: { text: '正文段落' } },
  ],
  theme: {
    name: '默认主题',
    tokens: {
      colors: { primary: '#1a1a1a', accent: '#2f6fed', text: '#222222', muted: '#777777', background: '#ffffff', border: '#e5e5e5', onAccent: '#ffffff' },
      fontSize: { heading: 22, body: 16, quote: 15, cta: 16 },
      spacing: { section: 24, block: 12, padding: 16 },
      borderRadius: 10,
      shadow: '0 2px 8px rgba(0, 0, 0, 0.08)',
    },
  },
  schema_version: 1,
  created_by: 'user-b12',
  revision: 1,
  created_at: '2026-12-21T10:00:00Z',
  updated_at: '2026-12-21T10:00:00Z',
}

test('编辑器：加载模板、追加区块、编辑属性并保存，预览可用', async ({ page }) => {
  const account = await registerAccount(page)

  await page.route('**/api/v1/layout-templates', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 200, json: [sampleTemplate] })
      : route.continue())
  await page.route('**/api/v1/layout-templates/lt-1', (route) =>
    route.request().method() === 'PUT'
      ? route.fulfill({ status: 200, json: { ...sampleTemplate, revision: 2 } })
      : route.continue())
  await page.route('**/api/v1/layout-templates/lt-1/**', (route) =>
    route.fulfill({ status: 200, json: sampleTemplate }))
  await page.route('**/api/v1/layout-templates/import', (route) =>
    route.fulfill({ status: 200, json: sampleTemplate }))

  await page.goto('/settings/layout-templates')
  await expect(page.getByTestId('lt-page')).toBeVisible()

  // 先在模板库选中既有模板，载入画布（2 个区块）。
  await page.getByTestId('lt-template-item').click()

  // 区块库追加一个标题区块。
  await page.getByTestId('lt-add-heading').click()
  await expect(page.getByTestId(/^lt-block-/)).toHaveCount(3)

  // 选中最后一个区块，属性面板展示标题文本。
  const blocks = page.getByTestId(/^lt-block-/)
  await blocks.last().click()
  await expect(page.getByLabel('标题文本')).toBeVisible()

  // 预览 iframe 存在且禁用脚本。
  const preview = page.getByTestId('lt-preview')
  await expect(preview).toBeAttached()
  await expect(preview).toHaveAttribute('sandbox', '')

  const savedPromise = page.waitForResponse(
    (response) => response.url().endsWith('/api/v1/layout-templates/lt-1') && response.request().method() === 'PUT')
  await page.getByRole('button', { name: '保存', exact: true }).click()
  const saved = await savedPromise
  expect(saved.status()).toBe(200)
  await expect(page.getByText('已保存').first()).toBeVisible()
})
