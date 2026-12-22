import { readFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { api, registerAccount } from './support'

// B-06 / UD-06-1～UD-06-4：工作区内显式共享、被共享人导出与撤销失效。
// 本地 E2E 使用两个工作区成员（owner + 通过邀请码加入的 editor），不依赖任何外部平台账号。
test('B-06 多角色共享、导出（Markdown/JSON）与撤销失效', async ({ browser, baseURL }) => {
  test.setTimeout(180_000)
  const ownerContext = await browser.newContext({ baseURL: baseURL!, viewport: { width: 1440, height: 1000 } })
  const editorContext = await browser.newContext({ baseURL: baseURL!, viewport: { width: 1440, height: 1000 } })
  try {
    const ownerPage = await ownerContext.newPage()
    const account = await registerAccount(ownerPage) as { id: string }
    // 浏览器项目默认非桌面 presentation；对话共享入口挂在桌面工作台 header，进入对话前切到桌面形态。
    await ownerPage.addInitScript(() => {
      const apply = () => { document.documentElement.dataset.presentation = 'ops-creative-desktop' }
      if (document.documentElement) apply()
      else document.addEventListener('DOMContentLoaded', apply, { once: true })
    })
    const conversation = await api(ownerPage, 'POST', '/agent/conversations', {
      title: 'B06 共享导出旅程',
      account_id: account.id,
    }) as { id: string }
    const mockBase = process.env.OPS_E2E_MOCK_BASE_URL ?? 'http://127.0.0.1:8297/v1'
    const provider = await api(ownerPage, 'POST', '/model-providers', {
      name: 'B06 本地 mock', base_url: mockBase, api_key: 'local-e2e-key', models: ['mock-agent-tested'],
    }) as { id: string }
    await api(ownerPage, 'POST', `/model-providers/${provider.id}/selftest`, {})
    await api(ownerPage, 'PUT', '/model-routes', [{ task_type: 'agent_chat', provider_id: provider.id, model: 'mock-agent-tested' }])
    // 发送一条真实消息并等待本地 mock 模型运行结束（mock，不代表真实模型）；导出必须包含对话内容。
    // 发送消息接口返回 SSE 流，不能用只解析 JSON 的 api() 辅助函数。
    const ownerMe = await (await ownerPage.request.get('/api/v1/auth/me')).json() as { csrf_token: string }
    const sent = await ownerPage.request.post(`/api/v1/agent/conversations/${conversation.id}/messages`, {
      data: { text: 'B06 共享消息正文' },
      headers: { 'X-CSRF-Token': ownerMe.csrf_token },
    })
    expect(sent.ok(), '发送 B06 消息').toBeTruthy()
    await sent.text() // 消费完 SSE 流，避免长连接占用阻塞后续页面导航
    await expect.poll(async () => (await api(ownerPage, 'GET', `/agent/conversations/${conversation.id}`)).active_run, { timeout: 30_000 }).toBeNull()

    const invite = await api(ownerPage, 'POST', '/workspaces/current/invites', { role: 'editor', max_uses: 1, days: 1 }) as { code: string }
    const editorUsername = `b06-editor-${Date.now()}`
    const joined = await editorContext.request.post('/api/v1/auth/register', {
      data: { username: editorUsername, password: 'local-e2e-password-123', invite_code: invite.code },
    })
    expect(joined.ok(), '通过邀请码注册工作区编辑者').toBeTruthy()
    const editorPage = await editorContext.newPage()
    await editorPage.goto('/agent')
    const editorMe = await api(editorPage, 'GET', '/auth/me') as { user_id: string; workspace: { id: string } }
    expect(editorMe.workspace.id).toBe((await api(ownerPage, 'GET', '/auth/me')).workspace.id)

    // 默认不共享：被共享人列表为空，导出返回 404（不泄露对话是否存在）。
    expect(await api(editorPage, 'GET', '/agent/shared-conversations')).toEqual([])
    const denied = await editorPage.request.get(`/api/v1/agent/conversations/${conversation.id}/export?format=markdown`)
    expect(denied.status()).toBe(404)

    // owner 在对话页共享抽屉中显式选择成员、只读权限并提交。
    await ownerPage.goto(`/agent/c/${conversation.id}`)
    const ownerPrivacy = ownerPage.getByRole('dialog').filter({ has: ownerPage.getByRole('heading', { name: '智能体隐私说明', exact: true }) })
    await ownerPrivacy.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {})
    if (await ownerPrivacy.isVisible()) {
      await ownerPrivacy.getByRole('button', { name: '我知道了', exact: true }).click()
      await expect(ownerPrivacy).toBeHidden()
    }
    const shareButton = ownerPage.getByRole('button', { name: '共享', exact: true })
    await expect(shareButton).toBeVisible({ timeout: 15_000 })
    await shareButton.click()
    const drawer = ownerPage.getByRole('dialog', { name: '对话共享', exact: true })
    await expect(drawer).toBeVisible()
    await drawer.getByLabel('选择共享成员').selectOption(editorMe.user_id)
    await drawer.getByLabel('共享权限').selectOption('readonly')
    const created = ownerPage.waitForResponse((response) =>
      response.url().endsWith(`/api/v1/agent/conversations/${conversation.id}/shares`) && response.request().method() === 'POST')
    await drawer.getByRole('button', { name: '添加共享', exact: true }).click()
    expect((await created).status()).toBe(200)
    const shareRow = drawer.locator('.conversation-share-row').filter({ hasText: editorUsername })
    await expect(shareRow).toBeVisible()
    await expect(shareRow).toContainText('只读')

    // 被共享人：列出共享对话并导出脱敏 Markdown / JSON。
    await expect.poll(async () => {
      const shared = await api(editorPage, 'GET', '/agent/shared-conversations') as Array<{ conversation_id: string; permission: string; title: string }>
      return shared.find((item) => item.conversation_id === conversation.id)?.permission ?? null
    }).toBe('readonly')
    const md = await editorPage.request.get(`/api/v1/agent/conversations/${conversation.id}/export?format=markdown`)
    expect(md.status()).toBe(200)
    const mdText = await md.text()
    expect(mdText).toContain('B06 共享导出旅程')
    expect(mdText).toContain('B06 共享消息正文')
    const json = await editorPage.request.get(`/api/v1/agent/conversations/${conversation.id}/export?format=json`)
    expect(json.status()).toBe(200)
    const exported = await json.json() as { format: string; messages: Array<{ content: string }> }
    expect(exported.format).toBe('json')
    expect(exported.messages.some((message) => message.content.includes('B06 共享消息正文'))).toBeTruthy()

    // owner 在对话页导出 Markdown（真实浏览器下载），并验证 PDF 在无桌面桥时如实提示。
    await drawer.getByRole('button', { name: '关闭', exact: true }).click()
    await expect(drawer).toHaveCount(0)
    const exportMenu = ownerPage.getByRole('button', { name: /^导出/ })
    await exportMenu.click()
    await ownerPage.getByRole('menuitem', { name: 'PDF（桌面端）', exact: true }).click()
    await expect(ownerPage.getByText('PDF 导出仅桌面端可用', { exact: true })).toBeVisible()
    await exportMenu.click()
    const [download] = await Promise.all([
      ownerPage.waitForEvent('download'),
      ownerPage.getByRole('menuitem', { name: 'Markdown', exact: true }).click(),
    ])
    expect(download.suggestedFilename()).toBe('B06-共享导出旅程.md')
    expect(readFileSync(await download.path(), 'utf8')).toContain('B06 共享消息正文')

    // owner 撤销共享：列表标已撤销，被共享人列表与导出立即失效。
    await ownerPage.getByRole('button', { name: '共享', exact: true }).click()
    await expect(drawer).toBeVisible()
    const revoked = ownerPage.waitForResponse((response) =>
      response.url().includes('/api/v1/agent/conversation-shares/') && response.request().method() === 'DELETE')
    await drawer.getByRole('button', { name: '撤销共享', exact: true }).click()
    expect((await revoked).status()).toBe(200)
    await expect(drawer.getByText('已撤销', { exact: true })).toBeVisible()
    await expect.poll(async () => (await api(editorPage, 'GET', '/agent/shared-conversations')).length).toBe(0)
    const afterRevoke = await editorPage.request.get(`/api/v1/agent/conversations/${conversation.id}/export?format=markdown`)
    expect(afterRevoke.status()).toBe(404)
  } finally {
    await editorContext.close()
    await ownerContext.close()
  }
})