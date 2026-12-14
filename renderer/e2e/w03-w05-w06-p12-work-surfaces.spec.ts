import { test, expect, type Page } from '@playwright/test'
import { api, finishChecks, preferDesktopAccount, registerAccount } from './support'

/**
 * DV2-81：AUDIT 附录 D 指出的四个"只有实现提交、没有专项 E2E"的页面。
 * 断言只落在真实 DOM 文本、属性与请求上，不写 expect(true) 之类的占位。
 */

async function electron(page: Page) {
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
  })
}

async function uploadPng(page: Page, workId: string, name: string) {
  return page.evaluate(async ({ workId, name }) => {
    const canvas = document.createElement('canvas')
    canvas.width = 1080
    canvas.height = 1440
    const context = canvas.getContext('2d')!
    context.fillStyle = '#3478d4'
    context.fillRect(0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob>((resolve) => canvas.toBlob((value) => resolve(value!), 'image/png'))
    const me = await (await fetch('/api/v1/auth/me')).json()
    const form = new FormData()
    form.append('file', new File([blob], name, { type: 'image/png' }))
    const response = await fetch(`/api/v1/works/${workId}/assets`, {
      method: 'POST', credentials: 'include', headers: { 'X-CSRF-Token': me.csrf_token }, body: form,
    })
    const body = await response.text()
    if (!response.ok) throw new Error(`upload png: ${response.status} ${body}`)
    return (JSON.parse(body) as { id: string }).id
  }, { workId, name })
}

async function seedWork(page: Page, platform: 'xhs' | 'wechat_mp', type: string, title: string, bodies: string[]) {
  const account = await registerAccount(page, type, platform)
  // 注册流程必须在非 Electron UA 下走「创建账号 → 添加平台账号」对话框；
  // UA 注入只影响之后的作品页导航。
  await electron(page)
  const created = await api(page, 'POST', `/accounts/${account.id}/works`, { title }) as { id: string; revision: number }
  const viewed = await api(page, 'PATCH', `/works/${created.id}`, {
    viewpoint: '先核对事实，再决定要不要发布。', base_revision: created.revision,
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
  return { account, work: await api(page, 'GET', `/works/${created.id}`) as { id: string; revision: number } }
}

test('W03 排版预览渲染手机预览，并给出复制 HTML 成功/失败提示', async ({ page }) => {
  test.setTimeout(120_000)
  const bodies = ['第一段先给出可核对的事实。', '第二段解释这个事实为什么值得关注。']
  const { work } = await seedWork(page, 'wechat_mp', '长图文', 'DV2-81 排版预览验收', bodies)
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/works/${work.id}/preview`)

  await expect(page.getByTestId('pv-page')).toBeVisible({ timeout: 20_000 })
  await expect(page.getByTestId('pv-phone')).toBeVisible()
  await expect(page.getByTestId('pv-phone')).toContainText('DV2-81 排版预览验收')
  await expect(page.getByTestId('wechat-rendered-html')).toContainText('第一段先给出可核对的事实。')
  await expect(page.getByTestId('wechat-rendered-html')).toContainText('第二段解释这个事实为什么值得关注。')

  await page.getByTestId('pv-copy-html').click()
  await expect(page.getByText('已复制排版后的 HTML，可以粘贴到公众号编辑器。正文图片需要在后台重新上传。')).toBeVisible()
  const clipboard = await page.evaluate(() => navigator.clipboard.readText())
  expect(clipboard).toContain('第一段先给出可核对的事实。')

  // 模拟浏览器拒绝剪贴板：复制按钮仍可点，但必须给出明确失败提示而不是静默。
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        write: async () => { throw new Error('denied') },
        writeText: async () => { throw new Error('denied') },
      },
    })
  })
  await page.getByTestId('pv-copy-html').click()
  await expect(page.getByText('浏览器不允许访问剪贴板')).toBeVisible()
})

test('W05 公众号发布：凭证未配置、凭证不可用与推送失败都有可见状态', async ({ page }) => {
  test.setTimeout(240_000)
  const bodies = ['公众号发布验收的第一段。', '公众号发布验收的第二段。']
  const { account, work } = await seedWork(page, 'wechat_mp', '长图文', 'DV2-81 公众号发布验收', bodies)
  const coverId = await uploadPng(page, work.id, 'dv281-wechat-cover.png')
  const withCover = await api(page, 'GET', `/works/${work.id}`) as { revision: number }
  await api(page, 'PATCH', `/works/${work.id}`, {
    cover_asset_id: coverId,
    cover_crops: {
      '2.35_1': { x1: 0, y1: 0.1, x2: 1, y2: 0.6 },
      '1_1': { x1: 0.2, y1: 0, x2: 0.8, y2: 1 },
    },
    base_revision: withCover.revision,
  })
  await finishChecks(page, work.id)

  // 1）凭证未配置：前置校验直接阻断，按钮不可点。
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/works/${work.id}/push`)
  await expect(page.getByRole('heading', { name: '写入公众号草稿箱', exact: true })).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('.push5-blockers')).toContainText('公众号凭证未配置，需要先在「设置 → 平台账号」')
  await expect(page.getByRole('button', { name: '写入草稿箱', exact: true })).toBeDisabled()

  // 2）凭证不可用：保存错误 secret 并校验，页面明确显示不可用而不是继续放行。
  await api(page, 'PUT', `/accounts/${account.id}/wechat-credential`, { app_id: 'wx1234567890', app_secret: 'wrong' })
  const failedProbe = await api(page, 'POST', `/accounts/${account.id}/wechat-credential/test`) as { ok: boolean }
  expect(failedProbe.ok).toBeFalsy()
  await page.goto(`/works/${work.id}/push`)
  await expect(page.locator('.push5-blockers')).toContainText('公众号凭证不可用，需要先在「设置 → 平台账号」重新授权')
  await expect(page.getByRole('button', { name: '写入草稿箱', exact: true })).toBeDisabled()

  // 3）凭证可用但推送失败：仍要给出失败卡片、失败步骤与重试入口。
  await api(page, 'PUT', `/accounts/${account.id}/wechat-credential`, { app_id: 'wx1234567890', app_secret: 'local-mock-wechat-secret' })
  const probe = await api(page, 'POST', `/accounts/${account.id}/wechat-credential/test`) as { ok: boolean }
  expect(probe.ok).toBeTruthy()
  await page.route(`**/api/v1/works/${work.id}/wechat/push`, (route) => route.fulfill({
    status: 500,
    contentType: 'application/json',
    body: JSON.stringify({ error: { code: 'wechat_unavailable', message: '模拟公众号接口不可用' } }),
  }))
  await page.goto(`/works/${work.id}/push`)
  const pushButton = page.getByRole('button', { name: '写入草稿箱', exact: true })
  await expect(pushButton).toBeEnabled({ timeout: 20_000 })
  const pushed = page.waitForRequest((request) => request.url().endsWith(`/works/${work.id}/wechat/push`) && request.method() === 'POST')
  await pushButton.click()
  await pushed
  await expect(page.locator('.push5-fail')).toContainText('写入中断')
  await expect(page.locator('.push5-fail')).toContainText('模拟公众号接口不可用')
  await expect(page.locator('.push5-fail').getByRole('button', { name: '重试', exact: true })).toBeVisible()
  await expect(page.locator('.push5-fail').getByRole('button', { name: '复制 HTML 手动粘贴', exact: true })).toBeVisible()
})

test('W06 发布包：未完成检查显示空态，生成后显示真实产物列表', async ({ page }) => {
  test.setTimeout(180_000)
  const bodies = ['发布包验收的第一段正文。', '发布包验收的第二段正文。']
  const { work } = await seedWork(page, 'xhs', '图文笔记', 'DV2-81 发布包验收', bodies)
  await uploadPng(page, work.id, 'dv281-xhs-01.png')
  const current = await api(page, 'GET', `/works/${work.id}`) as { revision: number }
  await api(page, 'PATCH', `/works/${work.id}`, { topics: ['发布包验收', 'E2E'], base_revision: current.revision })

  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto(`/works/${work.id}/pack`)
  await expect(page.getByRole('heading', { name: '小红书发布包还不能生成', exact: true })).toBeVisible({ timeout: 20_000 })
  await expect(page.getByText('发布包要把标题、正文、话题和图片一次性打包。下面这些前置条件完成前，不会生成可复制的成品；H-04 检查闸门不会绕过。')).toBeVisible()
  await expect(page.getByRole('button', { name: '生成发布包', exact: true })).toBeDisabled()

  await finishChecks(page, work.id)
  await page.goto(`/works/${work.id}/pack`)
  await expect(page.getByRole('heading', { name: '把这篇作品打成可复制的发布包', exact: true })).toBeVisible({ timeout: 20_000 })
  const generated = page.waitForResponse((response) => response.url().endsWith(`/works/${work.id}/xhs/pack`) && response.request().method() === 'POST')
  await page.getByRole('button', { name: '生成发布包', exact: true }).click()
  expect((await generated).ok()).toBeTruthy()

  await expect(page.getByRole('heading', { name: '小红书发布包', exact: true })).toBeVisible({ timeout: 20_000 })
  await expect(page.locator('.pk-doc')).toContainText('DV2-81 发布包验收')
  await expect(page.locator('.pk-doc')).toContainText('发布包验收的第一段正文。')
  await expect(page.locator('.pk-doc')).toContainText('发布包验收的第二段正文。')
  await expect(page.locator('.pk-doc')).toContainText('#发布包验收')
  await expect(page.locator('.pk-images .pk-image')).toHaveCount(1)
  await expect(page.getByRole('button', { name: '下载图片 zip', exact: true }).first()).toBeVisible()
})

test('P12 保存分享：真实渲染、目标切换与逐条保存入口', async ({ page }) => {
  test.setTimeout(90_000)
  const account = await registerAccount(page, '图文笔记', 'xhs')
  await electron(page)
  await preferDesktopAccount(page, account.id)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/share?title=DV2-81%20分享标题&text=从其他应用分享来的正文&url=https%3A%2F%2Fexample.com%2Fdv281')

  await expect(page.getByRole('heading', { name: '保存分享内容', exact: true })).toBeVisible({ timeout: 20_000 })
  const content = page.getByPlaceholder('分享的文字或链接')
  await expect(content).toHaveValue('DV2-81 分享标题\n从其他应用分享来的正文\nhttps://example.com/dv281')
  await expect(page.getByRole('button', { name: /^灵感收件箱/ })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: /存入收件箱/ })).toBeEnabled()

  await page.getByRole('button', { name: /^素材库/ }).click()
  await expect(page.getByRole('button', { name: /^素材库/ })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('combobox')).toBeVisible()
  await page.getByRole('combobox').selectOption('case')
  await expect(page.getByRole('button', { name: /存入素材库/ })).toBeEnabled()

  const saved = page.waitForResponse((response) => response.url().endsWith('/api/v1/materials') && response.request().method() === 'POST')
  await page.getByRole('button', { name: /存入素材库/ }).click()
  const request = await saved
  expect(request.ok()).toBeTruthy()
  expect(request.request().postDataJSON()).toMatchObject({ account_id: account.id, kind: 'case' })
  await expect(page.getByText('已存入素材库')).toBeVisible()
  await page.waitForURL(`**/a/${account.id}/materials`)
})