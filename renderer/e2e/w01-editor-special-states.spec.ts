import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { createOutline, api, registerAccount } from './support'

const dir = resolve(process.cwd(), '../.playwright-results/w01-special-states')

async function electron(page: Page) {
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
  })
}

async function shot(page: Page, name: string) {
  await mkdir(dir, { recursive: true })
  await page.screenshot({ path: resolve(dir, `${name}.png`) })
}

test('空稿：纸面内双模式、0/5 步骤、H-02 闸门与下段入口', async ({ page }) => {
  test.setTimeout(90_000)
  const account = await registerAccount(page, '长图文', 'wechat_mp')
  await electron(page)
  const work = await api(page, 'POST', `/accounts/${account.id}/works`, { title: '' }) as { id: string; revision: number }
  await api(page, 'PATCH', `/works/${work.id}`, { target_chars: 2400, base_revision: work.revision })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/works/${work.id}`)
  await expect(page.getByTestId('desktop-editor-layout')).toBeVisible()
  await expect(page.getByTestId('desktop-editor-steps').locator('.desktop-steps-count')).toHaveText('0/5')
  // v1.4 空稿：纸面内没有独立标题卡，标题在作品页头直接命名。
  await expect(page.locator('.w00-title-button')).toContainText('未命名作品 · 点击命名')
  await expect(page.locator('.desktop-editor-paper #step-title')).toHaveCount(0)
  await expect(page.locator('.desktop-editor-paper .desktop-empty-start')).toBeVisible()
  await expect(page.locator('.desktop-empty-start [data-testid="editor-writing-mode"]')).toBeVisible()
  await expect(page.getByText('观点卡为空时不能生成大纲或起草')).toBeVisible()
  await expect(page.getByRole('button', { name: '下一段空稿' })).toBeVisible()
  const h03 = page.locator('.desktop-empty-h03')
  await expect(h03).toBeVisible()
  const h03Box = await h03.boundingBox()
  expect(h03Box).not.toBeNull()
  expect((h03Box?.y ?? 0) + (h03Box?.height ?? 0)).toBeLessThanOrEqual(1000)
  await page.waitForTimeout(500)
  await shot(page, 'empty')
})

test('图文卡片：五步左栏、纸面大纲摘要、逐卡缩略图与深色提交入口', async ({ page }) => {
  test.setTimeout(120_000)
  const account = await registerAccount(page, '图文卡片', 'xhs')
  await electron(page)
  const work = await api(page, 'POST', `/accounts/${account.id}/works`, { title: '30 天写作实验：我只留下了 3 个动作' }) as { id: string; revision: number }
  const cardViewpoint = await api(page, 'PATCH', `/works/${work.id}`, { viewpoint: '真正难的不是写作，而是开始前那 5 分钟。', base_revision: work.revision }) as { revision: number }
  await api(page, 'PUT', `/works/${work.id}/outline`, {
    base_revision: cardViewpoint.revision, confirm: true,
    items: ['30 天写作实验', '把目标缩小', '允许停在不完整处', '留下来的三个动作'].map((heading, index) => ({ heading, key_point: ['从目标回到动作', '从 300 字改成 5 分钟', '允许停下来再继续', '打开文档，写一句话'][index] })),
  })
  const cardWork = await api(page, 'GET', `/works/${work.id}`) as { sections: Array<{ id: string; heading: string; revision: number }> }
  const bodies = [
    '30 天里我只做三件事：把目标缩小、把开始变轻、把停止条件写清楚。这不是自律故事，是一次可复用的实验。',
    '从 300 字改成打开文档 5 分钟。完成率从 41% 到 78%，重点不是写得多，而是每天都愿意打开。',
    '写不出来时允许停下来，第二天继续。把「今天必须写完」改成「今天先写五分钟」，反而更容易回来。',
    '打开文档、写一句话、重要时刻停。留下来的不是习惯，是三个动作。',
  ]
  for (const [index, section] of cardWork.sections.entries()) {
    await api(page, 'PATCH', `/sections/${section.id}`, { content_md: bodies[index], base_revision: section.revision })
  }
  for (const section of cardWork.sections.slice(0, 3)) {
    await api(page, 'POST', `/works/${work.id}/cards/${section.id}/generate-image`, { prompt: `${section.heading}：浅灰纸张质感，留白构图` })
  }
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/works/${work.id}`)
  await expect(page.locator('#step-cards')).toBeVisible({ timeout: 20_000 })
  const cardSteps = page.getByTestId('desktop-card-steps')
  await expect(cardSteps.locator('.desktop-steps-count')).toHaveText('3/5')
  await expect(cardSteps.locator('.desktop-step-item')).toHaveCount(5)
  await expect(cardSteps).toContainText('卡片规格')
  await expect(page.getByText('已确认 · H-03')).toBeVisible()
  await expect(page.locator('.desktop-card-editor-paper .desktop-outline-summary')).toBeVisible()
  await expect(page.locator('.desktop-card-row')).toHaveCount(4)
  await expect(page.locator('.desktop-card-thumb').first()).toBeVisible()
  await expect(page.locator('.desktop-card-submit')).toHaveCSS('background-color', 'rgb(20, 26, 38)')
  await page.waitForTimeout(600)
  await shot(page, 'card')
  await page.locator('#step-cards').scrollIntoViewIfNeeded()
  await page.waitForTimeout(350)
  await shot(page, 'card-list')
})

