import { test, expect } from '@playwright/test'
import { api, registerAccount } from './support'

/**
 * P07 / P11 / P09 生产状态与真实路径：
 * - P07 首次 GET /assets 500：8 张骨架 -> 加载失败 -> 重试恢复空态
 * - P11 搜索接口 500：独立 search-error -> 重试恢复空态
 * - P09 insights 加载失败 -> 重试空态；公众号截图 7 字段；头条区间累计确认
 */
test('P07 图片库加载失败可重试且先显示 8 张骨架', async ({ page }) => {
  await registerAccount(page)
  let calls = 0
  let fail = true
  await page.route(/\/api\/v1\/assets/, async (route) => {
    calls += 1
    if (fail) {
      await new Promise((resolve) => setTimeout(resolve, 1200))
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '图片服务暂时不可用' }) })
      return
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
  })
  await page.goto('/images')
  await expect(page.getByTestId('desktop-image-skeleton')).toBeVisible()
  await expect(page.getByTestId('desktop-image-skeleton-card')).toHaveCount(8)
  await expect(page.getByText('加载失败', { exact: true })).toBeVisible()
  fail = false
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.getByText('图片库还是空的', { exact: true })).toBeVisible()
  expect(calls).toBeGreaterThanOrEqual(2)
})

test('P07 作品列表读取失败显式提示，重试后恢复作品选项', async ({ page }) => {
  await registerAccount(page)
  let fail = true
  await page.route(/\/api\/v1\/accounts\/[^/]+\/works/, async (route) => {
    if (fail) {
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '作品列表暂时不可用' }) })
      return
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{ id: 'w-e01', title: 'E-01 恢复样本' }]) })
  })
  await page.route((url) => url.pathname === '/api/v1/assets', (route) => route.fulfill({ json: [] }))
  await page.goto('/images')
  const notice = page.getByTestId('works-error-notice')
  await expect(notice).toBeVisible()
  await expect(notice).toContainText('作品列表读取失败，当前仅显示已加载的作品')
  fail = false
  await notice.getByRole('button', { name: '重试', exact: true }).click()
  // <option> 在下拉未展开时不可见，断言选项已回到作品筛选框即可。
  await expect(page.locator('select[aria-label="按作品筛选"] option[value="w-e01"]')).toHaveCount(1)
})

test('P07 只读角色打开详情显示只读提示且没有编辑入口', async ({ page }) => {
  const account = await registerAccount(page)
  const me = await api(page, 'GET', '/auth/me')
  await page.route('**/api/v1/auth/me', (route) => route.fulfill({ json: { ...me, role: 'viewer' } }))
  const asset = {
    id: 'ro-1', work_id: 'w-ro', mime: 'image/svg+xml', width: 1200, height: 900, bytes: 512, position: 0,
    alt_text: '只读详情样本', url: '/api/v1/assets/ro-1/file', account_id: account.id,
    account_name: '只读验收号', work_title: '只读作品', ai_generated: false, created_at: new Date().toISOString(),
  }
  await page.route(/\/api\/v1\/assets\/ro-1\/file/, (route) => route.fulfill({
    status: 200, contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"><rect width="1200" height="900" fill="#efe8da"/></svg>',
  }))
  await page.route((url) => url.pathname === '/api/v1/assets', (route) => route.fulfill({ json: [asset] }))
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/images')
  const card = page.locator('[data-testid="desktop-image-grid"] button').filter({ hasText: '只读作品' }).first()
  await expect(card).toBeVisible()
  await card.click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toContainText('只读详情样本')
  await expect(page.getByTestId('image-readonly-hint')).toBeVisible()
  await expect(page.getByTestId('image-readonly-hint')).toContainText('不能修改替代文字或复用图片')
  await expect(dialog.locator('textarea')).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: '保存替代文字' })).toHaveCount(0)
  await expect(dialog.getByRole('button', { name: '生成 AI 建议' })).toHaveCount(0)
})

