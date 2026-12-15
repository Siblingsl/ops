import { createServer, type Server } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import type { AddressInfo } from 'node:net'
import { expect, test, type Page } from '@playwright/test'

// DV2-90：N01–N04 原生页交互级回归。
// 这些页面不在 renderer 路由里，visual-baseline.spec.ts 只锁结构；这里用最小静态服务 + 原生 API stub
// 验证真实按钮/输入/回调，不伪造页面里不存在的入口。
test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai' })

let staticServer: Server | undefined
let baseUrl = ''

const STATIC_ROOTS: Array<{ prefix: string; root: string }> = [
  { prefix: '/settings', root: resolve(process.cwd(), '../desktop/public/settings') },
  { prefix: '/extension', root: resolve(process.cwd(), '../desktop/chrome-extension') },
  { prefix: '/bridge', root: resolve(process.cwd(), '../desktop/src/browser-bridge') },
]

function contentType(path: string) {
  return ({
    '.html': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
  } as Record<string, string>)[extname(path)] ?? 'application/octet-stream'
}

test.beforeAll(async () => {
  staticServer = createServer(async (request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const pathname = decodeURIComponent(url.pathname)
    // N01 的页面在 /settings/offline.html，但样式与脚本写的是 /settings.css、/offline/offline.js。
    const relative = pathname === '/settings.css'
      ? { root: resolve(process.cwd(), '../desktop/public/settings'), file: 'settings.css' }
      : pathname === '/desktop-theme.js'
        ? { root: resolve(process.cwd(), '../desktop/public/settings'), file: 'desktop-theme.js' }
        : pathname === '/offline/offline.js'
          ? { root: resolve(process.cwd(), '../desktop/public/settings'), file: 'offline.js' }
          : STATIC_ROOTS.map((entry) => ({ ...entry, file: pathname.slice(entry.prefix.length + 1) }))
            .find((entry) => pathname.startsWith(`${entry.prefix}/`))
    if (!relative) {
      response.writeHead(404).end('not found')
      return
    }
    try {
      const body = await readFile(resolve(relative.root, relative.file))
      response.writeHead(200, { 'content-type': contentType(relative.file), 'cache-control': 'no-store' }).end(body)
    } catch {
      response.writeHead(404).end('not found')
    }
  })
  await new Promise<void>((done) => staticServer!.listen(0, '127.0.0.1', done))
  const { port } = staticServer!.address() as AddressInfo
  baseUrl = `http://127.0.0.1:${port}`
})

test.afterAll(async () => {
  await new Promise<void>((done) => staticServer?.close(() => done()))
})

async function stubOfflinePage(page: Page) {
  await page.addInitScript(() => {
    const calls = { retry: 0, login: 0, settings: 0 }
    ;(window as any).__offlineCalls = calls
    ;(window as any).opsDesktopSettings = {
      getInfo: async () => ({
        apiOrigin: 'https://ops.example.com',
        appVersion: '9.9.9',
        aiStatus: 'AI 服务已连接',
        failureReason: null,
      }),
      retryBusinessPage: async () => { calls.retry += 1 },
      openLoginPage: async () => { calls.login += 1 },
      openSettings: async () => { calls.settings += 1 },
    }
  })
}

async function stubSidepanel(page: Page, paired: boolean) {
  await page.addInitScript(({ paired, calls }) => {
    ;(window as any).__sidepanelCalls = calls
    ;(window as any).chrome = {
      tabs: {
        query: (_query: unknown, callback: (tabs: unknown[]) => void) => callback([
          { id: 7, url: 'https://example.com/article/1', title: '示例文章' },
        ]),
      },
      storage: {
        local: {
          get: (_keys: string[], callback: (data: Record<string, unknown>) => void) => callback({ paired }),
        },
      },
      runtime: {
        lastError: undefined,
        sendMessage: (message: unknown, callback?: (response: unknown) => void) => {
          calls.messages.push(message)
          callback?.({ accepted: true })
        },
      },
    }
  }, { paired, calls: { messages: [] as unknown[] } })
}

async function stubPopup(page: Page, data: Record<string, unknown>, permission: 'denied' | 'granted' = 'denied') {
  await page.addInitScript(({ data, permission }) => {
    const calls = { requests: 0 }
    ;(window as any).__popupCalls = calls
    ;(window as any).chrome = {
      storage: {
        local: {
          get: (_keys: string[], callback: (value: Record<string, unknown>) => void) => callback(data),
        },
      },
      permissions: {
        contains: (_query: unknown, callback: (granted: boolean) => void) => callback(permission === 'granted'),
        request: (_query: unknown, callback: (granted: boolean) => void) => {
          calls.requests += 1
          callback(permission === 'granted')
        },
      },
    }
  }, { data, permission })
}