test('漫画：五步左栏、纸面标题与格数、扁平分镜列表、深色提交入口', async ({ page }) => {
  test.setTimeout(120_000)
  const account = await registerAccount(page, '漫画', 'xhs')
  await electron(page)
  await api(page, 'POST', `/accounts/${account.id}/characters`, { name: '小满', appearance: '短发，浅灰色针织衫', personality: '温和，总把目标定得很大', catchphrase: '今天必须写完' })
  await api(page, 'POST', `/accounts/${account.id}/characters`, { name: '阿禾', appearance: '深色卷发，墨绿色外套', personality: '安静，擅长拆小目标', catchphrase: '先写五分钟' })
  const work = await api(page, 'POST', `/accounts/${account.id}/works`, { title: '一个人如何把「开始」变轻：4 格漫画' }) as { id: string; revision: number }
  const comicViewpoint = await api(page, 'PATCH', `/works/${work.id}`, { viewpoint: '真正难的不是写作，而是开始前那 5 分钟。', base_revision: work.revision }) as { revision: number }
  await api(page, 'PUT', `/works/${work.id}/outline`, {
    base_revision: comicViewpoint.revision, confirm: true,
    items: ['凌晨的空文档', '把目标砍成 5 分钟', '写到第三次重复就停', '第 30 天'].map((heading, index) => ({ heading, key_point: ['空白文档像一堵墙', '数字变小，开始变轻', '不逼自己写完', '留下来的不是习惯'][index] })),
  })
  const chars = await api(page, 'GET', `/accounts/${account.id}/characters`) as Array<{ id: string }>
  const panelWork = await api(page, 'GET', `/works/${work.id}`) as { revision: number }
  const generated = await api(page, 'POST', `/works/${work.id}/storyboard/generate`, { panel_count: 4, character_ids: chars.map((c) => c.id), base_revision: panelWork.revision }) as { panels: Array<Record<string, unknown>> }
  const saved = await api(page, 'PUT', `/works/${work.id}/storyboard`, { panels: generated.panels, confirm: true }) as { panels: Array<{ id: string }> }
  for (const panel of saved.panels.slice(0, 3)) {
    await api(page, 'POST', `/panels/${panel.id}/generate-image`, { prompt: '四格漫画分镜，浅米色纸张，黑色线稿' })
  }
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/works/${work.id}`)
  await expect(page.locator('#step-chars')).toBeVisible({ timeout: 20_000 })
  const comicSteps = page.getByTestId('desktop-comic-steps')
  await expect(comicSteps.locator('.desktop-step-item')).toHaveCount(5)
  await expect(comicSteps.locator('.desktop-steps-count')).toHaveText('4/5')
  await expect(comicSteps).toContainText('已生成图片')
  await expect(page.locator('.desktop-comic-paper #comic-head')).toBeVisible()
  await expect(page.locator('#comic-head input[placeholder="漫画标题"]')).toHaveValue('一个人如何把「开始」变轻：4 格漫画')
  await expect(page.locator('#step-storyboard .space-y-3 > div')).toHaveCount(4)
  await expect(page.locator('.desktop-comic-submit')).toHaveCSS('background-color', 'rgb(20, 26, 38)')
  await page.waitForTimeout(600)
  await shot(page, 'comic')
  await page.locator('#step-storyboard').scrollIntoViewIfNeeded()
  await page.waitForTimeout(350)
  await shot(page, 'comic-storyboard')
})

test('八个右栏页签：顺序、分组与激活态', async ({ page }) => {
  test.setTimeout(180_000)
  await registerAccount(page, '长图文', 'wechat_mp')
  await electron(page)
  const id = await createOutline(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/works/${id}`)
  await expect(page.getByTestId('desktop-editor-tools')).toBeVisible()
  const primary = page.locator('[role="tablist"][aria-label="写作"] [role="tab"]')
  const secondary = page.locator('[role="tablist"][aria-label="修改与协作"] [role="tab"]')
  await expect(primary).toHaveCount(3)
  await expect(secondary).toHaveCount(5)
  for (const [name, label, group] of [
    ['materials', '素材', '写作'], ['copilot', '副驾驶', '写作'], ['pending', '待核实', '写作'],
    ['readthrough', '通读', '修改与协作'], ['polish', '体检', '修改与协作'], ['naturalize', '去AI腔', '修改与协作'],
    ['comments', '批注', '修改与协作'], ['activity', '动态', '修改与协作'],
  ] as const) {
    const scoped = (group === '写作' ? primary : secondary).filter({ hasText: new RegExp(`^${label}`) }).first()
    await expect(scoped).toBeVisible()
    await scoped.click()
    await expect(scoped).toHaveAttribute('aria-selected', 'true')
    await page.waitForTimeout(350)
    await shot(page, `sidebar-${name}`)
  }
})

