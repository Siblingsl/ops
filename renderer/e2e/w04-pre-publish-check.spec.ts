import { test, expect, type Page } from '@playwright/test'
import { api, finishChecks, registerAccount } from './support'

/**
 * DV2-89：W04 发布前检查专项 E2E。
 * 覆盖检查页的「必须处理」优先级汇总、已通过格式规则折叠、检查报告页的
 * 未通过/已通过分段、加载失败重试，以及「重新检查」后确认状态归零。
 */

async function electron(page: Page) {
  await page.addInitScript(() => {
    const ua = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${ua} Electron/44.8.0` })
  })
}

async function seedWork(page: Page, title: string, bodies: string[]) {
  const account = await registerAccount(page, '图文笔记', 'xhs')
  await electron(page)
  const created = await api(page, 'POST', `/accounts/${account.id}/works`, { title }) as { id: string; revision: number }
  const viewed = await api(page, 'PATCH', `/works/${created.id}`, {
    viewpoint: '发布前先把事实和风险逐条核对清楚。',
    base_revision: created.revision,
  }) as { revision: number }
  await api(page, 'PUT', `/works/${created.id}/outline`, {
    confirm: true,
    base_revision: viewed.revision,
    items: bodies.map((body, index) => ({ heading: `第 ${index + 1} 段`, key_point: body, material_ids: [] })),
  })
  const outlined = await api(page, 'GET', `/works/${created.id}`) as { sections: Array<{ id: string; revision: number }> }
  for (const [index, section] of outlined.sections.entries()) {
    await api(page, 'PATCH', `/sections/${section.id}`, { content_md: bodies[index], base_revision: section.revision })
  }
  // 小红书格式规则要求 1–18 张图片；不发图会让“通过项分段”断言落空。
  const me = await (await page.request.get('/api/v1/auth/me')).json()
  const imageData = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 100
    canvas.height = 100
    const context = canvas.getContext('2d')!
    context.fillStyle = '#d9e8ee'
    context.fillRect(0, 0, 100, 100)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  const uploaded = await page.request.post(`/api/v1/works/${created.id}/assets`, {
    headers: { 'X-CSRF-Token': me.csrf_token },
    multipart: { file: { name: 'w04-check-fixture.png', mimeType: 'image/png', buffer: Buffer.from(imageData, 'base64') } },
  })
  expect(uploaded.ok(), await uploaded.text()).toBeTruthy()
  return { account, work: await api(page, 'GET', `/works/${created.id}`) as { id: string; revision: number } }
}

test('W04 检查页展示优先级汇总与通过项分段，报告页分段渲染，重新检查按指纹保留确认', async ({ page }) => {
  test.setTimeout(180_000)
  const bodies = [
    '2025 年中国短视频用户规模达到 10.68 亿，这个数字来自公开报告。',
    '我认为创作者应该每周复盘一次，把数据和感受分开记录。',
  ]
  const { work } = await seedWork(page, 'DV2-89 发布前检查验收', bodies)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await finishChecks(page, work.id)

  const run = await api(page, 'GET', `/works/${work.id}/checks/latest`) as { run: { id: string; total: number; confirmed: number; items: Array<{ category: string; passed: boolean; resolution: string }> } }
  expect(run.run.total).toBeGreaterThan(0)
  expect(run.run.confirmed).toBe(run.run.total)
  const passedFormat = run.run.items.filter((item) => item.category === 'format' && item.passed).length
  expect(passedFormat).toBeGreaterThan(0)
  // 设计 §6：需要处理项 = 所有 !passed（含已确认但规则仍未通过），不能把已确认项算成通过。
  const failed = run.run.items.filter((item) => !item.passed)
  const passed = run.run.items.filter((item) => item.passed)
  expect(failed.length).toBeGreaterThan(0)
  expect(failed.every((item) => item.resolution)).toBeTruthy()

  await expect(page.getByTestId('check-priority-summary')).toContainText('必检项已全部处理完成')
  await expect(page.locator('.ck-stats')).toContainText(`已确认${run.run.confirmed} / ${run.run.total}`)
  const passedSection = page.getByTestId('check-passed-format-section')
  await expect(passedSection).toBeVisible()
  await expect(passedSection.locator('summary')).toContainText(`已通过的格式规则（${passedFormat} 项）`)
  await expect(passedSection).not.toHaveAttribute('open', '')

  await page.goto(`/works/${work.id}/check/report`)
  await expect(page.getByTestId('check-report-sheet')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('check-report-sheet')).toContainText('DV2-89 发布前检查验收')
  await expect(page.getByTestId('check-report-sheet')).toContainText(`需要处理的项（${failed.length}）`)
  await expect(page.getByTestId('check-report-sheet')).toContainText('已核实')
  await expect(page.getByTestId('check-report-sheet')).toContainText(`已通过的项（${passed.length}）`)
  await expect(page.getByTestId('check-report-sheet')).toContainText('本报告仅记录本平台内的检查与人工确认过程，不代表平台审核结论。')

  await page.goto(`/works/${work.id}/check`)
  const restarted = page.waitForResponse((response) => response.url().endsWith(`/works/${work.id}/checks`) && response.request().method() === 'POST')
  await page.locator('.ck-stats').getByRole('button', { name: '重新检查', exact: true }).click()
  expect((await restarted).ok()).toBeTruthy()
  await expect.poll(async () => {
    const latest = await api(page, 'GET', `/works/${work.id}/checks/latest`) as { run: { id: string; total: number; confirmed: number; fact_status: string; completed_at: string | null } }
    return latest.run.id !== run.run.id && latest.run.fact_status === 'done' && latest.run.completed_at === null
  }, { timeout: 30_000 }).toBeTruthy()
  const after = await api(page, 'GET', `/works/${work.id}/checks/latest`) as { run: { total: number; confirmed: number } }
  // 设计 §5.1：未改动的检查项按指纹保留确认；新一轮只是清掉“已完成”，不是全部归零。
  expect(after.run.total).toBe(run.run.total)
  expect(after.run.confirmed).toBe(after.run.total)
  await expect(page.getByTestId('check-priority-summary')).toContainText('必检项已全部处理完成')
  await expect(page.locator('.ck-stats')).toContainText(`已确认${after.run.confirmed} / ${after.run.total}`)
  await expect(page.getByRole('button', { name: '确认完成检查', exact: true })).toBeEnabled()
  await expect(page.getByTestId('check-passed-format-section')).toContainText(`已通过的格式规则（${passedFormat} 项）`)
})

test('W04 检查结果加载失败显示 check-load-error，重试后恢复', async ({ page }) => {
  test.setTimeout(90_000)
  const { work } = await seedWork(page, 'DV2-89 加载失败验收', ['检查结果加载失败后必须能重试。'])
  let fail = true
  await page.route(`**/api/v1/works/${work.id}/checks/latest`, (route) => {
    if (fail) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: { code: 'check_unavailable', message: '检查服务暂不可用' } }) })
    return route.continue()
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/works/${work.id}/check`)
  const errorCard = page.getByTestId('check-load-error')
  await expect(errorCard).toBeVisible({ timeout: 20_000 })
  await expect(errorCard).toContainText('检查结果加载失败')
  await expect(errorCard).toContainText('检查服务暂不可用')

  fail = false
  await errorCard.getByRole('button', { name: '重试', exact: true }).click()
  await expect(errorCard).toHaveCount(0)
  await expect(page.getByRole('heading', { name: '发布前检查', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '开始检查', exact: true })).toBeVisible()
})