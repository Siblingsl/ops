import { expect, test, type Page } from '@playwright/test'
import { deflateSync } from 'node:zlib'
import { randomUUID } from 'node:crypto'

// TP-E01：三平台打通桌面 E2E（浏览器内模拟桌面形态 + ops-e2e 模拟 API/模型）。
// 覆盖：① 5 平台账号入口与新建作品形态（planned 形态不可选）；② 5 平台账号设置登录入口；
// ③ 发布任务看板/发布面板对 forbidden 平台（xhs/toutiao/bilibili/wechat_channels）不显示立即提交入口；
// ④ 模拟填单草稿回执只到 awaiting_user，不冒充 published/submitted。

async function electronInit(page: Page) {
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
    Object.defineProperty(window, '__opsLoginIntents', { configurable: true, value: [] as string[] })
    window.open = (url) => {
      (window as Window & { __opsLoginIntents: string[] }).__opsLoginIntents.push(String(url))
      return null
    }
  })
}

async function api(page: Page, method: string, path: string, data?: unknown) {
  const me = await (await page.request.get('/api/v1/auth/me')).json()
  const response = await page.request.fetch('/api/v1' + path, {
    method,
    data,
    headers: { 'X-CSRF-Token': me.csrf_token },
  })
  expect(response.ok(), `${method} ${path}: ${await response.text()}`).toBeTruthy()
  return response.json()
}

async function registerUser(page: Page) {
  await page.goto('/login')
  const registered = await page.evaluate(async ({ username, password }) => {
    const response = await fetch('/api/v1/auth/register', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    })
    return { status: response.status, body: await response.text() }
  }, { username: `tp-e01-${Date.now()}`, password: 'local-e2e-password-123' })
  expect(registered.status, registered.body).toBe(200)
  await page.goto('/')
}

function crc32(data: Buffer) {
  let c = 0xffffffff
  for (const byte of data) {
    c ^= byte
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type: string, data: Buffer) {
  const typeBytes = Buffer.from(type, 'ascii')
  const size = Buffer.alloc(4)
  size.writeUInt32BE(data.length, 0)
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0)
  return Buffer.concat([size, typeBytes, data, checksum])
}

function coverPNG(width: number, height: number) {
  const rows = Buffer.alloc((width * 4 + 1) * height)
  for (let y = 0; y < height; y++) {
    const start = y * (width * 4 + 1)
    rows[start] = 0
    for (let x = 0; x < width; x++) {
      const p = start + 1 + x * 4
      rows[p] = (x * 9 + y * 2) % 255
      rows[p + 1] = (x * 2 + y * 7) % 255
      rows[p + 2] = 120
      rows[p + 3] = 255
    }
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 6
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

async function upload(page: Page, workId: string) {
  const me = await api(page, 'GET', '/auth/me')
  const uploaded = await page.evaluate(async ({ url, csrf, base64 }) => {
    const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0))
    const form = new FormData()
    form.append('file', new Blob([bytes.buffer], { type: 'image/png' }), 'cover.png')
    const response = await fetch(url, {
      method: 'POST', credentials: 'include', headers: { 'X-CSRF-Token': csrf }, body: form,
    })
    return { status: response.status, body: await response.text() }
  }, { url: `/api/v1/works/${workId}/assets`, csrf: me.csrf_token, base64: coverPNG(900, 1200).toString('base64') })
  expect(uploaded.status, uploaded.body).toBe(200)
  return JSON.parse(uploaded.body)
}

async function prepareWork(page: Page, accountID: string, title: string, platform = 'xhs') {
  const work = await api(page, 'POST', `/accounts/${accountID}/works`, { title })
  await api(page, 'PATCH', `/works/${work.id}`, { viewpoint: '桌面端先建任务，再逐条推进，不代点最终发布。' })
  await api(page, 'PUT', `/works/${work.id}/outline`, { items: [{ heading: '正文', key_point: '', material_ids: [] }], confirm: true })
  const withSection = await api(page, 'GET', `/works/${work.id}`)
  await api(page, 'PATCH', `/sections/${withSection.sections[0].id}`, {
    content_md: 'TP-E01 桌面三平台看板验收正文：只走填单草稿到待人工确认，不点击平台发布按钮。',
    base_revision: withSection.sections[0].revision,
  })
  const asset = await upload(page, work.id)
  await api(page, 'PATCH', `/works/${work.id}`, { title, cover_asset_id: asset.id, tags: ['TP-E01'] })
  const manifest = await api(page, 'POST', `/works/${work.id}/publish-manifests/${platform}`)
  expect(manifest.validation_state, JSON.stringify(manifest.validation)).toBe('valid')
  return work
}

