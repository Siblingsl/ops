import { test, expect, type Page } from '@playwright/test'
import { registerAccount } from './support'

// D-02 / UD-02-3/4：视频形态复盘面板本地 UI 口径。
// 接口使用 page.route mock 的聚合结果，只验证前端空态/错误重试/完播率与样本展示；
// 不依赖真实视频平台样本，也不代表真实完播口径验收。
const boardRows = [
  {
    id: 'd02-review-work-one', title: '视频复盘样例', status: 'published', published_at: '2026-12-01T09:00:00Z',
    d7: { day_offset: 7, reads: 1200, favorites: 50, shares: 20, follows_gained: 10, source: 'manual' }, nodes: [1, 7], points: 1,
  },
]

async function openReviewPage(page: Page, accountId: string) {
  await page.route(`**/api/v1/accounts/${accountId}/board`, (route) => route.fulfill({ status: 200, json: boardRows }))
  await page.route('**/api/v1/ai/status', (route) => route.fulfill({ status: 200, json: { ready: true, vision_route: true, image_route: false, tokens_today: 0 } }))
  await page.route('**/api/v1/accounts/*/reviews', (route) => route.request().method() === 'GET'
    ? route.fulfill({ status: 200, json: [] })
    : route.continue())
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/a/${accountId}/review`)
  await expect(page.getByTestId('desktop-review-table')).toBeVisible()
  await page.getByRole('button', { name: '查看报告与证据', exact: true }).click()
  const panel = page.locator('.video-review-panel')
  await expect(panel.getByRole('heading', { name: '视频形态复盘', exact: true })).toBeVisible()
  return panel
}

test('D-02 视频复盘：读取失败可重试，只有非视频族分桶时显示暂无', async ({ page }) => {
  const account = await registerAccount(page)
  let calls = 0
  await page.route('**/api/v1/review/video-buckets', (route) => {
    calls += 1
    if (calls === 1) return route.fulfill({ status: 400, json: { error: 'mock_review_fail' } })
    return route.fulfill({ status: 200, json: [{
      account_id: account.id, platform: 'xhs', account_name: '浏览器验收号',
      content_format: 'image_note', format_label: '图文笔记', format_family: 'article',
      works: 2, avg_completion_bp: null, avg_view_duration_sec: null, interactions: 0, watch_time_sec: 0, samples: [],
    }] })
  })
  const panel = await openReviewPage(page, account.id)
  await expect(panel).toContainText('读取复盘数据失败。')
  await panel.getByRole('button', { name: '重试', exact: true }).click()
  await expect(panel).toContainText('暂无')
  await expect(panel).toContainText('录入视频作品的数据后')
  await expect(panel).not.toContainText('图文笔记')
  expect(calls).toBe(2)
})

test('D-02 视频复盘：按账号过滤视频族分桶并展示完播率、平均观看、互动与样本', async ({ page }) => {
  const account = await registerAccount(page)
  const videoBucket = {
    account_id: account.id, platform: 'xhs', account_name: '浏览器验收号',
    content_format: 'video', format_label: '竖屏视频', format_family: 'video',
    works: 3, avg_completion_bp: 4250, avg_view_duration_sec: 90, interactions: 1234, watch_time_sec: 3722,
    samples: [
      { work_id: 'd02-video-sample-1', title: '三秒看懂开场', completion_rate_bp: 4100, avg_view_duration_sec: 90, interactions: 120 },
      { work_id: 'd02-video-sample-2', title: '', completion_rate_bp: null, avg_view_duration_sec: null, interactions: 5 },
    ],
  }
  await page.route('**/api/v1/review/video-buckets', (route) => route.fulfill({ status: 200, json: [
    videoBucket,
    { ...videoBucket, account_id: 'another-account', account_name: '另一个账号', format_label: '别的账号视频' },
    {
      account_id: account.id, platform: 'xhs', account_name: '浏览器验收号',
      content_format: 'image_note', format_label: '图文笔记', format_family: 'article',
      works: 4, avg_completion_bp: null, avg_view_duration_sec: null, interactions: 0, watch_time_sec: 0, samples: [],
    },
  ] }))
  const panel = await openReviewPage(page, account.id)
  await expect(panel).toContainText('竖屏视频')
  await expect(panel).toContainText('3 篇')
  await expect(panel).toContainText('42.50%')
  await expect(panel.locator('.video-review-funnel-bar')).toHaveAttribute('style', /width:\s*42\.5%/)
  await expect(panel).toContainText('1 分 30 秒')
  await expect(panel).toContainText('1,234')
  await expect(panel).toContainText('3,722 秒')
  await expect(panel).toContainText('三秒看懂开场')
  await expect(panel).toContainText('完播 41.00% · 均看 1 分 30 秒 · 互动 120')
  await expect(panel).toContainText('未命名作品')
  await expect(panel).toContainText('完播 暂无 · 均看 暂无 · 互动 5')
  await expect(panel).not.toContainText('别的账号视频')
  await expect(panel).not.toContainText('图文笔记')
})