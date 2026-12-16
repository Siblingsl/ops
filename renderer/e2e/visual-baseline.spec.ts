import { createServer, type Server } from 'node:http'
import { readFile } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { api, preferDesktopAccount } from './support'

// DV2 十页永久视觉回归基线。
// 设计基准来自 docs/design/desktop-v2/pages（被 .gitignore 排除，CI 没有设计 HTML），
// 所以这里把已验收的生产态固化成截图；任何后续改动让间距、色值、版式漂移都会在此失败。
// 快照按平台分目录（Playwright 默认 -win32/-linux 后缀），Windows 本地与 Linux CI 各有一份。
test.use({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai' })

const STATIC_PORT = 5399
let staticServer: Server | undefined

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
    const url = new URL(request.url ?? '/', `http://127.0.0.1:${STATIC_PORT}`)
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
  await new Promise<void>((done) => staticServer!.listen(STATIC_PORT, '127.0.0.1', done))
})

test.afterAll(async () => {
  await new Promise<void>((done) => staticServer?.close(() => done()))
})

async function settle(page: Page) {
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(250)
}

/**
 * 页面里有些文案天然随时间变化：顶部“12 月 8 日，星期二”、“5 分钟前”、
 * “上次保存 今天 17:18”，以及 fmtTime 非当天/非昨天分支的“12月13日 16:46”
 * “2026年12月13日 16:46”。视觉基线锁的是版式与色值，不锁这些时钟文案；
 * 统一替换成固定 token，避免第二天跑基线就红。
 */
async function normalizeVolatile(page: Page) {
  await page.evaluate(() => {
    for (const element of document.querySelectorAll('*')) {
      if (element.children.length > 0) continue
      const text = element.textContent ?? ''
      if (!text || text.length > 80) continue
      const next = text
        .replace(/\d{1,2} 月 \d{1,2} 日，星期[一二三四五六日]/g, '12 月 8 日，星期二')
        .replace(/\d+ 分钟前|\d+ 小时前|\d+ 天前/g, '刚刚')
        .replace(/今天 \d{1,2}:\d{2}/g, '今天 09:00')
        .replace(/昨天 \d{1,2}:\d{2}/g, '昨天 09:00')
        .replace(/\d{4}年\d{1,2}月\d{1,2}日 \d{2}:\d{2}/g, '2026年12月8日 09:00')
        .replace(/\d{1,2}月\d{1,2}日 \d{2}:\d{2}/g, '12月8日 09:00')
        .replace(/第 \d+ 版/g, '第 1 版')
      if (next !== text) element.textContent = next
    }
  })
}

async function expectShot(page: Page, name: string) {
  await normalizeVolatile(page)
  await settle(page)
  await expect(page).toHaveScreenshot(name, {
    animations: 'disabled',
    caret: 'hide',
    maxDiffPixelRatio: 0.002,
  })
}

