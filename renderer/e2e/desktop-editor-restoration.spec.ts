import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { api, createOutline, registerAccount } from './support'

async function enableElectronPresentation(page: Page) {
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
  })
}

test('W01 编辑器逐项复核并对齐设计稿', async ({ page }) => {
  test.setTimeout(120_000)
  const account = await registerAccount(page, '长图文', 'wechat_mp')
  await enableElectronPresentation(page)
  const workId = await createOutline(page)
  let work = await api(page, 'GET', `/works/${workId}`)
  const headings = ['从忙碌中停一下', '给重要的事留白', '把选择权拿回来', '从今天的小事开始']
  const outline = work.outline.slice(0, headings.length).map((item: { heading: string; key_point: string }, index: number) => ({
    ...item, heading: headings[index], key_point: ['辨认值得投入的事', '为重要的事留出不被打断的时间', '从日程安排转回主动选择', '从一个小行动开始'][index],
  }))
  work = await api(page, 'PATCH', `/works/${workId}`, {
    title: '把时间留给真正重要的事', viewpoint: '时间管理的起点，是先确认什么对自己真正重要。', base_revision: work.revision,
  })
  await api(page, 'PUT', `/works/${workId}/outline`, { items: outline, confirm: true, base_revision: work.revision })
  work = await api(page, 'GET', `/works/${workId}`)
  for (const section of work.sections.slice(headings.length)) await api(page, 'DELETE', `/sections/${section.id}`)
  work = await api(page, 'GET', `/works/${workId}`)
  const paragraphs = [
    '我们总是习惯把日程填满，仿佛每一段空白都需要一个解释。可当一天结束，真正让人记住的，往往并不是完成了多少项待办。\n\n上周，我试着把每天最清醒的一小时留给写作。没有打开消息列表，也没有先处理那些看上去紧急的小事。变化比我预想得更简单：我开始重新拥有一段完整的思考。\n\n安排时间之前，也许可以先问自己：这件事，真的值得占据今天吗？',
    '留白并不是浪费。它是一种选择：为真正值得投入的事，预留一段不被打断的时间。',
    '当日程排得很满时，我会停下来问自己：这些安排里，哪一件是我主动选择的？',
  ]
  for (const [index, section] of work.sections.entries()) {
    if (paragraphs[index]) await api(page, 'PATCH', `/sections/${section.id}`, { content_md: paragraphs[index], base_revision: section.revision })
  }

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/works/${workId}`)
  await expect(page.locator('html')).toHaveAttribute('data-presentation', 'ops-creative-desktop')
  await expect(page.getByTestId('desktop-editor-layout')).toBeVisible()
  await expect(page.getByTestId('desktop-editor-tools')).toBeVisible()
  const firstSection = page.locator('#step-sections > div[id^="sec-"]').first()
  await firstSection.locator('.desktop-section-heading > span').first().click()
  await expect(firstSection).toHaveClass(/desktop-active/)
  await expect.poll(() => firstSection.evaluate((element) => {
    const style = getComputedStyle(element)
    return `${style.borderTopWidth}|${style.borderRadius}|${style.borderTopStyle}`
  // W01 v1.4：段落卡恢复 1px 边框与 10px 圆角，不再沿用 2026-10-16 的扁平样式。
  })).toBe('1px|10px|solid')

  await firstSection.locator('.desktop-section-rewrite').click()
  await expect(firstSection.getByRole('button', { name: '放弃', exact: true })).toBeVisible()
  await firstSection.getByRole('button', { name: '放弃', exact: true }).click()
  await expect(firstSection.locator('.desktop-section-reference')).toBeVisible()
  await page.locator('.desktop-editor-content').evaluate((element) => { element.scrollTop = 0 })
  await page.locator('.desktop-workbar').evaluate((element) => {
    for (let parent = element.parentElement; parent; parent = parent.parentElement) parent.scrollTop = 0
    window.scrollTo(0, 0)
  })

  const screenshotDir = resolve(process.cwd(), '../output/playwright/desktop-creative/qa-2026-10-17/screenshots')
  await mkdir(screenshotDir, { recursive: true })
  await page.screenshot({ path: resolve(screenshotDir, 'editor-layout-after.png'), fullPage: false })
  const productGeometry = await page.evaluate(() => {
    const box = (selector: string) => {
      const element = document.querySelector(selector)
      if (!element) return null
      const { x, y, width, height } = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      return { x, y, width, height, marginBlockStart: style.marginBlockStart, marginTop: style.marginTop, paddingTop: style.paddingTop, paddingBottom: style.paddingBottom }
    }
    return Object.fromEntries([
      ['workbar', '.desktop-workbar'], ['layout', '.desktop-editor-layout'], ['steps', '.desktop-editor-steps'],
      ['content', '.desktop-editor-content'], ['paper', '.desktop-editor-paper'], ['tools', '.desktop-editor-tools'],
      ['title', '#step-title input'], ['titleCard', '#step-title'], ['titleInner', '#step-title > .space-y-4'], ['titleField', '#step-title .desktop-title-main'],
      ['titleDetails', '#step-title details'], ['rulePreview', '#step-title [data-testid="title-rule-preview"]'],
      ['viewpointCard', '#step-viewpoint'], ['viewpoint', '.desktop-viewpoint-line'],
      ['sectionList', '#step-sections > div[id^="sec-"]:nth-child(2)'], ['sectionGroup', '.desktop-editor-paper .group\\/sec'],
      ['sectionHeading', '.desktop-editor-paper .group\\/sec input'], ['sectionHeader', '.desktop-editor-paper .group\\/sec > div:nth-child(2)'],
      ['sectionContent', '.desktop-editor-paper .group\\/sec > div:nth-child(4)'],
      ['sectionEditor', '.desktop-editor-paper .group\\/sec .ProseMirror'],
      ['paragraph', '.ProseMirror p:first-child'], ['sectionLastParagraph', '.desktop-editor-paper .group\\/sec .ProseMirror p:last-child'],
      ['sectionActions', '.desktop-editor-paper .desktop-section-actions'], ['sectionFooter', '.desktop-editor-paper .desktop-section-footer'],
      ['sectionReference', '.desktop-editor-paper .desktop-section-reference'],
      ['sectionToolbar', '.rich-editor-toolbar'],
    ].map(([name, selector]) => [name, box(selector)]))
  })
  // 2026-11-02 布局整理：workbar 顶边 39 → 47。W00 起发布进度与平台行并入 workbar，
  // 高度不再固定 92px；这里锁顶边，并按区间锁住“进度条 + 平台行”的体量。
  expect(productGeometry.workbar?.y).toBe(52)
  expect(productGeometry.workbar?.height).toBeGreaterThan(180)
  expect(productGeometry.workbar?.height).toBeLessThan(240)
  expect(productGeometry.steps?.height).toBeCloseTo(productGeometry.content?.height ?? 0, 0)
  expect(productGeometry.content?.height).toBeCloseTo(productGeometry.tools?.height ?? 0, 0)

  // W01 v1.4 设计锁：232px 创作栏 / 1fr 纸面 / 332px 作品工具，纸面白卡 12px 圆角，
  // 段落独立卡（头/正文/工具条），标题 meta+动作行，大纲摘要。旧版扁平纸面的原型对照已退役。
  const w01 = await page.evaluate(() => {
    const box = (selector: string) => {
      const element = document.querySelector(selector)
      if (!element) return null
      const { x, y, width, height } = element.getBoundingClientRect()
      return { x, y, width, height }
    }
    const style = (selector: string) => {
      const element = document.querySelector(selector)
      return element ? getComputedStyle(element) : null
    }
    const section = document.querySelector('.desktop-editor-paper .group\\/sec')
    const sectionStyle = section ? getComputedStyle(section) : null
    const header = section?.querySelector('.desktop-section-heading')
    const footer = section?.querySelector('.desktop-section-footer')
    const body = section?.querySelector('.desktop-section-body .ProseMirror')
    return {
      steps: box('.desktop-editor-steps'), tools: box('.desktop-editor-tools'), content: box('.desktop-editor-content'),
      paper: box('.desktop-editor-paper'), layoutGap: style('.desktop-editor-layout')?.columnGap,
      paperPadding: style('.desktop-editor-paper')?.padding,
      paperRadius: style('.desktop-editor-paper')?.borderRadius,
      paperBorder: style('.desktop-editor-paper')?.borderTopWidth,
      paperShadow: style('.desktop-editor-paper')?.boxShadow,
      titleFontSize: style('#step-title input')?.fontSize,
      titleFontFamily: style('#step-title input')?.fontFamily,
      titleMeta: box('#step-title .desktop-title-meta'),
      titleActions: box('#step-title .desktop-title-actions'),
      outline: box('.desktop-outline-summary'),
      outlineDisplay: style('.desktop-outline-summary')?.display,
      publishCount: document.querySelectorAll('[data-testid="publish-manifest-panel"]').length,
      sectionBorder: sectionStyle?.borderTopWidth, sectionRadius: sectionStyle?.borderRadius,
      headerDisplay: header ? getComputedStyle(header).display : null,
      footerDisplay: footer ? getComputedStyle(footer).display : null,
      bodyFontSize: body ? getComputedStyle(body).fontSize : null,
      bodyLineHeight: body ? getComputedStyle(body).lineHeight : null,
      toolbarDisplay: style('.desktop-editor-paper .rich-editor-toolbar')?.display,
    }
  })
  expect(w01.steps?.width, '创作栏宽度').toBeCloseTo(232, 0)
  expect(w01.tools?.width, '作品工具栏宽度').toBeCloseTo(332, 0)
  expect(w01.layoutGap, '三栏 gap').toBe('18px')
  expect(w01.content?.width, '纸面列与内容列同宽').toBeGreaterThan(0)
  expect(w01.paper?.width, '纸面宽度').toBeCloseTo(w01.content?.width ?? 0, 0)
  expect(w01.paperPadding, '纸面内边距 16/22/22').toBe('16px 22px 22px')
  expect(w01.paperRadius, '纸面 12px 圆角').toBe('12px')
  expect(w01.paperBorder, '纸面无外框').toBe('0px')
  expect(w01.paperShadow, '纸面使用设计卡片阴影').not.toBe('none')
  expect(w01.titleFontSize, '标题 27px').toBe('27px')
  expect(w01.titleFontFamily, '标题使用衬线标题字体').toContain('serif')
  expect(w01.titleMeta?.height ?? 0, '标题 meta 行').toBeGreaterThan(10)
  expect(w01.titleActions?.height ?? 0, '标题动作行').toBeGreaterThan(20)
  expect(w01.outlineDisplay, 'H-03 大纲摘要').toBe('flex')
  expect(w01.outline?.height ?? 0, 'H-03 大纲摘要高度').toBeGreaterThan(24)
  expect(w01.publishCount, 'W01 编辑器不常驻发布分区').toBe(0)
  expect(w01.sectionBorder, '段落卡 1px 边框').toBe('1px')
  expect(w01.sectionRadius, '段落卡 10px 圆角').toBe('10px')
  expect(w01.headerDisplay, '段落头可见').toBe('flex')
  expect(w01.footerDisplay, '段落工具条可见').toBe('flex')
  expect(w01.bodyFontSize, '段落正文 13px').toBe('13px')
  expect(parseFloat(w01.bodyLineHeight ?? '0'), '段落正文 1.9 行高').toBeGreaterThan(24)
  expect(w01.toolbarDisplay, '桌面段落不常驻格式工具条').toBe('none')
  await expect(page.locator('.desktop-editor-paper .group\\/sec').first()).toHaveClass(/desktop-active/)

  await expect(page.locator('.rich-editor-toolbar').first()).toBeHidden()
  await firstSection.locator('.desktop-section-more').click()
  await page.getByRole('menuitem', { name: '段落历史' }).click()
  await expect(page.getByRole('heading', { name: /段落历史 ·/ })).toBeVisible()
  await page.getByRole('button', { name: '关闭' }).last().click()

  await page.getByTestId('desktop-editor-steps').getByRole('link', { name: /核心观点/ }).click()
  await expect(page.locator('#step-viewpoint')).toBeInViewport()
  await page.getByTestId('desktop-editor-steps').getByRole('link', { name: /大纲/ }).click()
  await expect(page.getByRole('dialog').getByRole('heading', { name: '已确认大纲' })).toBeVisible()
  await page.keyboard.press('Escape')
  await page.getByTestId('desktop-editor-steps').getByRole('button', { name: /给重要的事留白/ }).click()
  await expect(page.locator('#step-sections > div[id^="sec-"]').nth(1)).toBeInViewport()
  await expect(page.locator('.desktop-editor-paper .group\\/sec').nth(1)).toHaveClass(/desktop-active/)
  const viewpointProperties = page.getByTestId('desktop-editor-steps').getByRole('button', { name: '作品属性与关系' })
  await viewpointProperties.click()
  await expect(page.getByRole('dialog').getByRole('button', { name: '选择素材' })).toBeVisible()
  await page.keyboard.press('Escape')

  const title = page.locator('#step-title input').first()
  await title.fill('把重要的时间留给自己')
  const titleSaved = page.waitForResponse((response) => response.url().endsWith(`/api/v1/works/${workId}`) && response.request().method() === 'PATCH')
  await title.blur()
  await titleSaved
  await expect.poll(async () => (await api(page, 'GET', `/works/${workId}`)).title).toBe('把重要的时间留给自己')

  const tools = page.getByTestId('desktop-editor-tools')
  // 2026-11-02 布局整理（D-160）：右栏入口拆成一级/二级两排 tablist，语义从 button 改为 tab（配对 tabpanel）。
  for (const label of ['副驾驶', '待核实', '通读', '体检', '批注', '动态', '素材']) {
    const tab = tools.getByRole('tab', { name: new RegExp(label) }).first()
    await tab.click()
    await expect(tab).toHaveAttribute('aria-selected', 'true')
  }

  await page.locator('.desktop-work-more').click()
  await page.getByRole('menuitem', { name: '口述 / 要点扩写' }).click()
  await expect(page.getByRole('heading', { name: '要点整理成稿' })).toBeVisible()
  await page.getByLabel('要点或口述转写').fill('先暂停一下，想清楚什么重要。')
  await expect(page.getByRole('button', { name: '生成初稿' })).toBeEnabled()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('heading', { name: '要点整理成稿' })).toBeHidden()
  const titleProperties = page.getByTestId('desktop-editor-steps').getByRole('button', { name: '标题、摘要与配图' })
  await titleProperties.click()
  await expect(page.locator('#step-title').getByText('摘要', { exact: true })).toBeVisible()
  await titleProperties.click()

  await page.getByRole('button', { name: '打开版本历史', exact: true }).click()
  await expect(page.getByRole('heading', { name: '版本历史' })).toBeVisible()
  await page.getByRole('button', { name: '保存当前版本' }).click()
  // 版本历史按最新在前排列；首行即本次保存产生的版本，历史行同样带"手动保存"徽标。
  await expect(page.getByText('手动保存', { exact: true }).first()).toBeVisible()
  await page.getByRole('button', { name: '关闭' }).last().click()
  await expect(page.getByRole('heading', { name: '版本历史' })).toBeHidden()

  const focus = page.getByRole('button', { name: '专注模式（F11）' })
  await focus.click()
  await expect(page.getByText('专注模式 · F11 退出')).toBeVisible()
  await page.getByRole('button', { name: '专注模式（F11）' }).click()
  await expect(page.getByTestId('desktop-editor-tools')).toBeVisible()

  const emptyDraft = page.locator('#step-sections > div[id^="sec-"]').nth(3)
  // 快速 mock 可能在浏览器断言前结束；先保持请求待处理以复核生成中入口。
  let releaseDraft!: () => void
  const draftGate = new Promise<void>((resolve) => { releaseDraft = resolve })
  await page.route(`**/api/v1/sections/${work.sections[3].id}/draft`, async (route) => {
    await draftGate
    await route.continue()
  })
  try {
    await emptyDraft.getByRole('button', { name: '起草本段' }).click()
    await expect(emptyDraft.getByRole('button', { name: '停止生成' })).toBeVisible({ timeout: 10_000 })
  } finally {
    releaseDraft()
  }
  await expect.poll(async () => {
    const fresh = await api(page, 'GET', `/works/${workId}`)
    return fresh.sections[3].content_md.trim().length
  }, { timeout: 30_000 }).toBeGreaterThan(0)
  await expect(page.getByRole('button', { name: /全部起草/ })).toHaveCount(0)
})
