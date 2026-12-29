import { expect, test } from '@playwright/test'
import { api } from './support'

// DV2-10：W00 作品流程页 = 发布分区 + 左侧内容进度 / 右侧文章预览，不是 W01 三栏编辑器。
// 这里锁住三件事：作品库默认入口、设计稿几何、继续写作仍回到编辑器。
test('W00 作品流程概览：内容进度 + 文章预览 + 继续写作', async ({ page }) => {
  await page.addInitScript(() => {
    const ua = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${ua} Electron/44.8.0` })
    // 原型几何基线在 64px 折叠左轨下实测（L1：默认 224 带文字，可折叠为 64 图标 rail）。
    localStorage.setItem('ops-desktop-nav', 'collapsed')
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/login')
  const registered = await page.evaluate(async ({ username, password }) => {
    const response = await fetch('/api/v1/auth/register', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    })
    return { status: response.status, body: await response.text() }
  }, { username: `w00-overview-${Date.now()}`, password: 'local-e2e-password-123' })
  expect(registered.status, registered.body).toBe(200)

  const account = await api(page, 'POST', '/accounts', {
    platform: 'wechat_mp', name: 'W00 概览验收号', content_format: 'long_article', type_note: '',
  }) as { id: string }
  const title = '把「每天写 300 字」坚持 30 天的真实记录'
  const work = await api(page, 'POST', `/accounts/${account.id}/works`, { title }) as { id: string }
  await api(page, 'PATCH', `/works/${work.id}`, {
    summary: '30 天里我只做三件事：把目标缩小、把开始变轻、把停止条件写清楚。',
    viewpoint: '真正难的并不是写作，而是开始前那 5 分钟。',
  })
  await api(page, 'PUT', `/works/${work.id}/outline`, {
    items: [
      { heading: '第 1 天：我把目标从 300 字改成 5 分钟', key_point: '', material_ids: [] },
      { heading: '第 7 天：最难的是删掉「今天必须写完」', key_point: '', material_ids: [] },
      { heading: '第 30 天：我留下了什么', key_point: '', material_ids: [] },
    ],
    confirm: true,
  })
  const withSections = await api(page, 'GET', `/works/${work.id}`) as { sections: { id: string; revision: number }[] }
  for (const [index, section] of withSections.sections.entries()) {
    await api(page, 'PATCH', `/sections/${section.id}`, {
      content_md: index === 0
        ? '第一周我几乎没有写出完整段落。后来我把「写 300 字」改成「打开文档 5 分钟」，反而每天都留下了东西。'
        : index === 1
          ? '删掉「今天必须写完」之后，写作从任务变回了记录。我允许自己只写三行，也允许第二天再补。'
          : '30 天后我没有变成作家，但我有了一叠可以回看的记录。',
      base_revision: section.revision,
    })
  }

  await expect(page.locator('html')).toHaveAttribute('data-presentation', 'ops-creative-desktop')
  await page.goto(`/a/${account.id}/works`)
  const row = page.getByTestId('work-row-link').filter({ hasText: title }).first()
  await expect(row).toHaveAttribute('href', new RegExp(`/works/${work.id}/overview$`))
  await row.click()

  await expect(page).toHaveURL(new RegExp(`/works/${work.id}/overview$`))
  await expect(page.getByTestId('work-overview')).toBeVisible()
  await expect(page.getByTestId('work-overview-doc')).toContainText(title)
  await expect(page.getByText('核心观点 · 用户亲写')).toBeVisible()
  // D-232：概览 kicker 取注册表形态 label（长图文），旧组合文案「公众号长文」已停用。
  await expect(page.getByText('长图文', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '继续写作' })).toBeVisible()
  await expect(page.getByRole('button', { name: '去检查' })).toBeVisible()

  for (const [width, height, name] of [[1440, 900, '1440'], [1280, 900, '1280'], [960, 860, '960']] as const) {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(200)
    const geo = await page.evaluate(() => {
      const box = (selector: string) => {
        const el = document.querySelector<HTMLElement>(selector)!
        const r = el.getBoundingClientRect()
        return { x: +r.x.toFixed(1), y: +r.y.toFixed(1), w: +r.width.toFixed(1), h: +r.height.toFixed(1) }
      }
      return {
        viewport: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        rail: box('.w00-overview-rail'),
        doc: box('[data-testid="work-overview-doc"]'),
      }
    })
    expect(geo.scrollWidth, `${name} 出现横向滚动`).toBe(geo.viewport)
    expect(geo.rail.h, `${name} 内容进度没有渲染`).toBeGreaterThan(200)
    expect(geo.doc.h, `${name} 文章预览没有渲染`).toBeGreaterThan(300)
    if (width === 1440) {
      expect(geo.rail.w, '1440 内容进度栏宽度').toBe(196)
      expect(geo.doc.x, '1440 文章预览起点').toBe(350)
      expect(geo.doc.w, '1440 文章预览宽度').toBe(1018)
    }
    if (width === 1280) {
      expect(geo.rail.w, '1280 内容进度栏宽度').toBe(196)
      expect(geo.doc.w, '1280 文章预览宽度').toBe(858)
    }
    if (width === 960) expect(geo.rail.w, '960 内容进度栏宽度').toBe(176)
    await page.screenshot({ path: `../output/playwright/w00-work-overview-${name}.png` })
  }

  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('button', { name: '继续写作' }).click()
  await expect(page).toHaveURL(new RegExp(`/works/${work.id}$`))
  await expect(page.getByTestId('work-overview')).toHaveCount(0)

  await page.goBack()
  await page.getByRole('button', { name: '去检查' }).click()
  await expect(page).toHaveURL(new RegExp(`/works/${work.id}/check$`))
})
