import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test, expect, type Page } from '@playwright/test'
import { api, registerAccount } from './support'

const dir = resolve(process.cwd(), '../.playwright-results/w02')

async function electron(page: Page) {
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
  })
}

async function shot(page: Page, name: string) {
  await mkdir(dir, { recursive: true })
  await page.screenshot({ path: resolve(dir, `${name}.png`), fullPage: true })
}

const bodies = [
  '第一周我几乎没有写出完整段落。后来我把「写 300 字」改成「打开文档 5 分钟」，反而每天都留下了东西。',
  '当天被会议切碎。硬写只会得到一段自己也不想读的文字。允许停在不完整处，第二天接得上。',
  '不是写多少字，而是当出现第三次重复表达时立刻停笔。这个条件比字数目标更有效。',
  '打开文档、写一句真实的话、在重复出现时停下。留下来的不是字数，是动作。',
]

async function seedSource(page: Page, platform: 'xhs' | 'wechat_mp', type: string, title = '29 天写作实验（源稿）') {
  const account = await registerAccount(page, type, platform)
  const source = await api(page, 'POST', `/accounts/${account.id}/works`, { title }) as { id: string; revision: number }
  const viewed = await api(page, 'PATCH', `/works/${source.id}`, { viewpoint: '真正难的不是写作，而是开始前那五分钟。', base_revision: source.revision }) as { revision: number }
  await api(page, 'PUT', `/works/${source.id}/outline`, {
    confirm: true,
    base_revision: viewed.revision,
    items: ['第 1 天：我把目标从 300 字改成 5 分钟', '第 7 天：最难的是删掉「今天必须写完」', '第 14 天：我给自己设了一个停止条件', '第 30 天：留下来的不是习惯，是三个动作'].map((heading) => ({ heading, key_point: heading, material_ids: [] })),
  })
  const outlined = await api(page, 'GET', `/works/${source.id}`) as { sections: Array<{ id: string; revision: number }> }
  for (const [index, section] of outlined.sections.entries()) {
    await api(page, 'PATCH', `/sections/${section.id}`, { content_md: bodies[index], base_revision: section.revision })
  }
  return { account, source }
}

async function deriveAndFill(page: Page, sourceId: string, target: { id: string }, targetFormat?: string) {
  const derived = await api(page, 'POST', `/works/${sourceId}/derive`, { target_account_id: target.id, ...(targetFormat ? { target_content_format: targetFormat } : {}) }) as { id: string }
  const filled = await api(page, 'GET', `/works/${derived.id}`) as { sections: Array<{ id: string; revision: number }> }
  for (const [index, section] of filled.sections.entries()) {
    if (index >= bodies.length) break
    await api(page, 'PATCH', `/sections/${section.id}`, { content_md: bodies[index], base_revision: section.revision })
  }
  return derived
}

async function seedDerived(page: Page, targetPlatform: 'wechat_mp' | 'xhs' | 'toutiao' = 'wechat_mp', targetFormat = '') {
  const sourcePlatform = targetPlatform === 'wechat_mp' ? 'xhs' : 'wechat_mp'
  const { source } = await seedSource(page, sourcePlatform, sourcePlatform === 'xhs' ? '图文笔记' : '长图文')
  await electron(page)
  const target = await api(page, 'POST', '/accounts', {
    platform: targetPlatform,
    name: targetPlatform === 'xhs' ? 'W02 小红书派生号' : targetPlatform === 'toutiao' ? 'W02 头条派生号' : 'W02 公众号派生号',
    content_format: targetFormat || (targetPlatform === 'xhs' ? 'image_note' : targetPlatform === 'toutiao' ? 'micro_post' : 'long_article'),
  }) as { id: string }
  const derived = await deriveAndFill(page, source.id, target, targetPlatform === 'toutiao' ? (targetFormat || 'micro_post') : undefined)
  return { source, target, derived }
}