async function finishChecks(page: Page, workId: string) {
  await page.goto(`/works/${workId}/check`)
  const initial = await api(page, 'GET', `/works/${workId}/checks/latest`)
  if (!initial.run) await page.getByRole('button', { name: '开始检查', exact: true }).click()
  else if (initial.run.stale || initial.run.material_basis_stale) {
    const restarted = page.waitForResponse((response) => response.url().endsWith(`/works/${workId}/checks`) && response.request().method() === 'POST')
    await page.getByRole('button', { name: '重新检查', exact: true }).first().click()
    await restarted
  }
  await expect.poll(async () => {
    const { run } = await api(page, 'GET', `/works/${workId}/checks/latest`)
    return !!run && run.fact_status !== 'pending'
  }, { timeout: 30_000 }).toBeTruthy()
  const { run } = await api(page, 'GET', `/works/${workId}/checks/latest`)
  expect(run).toBeTruthy()
  for (const item of run.items) {
    if (item.category === 'format') expect(item.passed, `${item.message}: ${item.detail}`).toBeTruthy()
    else if (!item.resolution) {
      if (item.category === 'ai_disclosure') {
        const saved = page.waitForResponse((response) => response.url().endsWith(`/check-items/${item.id}`) && response.request().method() === 'PATCH')
        const checkbox = page.getByRole('checkbox', { name: '已知悉，发布时会声明' })
        await checkbox.evaluate((el) => { el.scrollIntoView({ block: 'center' }); (el as HTMLInputElement).click() })
        expect((await saved).ok()).toBeTruthy()
      } else {
        const saved = page.waitForResponse((response) => response.url().endsWith(`/check-items/${item.id}`) && response.request().method() === 'PATCH')
        await page.locator(`input[name="${item.id}"]`).first().evaluate((el) => { el.scrollIntoView({ block: 'center' }); (el as HTMLInputElement).click() })
        expect((await saved).ok()).toBeTruthy()
      }
    }
  }
  await page.getByRole('button', { name: '确认完成检查', exact: true }).click()
  await expect.poll(async () => (await api(page, 'GET', `/works/${workId}`)).status, { timeout: 20_000 }).toBe('ready')
}

test('TP-E01 五平台账号入口与新建作品形态：视频号/B站可选，planned 形态不可选，5 平台均有登录入口', async ({ page }, testInfo) => {
  test.setTimeout(180_000)
  await registerUser(page)

  // 新建账号：主推公众号/小红书 + 额外可用微信视频号/哔哩哔哩 + 折叠区今日头条，共 5 个可用平台。
  await page.goto('/settings/accounts?new=1')
  const add = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '添加平台账号', exact: true }) })
  await expect(add).toBeVisible({ timeout: 30_000 })
  await expect(add.getByRole('button', { name: /公众号/ })).toBeVisible()
  await expect(add.getByRole('button', { name: /小红书/ })).toBeVisible()
  await expect(add.getByRole('button', { name: /微信视频号/ })).toBeVisible()
  await expect(add.getByRole('button', { name: /哔哩哔哩/ })).toBeVisible()
  await add.getByTestId('toggle-experimental-platforms').click()
  await expect(add.getByRole('button', { name: /今日头条/ })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('tp-e01-account-platforms.png'), fullPage: true })
  await page.keyboard.press('Escape')

  const spec = [
    { platform: 'wechat_mp', name: 'TP-E01 公众号', format: 'long_article' },
    { platform: 'xhs', name: 'TP-E01 小红书', format: 'image_note' },
    { platform: 'toutiao', name: 'TP-E01 头条', format: 'long_article' },
    { platform: 'wechat_channels', name: 'TP-E01 视频号', format: 'short_video' },
    { platform: 'bilibili', name: 'TP-E01 哔哩哔哩', format: 'long_video' },
  ] as const
  const accounts: { id: string; platform: string; name: string }[] = []
  for (const item of spec) {
    accounts.push(await api(page, 'POST', '/accounts', { platform: item.platform, name: item.name, content_format: item.format, type_note: '' }))
  }

  // 新建作品形态：B站/视频号只出现 available 形态；planned 形态（动态/专栏/图文）不出现在可选列表。
  for (const item of [
    { platform: 'wechat_channels', available: ['long_video', 'short_video'], planned: ['image_note'] },
    { platform: 'bilibili', available: ['long_video', 'short_video'], planned: ['dynamic_post', 'column_article'] },
  ]) {
    const account = accounts.find((a) => a.platform === item.platform)!
    await page.goto(`/a/${account.id}/works`)
    await page.getByRole('button', { name: '新建作品', exact: true }).first().click()
    const dlg = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '新建作品', exact: true }) })
    await expect(dlg).toBeVisible({ timeout: 30_000 })
    for (const key of item.available) await expect(dlg.locator(`[data-format-key="${key}"]`)).toBeVisible()
    for (const key of item.planned) await expect(dlg.locator(`[data-format-key="${key}"]`)).toHaveCount(0)
    await dlg.getByRole('button', { name: '取消', exact: true }).click()
  }

  // 开启工作区平台数据读取策略：本机扫码登录按钮的前置条件（ops-e2e 的全局开关已开）。
  const policy = await api(page, 'GET', '/platform-collection/policy')
  expect(policy.global_enabled, JSON.stringify(policy)).toBeTruthy()
  if (!policy.policy.enabled) {
    await api(page, 'PUT', '/platform-collection/policy', {
      enabled: true,
      allow_member_connections: policy.policy.allow_member_connections,
      authorization_revision: policy.policy.authorization_revision,
    })
  }

  // 切换到桌面形态（Electron UA）：5 平台账号设置页均显示「平台登录与同步」与对应登录入口。
  await electronInit(page)
  for (const account of accounts) {
    await page.goto(`/a/${account.id}`)
    await expect(page.locator('.desktop-statusbar-context')).toContainText(account.name, { timeout: 30_000 })
    await page.goto(`/settings/accounts?id=${account.id}`)
    await expect(page.getByRole('heading', { name: '平台登录与同步', exact: true })).toBeVisible({ timeout: 30_000 })
    const loginName = account.platform === 'toutiao' ? '打开头条官方登录页' : '在本机扫码登录'
    await expect(page.getByRole('button', { name: loginName, exact: true })).toBeVisible()
  }
  await page.screenshot({ path: testInfo.outputPath('tp-e01-five-platform-login.png'), fullPage: true })
})

