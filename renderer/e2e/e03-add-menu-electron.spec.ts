import { _electron, expect, test, type Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// W17 E-03：CF-P2-DOC-DRV-01 复核——真实 Electron 窗口中 `/agent` AddMenu 浮层可弹出、可达、Escape 关闭。
// 不新增批量执行/外部写入；这里只验证菜单入口与浮层交互。

async function api(page: Page, origin: string, method: string, path: string, data?: unknown) {
  const me = await page.evaluate(async () => (await fetch('/api/v1/auth/me')).json())
  return page.evaluate(async ({ url, method, data, csrf }) => {
    const response = await fetch(url, {
      method,
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    })
    const body = await response.text()
    if (!response.ok) throw new Error(`${method} ${url}: ${response.status} ${body}`)
    return body ? JSON.parse(body) : null
  }, { url: `${origin}/api/v1${path}`, method, data, csrf: me.csrf_token })
}

test('CF-P2-DOC-DRV-01：真实 Electron 窗口 AddMenu 浮层弹出/可达/Escape 关闭', async ({ baseURL }) => {
  test.skip(process.platform !== 'win32', '仅 Windows 客户端验收环境运行。')
  test.setTimeout(120_000)
  const profile = await mkdtemp(join(tmpdir(), 'ops-e03-electron-'))
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined

  try {
    app = await _electron.launch({
      executablePath: resolve('../desktop/node_modules/electron/dist/electron.exe'),
      args: [`--user-data-dir=${profile}`, resolve('../desktop/.build/main.js')],
      env: { ...process.env, OPS_DESKTOP_DEV_URL: baseURL! },
      timeout: 60_000,
    })
    const native = await app.firstWindow()
    await native.waitForLoadState('domcontentloaded').catch(() => undefined)

    await native.goto(`${baseURL}/login`)
    const registered = await native.evaluate(async ({ username, password }) => {
      const response = await fetch('/api/v1/auth/register', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password }),
      })
      return { status: response.status, body: await response.text() }
    }, { username: `e03-electron-${Date.now()}`, password: 'local-e2e-password-123' })
    expect(registered.status, registered.body).toBe(200)

    const account = await api(native, baseURL!, 'POST', '/accounts', { platform: 'xhs', name: 'E-03 Electron 验收号', content_format: 'image_note', type_note: '' }) as { id: string }
    // 模型自检通过前输入台处于锁定态，AddMenu 不可操作；与既有桌面 Agent 用例同口径先备齐模拟模型。
    const provider = await api(native, baseURL!, 'POST', '/model-providers', {
      name: 'E-03 Electron 验收模型',
      base_url: process.env.OPS_E2E_MOCK_BASE_URL || 'http://127.0.0.1:8297/v1',
      api_key: 'local-e2e-key',
      models: ['mock-agent-tested'],
    }) as { id: string }
    await api(native, baseURL!, 'PUT', '/model-routes', [{ task_type: 'agent_chat', provider_id: provider.id, model: 'mock-agent-tested' }])
    await api(native, baseURL!, 'POST', `/model-providers/${provider.id}/selftest`, {})
    const me = await api(native, baseURL!, 'GET', '/auth/me') as { user_id?: string; username: string; workspace: { id: string } }
    await native.evaluate(({ key, id }) => localStorage.setItem(key, id), {
      key: `ops.currentAccount.v2:${me.user_id ?? me.username}:${me.workspace.id}`,
      id: account.id,
    })

    await native.goto(`${baseURL}/agent`)
    const privacy = native.getByRole('dialog').filter({ has: native.getByRole('heading', { name: '智能体隐私说明', exact: true }) })
    await privacy.waitFor({ state: 'visible', timeout: 5_000 }).catch(() => undefined)
    if (await privacy.isVisible().catch(() => false)) await privacy.getByRole('button', { name: '我知道了', exact: true }).click()

    // 等待 AI 对话工作台就绪，再定位输入台触发按钮（避免页面未挂载完就查 testid）。
    await expect(native.getByRole('heading', { name: '让智能体接手一件运营工作', exact: true })).toBeVisible()
    // 触发按钮 testid 存在；点击后菜单列表在真实 Electron 窗口内弹出且可达。
    const trigger = native.getByTestId('desktop-agent-add-menu-trigger')
    await expect(trigger).toBeVisible()
    await trigger.click()
    const list = native.getByTestId('desktop-agent-add-menu-list')
    await expect(list).toBeVisible()
    await expect(list.getByRole('menuitem', { name: /例行任务/ })).toBeVisible()

    // 点击浮层外区域关闭；再打开一次验证 Escape 关闭。
    await native.mouse.click(12, 12)
    await expect(list).toHaveCount(0)
    await trigger.click()
    await expect(list).toBeVisible()
    await native.keyboard.press('Escape')
    await expect(list).toHaveCount(0)
  } finally {
    // 与既有真实 Electron 用例同口径：先强制退出主进程，避免后台轮询/工作进程拖住 teardown。
    await app?.evaluate(({ app }) => app.exit(0)).catch(() => undefined)
    await app?.close().catch(() => undefined)
    await rm(profile, { recursive: true, force: true }).catch(() => undefined)
  }
})