test('W02 默认双栏对照与设计壳层', async ({ page }) => {
  test.setTimeout(180_000)
  const { derived } = await seedDerived(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/works/${derived.id}/compare`)
  await expect(page.getByTestId('cmp-page')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('cmp-head')).toBeVisible()
  await expect(page.getByTestId('cmp-source-card')).toContainText('源作品（只读）')
  await expect(page.getByTestId('cmp-derived-card')).toContainText('衍生作品（可编辑）')
  await expect(page.getByTestId('cmp-list').locator('.cmp-row')).toHaveCount(4)
  await expect(page.getByTestId('cmp-sticky')).toContainText('正文')
  await expect(page.getByRole('heading', { name: '对照改写', exact: true })).toBeVisible()
  await expect(page.getByText('原文对照 · COMPARE', { exact: true })).toBeVisible()
  await expect(page.getByTestId('publish-manifest-panel')).toHaveCount(0)
  await expect(page.locator('.w00-family')).toHaveCount(0)
  await expect(page.getByText('源稿已更新。衍生作品不会自动重新改写')).toHaveCount(0)
  await shot(page, 'compare-default')
})

test('W02 非派生作品使用独立空态卡', async ({ page }) => {
  test.setTimeout(60_000)
  const account = await registerAccount(page, '长图文', 'wechat_mp')
  await electron(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  const work = await api(page, 'POST', `/accounts/${account.id}/works`, { title: '无源稿作品' }) as { id: string }
  await page.goto(`/works/${work.id}/compare`)
  await expect(page.getByTestId('cmp-no-source')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('cmp-no-source')).toContainText('这篇作品不是派生作品')
  await expect(page.getByTestId('cmp-head')).toHaveCount(0)
  await expect(page.getByTestId('cmp-page')).toContainText('没有可对照的原稿')
  await shot(page, 'compare-no-source')
})

test('W02 源稿更新与源段差异提示', async ({ page }) => {
  test.setTimeout(180_000)
  const { source, derived } = await seedDerived(page)
  const current = await api(page, 'GET', `/works/${source.id}`) as { sections: Array<{ id: string; revision: number }> }
  await api(page, 'PATCH', `/sections/${current.sections[0].id}`, {
    content_md: '第一周我几乎没有写出完整段落。后来我把「写 300 字」改成「先打开文档 5 分钟」，反而每天都留下了东西。',
    base_revision: current.sections[0].revision,
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/works/${derived.id}/compare`)
  await expect(page.getByTestId('cmp-source-updated')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('cmp-source-updated')).toContainText('系统不会自动覆盖派生内容')
  await expect(page.getByTestId('cmp-derived-card')).toContainText('1 段源段已修改')
  await expect(page.getByTestId('cmp-source-cell-0')).toContainText('源段已修改')
  await page.getByRole('button', { name: '查看差异', exact: true }).first().click()
  await expect(page.getByTestId('cmp-diff-pop')).toBeVisible()
  await expect(page.getByTestId('cmp-diff-pop')).toContainText('源段差异')
  await shot(page, 'compare-changed')
})

test('W02 源稿 404 不落成加载失败，5xx 进入错误卡并可重试', async ({ page }) => {
  test.setTimeout(180_000)
  const { source, derived } = await seedDerived(page)
  const sourceURL = `**/api/v1/works/${source.id}`
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.route(sourceURL, (route) => route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ code: 'work_not_found', message: '源作品不存在' }) }))
  await page.goto(`/works/${derived.id}/compare`)
  await expect(page.getByTestId('cmp-source-card')).toContainText('源作品已删除', { timeout: 20_000 })
  await expect(page.getByTestId('cmp-error')).toHaveCount(0)
  await expect(page.getByTestId('cmp-source-cell-0')).toContainText('对应的源段落已删除')
  await shot(page, 'compare-deleted')

  await page.unroute(sourceURL)
  await page.route(sourceURL, (route) => route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ code: 'internal', message: '源稿读取失败' }) }))
  await page.goto(`/works/${derived.id}/compare`)
  await expect(page.getByTestId('cmp-error')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('cmp-error')).toContainText('对照数据加载失败')
  await shot(page, 'compare-error')
  await page.unroute(sourceURL)
  await page.getByRole('button', { name: '重试', exact: true }).click()
  await expect(page.getByTestId('cmp-page')).toContainText('对照改写', { timeout: 20_000 })
  await shot(page, 'compare-error-recovered')
})

test('W02 观察者只读禁用标题、正文与生成', async ({ page, browser }) => {
  test.setTimeout(180_000)
  const { derived } = await seedDerived(page)
  const invite = await api(page, 'POST', '/workspaces/current/invites', { role: 'viewer', max_uses: 1 }) as { code: string }
  const baseURL = test.info().project.use.baseURL
  const viewerContext = await browser.newContext({ baseURL })
  try {
    const joined = await viewerContext.request.post('/api/v1/auth/register', {
      data: { username: `w02-viewer-${Date.now()}`, password: 'local-e2e-password-123', invite_code: invite.code },
    })
    expect(joined.ok()).toBeTruthy()
    const viewer = await viewerContext.newPage()
    await electron(viewer)
    await viewer.setViewportSize({ width: 1440, height: 1000 })
    await viewer.goto(`/works/${derived.id}/compare`)
    await expect(viewer.getByTestId('desktop-readonly-banner')).toBeVisible({ timeout: 20_000 })
    await expect(viewer.getByTestId('cmp-page')).toBeVisible()
    await expect(viewer.locator('.cmp-title-input')).toBeDisabled()
    await expect(viewer.getByRole('button', { name: '去检查' }).first()).toBeDisabled()
    await expect(viewer.getByRole('button', { name: '重新生成本段' }).first()).toBeDisabled()
    await expect(viewer.locator('.cmp-editor-shell [contenteditable="false"]').first()).toBeVisible()
    await expect(viewer.getByTestId('cmp-refs-0')).toHaveCount(0)
    await shot(viewer, 'compare-readonly')
  } finally {
    await viewerContext.close()
  }
})