async function electron(page: Page) {
  await page.addInitScript(() => {
    const ua = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${ua} Electron/44.8.0` })
  })
}

/**
 * 视觉基线要求工作区名、账号名每次一致，不能带 Date.now() 之类随机后缀。
 * 固定用户名首次注册；本地重复跑命中 409 时改走登录，CI 新库则每次都是注册。
 */
async function ensureSession(page: Page, username: string) {
  await page.goto('/login')
  const status = await page.evaluate(async ({ name, password }) => {
    const response = await fetch('/api/v1/auth/register', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: name, password }),
    })
    return response.status
  }, { name: username, password: 'local-e2e-password-123' })
  expect([200, 422]).toContain(status)
  if (status === 422) {
    await page.getByLabel('用户名', { exact: true }).fill(username)
    await page.getByLabel('密码', { exact: true }).fill('local-e2e-password-123')
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await page.waitForFunction(() => location.pathname !== '/login')
  }
}

async function mockChrome(page: Page, values: Record<string, unknown>) {
  await page.addInitScript((seed) => {
    const listeners: Array<(changes: Record<string, unknown>, area: string) => void> = []
    ;(window as unknown as { chrome: unknown }).chrome = {
      tabs: {
        query: (_query: unknown, callback: (tabs: unknown[]) => void) => callback([{
          id: 7,
          title: '公众号后台 · 内容管理',
          url: 'https://mp.weixin.qq.com/cgi-bin/home',
        }]),
      },
      storage: {
        local: {
          get: (_keys: unknown, callback: (value: Record<string, unknown>) => void) => callback(seed),
        },
        onChanged: { addListener: (listener: (changes: Record<string, unknown>, area: string) => void) => listeners.push(listener) },
      },
    }
  }, values)
}

function n04State() {
  return {
    state: 'paired',
    generation: 3,
    host: { host_instance_id: 'host-1234567890', connected_at: '2026-12-01T00:30:00.000Z' },
    pairing: null,
    ledger: [
      { request_id: 'req-000000000001', action: 'tab.list', state: 'succeeded', created_at: '2026-12-01T00:31:00.000Z', dispatched_at: '2026-12-01T00:31:01.000Z', error_code: '' },
      { request_id: 'req-000000000002', action: 'page.open', state: 'succeeded', created_at: '2026-12-01T00:32:00.000Z', dispatched_at: '2026-12-01T00:32:01.000Z', error_code: '' },
      { request_id: 'req-000000000003', action: 'page.screenshot', state: 'unknown_outcome', created_at: '2026-12-01T00:33:00.000Z', dispatched_at: null, error_code: 'E_TIMEOUT' },
    ],
    events: [
      { at: '2026-12-01T00:31:00.000Z', kind: 'dispatch', message: 'tab.list 已派发' },
      { at: '2026-12-01T00:33:00.000Z', kind: 'outcome', message: 'page.screenshot 超时，结果未知' },
    ],
  }
}

async function ensureAccount(page: Page, name: string, platform: 'xhs' | 'wechat_mp' = 'xhs', contentFormat = 'image_note') {
  const accounts = await api(page, 'GET', '/accounts') as Array<{ id: string; name: string }>
  const existing = accounts.find((item) => item.name === name)
  if (existing) return existing
  return api(page, 'POST', '/accounts', {
    platform,
    name,
    content_format: contentFormat,
    type_note: '',
  }) as Promise<{ id: string; name: string }>
}

async function ensureWork(page: Page, accountId: string, title: string) {
  const works = await api(page, 'GET', `/accounts/${accountId}/works`) as Array<{ id: string; title: string }>
  const existing = works.find((item) => item.title === title)
  if (existing) return existing
  return api(page, 'POST', `/accounts/${accountId}/works`, { title }) as Promise<{ id: string; title: string }>
}

test('N01 离线断网页', async ({ page }) => {
  await page.addInitScript(() => {
    ;(window as unknown as { opsDesktopSettings: unknown }).opsDesktopSettings = {
      getInfo: async () => ({
        apiOrigin: 'https://ops-api.88813888.xyz',
        appVersion: '0.1.0',
        aiStatus: '未配置模型时，AI 功能不可用；已写内容保存在本机草稿。',
        failureReason: '',
      }),
      openSettings: async () => undefined,
      openLoginPage: async () => undefined,
      retryBusinessPage: async () => undefined,
    }
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`http://127.0.0.1:${STATIC_PORT}/settings/offline.html`)
  await expect(page.getByRole('heading', { name: '无法连接线上服务' })).toBeVisible()
  await expect(page.locator('#origin')).toHaveText('https://ops-api.88813888.xyz')
  await expectShot(page, 'n01-offline-1440.png')
})

test('N02 扩展侧边对话', async ({ page }) => {
  await mockChrome(page, {
    paired: true,
    host_state: 'connected',
    pairing_code: '',
    pairing_expires_at: 0,
    extension_instance_id: 'extension-abcdef123456',
    last_commands: [
      { ok: true, action: 'tab.list', took: 12 },
      { ok: true, action: 'page.open', took: 31 },
      { ok: false, action: 'page.screenshot', took: 5000 },
    ],
  })
  await page.setViewportSize({ width: 400, height: 900 })
  await page.goto(`http://127.0.0.1:${STATIC_PORT}/extension/sidepanel.html`)
  await expect(page.getByText('已配对（OPS 桌面端已连接）')).toBeVisible()
  await expectShot(page, 'n02-sidepanel-400x900.png')
})

test('N02 扩展侧边对话·未配对', async ({ page }) => {
  await mockChrome(page, {
    paired: false,
    host_state: 'disconnected_host_not_running',
    pairing_code: '',
    pairing_expires_at: 0,
    extension_instance_id: 'extension-abcdef123456',
    last_commands: [],
  })
  await page.setViewportSize({ width: 400, height: 900 })
  await page.goto(`http://127.0.0.1:${STATIC_PORT}/extension/sidepanel.html`)
  await expect(page.getByText('未配对——请先在 OPS 桌面端完成配对')).toBeVisible()
  await expectShot(page, 'n02-sidepanel-unpaired-400x900.png')
})

test('N03 扩展配对弹窗', async ({ page }) => {
  await mockChrome(page, {
    paired: true,
    host_state: 'connected',
    pairing_code: '',
    pairing_expires_at: 0,
    extension_instance_id: 'extension-abcdef123456',
    last_commands: [
      { ok: true, action: 'tab.list', took: 12 },
      { ok: true, action: 'page.open', took: 31 },
    ],
  })
  await page.setViewportSize({ width: 284, height: 600 })
  await page.goto(`http://127.0.0.1:${STATIC_PORT}/extension/popup.html`)
  await expect(page.locator('h1')).toHaveText('OPS Browser Bridge')
  await expectShot(page, 'n03-popup-284.png')
})

test('N03 扩展配对弹窗·未配对短码', async ({ page }) => {
  await mockChrome(page, {
    paired: false,
    host_state: 'disconnected_host_not_running',
    pairing_code: '654321',
    pairing_expires_at: Date.now() + 600000,
    extension_instance_id: 'extension-abcdef123456',
    last_commands: [],
  })
  await page.setViewportSize({ width: 284, height: 600 })
  await page.goto(`http://127.0.0.1:${STATIC_PORT}/extension/popup.html`)
  await expect(page.locator('#code')).toHaveText('654321')
  await expectShot(page, 'n03-popup-unpaired-284.png')
})

test('N04 浏览器桥诊断', async ({ page }) => {
  await page.addInitScript((snap) => {
    ;(window as unknown as { opsBridgeDiag: unknown }).opsBridgeDiag = {
      getState: async () => snap,
      onUpdate: () => undefined,
      confirmPairing: async () => undefined,
      revoke: async () => undefined,
      dispatch: async () => ({ ok: true }),
    }
  }, n04State())
  await page.setViewportSize({ width: 860, height: 700 })
  await page.goto(`http://127.0.0.1:${STATIC_PORT}/bridge/diagnostics.html`)
  await expect(page.locator('#state')).toHaveText('paired')
  await expectShot(page, 'n04-diagnostics-860.png')
})

test('A01 登录默认态', async ({ page }) => {
  await electron(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/login')
  await expect(page.getByLabel('密码', { exact: true })).toBeVisible()
  await expectShot(page, 'a01-login-1440.png')
})

test('A01 注册默认态', async ({ page }) => {
  await electron(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto('/register')
  await expect(page.getByRole('heading', { name: '注册', exact: true })).toBeVisible()
  await expectShot(page, 'a01-register-1440.png')
})

test('A01 首次初始化 960', async ({ page }) => {
  await electron(page)
  await page.route('**/api/v1/auth/status', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ needs_setup: true }),
  }))
  await page.setViewportSize({ width: 960, height: 860 })
  await page.goto('/setup')
  await expect(page.getByRole('heading', { name: '设置登录账号' })).toBeVisible()
  await expectShot(page, 'a01-setup-960.png')
})