test('观察者只读：页面内横幅、无全局重复横幅、编辑入口不可用', async ({ page, browser, baseURL }) => {
  test.setTimeout(120_000)
  const account = await registerAccount(page, '长图文', 'wechat_mp')
  await electron(page)
  const work = await api(page, 'POST', `/accounts/${account.id}/works`, { title: '观察者只读示例' }) as { id: string; revision: number }
  const readViewpoint = await api(page, 'PATCH', `/works/${work.id}`, { viewpoint: '真正难的不是写作，而是开始前那 5 分钟。', base_revision: work.revision }) as { revision: number }
  await api(page, 'PUT', `/works/${work.id}/outline`, {
    base_revision: readViewpoint.revision, confirm: true,
    items: ['先说结论', '为什么会这样', '我的亲身体验', '具体怎么做'].map((heading, index) => ({ heading, key_point: ['从目标回到动作', '数字变小，开始变轻', '允许停在不完整处', '打开文档，写一句话'][index] })),
  })
  const readOutline = await api(page, 'GET', `/works/${work.id}`) as { sections: Array<{ id: string; revision: number }> }
  const readBodies = [
    '30 天里我只做三件事：把目标缩小、把开始变轻、把停止条件写清楚。',
    '从 300 字改成打开文档 5 分钟。完成率从 41% 到 78%。',
    '写不出来时允许停下来，第二天继续，反而更容易回来。',
    '打开文档、写一句话、重要时刻停。留下来的不是习惯，是三个动作。',
  ]
  for (const [index, section] of readOutline.sections.entries()) {
    await api(page, 'PATCH', `/sections/${section.id}`, { content_md: readBodies[index], base_revision: section.revision })
  }
  const invite = await api(page, 'POST', '/workspaces/current/invites', { role: 'viewer', max_uses: 1 }) as { code: string }
  const viewerContext = await browser.newContext({ baseURL: baseURL! })
  try {
    const joined = await viewerContext.request.post('/api/v1/auth/register', {
      data: { username: `w01-viewer-${Date.now()}`, password: 'local-e2e-password-123', invite_code: invite.code },
    })
    expect(joined.ok()).toBeTruthy()
    const viewer = await viewerContext.newPage()
    await viewer.addInitScript(() => {
      const ua = navigator.userAgent
      Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${ua} Electron/44.8.0` })
    })
    await viewer.setViewportSize({ width: 1440, height: 900 })
    await viewer.goto(`/works/${work.id}`)
    await expect(viewer.getByTestId('desktop-readonly-banner')).toBeVisible({ timeout: 20_000 })
    await expect(viewer.getByTestId('desktop-readonly-banner')).toContainText('你正在以观察者身份查看')
    await expect(viewer.getByTestId('desktop-readonly-banner')).toContainText('不能修改作品')
    await expect(viewer.getByText('当前为观察者：可浏览内容，不能创建、编辑或推送。')).toHaveCount(0)
    await expect(viewer.getByTestId('desktop-editor-layout')).toBeVisible({ timeout: 20_000 })
    await expect(viewer.locator('#step-title input').first()).toBeDisabled()
    await expect(viewer.getByTestId('desktop-editor-bottom')).toHaveCount(0)
    await expect(viewer.getByRole('button', { name: '去检查' })).toHaveCount(0)
    await viewer.waitForTimeout(1200)
    await shot(viewer, 'readonly')
  } finally {
    await viewerContext.close()
  }
})

test('404：独立空页、无作品页头、无重试、复制链接与错误码', async ({ page }) => {
  test.setTimeout(60_000)
  await registerAccount(page, '长图文', 'wechat_mp')
  await electron(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/works/00000000-0000-0000-0000-000000000001')
  const state = page.locator('.work-notfound')
  await expect(state).toBeVisible({ timeout: 20_000 })
  await expect(state.getByRole('heading', { name: '作品不存在或已被删除' })).toBeVisible()
  await expect(state).toContainText('HTTP 404 · work_not_found')
  await expect(state.getByRole('link', { name: '返回作品列表' })).toBeVisible()
  await expect(state.getByRole('button', { name: '复制当前链接' })).toBeVisible()
  await expect(page.getByRole('button', { name: '重试' })).toHaveCount(0)
  await expect(page.getByText('发布进度')).toHaveCount(0)
  await page.waitForTimeout(300)
  await shot(page, 'notfound')
})