test('TP-E01 发布任务看板与发布面板：forbidden 平台不显示立即提交/立即发布，模拟草稿回执停在 awaiting_user', async ({ page }, testInfo) => {
  test.setTimeout(240_000)
  await electronInit(page)
  await registerUser(page)
  // 用今日头条（forbidden 平台）建 desktop 任务：头条不要求预先存在 platform_connection，可在纯浏览器桌面形态下走状态机。
  const account = await api(page, 'POST', '/accounts', { platform: 'toutiao', name: 'TP-E01 看板验收号', content_format: 'long_article', type_note: '' })
  const work = await prepareWork(page, account.id, 'TP-E01 禁止直接提交验收', 'toutiao')
  await finishChecks(page, work.id)

  const created = await api(page, 'POST', `/works/${work.id}/publish-tasks`, { platforms: ['toutiao'], mode: 'desktop' })
  expect(created.created.length, JSON.stringify(created)).toBe(1)
  const task = created.tasks[0]
  await api(page, 'POST', `/publish-tasks/${task.id}/queue`, { expected_version: 1, idempotency_key: randomUUID() })
  await api(page, 'POST', `/publish-tasks/${task.id}/transition`, {
    to: 'filling', expected_version: 2, idempotency_key: randomUUID(), evidence: { device_id: 'desktop-e2e' },
  })
  const filled = await api(page, 'POST', `/publish-tasks/${task.id}/transition`, {
    to: 'filled', expected_version: 3, idempotency_key: randomUUID(), evidence: { readback: { ok: true }, readback_ok: true },
  })
  expect(filled.state).toBe('filled')

  // 看板：forbidden 平台（xhs/toutiao/bilibili/wechat_channels）一律不渲染「立即提交/立即发布」。
  await page.goto(`/a/${account.id}/ops`)
  const board = page.getByTestId('publish-task-board')
  await expect(board).toBeVisible({ timeout: 30_000 })
  await expect(board.getByTestId(`publish-task-${task.id}`)).toBeVisible()
  await expect(board.getByRole('button', { name: /立即提交|立即发布|一键发布|批量提交|批量发布/ })).toHaveCount(0)
  await expect(board.getByText('立即提交', { exact: true })).toHaveCount(0)
  await expect(board.getByRole('link', { name: /立即提交|立即发布|一键发布/ })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('tp-e01-board-no-direct-submit.png'), fullPage: true })

  // ④ 模拟填单草稿回执：filled -> awaiting_user（draft_saved=true），只进入待人工确认，不冒充 published/submitted。
  const awaiting = await api(page, 'POST', `/publish-tasks/${task.id}/transition`, {
    to: 'awaiting_user', expected_version: 4, idempotency_key: randomUUID(),
    evidence: { draft_saved: true, screenshot_asset_id: randomUUID() },
  })
  expect(awaiting.state).toBe('awaiting_user')
  await page.reload()
  await expect(board.getByTestId(`publish-task-${task.id}`)).toBeVisible()
  // 仍在「已填入待你点」列（filled 组合 filled+awaiting_user），并显示只填不点发布的人工交接提示。
  await expect(board.getByTestId('publish-task-column-filled').getByTestId(`publish-task-${task.id}`)).toBeVisible()
  await expect(board.getByTestId(`publish-task-manual-handoff-${task.id}`)).toContainText('不会由 OPS 点发布')
  await expect(board.getByTestId('publish-task-column-published')).not.toContainText(task.id)

  // 发布面板同样不显示立即提交/立即发布入口。
  await page.goto(`/works/${work.id}/pack`)
  const panel = page.getByTestId('publish-manifest-panel')
  await expect(panel).toBeVisible({ timeout: 30_000 })
  await expect(panel.getByRole('button', { name: /立即提交|立即发布|一键发布|直接发布/ })).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('tp-e01-publish-panel-no-direct-submit.png'), fullPage: true })
})