test('G01 账号已停用门禁', async ({ page }) => {
  await ensureSession(page, 'visual-baseline-g01')
  const account = await ensureAccount(page, '视觉基线 G01 账号')
  await api(page, 'POST', `/accounts/${account.id}/disable`)
  await electron(page)
  await preferDesktopAccount(page, account.id)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/a/${account.id}`)
  await expect(page.locator('[data-testid="gate-status-card"][data-gate-state="disabled"]')).toBeVisible()
  await expectShot(page, 'g01-disabled-1440.png')
})

test('G01 账号不可用门禁', async ({ page }) => {
  await ensureSession(page, 'visual-baseline-g01-unavailable')
  const account = await ensureAccount(page, '视觉基线 G01 不可用账号')
  await api(page, 'DELETE', `/accounts/${account.id}?confirm=true`)
  await electron(page)
  await preferDesktopAccount(page, account.id)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/a/${account.id}`)
  await expect(page.locator('[data-testid="gate-status-card"][data-gate-state="unavailable"]')).toBeVisible()
  await expectShot(page, 'g01-unavailable-1440.png')
})

test('G02 全局异常态', async ({ page }) => {
  await ensureSession(page, 'visual-baseline-g02')
  const account = await ensureAccount(page, '视觉基线 G02 账号')
  await electron(page)
  await page.route('**/api/v1/auth/me', (route) => route.fulfill({
    status: 503,
    contentType: 'application/json',
    body: JSON.stringify({
      error: { code: 'service_unavailable', message: '认证服务暂时不可用，请稍后重试。' },
    }),
  }))
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/a/${account.id}`)
  await expect(page.locator('.g02-auth-stage')).toBeVisible()
  await expectShot(page, 'g02-auth-error-1440.png')
})

test('G02 页面异常边界', async ({ page }) => {
  await ensureSession(page, 'visual-baseline-g02-boundary')
  const account = await ensureAccount(page, '视觉基线 G02 边界账号')
  await electron(page)
  // 真实触发 ErrorBoundary：拦掉作品列表的懒加载模块，让 Outlet 抛 ChunkLoadError。
  await page.route('**/*', (route) => {
    const url = route.request().url()
    return url.includes('/pages/Works') ? route.abort() : route.continue()
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/a/${account.id}/works`)
  await expect(page.locator('.g02-boundary-card[data-boundary-host="main"]')).toBeVisible()
  await expectShot(page, 'g02-boundary-main-1440.png')
})

