import { resolve } from 'node:path'
import { test, expect } from '@playwright/test'
import { api, registerAccount } from './support'

/**
 * DV2-18 起 P03、DV2-20 起 P05 的视觉验收，改由 .playwright-results/dv2/18-p03、
 * .playwright-results/dv2/20-p05 的三视口截图承担；本文件这两个页面的旧原型 1:1
 * 几何基线（waterline 间距、headerMetrics、layoutDiffs 及 prototype 页面）已退役。
 * 其他页面用例仍保留原有原型基线。
 */

test('Electron 工作台对齐原型并逐项点击主要入口', async ({ page }) => {
  const account = await registerAccount(page)
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
    // 原型几何基线在 64px 折叠左轨下实测（L1：默认 224 带文字，可折叠为 64 图标 rail）。
    localStorage.setItem('ops-desktop-nav', 'collapsed')
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/a/${account.id}`)
  await expect(page.locator('html')).toHaveAttribute('data-presentation', 'ops-creative-desktop')
  await expect(page.getByTestId('desktop-dashboard')).toBeVisible()
  // 设计基准是“公众号常态”，首启引导不在基准内；收起后再量布局，
  // 否则零作品账号会多出 3 步卡，把后续网格整体下移。
  const onboardingDismiss = page.getByRole('button', { name: '收起首启引导' })
  if (await onboardingDismiss.count()) await onboardingDismiss.click()

  // 数值来自 docs/design/desktop-v2/pages/P02-工作台-Dashboard.html：隐藏证明画布的
  // spec-bar 后，在 38px 标题栏 + 64px 左轨的真实壳层里逐锚点实测。设计稿被 .gitignore
  // 排除，CI 不会带上 HTML，因此把设计基准固化为常量，避免测试依赖未跟踪文件。
  type LayoutBox = { x: number; y?: number; width: number; height?: number }
  const selectors = ['.creative-welcome', '.creative-main-grid', '.creation-feature', '.today-panel', '.creative-right']
  const layoutCases: Array<{ width: number; height: number; boxes: Record<string, LayoutBox> }> = [
    {
      width: 1440,
      height: 900,
      boxes: {
        '.creative-welcome': { x: 86, y: 56, width: 1332, height: 56.5 },
        '.creative-main-grid': { x: 86, y: 128.5, width: 1332 },
        '.creation-feature': { x: 86, y: 128.5, width: 877.3, height: 164.8 },
        '.today-panel': { x: 979.3, y: 128.5, width: 438.7 },
        '.creative-right': { x: 979.3, y: 128.5, width: 438.7 },
      },
    },
    {
      width: 1280,
      height: 800,
      boxes: {
        '.creative-welcome': { x: 86, y: 56, width: 1172, height: 56.5 },
        '.creative-main-grid': { x: 86, y: 128.5, width: 1172 },
        '.creation-feature': { x: 86, y: 128.5, width: 770.7, height: 164.8 },
        '.today-panel': { x: 872.7, y: 128.5, width: 385.3 },
        '.creative-right': { x: 872.7, y: 128.5, width: 385.3 },
      },
    },
    {
      width: 960,
      height: 720,
      boxes: {
        '.creative-welcome': { x: 86, y: 56, width: 852, height: 56.5 },
        '.creative-main-grid': { x: 86, y: 128.5, width: 852 },
        '.creation-feature': { x: 86, y: 128.5, width: 852 },
        // 960 起右栏移到主栏下方，y 受左侧真实作品数据高度影响，设计稿的
        // populated 状态无法与零作品账号逐像素比较；这里只校验单栏宽度与起点。
        '.today-panel': { x: 86, width: 852 },
        '.creative-right': { x: 86, width: 852 },
      },
    },
  ]

  for (const viewportCase of layoutCases) {
    await page.setViewportSize({ width: viewportCase.width, height: viewportCase.height })
    await page.waitForTimeout(150)
    for (const selector of selectors) {
      const actual = await page.locator(selector).evaluate((element) => {
        const rect = element.getBoundingClientRect()
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      })
      const expected = viewportCase.boxes[selector]
      expect(Math.abs(actual.x - expected.x), `${viewportCase.width} ${selector} horizontal position`).toBeLessThanOrEqual(2)
      expect(Math.abs(actual.width - expected.width), `${viewportCase.width} ${selector} width`).toBeLessThanOrEqual(2)
      if (expected.y !== undefined) {
        expect(Math.abs(actual.y - expected.y), `${viewportCase.width} ${selector} vertical position`).toBeLessThanOrEqual(2)
      }
      if (expected.height !== undefined) {
        expect(Math.abs(actual.height - expected.height), `${viewportCase.width} ${selector} height`).toBeLessThanOrEqual(2)
      }
    }
    await page.screenshot({ path: resolve(process.cwd(), `../output/playwright/desktop-creative/qa-2026-10-17/screenshots/dashboard-layout-${viewportCase.width}.png`) })
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.waitForTimeout(150)

  await expect(page.getByRole('button', { name: '新建作品', exact: true }).first()).toBeVisible()
  await page.getByRole('button', { name: /记下一条灵感/ }).click()
  const collectDialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '随手记' }) })
  await expect(collectDialog).toBeVisible()
  await collectDialog.getByRole('button', { name: '取消' }).click()
  await page.getByTestId('desktop-home-extras').locator('summary').first().click()
  await expect(page.getByTestId('desktop-first-value-disclosure')).toBeVisible()
  await page.getByTestId('desktop-first-value-disclosure').locator('summary').click()
  await expect(page.getByRole('heading', { name: '从第一篇作品开始' })).toBeVisible()
  await page.getByTestId('desktop-first-value-disclosure').locator('summary').click()
})

test('Electron 选题池对齐原型并逐项点击筛选入口', async ({ page }) => {
  const account = await registerAccount(page)
  await api(page, 'POST', `/accounts/${account.id}/topics`, { title: '把空白时间留给自己', angle: '从每天留一段不被安排的时间开始。' })
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  const topicRequests: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname === `/api/v1/accounts/${account.id}/topics`) topicRequests.push(request.url())
  })
  await page.goto(`/a/${account.id}/topics`)
  await expect(page.getByTestId('desktop-topics-layout')).toBeVisible()
  const waterline = page.getByTestId('topic-stock-waterline')
  await expect(waterline).toBeVisible()
  await page.locator('.desktop-topics-page').evaluate(async (element) => {
    await Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished))
  })
  await expect(page.locator('.desktop-topic-tabs .tabular-nums')).toHaveCount(1)
  const hotButton = page.getByRole('button', { name: '热点选题' })
  await expect(hotButton).toBeVisible()
  await hotButton.click()
  await expect(page.getByRole('heading', { name: '热点选题' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('heading', { name: '热点选题' })).toBeHidden()

  const activeTabShadow = await page.locator('.desktop-topic-tabs button.bg-white').evaluate((element) => getComputedStyle(element).boxShadow)
  expect(activeTabShadow).not.toContain('117, 88, 190')
  expect(activeTabShadow).not.toContain('87, 64, 131')

  const search = page.getByRole('textbox', { name: '搜索选题' })
  await search.fill('空白时间')
  await expect(page.getByRole('button', { name: '把空白时间留给自己' })).toBeVisible()
  await page.getByRole('button', { name: '把空白时间留给自己' }).click()
  await expect(page.getByTestId('desktop-topic-details')).toContainText('把空白时间留给自己')
  for (const selector of ['.desktop-topic-tabs .tabular-nums', '.desktop-topic-row-footer > span', '.desktop-topic-eyebrow', '.desktop-topic-detail-hint']) {
    const fontSize = await page.locator(selector).first().evaluate((element) => Number.parseFloat(getComputedStyle(element).fontSize))
    expect(fontSize, `${selector} 字号`).toBeGreaterThanOrEqual(12)
  }
  await search.fill('不匹配的关键词')
  await expect(page.getByTestId('desktop-topic-list')).toContainText('没有符合筛选条件的选题')
  await search.fill('')

  const source = page.getByLabel('选题来源')
  await expect(source.locator('option')).toHaveCount(8)
  await expect(source.locator('option[value="inbox"]')).toHaveText('收件箱')
  await expect(source.locator('option[value="plan"]')).toHaveText('运营大纲')
  await source.selectOption('manual')
  await expect(page.getByTestId('desktop-topic-list')).toContainText('把空白时间留给自己')
  await source.selectOption('all')
  await page.getByRole('button', { name: /收件箱/ }).click()
  await expect(page.getByTestId('desktop-topic-details')).toContainText('灵感收件箱')
  await expect(page.getByTestId('desktop-topic-details')).toContainText('逐条整理收件箱里的灵感')
  await page.getByRole('button', { name: /待定/ }).click()
  await page.getByRole('button', { name: /已采用/ }).click()
  await expect(page.getByTestId('desktop-topic-list')).toContainText('还没有采用的选题')
  await page.getByRole('button', { name: /待定/ }).click()
  await expect(page.getByTestId('desktop-topic-list')).toContainText('把空白时间留给自己')
  expect(topicRequests.some((url) => url.includes('sort=score'))).toBe(false)
  await page.getByLabel('按评分排序').click()
  await expect.poll(() => topicRequests.some((url) => url.includes('sort=score'))).toBe(true)

  await page.getByRole('button', { name: '添加选题' }).click()
  const addDialog = page.getByRole('dialog')
  await expect(addDialog).toBeVisible()
  await addDialog.getByRole('button', { name: '取消' }).click()
  await expect(addDialog).toBeHidden()
})

test('Electron 日历按原型铺满主区并逐项点击日历控件', async ({ page }) => {
  const account = await registerAccount(page)
  const work = await api(page, 'POST', `/accounts/${account.id}/works`, { title: '排期点击回归作品' })
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/a/${account.id}/calendar`)
  await expect(page.getByTestId('desktop-calendar-layout')).toBeVisible()
  // 功能基线固定到 2026 年 10 月：产品默认锚定真实今天，先回退到该月，
  // 保证 35 格与 2026-10-15 日期弹窗断言不受跨月运行影响。
  const anchorLabel = page.locator('.desktop-calendar-toolbar .font-display').first()
  for (let i = 0; i < 24; i += 1) {
    const anchorText = await anchorLabel.textContent()
    if (anchorText && anchorText.includes('2026 年 10 月')) break
    await page.getByRole('button', { name: '上一页', exact: true }).click()
  }
  await expect(anchorLabel).toContainText('2026 年 10 月')

  expect(await page.getByTestId('desktop-calendar-month-grid').locator(':scope > div').count()).toBe(35)
  const scope = page.getByLabel('日历账号范围')
  await scope.selectOption('all')
  await expect(scope).toHaveValue('all')
  await scope.selectOption('account')
  await expect(scope).toHaveValue('account')
  await page.getByTestId('desktop-calendar-month-grid').locator('[data-date="2026-10-15"]').click()
  const dateDialog = page.getByRole('dialog')
  await expect(dateDialog.getByLabel('计划发布日')).toHaveValue('2026-10-15')
  await dateDialog.getByRole('button', { name: '取消' }).click()
  const currentLabel = await page.getByTestId('desktop-calendar-toolbar').innerText()
  await page.getByRole('button', { name: '下一页' }).click()
  await expect(page.getByTestId('desktop-calendar-toolbar')).not.toHaveText(currentLabel)
  await page.getByRole('button', { name: '回到本月' }).click()
  await page.getByRole('button', { name: '周', exact: true }).click()
  await expect(page.getByTestId('desktop-calendar-month-grid').locator(':scope > div')).toHaveCount(7)
  await page.getByRole('button', { name: '上一页' }).click()
  await page.getByRole('button', { name: '回到本周' }).click()
  await page.getByRole('button', { name: '月', exact: true }).click()

  await page.getByTestId('desktop-calendar-unplanned').getByRole('button', { name: '选择日期排期' }).click()
  const scheduleDialog = page.getByRole('dialog')
  await expect(scheduleDialog).toBeVisible()
  await scheduleDialog.getByRole('button', { name: /选题/ }).click()
  await expect(scheduleDialog).toContainText('没有待排期的选题')
  await scheduleDialog.getByRole('button', { name: /作品/ }).click()
  const dateInput = scheduleDialog.getByLabel('计划发布日')
  await expect(dateInput).toHaveCount(1)
  const tomorrow = new Date()
  tomorrow.setDate(tomorrow.getDate() + 1)
  const plannedDate = `${tomorrow.getFullYear()}-${String(tomorrow.getMonth() + 1).padStart(2, '0')}-${String(tomorrow.getDate()).padStart(2, '0')}`
  await dateInput.fill(plannedDate)
  await scheduleDialog.getByRole('button', { name: '保存排期' }).click()
  await expect.poll(async () => (await api(page, 'GET', `/works/${work.id}`)).planned_date).toBe(plannedDate)
  await expect(page.getByTestId('desktop-calendar-unplanned')).not.toContainText('排期点击回归作品')
  const event = page.getByTestId('desktop-calendar-month-grid').getByRole('link', { name: '排期点击回归作品' })
  await expect(event).toBeVisible()
  await event.click()
  await expect(page).toHaveURL(new RegExp(`/works/${work.id}$`))
})
