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

test('关闭workbench_ui时Electron保留原型布局与会话聊天操作', async ({ page }) => {
  // 本用例验证D-119旧布局回退；D-152新布局由agent-workbench.spec.ts验收。
  await page.route(/\/api\/v1\/agent\/bootstrap(?:\?.*)?$/, async (route) => {
    const response = await route.fetch()
    const bootstrap = await response.json()
    bootstrap.features.workbench_ui = false
    await route.fulfill({ response, json: bootstrap })
  })
  const account = await registerAccount(page)
  await page.addInitScript(() => {
    const userAgent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  const provider = await api(page, 'POST', '/model-providers', {
    name: '桌面智能体复核模型', base_url: process.env.OPS_E2E_MOCK_BASE_URL!, api_key: 'local-e2e-key', models: ['mock-agent-tested'],
  })
  await api(page, 'POST', `/model-providers/${provider.id}/selftest`, {})
  await api(page, 'PUT', '/model-routes', [{ task_type: 'agent_chat', provider_id: provider.id, model: 'mock-agent-tested' }])
  await page.goto(`/a/${account.id}`)
  await page.getByRole('button', { name: /用户菜单/ }).click()
  await page.getByRole('menuitem', { name: '切换工作区与账号' }).click()
  await page.getByTestId('desktop-context-menu').getByRole('tab', { name: /小红书/ }).click()
  await page.getByTestId('desktop-context-menu').getByRole('button', { name: '浏览器验收号', exact: true }).click()
  await page.getByRole('link', { name: 'AI 对话', exact: true }).click()
  await page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '智能体隐私说明', exact: true }) }).getByRole('button', { name: '我知道了', exact: true }).click()
  await expect(page.getByTestId('desktop-agent-list')).toBeVisible()
  await expect(page.getByRole('link', { name: 'AI 对话', exact: true })).toHaveAttribute('aria-current', 'page')

  const list = page.getByTestId('desktop-agent-list')
  await list.getByRole('button', { name: '新对话', exact: true }).click()
  await expect(page).toHaveURL(/\/agent$/)
  await expect(page.getByRole('button', { name: '选择操作账号', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '选择模型', exact: true }).click()
  await expect(page.getByRole('menu', { name: '选择模型' })).toBeVisible()
  await page.keyboard.press('Escape')

  // 桌面输入台统一走“添加”菜单（DEV-AI27-07），不再有单独的“添加附件”按钮。
  const compose = page.locator('.desktop-agent-compose')
  const chooserPromise = page.waitForEvent('filechooser')
  await compose.getByRole('button', { name: '添加', exact: true }).click()
  await page.getByRole('menuitem', { name: /上传附件/ }).click()
  const chooser = await chooserPromise
  await chooser.setFiles({ name: 'agent-layout-check.txt', mimeType: 'text/plain', buffer: Buffer.from('智能体附件点测') })
  await expect(page.getByText('agent-layout-check.txt', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '移除 agent-layout-check.txt', exact: true }).click()
  await expect(page.getByText('agent-layout-check.txt', { exact: true })).toHaveCount(0)

  const message = '桌面智能体点击复核消息素材。'
  const content = `请添加素材：${message}`
  await page.getByPlaceholder(/说说你想写什么/).fill(`${content}\n#tool load_tool_domain {"domain":"materials"}\n#tool materials__create ${JSON.stringify({ account_id: account.id, kind: 'opinion', content: message })}`)
  const create = page.waitForResponse((response) => /\/agent\/conversations\/[^/]+\/messages$/.test(new URL(response.url()).pathname) && response.request().method() === 'POST')
  await page.getByRole('button', { name: '发送', exact: true }).click()
  expect((await create).ok()).toBeTruthy()
  await page.waitForURL(/\/agent\/c\/[a-f0-9-]+$/)
  const id = page.url().split('/').pop()!
  await expect.poll(async () => (await api(page, 'GET', `/agent/conversations/${id}`)).active_run).toBeNull()
  const proposed = await api(page, 'GET', `/agent/conversations/${id}`)
  expect(proposed.actions).toHaveLength(1)
  expect(proposed.actions[0]).toMatchObject({ tool_name: 'materials__create', status: 'pending' })
  // 卡片 id 稳定（ActionCards 以 agent-action-<id> 挂载），桌面皮肤类名不是契约。
  const card = page.locator('[id^="agent-action-"]').first()
  await expect(card).toBeAttached()
  // FN-04：消息卡片是只读摘要，执行/拒绝都在审阅抽屉里。
  await expect(card.getByRole('button', { name: '查看修改', exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: '全部执行', exact: true })).toHaveCount(0)
  const toolSummary = page.getByRole('button', { name: '工具活动 2 项', exact: true })
  await toolSummary.click()
  await expect(toolSummary).toHaveAttribute('aria-expanded', 'true')
  const toolDetails = page.locator(`[id="${await toolSummary.getAttribute('aria-controls')}"]`)
  await expect(toolDetails).toHaveAttribute('aria-hidden', 'false')
  await toolSummary.click()
  await expect(toolSummary).toHaveAttribute('aria-expanded', 'false')
  await api(page, 'PATCH', `/agent/conversations/${id}`, { title: '本周选题与写作安排' })
  await page.reload()
  await expect(page.getByRole('textbox', { name: '对话标题' })).toHaveValue('本周选题与写作安排')

  const attachmentLimitNote = page.getByText('PDF / DOCX / CSV ≤20MB；文档≤100页，CSV≤10000行×100列。DOCX分页不可验证时请转PDF。', { exact: true })
  await expect(attachmentLimitNote).toBeVisible()

  // Studio v7 实时不变量：不再以旧 desktop-creative 原型为几何真值。
  const workspace = page.locator('.desktop-agent-workspace')
  const chat = workspace.locator(':scope > section')
  const header = workspace.locator('.desktop-agent-chat-header')
  const stream = workspace.locator('.desktop-agent-chat-stream')
  const messageColumn = workspace.locator('.desktop-agent-message-column').first()
  const composer = workspace.locator('.desktop-agent-compose')
  const composerInput = composer.locator('textarea')
  const layoutTitle = page.getByRole('textbox', { name: '对话标题' })
  const privateTag = workspace.locator('.desktop-agent-private-tag')
  const listSearch = list.getByRole('textbox', { name: '搜索对话' })

  const viewport1440 = { x: 0, y: 0, width: 1440, height: 900 }
  const workspaceBox = await expectBox(workspace, '智能体页面框架')
  expectWithin(workspaceBox, viewport1440, '智能体页面框架')
  const listBox = await expectBox(list, '会话列表')
  const chatBox = await expectBox(chat, '聊天区')
  expect(listBox.x + listBox.width, '会话列表与聊天区不重叠').toBeLessThanOrEqual(chatBox.x + 1)
  expect(chatBox.width, '聊天区应为主栏').toBeGreaterThan(listBox.width)
  expect(Math.abs(listBox.y - chatBox.y), '会话列表与聊天区同顶').toBeLessThanOrEqual(1)
  expect(Math.abs(listBox.height - chatBox.height), '会话列表与聊天区同高').toBeLessThanOrEqual(1)
  expectNoOverlap(listBox, chatBox, '会话列表/聊天区')

  const innerSections: Array<[string, Locator]> = [
    ['会话搜索框', listSearch],
    ['聊天头部', header],
    ['消息滚动区', stream],
    ['消息内容列', messageColumn],
    ['消息输入框容器', composer],
    ['消息输入框', composerInput],
    ['对话标题', layoutTitle],
    ['私密标记', privateTag],
  ]
  for (const [label, locator] of innerSections) {
    const box = await expectBox(locator, label)
    expectWithin(box, workspaceBox, label)
  }

  const headerBox = await expectBox(header, '聊天头部')
  const streamBox = await expectBox(stream, '消息滚动区')
  const composerBox = await expectBox(composer, '消息输入框容器')
  const messageBox = await expectBox(messageColumn, '消息内容列')
  const inputBox = await expectBox(composerInput, '消息输入框')
  const titleBox = await expectBox(layoutTitle, '对话标题')
  const privateTagBox = await expectBox(privateTag, '私密标记')
  expect(headerBox.y + headerBox.height, '聊天头部在消息流上方').toBeLessThanOrEqual(streamBox.y + 1)
  expect(streamBox.y + streamBox.height, '消息流在输入台上方').toBeLessThanOrEqual(composerBox.y + 1)
  expectWithin(messageBox, streamBox, '消息内容列')
  expectWithin(inputBox, composerBox, '消息输入框')
  expectWithin(titleBox, headerBox, '对话标题')
  expectWithin(privateTagBox, headerBox, '私密标记')
  expect(titleBox.x + titleBox.width, '标题在私密标记左侧').toBeLessThanOrEqual(privateTagBox.x + 1)
  await expectBefore(list, chat, '会话列表位于聊天区之前')
  await expectBefore(header, stream, '聊天头部位于消息流之前')
  await expectBefore(stream, composer, '消息流位于输入台之前')
  await expectBefore(layoutTitle, privateTag, '对话标题位于私密标记之前')

  async function expectAgentNarrowLayout(width: number, height: number) {
    await page.setViewportSize({ width, height })
    await settleLayout(page)
    await expectNoHorizontalOverflow(page, `智能体 ${width}px`)
    const viewport = { x: 0, y: 0, width, height }
    const narrowWorkspace = await expectBox(workspace, `智能体页面框架 ${width}px`)
    const narrowList = await expectBox(list, `会话列表 ${width}px`)
    const narrowChat = await expectBox(chat, `聊天区 ${width}px`)
    expectWithin(narrowWorkspace, viewport, `智能体页面框架 ${width}px`)
    expectWithin(narrowList, narrowWorkspace, `会话列表 ${width}px`)
    expectWithin(narrowChat, narrowWorkspace, `聊天区 ${width}px`)
    expect(narrowList.x + narrowList.width, `会话列表与聊天区不重叠 ${width}px`).toBeLessThanOrEqual(narrowChat.x + 1)
    expect(narrowChat.width, `聊天区应为主栏 ${width}px`).toBeGreaterThan(narrowList.width)
    expectNoOverlap(narrowList, narrowChat, `会话列表/聊天区 ${width}px`)
    await expect(header).toBeVisible()
    await expect(composer).toBeVisible()
    await expect(composerInput).toBeVisible()
  }

  await expectAgentNarrowLayout(960, 640)
  await expectAgentNarrowLayout(1024, 768)
  await page.setViewportSize({ width: 1440, height: 900 })
  await settleLayout(page)

  await page.screenshot({ path: resolve(process.cwd(), '../output/playwright/desktop-creative/qa-2026-10-17/screenshots/agent-layout-after.png') })

  await card.scrollIntoViewIfNeeded()
  await page.screenshot({ path: resolve(process.cwd(), '../output/playwright/desktop-creative/qa-2026-10-17/screenshots/agent-action-card-after.png') })
  const rejected = page.waitForResponse((response) => response.url().endsWith(`/agent/actions/${proposed.actions[0].id}/reject`) && response.request().method() === 'POST')
  await card.getByRole('button', { name: '查看修改', exact: true }).click()
  const drawer = page.getByRole('dialog', { name: '审阅修改' })
  await expect(drawer).toBeVisible()
  await drawer.getByRole('button', { name: '拒绝', exact: true }).click()
  expect((await rejected).ok()).toBeTruthy()
  await expect.poll(async () => (await api(page, 'GET', `/agent/conversations/${id}`)).actions[0].status).toBe('rejected')
  // 抽屉不会自动关闭，后续操面前先关掉，避免遮罩拦截点击。
  await drawer.getByRole('button', { name: '关闭审阅', exact: true }).click()
  await expect(drawer).toHaveCount(0)

  await list.getByRole('textbox', { name: '搜索对话' }).fill('本周选题')
  await expect(list.getByText('本周选题与写作安排', { exact: true })).toBeVisible()
  await list.getByRole('textbox', { name: '搜索对话' }).fill('不存在的标题')
  await expect(list.getByText('没有匹配的对话', { exact: true })).toBeVisible()
  await list.getByRole('textbox', { name: '搜索对话' }).fill('')

  const titleInput = page.getByRole('textbox', { name: '对话标题' })
  await titleInput.fill('智能体顶栏改名')
  const titlePatch = page.waitForResponse((response) => response.url().endsWith(`/agent/conversations/${id}`) && response.request().method() === 'PATCH')
  await titleInput.press('Tab')
  expect((await titlePatch).ok()).toBeTruthy()
  await expect.poll(async () => (await api(page, 'GET', `/agent/conversations/${id}`)).conversation.title).toBe('智能体顶栏改名')

  await list.getByRole('button', { name: '对话操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '重命名', exact: true }).click()
  const rename = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '重命名对话', exact: true }) })
  await rename.getByRole('textbox').fill('智能体桌面复核')
  await rename.getByRole('button', { name: '保存', exact: true }).click()
  await expect(list.getByText('智能体桌面复核', { exact: true })).toBeVisible()
  await expect(page.getByRole('textbox', { name: '对话标题' })).toHaveValue('智能体桌面复核')
  await list.getByRole('button', { name: '对话操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '置顶', exact: true }).click()
  await expect(list.getByText('置顶', { exact: true })).toBeVisible()
  await expect(list.getByText('智能体桌面复核', { exact: true })).toBeVisible()
  await list.getByRole('button', { name: '新对话', exact: true }).click()
  await expect(page).toHaveURL(/\/agent$/)
  await list.getByRole('button', { name: '对话操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '取消置顶', exact: true }).click()
  await expect(list.getByText('置顶', { exact: true })).toHaveCount(0)
  await list.getByRole('button', { name: '对话操作', exact: true }).click()
  await page.getByRole('menuitem', { name: '删除', exact: true }).click()
  const remove = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '删除这段对话？', exact: true }) })
  await remove.getByRole('button', { name: '删除', exact: true }).click()
  await expect(page).toHaveURL(/\/agent$/)
  await expect(list.getByText('智能体桌面复核', { exact: true })).toHaveCount(0)
  expect((await page.request.get(`/api/v1/agent/conversations/${id}`)).status()).toBe(404)
  await page.getByRole('button', { name: /^用户菜单/ }).click()
  await page.getByRole('menuitem', { name: '设置…', exact: true }).click()
  await expect(page.getByTestId('desktop-settings-window')).toBeVisible()
  await expect(page).toHaveURL(/\/settings\/preferences$/)
})