test('W02 漫画派生使用独立提示，不显示段落对照', async ({ page }) => {
  test.setTimeout(180_000)
  const { derived } = await seedDerived(page)
  await page.route(`**/api/v1/works/${derived.id}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    const json = await response.json()
    json.content_format = 'comic'
    await route.fulfill({ response, json })
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/works/${derived.id}/compare`)
  await expect(page.getByTestId('cmp-comic')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('cmp-comic')).toContainText('漫画派生作品不使用段落对照')
  await expect(page.getByTestId('cmp-head')).toHaveCount(0)
  await shot(page, 'compare-comic')
})

test('W02 小红书派生显示 20 字标题计数与话题输入', async ({ page }) => {
  test.setTimeout(180_000)
  const { derived } = await seedDerived(page, 'xhs', 'image_note')
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/works/${derived.id}/compare`)
  await expect(page.getByTestId('cmp-head')).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('.cmp-title-count')).toContainText('/ 20')
  await expect(page.locator('.cmp-topic-input')).toBeVisible()
  await expect(page.getByTestId('cmp-sticky')).toContainText('建议 1000 字以内')
  await shot(page, 'compare-xhs')
})

test('W02 微头条显示发布标题与内部名称提示', async ({ page }) => {
  test.setTimeout(180_000)
  const { derived } = await seedDerived(page, 'toutiao', 'micro_post')
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/works/${derived.id}/compare`)
  await expect(page.getByTestId('cmp-head')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('cmp-derived-card')).toContainText('发布标题 · 微头条')
  await expect(page.getByTestId('cmp-derived-card')).toContainText('内部名称：')
  await expect(page.locator('.cmp-title-count')).not.toContainText('/')
  await expect(page.locator('.cmp-topic-input')).toBeVisible()
  await shot(page, 'compare-toutiao')
})

test('W02 读取源稿期间显示加载卡', async ({ page }) => {
  test.setTimeout(180_000)
  const { source, derived } = await seedDerived(page)
  const sourceURL = `**/api/v1/works/${source.id}`
  await page.route(sourceURL, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 2200))
    await route.continue()
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/works/${derived.id}/compare`)
  await expect(page.getByTestId('cmp-loading')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('cmp-loading')).toContainText('正在读取源稿与派生段落')
  await shot(page, 'compare-loading')
  await expect(page.getByTestId('cmp-head')).toBeVisible({ timeout: 20_000 })
})

test('W02 重新生成先确认，生成中可继续人工编辑并可停止', async ({ page }) => {
  test.setTimeout(180_000)
  const { derived } = await seedDerived(page)
  const work = await api(page, 'GET', `/works/${derived.id}`) as { sections: Array<{ id: string; revision: number }> }
  let held: any = null
  await page.route(`**/api/v1/sections/${work.sections[0].id}/rewrite`, (route) => { held = route })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/works/${derived.id}/compare`)
  await expect(page.getByTestId('cmp-row-0')).toBeVisible({ timeout: 20_000 })

  await page.getByRole('button', { name: '重新生成本段' }).first().click()
  await expect(page.getByRole('heading', { name: '重新生成本段？' })).toBeVisible()
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await expect(page.getByRole('heading', { name: '重新生成本段？' })).toHaveCount(0)

  await page.getByRole('button', { name: '重新生成本段' }).first().click()
  await page.getByRole('button', { name: '继续生成', exact: true }).click()
  await expect(page.getByTestId('cmp-stream-0')).toBeVisible()
  await expect(page.locator('.cmp-editor-shell [contenteditable="true"]').first()).toBeVisible()
  await expect(page.getByRole('button', { name: '停止生成' })).toBeVisible()
  await shot(page, 'compare-streaming')
  await page.getByRole('button', { name: '停止生成' }).click()
  await expect(page.getByTestId('cmp-stream-0')).toHaveCount(0)
  if (held) await held.abort().catch(() => {})
})