async function stubBridge(page: Page) {
  await page.addInitScript(() => {
    const calls = { confirm: 0, revoke: 0, dispatch: [] as Array<{ action: string; payload: unknown; requestId?: string }> }
    let listener: ((snap: unknown) => void) | undefined
    const snap = {
      state: 'pairing',
      generation: 3,
      host: { host_instance_id: '12345678-aaaa-bbbb-cccc-dddddddddddd', connected_at: '2026-12-15T02:00:00.000Z' },
      pairing: { code: '654321', expires_at: '2026-12-15T02:05:00.000Z', expired: false },
      ledger: [{
        request_id: 'req-abcdef123456',
        action: 'tabs_list',
        state: 'succeeded',
        created_at: '2026-12-15T02:00:01.000Z',
        dispatched_at: '2026-12-15T02:00:02.000Z',
        error_code: '',
      }],
      events: [{ at: '2026-12-15T02:00:03.000Z', kind: 'pairing', message: '等待扩展确认短码' }],
    }
    ;(window as any).__bridgeCalls = calls
    ;(window as any).__bridgeUpdate = (next: unknown) => listener?.(next)
    ;(window as any).opsBridgeDiag = {
      getState: async () => snap,
      onUpdate: (callback: (next: unknown) => void) => { listener = callback },
      confirmPairing: async () => { calls.confirm += 1 },
      revoke: async () => { calls.revoke += 1 },
      dispatch: async (action: string, payload: unknown, requestId?: string) => {
        calls.dispatch.push({ action, payload, requestId })
        return { ok: true, action, request_id: requestId ?? 'auto-generated' }
      },
    }
  })
}

test('N01 离线页展示客户端信息，重试连接触发原生回调（页面无独立刷新入口）', async ({ page }) => {
  await stubOfflinePage(page)
  await page.goto(`${baseUrl}/settings/offline.html`)

  await expect(page.locator('#origin')).toHaveText('https://ops.example.com')
  await expect(page.locator('#version')).toHaveText('9.9.9')
  await expect(page.locator('#ai-status')).toHaveText('AI 服务已连接')

  await page.getByRole('button', { name: '重试连接', exact: true }).click()
  await expect(page.locator('#action-status')).toHaveText('正在连接线上服务…')
  expect(await page.evaluate(() => (window as any).__offlineCalls.retry)).toBe(1)

  await page.getByRole('button', { name: '重新登录', exact: true }).click()
  await expect(page.locator('#action-status')).toHaveText('正在打开登录页面…')
  expect(await page.evaluate(() => (window as any).__offlineCalls.login)).toBe(1)

  // 页面只有「重试连接」，没有单独的「刷新」按钮；不造不存在的入口。
  await expect(page.getByRole('button', { name: /^刷新$/ })).toHaveCount(0)
})

test('N02 扩展侧边栏未配对态：状态文案与发送/停止禁用', async ({ page }) => {
  await stubSidepanel(page, false)
  await page.goto(`${baseUrl}/extension/sidepanel.html`)

  await expect(page.locator('#state')).toHaveText('未配对——请先在 OPS 桌面端完成配对')
  await expect(page.locator('#state')).toHaveClass(/bad/)
  await expect(page.locator('#send')).toBeDisabled()
  await expect(page.locator('#stop')).toBeDisabled()

  await page.locator('#send').evaluate((button) => (button as HTMLButtonElement).click())
  expect(await page.evaluate(() => (window as any).__sidepanelCalls.messages.length)).toBe(0)
})

test('N02 扩展侧边栏已配对态：会话标题、发送受理与停止请求', async ({ page }) => {
  await stubSidepanel(page, true)
  await page.goto(`${baseUrl}/extension/sidepanel.html`)

  await expect(page.locator('#state')).toHaveText('已配对（OPS 桌面端已连接）')
  await expect(page.locator('#state')).toHaveClass(/ok/)
  await expect(page.locator('#tab')).toHaveText('示例文章（https://example.com）')
  await expect(page.locator('#send')).toBeEnabled()
  await expect(page.locator('#stop')).toBeEnabled()

  await page.locator('#input').fill('看看这篇文章的标题')
  await page.locator('#send').click()
  await expect(page.locator('#messages .msg.user')).toHaveText('看看这篇文章的标题')
  await expect(page.locator('#messages .msg.assistant')).toContainText('已受理；请在 OPS 主界面查看回复与操作卡片。')

  const messages = await page.evaluate(() => (window as any).__sidepanelCalls.messages)
  expect(messages).toHaveLength(1)
  expect(messages[0]).toMatchObject({
    type: 'sidepanel_input',
    text: '看看这篇文章的标题',
    tab: { id: 7, title: '示例文章', origin: 'https://example.com' },
  })

  await page.locator('#stop').click()
  await expect(page.locator('#messages .msg.assistant').last()).toHaveText('已请求停止当前任务。')
  expect(await page.evaluate(() => (window as any).__sidepanelCalls.messages.at(-1))).toEqual({ type: 'sidepanel_stop' })
})