test('P11 搜索失败显示独立错误态并可重试', async ({ page }) => {
  await registerAccount(page)
  let calls = 0
  let fail = true
  await page.route(/\/api\/v1\/search/, async (route) => {
    calls += 1
    if (fail) {
      await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: '搜索服务暂时不可用' }) })
      return
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [], next_cursor: null }) })
  })
  await page.goto('/search')
  await page.getByPlaceholder('输入关键词，例如：周报 模板').fill('P11 搜索错误态')
  const error = page.getByTestId('search-error')
  await expect(error).toBeVisible()
  await expect(error).toContainText('搜索失败')
  fail = false
  await error.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.getByText('没有找到相关内容', { exact: true })).toBeVisible()
  expect(calls).toBeGreaterThanOrEqual(2)
})

test('P09 insights 两张卡加载失败可重试并回到空态', async ({ page }) => {
  const account = await registerAccount(page)
  let topFail = true
  let digestsFail = true
  await page.route(/\/api\/v1\/accounts\/[^/]+\/top-works/, async (route) => {
    if (topFail) await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'top failed' }) })
    else await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
  })
  await page.route(/\/api\/v1\/accounts\/[^/]+\/digests/, async (route) => {
    if (digestsFail) await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'digests failed' }) })
    else await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' })
  })
  await page.goto(`/a/${account.id}/review`)
  const topError = page.getByTestId('top-works-error')
  const digestError = page.getByTestId('digests-error')
  await expect(topError).toContainText('表现最好的作品加载失败')
  await expect(digestError).toContainText('历史周报加载失败')
  topFail = false
  digestsFail = false
  await topError.getByRole('button', { name: '重试', exact: true }).click()
  await digestError.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.getByText('还没有足够的数据', { exact: true })).toBeVisible()
  await expect(page.getByText('还没有周报', { exact: true })).toBeVisible()
})

test('P09 公众号截图识别展示 7 列并真实导入收藏值', async ({ page }) => {
  const account = await registerAccount(page)
  const wechat = await api(page, 'POST', '/accounts', { platform: 'wechat_mp', name: 'P09 公众号', content_format: 'long_article' }) as { id: string }
  const work = await api(page, 'POST', `/accounts/${wechat.id}/works`, { title: 'P09 收藏字段样本' }) as { id: string; title: string }
  await page.route(/\/api\/v1\/accounts\/[^/]+\/board/, (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify([{
      id: work.id, title: 'P09 收藏字段样本', content_format: 'long_article', status: 'published',
      published_at: '2026-12-01T10:00:00+08:00', points: 1, nodes: [7],
      d7: { day_offset: 7, reads: 100, likes: 5, wows: 3, favorites: 12, shares: 2, comments: 1, follows_gained: 4 },
    }]),
  }))
  await page.route('**/api/v1/ai/status', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ready: true, vision_route: true, image_route: true, tokens_today: 0 }),
  }))
  await page.route('**/api/v1/accounts/*/metrics/screenshots', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({
      id: 'p09-wechat-shot',
      rows: [{
        index: 0, title: 'P09 收藏字段样本', published_hint: '2026-12-01', day_hint: '第 7 天',
        work_id: null, match_type: 'none', similarity: 0, estimated: false, raw_text: '阅读 100 点赞 5 在看 3 收藏 12 分享 2 留言 1 新增关注 4',
        dropped: [], status: 'pending', reads: 100, likes: 5, wows: 3, favorites: 12, shares: 2, comments: 1, follows_gained: 4,
      }],
    }),
  }))
  let confirmBody: Record<string, unknown> | null = null
  await page.route('**/api/v1/metrics/screenshots/*/rows/0/confirm', async (route) => {
    confirmBody = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ merged: false }) })
  })
  await page.goto(`/a/${wechat.id}/review`)
  await page.locator('input[type="file"][accept="image/png,image/jpeg"]').first().setInputFiles({ name: 'p09.png', mimeType: 'image/png', buffer: Buffer.from('p09') })
  const dialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '核对截图识别结果' }) })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByRole('spinbutton').nth(3)).toHaveValue('12')
  await dialog.locator('select').first().selectOption(work.id)
  // B-16 起有数值字段必须显式确认量级（unknown 会被拒绝），逐个选择“个”。
  const wechatUnits = dialog.locator('select[aria-label$="单位"]')
  for (let i = 0; i < await wechatUnits.count(); i++) await wechatUnits.nth(i).selectOption('count')
  await dialog.getByRole('button', { name: '导入这一行' }).click()
  await expect(dialog.getByText('已导入', { exact: true })).toBeVisible()
  expect(confirmBody).toMatchObject({ work_id: work.id, favorites: 12, read_unit: 'count', share_unit: 'count' })
})

