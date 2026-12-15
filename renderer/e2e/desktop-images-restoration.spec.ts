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
  const listRequests: string[] = []
  await page.route((url) => url.pathname === '/api/v1/assets', async (route) => {
    const query = new URL(route.request().url()).searchParams
    listRequests.push(route.request().url())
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
  // DV2-72：作品筛选必须落到服务端 work_id，而不是只在已取回的数据里客户端过滤。
  await expect.poll(() => listRequests.filter((url) => new URL(url).searchParams.get('work_id') === works[0].id).length).toBeGreaterThan(0)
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

// ---------- DV2-72：work_id 服务端筛选、目标标题口径、保存/刷新错误拆分 ----------

type MockLibraryAsset = {
  id: string
  work_id: string
  mime: string
  width: number
  height: number
  bytes: number
  position: number
  alt_text: string
  url: string
  account_id: string
  account_name: string
  work_title: string
  ai_generated: boolean
  created_at: string
}

function mockAsset(accountId: string, work: { id: string; title: string }, id: string, altText: string): MockLibraryAsset {
  return {
    id,
    work_id: work.id,
    mime: 'image/svg+xml',
    width: 1200,
    height: 900,
    bytes: 512,
    position: 0,
    alt_text: altText,
    url: `/api/v1/assets/${id}/file`,
    account_id: accountId,
    account_name: '浏览器验收号',
    work_title: work.title,
    ai_generated: false,
    created_at: new Date().toISOString(),
  }
}

async function mockAssetFiles(page: Page) {
  await page.route('**/api/v1/assets/*/file*', (route) => route.fulfill({
    status: 200,
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="900"><rect width="1200" height="900" fill="#efe8da"/></svg>',
  }))
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
}

test('P07 作品筛选走服务端 work_id，前 300 条之外的作品也能筛出来', async ({ page }) => {
  const account = await registerAccount(page)
  const recent = await api(page, 'POST', `/accounts/${account.id}/works`, { title: '最近的作品' }) as { id: string }
  const older = await api(page, 'POST', `/accounts/${account.id}/works`, { title: '更早的作品' }) as { id: string }
  const recentAssets = Array.from({ length: 300 }, (_, index) => mockAsset(account.id, { id: recent.id, title: '最近的作品' }, `recent-${index + 1}`, `最近的作品第 ${index + 1} 张`))
  const olderAsset = mockAsset(account.id, { id: older.id, title: '更早的作品' }, 'older-1', '更早作品的唯一一张图')
  const requestedWorkIds: Array<string | null> = []
  await page.route((url) => url.pathname === '/api/v1/assets', async (route) => {
    const workId = new URL(route.request().url()).searchParams.get('work_id')
    requestedWorkIds.push(workId)
    if (workId === older.id) {
      await route.fulfill({ json: [olderAsset] })
      return
    }
    await route.fulfill({ json: recentAssets })
  })
  await mockAssetFiles(page)

  await page.goto('/images')
  await expect(page.getByTestId('desktop-image-grid')).toBeVisible()
  // 未筛选时服务端只给了前 300 条，全是「最近的作品」；旧作品一张都不在其中。
  await expect(page.locator('.desktop-image-grid > button')).toHaveCount(300)
  await expect(page.locator('.desktop-image-grid > button').filter({ hasText: '更早的作品' })).toHaveCount(0)
  // DV2-75：下拉来自账号作品列表，不依赖图库数据，所以旧作品仍可选。
  await expect(page.getByLabel('按作品筛选').locator('option', { hasText: '更早的作品' })).toHaveCount(1)

  await page.getByLabel('按作品筛选').selectOption(older.id)
  await expect(page.getByLabel('按作品筛选')).toHaveValue(older.id)
  await expect(page.locator('.desktop-image-grid > button')).toHaveCount(1)
  await expect(page.locator('.desktop-image-grid > button')).toContainText('更早的作品')
  expect(requestedWorkIds).toContain(older.id)
})

test('P07 没有任何图片的作品也能在作品下拉选中并筛出空结果', async ({ page }) => {
  const account = await registerAccount(page)
  const emptyWork = await api(page, 'POST', `/accounts/${account.id}/works`, { title: '零图作品' }) as { id: string }
  await mockAssetFiles(page)

  await page.goto('/images')
  await expect(page.getByLabel('按作品筛选').locator('option', { hasText: '零图作品' })).toHaveCount(1)
  const filtered = page.waitForRequest((request) => new URL(request.url()).pathname === '/api/v1/assets'
    && new URL(request.url()).searchParams.get('work_id') === emptyWork.id)
  await page.getByLabel('按作品筛选').selectOption(emptyWork.id)
  expect((await filtered).method()).toBe('GET')
  await expect(page.getByLabel('按作品筛选')).toHaveValue(emptyWork.id)
  await expect(page.getByText('没有符合条件的图片', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '清除筛选', exact: true })).toBeVisible()
  await expect(page.getByTestId('desktop-image-grid')).toHaveCount(0)
})

test('P07 替代文字保存成功但列表刷新失败时提示已保存而不是保存失败', async ({ page }) => {
  const account = await registerAccount(page)
  const work = await api(page, 'POST', `/accounts/${account.id}/works`, { title: '刷新失败场景' }) as { id: string }
  const asset = mockAsset(account.id, { id: work.id, title: '刷新失败场景' }, 'refresh-1', '原始描述')
  let listCalls = 0
  await page.route((url) => url.pathname === '/api/v1/assets', async (route) => {
    listCalls += 1
    if (listCalls === 1) {
      await route.fulfill({ json: [asset] })
      return
    }
    await route.fulfill({ status: 500, json: { error: { code: 'internal', message: '图库刷新失败' } } })
  })
  await page.route((url) => url.pathname === '/api/v1/assets/refresh-1', async (route) => {
    if (route.request().method() !== 'PATCH') {
      await route.continue()
      return
    }
    await route.fulfill({ json: [{ ...asset, alt_text: '已保存的新描述' }] })
  })
  await mockAssetFiles(page)

  await page.goto('/images')
  await page.locator('.desktop-image-grid > button').first().click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('替代文字').fill('已保存的新描述')
  await dialog.getByRole('button', { name: '保存替代文字', exact: true }).click()

  const savedButStale = page.locator('[data-sonner-toast]').filter({ hasText: '替代文字已保存，但列表刷新失败' })
  await expect(savedButStale).toBeVisible()
  await expect(savedButStale).toContainText('图库刷新失败')
  // 不能把已写库的保存报成失败。
  await expect(page.getByText('替代文字已保存', { exact: true })).toHaveCount(0)
  await expect(dialog.getByLabel('替代文字')).toHaveValue('已保存的新描述')
  await expect(page.getByRole('button', { name: '重试', exact: true })).toBeVisible()
})

test('P07 target_work 标题口径统一，指向当前作品时不再提示可以加入', async ({ page }) => {
  const account = await registerAccount(page)
  const source = await api(page, 'POST', `/accounts/${account.id}/works`, { title: '窗边的写作时间' }) as { id: string }
  const target = await api(page, 'POST', `/accounts/${account.id}/works`, { title: '留白与日常' }) as { id: string }
  const own = mockAsset(account.id, { id: source.id, title: '窗边的写作时间' }, 'target-own', '来源作品的图')
  const other = mockAsset(account.id, { id: target.id, title: '留白与日常' }, 'target-other', '目标作品已有的图')
  const assets = [own, other]
  await page.route((url) => url.pathname === '/api/v1/assets', async (route) => {
    const workId = new URL(route.request().url()).searchParams.get('work_id')
    await route.fulfill({ json: workId ? assets.filter((asset) => asset.work_id === workId) : assets })
  })
  await page.route((url) => url.pathname === `/api/v1/works/${source.id}/assets/reuse`, (route) => route.fulfill({ json: {} }))
  await mockAssetFiles(page)

  // target_work 指向图片自己所在的作品：不再出现「可以加入」，也没有复用按钮。
  await page.goto(`/images?target_work=${source.id}`)
  await page.locator('.desktop-image-grid > button').filter({ hasText: '窗边的写作时间' }).first().click()
  const ownDialog = page.getByRole('dialog')
  await expect(ownDialog.getByTestId('image-source')).toContainText('这就是当前作品里的图片，无需再次加入')
  await expect(ownDialog.getByTestId('image-source')).not.toContainText('可以直接加入')
  await expect(ownDialog.getByTestId('image-reuse-into-work')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(ownDialog).toBeHidden()

  // 跨作品：来源句、按钮、toast 使用同一个目标标题。
  await page.locator('.desktop-image-grid > button').filter({ hasText: '留白与日常' }).first().click()
  const crossDialog = page.getByRole('dialog')
  await expect(crossDialog.getByTestId('image-source')).toContainText('可以直接加入《窗边的写作时间》')
  const reuse = crossDialog.getByTestId('image-reuse-into-work')
  await expect(reuse).toHaveText('加入《窗边的写作时间》')
  await reuse.click()
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: '已加入《窗边的写作时间》的图片' })).toBeVisible()
})