test('W02 AI 生成期间的人工版本不会被静默覆盖', async ({ page }) => {
  test.setTimeout(180_000)
  const { derived } = await seedDerived(page)
  const work = await api(page, 'GET', `/works/${derived.id}`) as { sections: Array<{ id: string; revision: number; content_md: string }> }
  const section = work.sections[0]
  let held: any = null
  await page.route(`**/api/v1/sections/${section.id}/rewrite`, (route) => { held = route })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/works/${derived.id}/compare`)
  await expect(page.getByTestId('cmp-row-0')).toBeVisible({ timeout: 20_000 })

  await page.getByRole('button', { name: '重新生成本段' }).first().click()
  await page.getByRole('button', { name: '继续生成', exact: true }).click()
  await expect(page.getByTestId('cmp-stream-0')).toBeVisible()

  const backend = await api(page, 'PATCH', `/sections/${section.id}`, { content_md: '后台在生成期间保存的人工版本。', base_revision: section.revision }) as { section: { revision: number; content_md: string } }
  const editor = page.locator('.cmp-editor-shell [contenteditable="true"]').first()
  await editor.fill('我本地正在保留的人工版本。')
  const updated = await api(page, 'GET', `/works/${derived.id}`) as { sections: Array<{ id: string; revision: number }> }
  const server = updated.sections[0]
  const payload = { code: 'version_conflict', message: '这段在生成期间被修改过', detail: { server, candidate: 'AI 生成的新版本。', ai_call_id: null, refs: null } }
  await held.fulfill({ status: 200, contentType: 'text/event-stream', body: `event: error\ndata: ${JSON.stringify(payload)}\n\n` })

  await expect(page.getByTestId('cmp-ai-conflict')).toBeVisible()
  await expect(page.getByTestId('cmp-ai-conflict')).toContainText('我本地正在保留的人工版本')
  await expect(page.getByTestId('cmp-ai-conflict')).toContainText('AI 生成的新版本')
  await shot(page, 'compare-ai-conflict')
  await page.getByRole('button', { name: '保留当前内容' }).click()
  await expect(page.getByTestId('cmp-ai-conflict')).toHaveCount(0)
  const after = await api(page, 'GET', `/works/${derived.id}`) as { sections: Array<{ id: string; content_md: string }> }
  expect(after.sections[0].content_md).toContain('我本地正在保留的人工版本')
  expect(backend.section.revision).toBeGreaterThan(section.revision)
})

test('W02 标题保存冲突可保留当前窗口版本', async ({ page }) => {
  test.setTimeout(180_000)
  const { derived } = await seedDerived(page)
  const initial = await api(page, 'GET', `/works/${derived.id}`) as { title: string; revision: number; topics: string[] }
  const server = { ...initial, title: '后台已保存的新标题', revision: initial.revision }
  let first = true
  await page.route(new RegExp(`/api/v1/works/${derived.id}$`), async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue()
    if (first) {
      first = false
      await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'version_conflict', message: '标题已在后台更新', detail: { server } } }) })
      return
    }
    await route.continue()
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/works/${derived.id}/compare`)
  await expect(page.getByTestId('cmp-head')).toBeVisible({ timeout: 20_000 })
  await page.locator('.cmp-title-input').fill('我当前窗口的标题')
  await page.getByRole('button', { name: '去检查' }).first().click()
  await expect(page.getByTestId('cmp-work-conflict')).toBeVisible()
  await expect(page.getByText('标题与话题已在后台更新', { exact: true })).toBeVisible()
  await shot(page, 'compare-work-conflict')
  await page.getByRole('button', { name: '保留我的修改' }).click()
  await expect(page.getByTestId('cmp-work-conflict')).toHaveCount(0)
  const saved = await api(page, 'GET', `/works/${derived.id}`) as { title: string }
  expect(saved.title).toBe('我当前窗口的标题')
})

test('W02 段落保存冲突显示本地与服务端版本', async ({ page }) => {
  test.setTimeout(180_000)
  const { derived } = await seedDerived(page)
  const work = await api(page, 'GET', `/works/${derived.id}`) as { sections: Array<{ id: string; revision: number; content_md: string }> }
  const section = work.sections[0]
  let first = true
  await page.route(`**/api/v1/sections/${section.id}`, async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue()
    if (first) {
      first = false
      await route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: { code: 'version_conflict', message: '这段已在其他地方修改过', detail: { server: { ...section, content_md: '后台保存的段落版本。' } } } }) })
      return
    }
    await route.continue()
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/works/${derived.id}/compare`)
  await expect(page.getByTestId('cmp-row-0')).toBeVisible({ timeout: 20_000 })
  await page.locator('.cmp-editor-shell [contenteditable="true"]').first().fill('我本地还没保存的段落。')
  await expect(page.getByRole('heading', { name: '这一段已在其他地方修改过' })).toBeVisible({ timeout: 10_000 })
  const conflictDialog = page.getByRole('dialog')
  await expect(conflictDialog).toContainText('后台保存的段落版本。')
  await expect(conflictDialog).toContainText('我本地还没保存的段落。')
  await shot(page, 'compare-conflict')
  await page.getByRole('button', { name: '使用另一处的版本' }).click()
  await expect(page.getByRole('heading', { name: '这一段已在其他地方修改过' })).toHaveCount(0)
})
