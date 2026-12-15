import { resolve } from 'node:path'
import { test, expect, type Locator, type Page } from '@playwright/test'
import { api, registerAccount } from './support'

type Box = { x: number; y: number; width: number; height: number }

async function expectBox(locator: Locator, label: string): Promise<Box> {
  await expect(locator, `${label}可见`).toBeVisible()
  const box = await locator.boundingBox()
  expect(box, `${label}应有布局框`).not.toBeNull()
  expect(box!.width, `${label}宽度`).toBeGreaterThan(0)
  expect(box!.height, `${label}高度`).toBeGreaterThan(0)
  return box!
}

function expectWithin(box: Box, container: Box, label: string) {
  expect(box.x, `${label}左边界`).toBeGreaterThanOrEqual(container.x - 1)
  expect(box.x + box.width, `${label}右边界`).toBeLessThanOrEqual(container.x + container.width + 1)
}

function expectNoOverlap(left: Box, right: Box, label: string) {
  expect(left.x + left.width, `${label}水平不重叠`).toBeLessThanOrEqual(right.x + 1)
  const overlap = Math.min(left.y + left.height, right.y + right.height) - Math.max(left.y, right.y)
  expect(overlap, `${label}同排`).toBeGreaterThan(0)
}

async function expectBefore(first: Locator, second: Locator, label: string) {
  const firstHandle = await first.elementHandle()
  const secondHandle = await second.elementHandle()
  expect(firstHandle, `${label}第一个节点`).not.toBeNull()
  expect(secondHandle, `${label}第二个节点`).not.toBeNull()
  const before = await firstHandle!.evaluate((element, other) => Boolean(element.compareDocumentPosition(other as Element) & 4), secondHandle!)
  expect(before, label).toBe(true)
  await firstHandle!.dispose()
  await secondHandle!.dispose()
}

async function settleLayout(page: Page) {
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
}

async function expectNoHorizontalOverflow(page: Page, label: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), { message: `${label}横向溢出` }).toBeLessThanOrEqual(0)
}