test('N03 配对弹窗未配对：展示短码与提示，拒绝 debugger 授权后保持未授权（页面无复制/短码输入入口）', async ({ page }) => {
  await stubPopup(page, {
    host_state: 'connected',
    paired: false,
    pairing_code: '654321',
    pairing_expires_at: Date.now() + 5 * 60_000,
    extension_instance_id: 'abcdef123456',
    last_commands: [{ ok: true, action: 'tabs_list', took: 8 }],
  })
  await page.goto(`${baseUrl}/extension/popup.html`)

  await expect(page.locator('#paired')).toHaveText('已连接，未配对')
  await expect(page.locator('#pairing-box')).toBeVisible()
  await expect(page.locator('#code')).toHaveText('654321')
  await expect(page.locator('#hint')).toContainText('短码 5 分钟内有效')
  await expect(page.locator('#cmds li')).toContainText('✓ tabs_list · 8ms')

  // 产品没有「复制短码」按钮，也没有短码输入/校验框；只有诊断窗确认配对。
  await expect(page.getByRole('button', { name: /复制/ })).toHaveCount(0)
  await expect(page.locator('input')).toHaveCount(0)

  // popup.js 在拒绝回调里先写「用户拒绝」，紧接着 refreshDebuggerPermission() 又写回「未授权」；
  // 同步覆盖导致「用户拒绝」不可稳定观测，这里断言最终失败态与请求已发生。
  await page.getByRole('button', { name: '启用可信输入', exact: true }).click()
  expect(await page.evaluate(() => (window as any).__popupCalls.requests)).toBe(1)
  await expect(page.locator('#debugger-state')).toHaveText('未授权')
  await expect(page.getByRole('button', { name: '启用可信输入', exact: true })).toBeEnabled()
})

test('N03 配对弹窗已配对：隐藏短码并提示配对生效', async ({ page }) => {
  await stubPopup(page, {
    host_state: 'connected',
    paired: true,
    pairing_code: '654321',
    pairing_expires_at: Date.now() + 5 * 60_000,
    extension_instance_id: 'abcdef123456',
    last_commands: [],
  })
  await page.goto(`${baseUrl}/extension/popup.html`)

  await expect(page.locator('#paired')).toHaveText('已连接并配对')
  await expect(page.locator('#pairing-box')).toBeHidden()
  await expect(page.locator('#hint')).toHaveText('配对生效中；会话密钥保存在本扩展本地存储。')
})

test('N04 桥诊断：渲染状态/短码/账本，确认配对与撤销触发原生方法（页面无刷新/复制按钮）', async ({ page }) => {
  await stubBridge(page)
  await page.goto(`${baseUrl}/bridge/diagnostics.html`)

  await expect(page.locator('#state')).toHaveText('pairing')
  await expect(page.locator('#generation')).toHaveText('3')
  await expect(page.locator('#host')).toContainText('12345678…')
  await expect(page.locator('#code')).toHaveText('654321')
  await expect(page.locator('#ledger tbody tr')).toContainText('req-abcdef123…')
  await expect(page.locator('#ledger tbody tr')).toContainText('succeeded')
  await expect(page.locator('#events')).toContainText('等待扩展确认短码')

  await page.getByRole('button', { name: '确认配对（短码一致后）' }).click()
  expect(await page.evaluate(() => (window as any).__bridgeCalls.confirm)).toBe(1)

  // 模拟主进程推送已配对快照，验证 onUpdate 渲染链路。
  await page.evaluate(() => {
    ;(window as any).__bridgeUpdate({
      state: 'paired',
      generation: 4,
      host: { host_instance_id: '12345678-aaaa-bbbb-cccc-dddddddddddd', connected_at: '2026-12-15T02:00:00.000Z' },
      pairing: null,
      ledger: [],
      events: [],
    })
  })
  await expect(page.locator('#state')).toHaveText('paired')
  await expect(page.locator('#generation')).toHaveText('4')
  await expect(page.locator('#pairing-row')).toBeHidden()

  await page.getByRole('button', { name: '停止 / 撤销授权' }).click()
  expect(await page.evaluate(() => (window as any).__bridgeCalls.revoke)).toBe(1)

  await expect(page.getByRole('button', { name: /刷新/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: /复制诊断/ })).toHaveCount(0)
})

test('N04 桥诊断：非法 payload 不进派发，合法 payload 携带 action/request_id 派发', async ({ page }) => {
  await stubBridge(page)
  await page.goto(`${baseUrl}/bridge/diagnostics.html`)

  await page.locator('#payload').fill('{')
  await page.getByRole('button', { name: '派发', exact: true }).click()
  await expect(page.locator('#result')).toContainText('payload JSON 错误：')
  expect(await page.evaluate(() => (window as any).__bridgeCalls.dispatch.length)).toBe(0)

  await page.locator('#action').selectOption('navigate')
  await page.locator('#request_id').fill('req-1')
  await page.locator('#payload').fill('{"tab_id":7,"url":"https://example.com"}')
  await page.getByRole('button', { name: '派发', exact: true }).click()
  await expect(page.locator('#result')).toContainText('dispatch ->')
  await expect(page.locator('#result')).toContainText('"request_id": "req-1"')
  expect(await page.evaluate(() => (window as any).__bridgeCalls.dispatch)).toEqual([{
    action: 'navigate',
    payload: { tab_id: 7, url: 'https://example.com' },
    requestId: 'req-1',
  }])
})