test('P07 作品下拉取满 1200 篇后明示截断，不再请求第 5 页', async ({ page }) => {
  const account = await registerAccount(page)
  let workPageCalls = 0
  await page.route((url) => url.pathname === `/api/v1/accounts/${account.id}/works`, async (route) => {
    const cursor = new URL(route.request().url()).searchParams.get('cursor')
    const pageNo = cursor ? Number(cursor) : 0
    workPageCalls += 1
    const rows = Array.from({ length: 300 }, (_, index) => ({
      id: `truncated-work-${pageNo}-${index}`,
      title: `截断作品 ${pageNo}-${index + 1}`,
    }))
    await route.fulfill({
      json: rows,
      headers: pageNo < 3 ? { 'X-Next-Cursor': String(pageNo + 1) } : {},
    })
  })

  await page.goto('/images')
  const select = page.getByLabel('按作品筛选')
  const hint = page.getByTestId('work-options-truncated')
  await expect(hint).toHaveText('仅显示前 1200 篇，更多作品请用搜索')
  await expect(hint).toBeDisabled()
  await expect(select.locator('option')).toHaveCount(1202)
  expect(workPageCalls).toBe(4)
})

test('P07 作品下拉不足 1200 篇时不显示截断提示', async ({ page }) => {
  const account = await registerAccount(page)
  await page.route((url) => url.pathname === `/api/v1/accounts/${account.id}/works`, (route) => route.fulfill({
    json: [
      { id: 'single-work-1', title: '单页作品一' },
      { id: 'single-work-2', title: '单页作品二' },
      { id: 'single-work-3', title: '单页作品三' },
    ],
  }))

  await page.goto('/images')
  const select = page.getByLabel('按作品筛选')
  await expect(select.locator('option', { hasText: '单页作品三' })).toHaveCount(1)
  await expect(page.getByTestId('work-options-truncated')).toHaveCount(0)
  await expect(select.locator('option')).toHaveCount(4)
})
