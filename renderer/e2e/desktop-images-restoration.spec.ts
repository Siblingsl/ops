import { resolve } from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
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

async function gridColumnCount(locator: Locator): Promise<number> {
  return locator.evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(' ').filter(Boolean).length)
}

test('Electron 图片库按原型布局并逐项点击筛选与详情操作', async ({ page }) => {
  const account = await registerAccount(page)
  const works = await Promise.all([
    api(page, 'POST', `/accounts/${account.id}/works`, { title: '窗边的写作时间' }),
    api(page, 'POST', `/accounts/${account.id}/works`, { title: '留白与日常' }),
  ])
  const assets = Array.from({ length: 8 }, (_, index) => ({
    id: `image-${index + 1}`,
    work_id: works[index % works.length].id,
    mime: 'image/svg+xml',
    width: 1200,
    height: 900,
    bytes: 512,
    position: 0,
    alt_text: ['窗边的写作时间', '安静的一页纸', '留白与日常', '工作台的一角', '给周末的小清单', '一点自己的时间', '清晨的笔记', '选择与节奏'][index],
    url: `/api/v1/assets/image-${index + 1}/file`,
    account_id: account.id,
    account_name: '浏览器验收号',
    work_title: index % 2 === 0 ? '窗边的写作时间' : '留白与日常',
    ai_generated: index === 1 || index === 5,
    created_at: new Date(Date.now() - index * 60_000).toISOString(),
  }))
  const changes: { id: string; body: unknown }[] = []
  await page.route((url) => url.pathname === '/api/v1/assets', async (route) => {
    const query = new URL(route.request().url()).searchParams
    const filtered = assets.filter((asset) =>
      (!query.get('account_id') || query.get('account_id') === asset.account_id)
      && (!query.get('work_id') || query.get('work_id') === asset.work_id)
      && (query.get('ai') === null || String(Number(asset.ai_generated)) === query.get('ai')),
    )
    await route.fulfill({ json: filtered })
  })
  await page.route('**/api/v1/assets/*/file*', (route) => route.fulfill({
    status: 200,
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"><rect width="1200" height="900" fill="#efe8da"/><circle cx="900" cy="230" r="120" fill="#f3cf91"/><path d="M0 650 400 350l260 220 190-160 350 300v190H0z" fill="#7f927c"/></svg>',
  }))
  await page.route((url) => url.pathname.startsWith('/api/v1/assets/') && !url.pathname.endsWith('/file'), async (route) => {
    const pathname = new URL(route.request().url()).pathname
    if (route.request().method() === 'POST' && pathname.endsWith('/alt-suggestion')) {
      await route.fulfill({ json: { suggestion: '一束晨光落在窗边的笔记本上。' } })
      return
    }
    if (route.request().method() === 'PATCH' && pathname.split('/').length === 5) {
      const body = route.request().postDataJSON()
      changes.push({ id: route.request().url().split('/').at(-1)!, body })
      const updated = { ...assets.find((asset) => asset.id === route.request().url().split('/').at(-1)), ...body }
      assets[assets.findIndex((asset) => asset.id === updated.id)] = updated as typeof assets[number]
      await route.fulfill({ json: updated })
      return
    }
    await route.continue()
  })
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/images')
  await expect(page.getByTestId('desktop-image-grid')).toBeVisible()

  // Studio v7 实时不变量：关键分区、分栏顺序与窄窗零溢出直接对生产页面校验。
  const frame = page.getByTestId('desktop-page-frame')
  const heading = page.getByRole('heading', { name: '图片库', exact: true })
  const desc = page.getByText('当前工作区的图片，打开详情即可查看来源、替代文字与复用位置。', { exact: true })
  const toolbar = page.locator('.desktop-image-toolbar')
  const searchRegion = page.locator('.desktop-image-search')
  const searchInput = page.getByTestId('desktop-image-search')
  const workSelect = page.getByLabel('按作品筛选')
  const grid = page.getByTestId('desktop-image-grid')
  const firstCard = grid.locator('> button').first()
  const firstImage = firstCard.locator('img')
  const firstCaption = firstCard.locator('> div')

  const viewport1440 = { x: 0, y: 0, width: 1440, height: 900 }
  const frameBox = await expectBox(frame, '图片库页面框架')
  expectWithin(frameBox, viewport1440, '图片库页面框架')
  const sections: Array<[string, Locator]> = [
    ['页面标题', heading],
    ['页面说明', desc],
    ['图片工具栏', toolbar],
    ['搜索框', searchRegion],
    ['搜索输入', searchInput],
    ['作品筛选', workSelect],
    ['图片网格', grid],
    ['首图', firstImage],
    ['首图说明', firstCaption],
  ]
  for (const [label, locator] of sections) {
    const box = await expectBox(locator, label)
    expectWithin(box, frameBox, label)
  }

  const headingBox = await expectBox(heading, '页面标题')
  const descBox = await expectBox(desc, '页面说明')
  const toolbarBox = await expectBox(toolbar, '图片工具栏')
  const searchBox = await expectBox(searchRegion, '搜索框')
  const searchInputBox = await expectBox(searchInput, '搜索输入')
  const workSelectBox = await expectBox(workSelect, '作品筛选')
  const gridBox = await expectBox(grid, '图片网格')
  const cardBox = await expectBox(firstCard, '首图卡片')
  const imageBox = await expectBox(firstImage, '首图')
  const captionBox = await expectBox(firstCaption, '首图说明')
  expect(Math.abs(headingBox.x - descBox.x), '标题与说明左对齐').toBeLessThanOrEqual(1)
  expect(headingBox.y + headingBox.height, '标题在说明上方').toBeLessThanOrEqual(descBox.y + 1)
  expect(descBox.y + descBox.height, '说明在工具栏上方').toBeLessThanOrEqual(toolbarBox.y + 1)
  expect(Math.abs(toolbarBox.x - gridBox.x), '工具栏与网格左对齐').toBeLessThanOrEqual(1)
  expect(Math.abs(toolbarBox.width - gridBox.width), '工具栏与网格同宽').toBeLessThanOrEqual(1)
  expect(toolbarBox.y + toolbarBox.height, '工具栏在网格上方').toBeLessThanOrEqual(gridBox.y + 1)
  expectWithin(searchInputBox, searchBox, '搜索输入')
  expect(searchBox.x + searchBox.width, '搜索框在作品筛选左侧').toBeLessThanOrEqual(workSelectBox.x + 1)
  expectNoOverlap(searchBox, workSelectBox, '搜索框/作品筛选')
  expect(Math.abs(imageBox.width - cardBox.width), '首图铺满卡片内容区').toBeLessThanOrEqual(2)
  expect(Math.abs(captionBox.width - cardBox.width), '首图说明铺满卡片内容区').toBeLessThanOrEqual(2)
  expect(Math.abs(imageBox.width - captionBox.width), '首图与说明同宽').toBeLessThanOrEqual(1)
  expect(imageBox.y + imageBox.height, '首图说明在图下方').toBeLessThanOrEqual(captionBox.y + 1)
  expectWithin(cardBox, gridBox, '首图卡片')
  await expectBefore(heading, desc, '标题位于说明之前')
  await expectBefore(desc, toolbar, '说明位于工具栏之前')
  await expectBefore(toolbar, grid, '工具栏位于图片网格之前')
  await expectBefore(grid, firstCard, '网格位于首图卡片之前')
  await expectBefore(firstImage, firstCaption, '首图位于说明之前')
  expect(await gridColumnCount(grid), '1440px 图片网格为四列').toBe(4)

  const toolbarStyle = await toolbar.evaluate((element) => {
    const style = getComputedStyle(element)
    return { background: style.backgroundColor, border: style.borderTopWidth, radius: style.borderRadius, shadow: style.boxShadow }
  })
  // Studio v7 的生产基准：图片工具栏贴页面，不再是一张独立卡片。
  expect(toolbarStyle.border, '工具栏无边框').toBe('0px')
  expect(toolbarStyle.radius, '工具栏无卡片圆角').toBe('0px')
  expect(toolbarStyle.shadow, '工具栏无卡片阴影').toBe('none')
  expect(['rgba(0, 0, 0, 0)', 'transparent'], '工具栏不另铺底色').toContain(toolbarStyle.background)

  async function expectImagesNarrowLayout(width: number, height: number, expectedColumns: number) {
    await page.setViewportSize({ width, height })
    await settleLayout(page)
    await expectNoHorizontalOverflow(page, `图片库 ${width}px`)
    const viewport = { x: 0, y: 0, width, height }
    const narrowFrame = await expectBox(frame, `图片库页面框架 ${width}px`)
    expectWithin(narrowFrame, viewport, `图片库页面框架 ${width}px`)
    const narrowHeading = await expectBox(heading, `页面标题 ${width}px`)
    const narrowToolbar = await expectBox(toolbar, `图片工具栏 ${width}px`)
    const narrowSearch = await expectBox(searchRegion, `搜索框 ${width}px`)
    const narrowSelect = await expectBox(workSelect, `作品筛选 ${width}px`)
    const narrowGrid = await expectBox(grid, `图片网格 ${width}px`)
    const narrowCard = await expectBox(firstCard, `首图卡片 ${width}px`)
    expectWithin(narrowHeading, narrowFrame, `页面标题 ${width}px`)
    expectWithin(narrowToolbar, narrowFrame, `图片工具栏 ${width}px`)
    expectWithin(narrowGrid, narrowFrame, `图片网格 ${width}px`)
    expect(narrowToolbar.y + narrowToolbar.height, `工具栏在网格上方 ${width}px`).toBeLessThanOrEqual(narrowGrid.y + 1)
    expect(narrowSearch.x + narrowSearch.width, `搜索框在作品筛选左侧 ${width}px`).toBeLessThanOrEqual(narrowSelect.x + 1)
    expectNoOverlap(narrowSearch, narrowSelect, `搜索框/作品筛选 ${width}px`)
    expect(await gridColumnCount(grid), `${width}px 图片网格列数`).toBe(expectedColumns)
    expectWithin(narrowCard, narrowGrid, `首图卡片 ${width}px`)
  }

  await expectImagesNarrowLayout(960, 640, 3)
  await expectImagesNarrowLayout(1024, 768, 3)
  await page.setViewportSize({ width: 1440, height: 900 })
  await settleLayout(page)

  await page.screenshot({ path: resolve(process.cwd(), '../output/playwright/desktop-creative/qa-2026-10-17/screenshots/images-layout-after.png') })
  await expect(page.locator('.desktop-image-grid > button')).toHaveCount(8)
  await expect(page.getByLabel('按账号筛选')).toHaveCount(0)
  await expect(page.getByLabel('按来源筛选')).toHaveCount(0)
  const search = page.getByRole('textbox', { name: '搜索图片描述' })
  await search.fill('周末的小清单')
  await expect(page.locator('.desktop-image-grid > button')).toHaveCount(1)
  await search.fill('没有这张图')
  await expect(page.getByText('没有符合条件的图片', { exact: true })).toBeVisible()
  await search.fill('')
  await page.getByLabel('按作品筛选').selectOption(works[0].id)
  await expect(page.locator('.desktop-image-grid > button')).toHaveCount(4)
  await page.getByLabel('按作品筛选').selectOption('')

  await page.locator('.desktop-image-grid > button').first().click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: '窗边的写作时间', exact: true })).toBeVisible()
  await dialog.getByLabel('替代文字').fill('一束晨光落在窗边的笔记本上')
  await dialog.getByRole('button', { name: '生成 AI 建议' }).click()
  await expect(dialog.getByLabel('替代文字')).toHaveValue('一束晨光落在窗边的笔记本上。')
  await dialog.getByLabel('替代文字').fill('窗边笔记本上的晨光')
  await dialog.getByRole('button', { name: '保存替代文字' }).click()
  await expect(page.getByText('替代文字已保存', { exact: true })).toBeVisible()
  expect(changes).toEqual([{ id: 'image-1', body: { alt_text: '窗边笔记本上的晨光' } }])
  await dialog.getByRole('link', { name: '打开所在作品' }).click()
  await expect(page).toHaveURL(new RegExp(`/works/${works[0].id}$`))
  await expect(page.getByTestId('desktop-editor-layout')).toBeVisible()
})