test('P02 工作台', async ({ page }) => {
  await ensureSession(page, 'visual-baseline-p02')
  const account = await ensureAccount(page, '视觉基线 P02 账号')
  await ensureWork(page, account.id, '把每天的 10 分钟留给真正想写的事')
  await ensureWork(page, account.id, '一周复盘：哪些动作真的带来了读者')
  await electron(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.goto(`/a/${account.id}`)
  await expect(page.getByTestId('desktop-dashboard')).toBeVisible()
  const dismiss = page.getByRole('button', { name: '收起首启引导' })
  if (await dismiss.count()) await dismiss.click()
  await expectShot(page, 'p02-dashboard-1440.png')
  await page.setViewportSize({ width: 1280, height: 900 })
  await expectShot(page, 'p02-dashboard-1280.png')
  await page.setViewportSize({ width: 960, height: 860 })
  await expectShot(page, 'p02-dashboard-960.png')
})

test('P02C 零活跃账号欢迎页', async ({ page }) => {
  await electron(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await ensureSession(page, 'visual-baseline-p02c')
  await page.goto('/')
  await expect(page.getByTestId('cold-start-welcome')).toBeVisible()
  await expectShot(page, 'p02c-cold-start-1440.png')
})

test('W00 作品流程骨架', async ({ page }) => {
  await electron(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await ensureSession(page, 'visual-baseline-w00')
  const account = await ensureAccount(page, 'W00 视觉基线号', 'wechat_mp', 'long_article')
  const title = '把「每天写 300 字」坚持 30 天的真实记录'
  const existingWork = (await api(page, 'GET', `/accounts/${account.id}/works`) as Array<{ id: string; title: string }>)
    .find((item) => item.title === title)
  if (!existingWork) {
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
            ? '删掉「今天必须写完」之后，写作从任务变回了记录。'
            : '30 天后我没有变成作家，但我有了一叠可以回看的记录。',
        base_revision: section.revision,
      })
    }
  }
  await page.goto(`/a/${account.id}/works`)
  await page.getByTestId('work-row-link').filter({ hasText: title }).first().click()
  await expect(page.getByTestId('work-overview')).toBeVisible()
  await expectShot(page, 'w00-overview-1440.png')
})