test('Electron 账号运营按原型布局并逐项点击功能页签', async ({ page }) => {
  const account = await registerAccount(page)
  await api(page, 'POST', `/accounts/${account.id}/strategy`, {
    niche: '生活与时间管理',
    audience: '希望重新掌握生活节奏的人',
    differentiation: '从真实生活观察出发，记录可实行的小练习。',
    persona: '诚实、温和、有行动感',
    pillars: [
      { name: '时间与选择', desc: '写下日常里的取舍。', ratio: 40, examples: ['把时间留给重要的事'] },
      { name: '生活练习', desc: '记录能坚持的小练习。', ratio: 35, examples: ['周末重启清单'] },
      { name: '阅读与表达', desc: '分享读书和表达经验。', ratio: 25, examples: ['重新找回表达'] },
    ],
    cadence: { per_week: 3, days: [3, 5, 7], format: 'image_note' },
    stage: 'growth',
    goals: [],
    benchmarks: [],
    keywords: ['生活节奏'],
    taboo: [],
    hot_enabled: false,
    blocked_words: [],
    daily_settings: { generate: 'off' },
  })
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/a/${account.id}/ops`)
  await expect(page.getByTestId('desktop-ops-main')).toBeVisible()
  await page.locator('.desktop-ops-page').evaluate(async (element) => {
    await Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished))
  })

  // Studio v7 实时不变量：不再以旧 desktop-creative 原型为几何真值。
  const frame = page.getByTestId('desktop-page-frame')
  const heading = page.getByRole('heading', { name: '账号运营', exact: true })
  const desc = page.getByText('让定位、内容节奏与每天的创作连接起来。', { exact: true })
  const tabs = page.getByRole('tablist', { name: '账号运营功能' })
  const layout = page.locator('.desktop-ops-layout')
  const main = page.getByTestId('desktop-ops-main')
  const aside = page.locator('.desktop-ops-aside')
  const rhythm = page.locator('.desktop-ops-rhythm')
  const strategyCard = page.locator('.desktop-ops-strategy-card')

  const viewport1440 = { x: 0, y: 0, width: 1440, height: 900 }
  const frameBox = await expectBox(frame, '账号运营页面框架')
  expectWithin(frameBox, viewport1440, '账号运营页面框架')
  const sections: Array<[string, Locator]> = [
    ['页面标题', heading],
    ['页面说明', desc],
    ['功能页签', tabs],
    ['运营双栏', layout],
    ['运营主栏', main],
    ['创作节奏栏', aside],
    ['内容节奏卡', rhythm],
    ['运营方案卡', strategyCard],
  ]
  for (const [label, locator] of sections) {
    const box = await expectBox(locator, label)
    expectWithin(box, frameBox, label)
  }

  const headingBox = await expectBox(heading, '页面标题')
  const descBox = await expectBox(desc, '页面说明')
  const tabsBox = await expectBox(tabs, '功能页签')
  const layoutBox = await expectBox(layout, '运营双栏')
  const mainBox = await expectBox(main, '运营主栏')
  const asideBox = await expectBox(aside, '创作节奏栏')
  const rhythmBox = await expectBox(rhythm, '内容节奏卡')
  const strategyBox = await expectBox(strategyCard, '运营方案卡')
  expect(Math.abs(headingBox.x - descBox.x), '标题与说明左对齐').toBeLessThanOrEqual(1)
  expect(headingBox.y + headingBox.height, '标题在说明上方').toBeLessThanOrEqual(descBox.y + 1)
  expect(descBox.y + descBox.height, '说明在页签上方').toBeLessThanOrEqual(tabsBox.y + 1)
  expect(Math.abs(tabsBox.x - layoutBox.x), '页签与双栏左对齐').toBeLessThanOrEqual(1)
  expect(tabsBox.y + tabsBox.height, '页签在双栏上方').toBeLessThanOrEqual(layoutBox.y + 1)
  expect(mainBox.x + mainBox.width, '主栏与节奏栏不重叠').toBeLessThanOrEqual(asideBox.x + 1)
  expect(mainBox.width, '主栏应为主区').toBeGreaterThan(asideBox.width)
  expect(Math.abs(mainBox.y - asideBox.y), '双栏同顶').toBeLessThanOrEqual(1)
  expectNoOverlap(mainBox, asideBox, '运营主栏/创作节奏栏')
  expectWithin(mainBox, layoutBox, '运营主栏')
  expectWithin(asideBox, layoutBox, '创作节奏栏')
  expectWithin(rhythmBox, asideBox, '内容节奏卡')
  expectWithin(strategyBox, mainBox, '运营方案卡')
  expect(Math.abs(rhythmBox.width - asideBox.width), '内容节奏卡铺满侧栏').toBeLessThanOrEqual(1)
  expect(Math.abs(strategyBox.width - mainBox.width), '运营方案卡铺满主栏').toBeLessThanOrEqual(1)
  await expectBefore(heading, desc, '标题位于说明之前')
  await expectBefore(desc, tabs, '说明位于页签之前')
  await expectBefore(tabs, layout, '页签位于双栏之前')
  await expectBefore(main, aside, '主栏位于节奏栏之前')
  await expect(tabs.getByRole('tab')).toHaveCount(6)

  async function expectOpsNarrowLayout(width: number, height: number) {
    await page.setViewportSize({ width, height })
    await settleLayout(page)
    await expectNoHorizontalOverflow(page, `账号运营 ${width}px`)
    const viewport = { x: 0, y: 0, width, height }
    const narrowFrame = await expectBox(frame, `账号运营页面框架 ${width}px`)
    expectWithin(narrowFrame, viewport, `账号运营页面框架 ${width}px`)
    const narrowTabs = await expectBox(tabs, `功能页签 ${width}px`)
    const narrowLayout = await expectBox(layout, `运营双栏 ${width}px`)
    const narrowMain = await expectBox(main, `运营主栏 ${width}px`)
    const narrowAside = await expectBox(aside, `创作节奏栏 ${width}px`)
    expectWithin(narrowLayout, narrowFrame, `运营双栏 ${width}px`)
    expect(narrowTabs.y + narrowTabs.height, `页签在双栏上方 ${width}px`).toBeLessThanOrEqual(narrowLayout.y + 1)
    if (width <= 1050) {
      // P08 §3.3 / §11.1-1：960 / 1024 单列，aside 下沉且最大 480px。
      const columns = await layout.evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').filter(Boolean).length)
      expect(columns, `运营双栏单列 ${width}px`).toBe(1)
      expect(narrowAside.y, `节奏栏下沉 ${width}px`).toBeGreaterThanOrEqual(narrowMain.y + narrowMain.height - 1)
      expect(narrowAside.width, `节奏栏最大 480px ${width}px`).toBeLessThanOrEqual(481)
      expectWithin(narrowAside, narrowLayout, `创作节奏栏单列 ${width}px`)
    } else {
      expect(narrowMain.x + narrowMain.width, `主栏与节奏栏不重叠 ${width}px`).toBeLessThanOrEqual(narrowAside.x + 1)
      expect(narrowMain.width, `主栏应为主区 ${width}px`).toBeGreaterThan(narrowAside.width)
      expectNoOverlap(narrowMain, narrowAside, `运营主栏/创作节奏栏 ${width}px`)
    }
    await expect(strategyCard).toBeVisible()
    await expect(rhythm).toBeVisible()
  }

  await expectOpsNarrowLayout(960, 640)
  await expectOpsNarrowLayout(1024, 768)
  await page.setViewportSize({ width: 1440, height: 900 })
  await settleLayout(page)

  await page.screenshot({ path: resolve(process.cwd(), '../output/playwright/desktop-creative/qa-2026-10-17/screenshots/operations-layout-after.png') })
  await expect(tabs.getByRole('tab')).toHaveCount(6)
  await expect(page.getByRole('heading', { name: '当前方案 · 第 1 版', exact: true })).toBeVisible()
  for (let index = 0; index < 3; index++) {
    const row = page.locator('.desktop-strategy-row').nth(index)
    const detailButton = row.getByRole('button')
    await detailButton.click()
    await expect(detailButton).toHaveAttribute('aria-expanded', 'true')
    await expect(row.locator('.desktop-strategy-detail')).toBeVisible()
    await row.getByRole('button', { name: '收起' }).click()
    await expect(row.locator('.desktop-strategy-detail')).toHaveCount(0)
  }
  await page.getByRole('button', { name: '调整当前方案' }).click()
  await expect(page.getByLabel('调整意见（可选）')).toBeVisible()
  await page.getByRole('button', { name: '取消' }).click()
  await page.getByRole('button', { name: '查看启用与历史' }).click()
  await expect(page.getByText(/v1 · 使用中/)).toBeVisible()
  await page.getByRole('button', { name: '版本历史' }).click()
  await expect(page.getByText(/v1 · 使用中/)).toBeVisible()
  // P08 §11.1-9：历史视图默认选中 v1，右侧详情不应空白。
  await expect(page.getByTestId('strategy-version-summary')).toBeVisible()
  await page.getByRole('button', { name: '起号问卷' }).click()
  for (const [label, expected] of [
    ['内容大纲', '未来四周'], ['热点参考', '热点采集未开启'], ['对标参考', '对标参考'],
    ['每日推荐', '今日推荐'], ['推荐统计', '近 30 天推荐采用情况'],
  ]) {
    await tabs.getByRole('tab', { name: label }).click()
    await expect(page.getByTestId('desktop-ops-main')).toContainText(expected)
  }
  await page.getByRole('link', { name: /查看内容日历/ }).click()
  await expect(page).toHaveURL(new RegExp(`/a/${account.id}/calendar$`))
  await expect(page.getByTestId('desktop-calendar-layout')).toBeVisible()
})