test('P09 头条区间截图必须勾选累计值确认后才能导入', async ({ page }) => {
  await registerAccount(page)
  const toutiao = await api(page, 'POST', '/accounts', { platform: 'toutiao', name: 'P09 头条', content_format: 'long_article' }) as { id: string }
  const work = await api(page, 'POST', `/accounts/${toutiao.id}/works`, { title: 'P09 头条区间样本' }) as { id: string }
  await page.route(/\/api\/v1\/accounts\/[^/]+\/board/, (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify([{
      id: work.id, title: 'P09 头条区间样本', content_format: 'long_article', status: 'published',
      published_at: '2026-12-01T10:00:00+08:00', points: 1, nodes: [7],
      d7: { day_offset: 7, impressions: 1000, reads: 100, likes: 5, favorites: 3, comments: 1, shares: 2, follows_gained: 4 },
    }]),
  }))
  await page.route('**/api/v1/ai/status', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ready: true, vision_route: true, image_route: true, tokens_today: 0 }),
  }))
  await page.route('**/api/v1/accounts/*/metrics/screenshots', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({
      id: 'p09-toutiao-shot',
      rows: [{
        index: 0, title: 'P09 头条区间样本', content_format: 'long_article', published_hint: '2026-12-01', day_hint: '第 7 天',
        interval_hint: true, work_id: null, match_type: 'none', similarity: 0, estimated: false,
        impressions_exact: '1000', raw_text: '展现量 1000 阅读 100 点赞 5 收藏 3 评论 1 转发 2 涨粉 4',
        dropped: [], status: 'pending', impressions: 1000, reads: 100, likes: 5, favorites: 3, comments: 1, shares: 2, follows_gained: 4,
      }],
    }),
  }))
  let confirmBody: Record<string, unknown> | null = null
  await page.route('**/api/v1/metrics/screenshots/*/rows/0/confirm', async (route) => {
    confirmBody = route.request().postDataJSON() as Record<string, unknown>
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ merged: false }) })
  })
  await page.goto(`/a/${toutiao.id}/review`)
  await page.locator('input[type="file"][accept="image/png,image/jpeg"]').first().setInputFiles({ name: 'p09-toutiao.png', mimeType: 'image/png', buffer: Buffer.from('p09-toutiao') })
  const dialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '核对截图识别结果' }) })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByText('截图中显示的是区间统计')).toBeVisible()
  await dialog.locator('select').first().selectOption(work.id)
  const toutiaoUnits = dialog.locator('select[aria-label$="单位"]')
  for (let i = 0; i < await toutiaoUnits.count(); i++) await toutiaoUnits.nth(i).selectOption('count')
  const importButton = dialog.getByRole('button', { name: '导入这一行' })
  await expect(importButton).toBeDisabled()
  await dialog.getByLabel('我已核对，并将本行数值改为截至采集时间的累计值').check()
  await expect(importButton).toBeEnabled()
  await importButton.click()
  await expect(dialog.getByText('已导入', { exact: true })).toBeVisible()
  expect(confirmBody).toMatchObject({ work_id: work.id, cumulative_confirmed: true })
})

test('P09 未配置视觉模型时在上传前确认，不伪造识别结果', async ({ page }) => {
  const account = await registerAccount(page)
  await page.route('**/api/v1/ai/status', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ ready: true, vision_route: false, image_route: true, tokens_today: 0 }),
  }))
  await page.goto(`/a/${account.id}/review`)
  await page.getByTestId('review-screenshot-dropzone').getByRole('button', { name: '选择截图文件' }).click()
  await expect(page.getByText('还没有指定图片识别模型', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '仍要上传', exact: true })).toBeVisible()
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await expect(page.getByText('还没有指定图片识别模型', { exact: true })).toHaveCount(0)
})

