import { _electron, expect, test, type TestInfo } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { electronLocalSettingsClick, electronLocalSettingsEvaluate, electronLocalSettingsWaitIdle, electronLocalSettingsWaitPanel, selectDesktopSetting } from './support'

async function captureSettingsView(app: Awaited<ReturnType<typeof _electron.launch>>, testInfo: TestInfo, name: string) {
  const png = await app.evaluate(async ({ BrowserWindow, webContents }) => {
    const window = BrowserWindow.getAllWindows().find((candidate) => candidate.webContents.getURL().includes('platform-login'))
    if (window) {
      const image = await window.webContents.capturePage()
      return image.toPNG().toString('base64')
    }
    const view = webContents.getAllWebContents().find((candidate) => candidate.getURL().includes('platform-login'))
      ?? webContents.getAllWebContents().find((candidate) => candidate.getURL().startsWith('ops-desktop://settings/embedded/'))
    if (!view) throw new Error('找不到平台登录 WebContentsView')
    const image = await view.capturePage()
    return image.toPNG().toString('base64')
  })
  await writeFile(testInfo.outputPath(name), Buffer.from(png, 'base64'))
}

// D-131 / S05：真实 Electron 下走通「业务页发起 → 主窗固定 IPC → 设置宿主 → 原生登录对话框
// → 回执状态机 → 账号与设备状态刷新」。平台官方浏览器登录不由本用例伪造；
// 只把 settings:platform-command 的 IPC 响应替换成可重复的状态机回执。
test('D-131/S05 真实 Electron 平台登录弹窗、回执与账号状态刷新', async ({ baseURL }, testInfo) => {
  test.skip(process.platform !== 'win32', 'Windows 客户端验收')
  test.setTimeout(120_000)
  const appUrl = baseURL ?? 'http://127.0.0.1:5287'
  const profile = await mkdtemp(join(tmpdir(), 'ops-d131-platform-login-'))
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
  try {
    app = await _electron.launch({
      executablePath: resolve('../desktop/node_modules/electron/dist/electron.exe'),
      args: [`--user-data-dir=${profile}`, resolve('../desktop/.build/main.js')],
      env: { ...process.env, OPS_DESKTOP_DEV_URL: appUrl },
      timeout: 60_000,
    })
    await app.evaluate(({ ipcMain }) => {
      type MockState = { stage: string; displayName?: string; externalAccountKey?: string; expectedKey?: string; cleanupPending?: boolean }
      let current: MockState = { stage: 'ready' }
      const view = (extra: Partial<MockState> = {}): MockState => ({
        ...current,
        displayName: '头条号验收账号',
        externalAccountKey: 'tt_d131_verified',
        expectedKey: 'tt_d131_expected',
        cleanupPending: false,
        ...extra,
      })
      ;(globalThis as typeof globalThis & { __d131PlatformCommands: string[] }).__d131PlatformCommands = []
      ipcMain.removeHandler('settings:platform-command')
      ipcMain.handle('settings:platform-command', (_event, envelope: { cmd: string; payload?: { action?: string } }) => {
        const calls = (globalThis as typeof globalThis & { __d131PlatformCommands: string[] }).__d131PlatformCommands
        calls.push(`${envelope.cmd}:${envelope.payload?.action ?? ''}`)
        if (envelope.cmd === 'login-browsers') {
          return { ok: true, data: { candidates: [{ family: 'chrome', name: 'Google Chrome' }], fixedFamily: null } }
        }
        if (envelope.cmd === 'open-login') {
          current = { stage: 'waiting' }
          return { ok: true, data: view() }
        }
        if (envelope.cmd === 'login-action') {
          const action = envelope.payload?.action
          if (action === 'probe') current = { stage: 'review' }
          else if (action === 'confirm') current = { stage: 'connected' }
          else if (action === 'cancel') current = { stage: 'cancelled' }
          else if (action === 'show' || action === 'status') { /* 保持当前回执。 */ }
          else return { ok: false, error: { code: 'unsupported_command' } }
          return { ok: true, data: view() }
        }
        return { ok: false, error: { code: 'unsupported_command' } }
      })
    })

    const page = await app.firstWindow()
    await page.goto(`${appUrl}/register`)
    await page.getByLabel('用户名', { exact: true }).fill(`d131-platform-${Date.now()}`)
    await page.getByLabel('密码（至少 12 位）').fill('local-e2e-password-123')
    await page.getByRole('button', { name: '创建账号', exact: true }).evaluate((button) => (button as HTMLButtonElement).click())
    await expect.poll(() => page.evaluate(async () => (await fetch('/api/v1/auth/me')).status)).toBe(200)
    const account = await page.evaluate(async () => {
      const me = await (await fetch('/api/v1/auth/me')).json()
      const response = await fetch('/api/v1/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrf_token },
        body: JSON.stringify({ platform: 'toutiao', name: '头条号登录验收', content_format: 'long_article', type_note: '文章' }),
      })
      if (!response.ok) throw new Error(`创建头条验收账号失败：${response.status} ${await response.text()}`)
      return response.json()
    }) as { id: string }
    await page.goto(`${appUrl}/a/${account.id}`)
    await expect(page.getByTestId('desktop-dashboard')).toBeVisible()
    await page.goto(`${appUrl}/settings/accounts?id=${account.id}`)
    const loginButton = page.getByRole('button', { name: '打开头条官方登录页', exact: true })
    await expect(loginButton).toBeVisible()
    await loginButton.click()

    const settings = page.getByTestId('desktop-settings-window')
    await expect(settings).toBeVisible()
    await electronLocalSettingsWaitPanel(app, 'account-device')
    await expect.poll(() => electronLocalSettingsEvaluate<boolean>(app!,
      `document.getElementById('platform-login-dialog')?.open === true`)).toBe(true)
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app!,
      `document.getElementById('login-flow-heading')?.textContent ?? ''`)).toBe('选择专用登录浏览器')
    await expect.poll(() => electronLocalSettingsEvaluate<number>(app!,
      `document.getElementById('login-flow-browser')?.options.length ?? 0`)).toBeGreaterThan(0)
    await captureSettingsView(app, testInfo, 'd131-platform-login-ready.png')

    await electronLocalSettingsClick(app, '#login-flow-primary')
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app!,
      `document.getElementById('login-flow-heading')?.textContent ?? ''`)).toBe('请在官方窗口完成登录')
    await electronLocalSettingsClick(app, '#login-flow-primary')
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app!,
      `document.getElementById('login-flow-heading')?.textContent ?? ''`)).toBe('确认连接此账号')
    await captureSettingsView(app, testInfo, 'd131-platform-login-review.png')
    await electronLocalSettingsClick(app, '#login-flow-primary')
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app!,
      `document.getElementById('login-flow-heading')?.textContent ?? ''`)).toBe('平台连接已验证')
    await expect.poll(() => electronLocalSettingsEvaluate<boolean>(app!,
      `document.getElementById('login-flow-result')?.hidden === false`)).toBe(true)
    await captureSettingsView(app, testInfo, 'd131-platform-login-connected.png')

    await electronLocalSettingsClick(app, '#login-flow-cancel')
    await expect.poll(() => electronLocalSettingsEvaluate<boolean>(app!,
      `document.getElementById('platform-login-dialog')?.open === false`)).toBe(true)
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app!,
      `document.getElementById('platform-login-status')?.textContent ?? ''`)).toContain('平台连接已验证')
    const commands = await app.evaluate(() => (globalThis as typeof globalThis & { __d131PlatformCommands: string[] }).__d131PlatformCommands)
    expect(commands).toEqual(expect.arrayContaining(['login-browsers:', 'open-login:', 'login-action:probe', 'login-action:confirm']))

    await selectDesktopSetting(page, '账号与设备')
    await expect(settings.getByRole('heading', { name: '账号与设备', exact: true })).toBeVisible()
    await electronLocalSettingsWaitIdle(app)
    await settings.getByRole('button', { name: '关闭设置' }).click()
    await expect(settings).toHaveCount(0)
    await expect(page.getByTestId('desktop-dashboard')).toBeVisible()
    await expect(page).not.toHaveURL(/\/settings\//)
  } finally {
    if (app) {
      try { execFileSync('taskkill', ['/PID', String(app.process().pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* 只清理本测试创建的进程。 */ }
      await Promise.race([app.close().catch(() => undefined), new Promise((resolveClose) => setTimeout(resolveClose, 2000))])
    }
    expect(profile.startsWith(join(tmpdir(), 'ops-d131-platform-login-'))).toBe(true)
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

// DV2-74：S05 设计稿的五类窗口状态映射到原生登录 UI——未登录 ready、登录中 opening/waiting/probing、
// 已登录 connected（上一条用例覆盖）、失败 failed、超时 expired。本用例只替换 settings:platform-command
// 回执，不伪造官方浏览器登录与服务端真实回执。
test('D-131/S05 平台登录失败、账号不符与等待超时的真实 Electron 状态', async ({ baseURL }, testInfo) => {
  test.skip(process.platform !== 'win32', 'Windows 客户端验收')
  test.setTimeout(180_000)
  const appUrl = baseURL ?? 'http://127.0.0.1:5287'
  const profile = await mkdtemp(join(tmpdir(), 'ops-d131-platform-states-'))
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
  try {
    app = await _electron.launch({
      executablePath: resolve('../desktop/node_modules/electron/dist/electron.exe'),
      args: [`--user-data-dir=${profile}`, resolve('../desktop/.build/main.js')],
      env: { ...process.env, OPS_DESKTOP_DEV_URL: appUrl },
      timeout: 60_000,
    })
    await app.evaluate(({ ipcMain }) => {
      type Mode = 'fail' | 'mismatch' | 'expired'
      const state = { mode: 'fail' as Mode, calls: [] as string[] }
      ;(globalThis as typeof globalThis & { __d131States: typeof state }).__d131States = state
      let current: { stage: string; displayName?: string; externalAccountKey?: string; expectedKey?: string; cleanupPending?: boolean } = { stage: 'ready' }
      const view = () => ({
        ...current,
        displayName: '头条号状态验收账号',
        externalAccountKey: 'tt_state_verified',
        expectedKey: 'tt_state_expected',
        cleanupPending: false,
      })
      ipcMain.removeHandler('settings:platform-command')
      ipcMain.handle('settings:platform-command', (_event, envelope: { cmd: string; payload?: { action?: string } }) => {
        state.calls.push(`${envelope.cmd}:${envelope.payload?.action ?? ''}`)
        if (envelope.cmd === 'login-browsers') {
          return { ok: true, data: { candidates: [{ family: 'chrome', name: 'Google Chrome' }], fixedFamily: null } }
        }
        if (envelope.cmd === 'open-login') {
          if (state.mode === 'fail') return { ok: false, error: { code: 'platform_browser_unsupported' } }
          current = { stage: 'waiting' }
          return { ok: true, data: view() }
        }
        if (envelope.cmd === 'login-action') {
          const action = envelope.payload?.action
          if (action === 'probe') current = { stage: state.mode === 'mismatch' ? 'mismatch' : state.mode === 'expired' ? 'expired' : 'review' }
          else if (action === 'cancel') current = { stage: 'cancelled' }
          else if (action === 'status' || action === 'show') { /* 保持当前回执。 */ }
          else return { ok: false, error: { code: 'unsupported_command' } }
          return { ok: true, data: view() }
        }
        return { ok: false, error: { code: 'unsupported_command' } }
      })
    })

    const page = await app.firstWindow()
    await page.goto(`${appUrl}/register`)
    await page.getByLabel('用户名', { exact: true }).fill(`d131-states-${Date.now()}`)
    await page.getByLabel('密码（至少 12 位）').fill('local-e2e-password-123')
    await page.getByRole('button', { name: '创建账号', exact: true }).evaluate((button) => (button as HTMLButtonElement).click())
    await expect.poll(() => page.evaluate(async () => (await fetch('/api/v1/auth/me')).status)).toBe(200)
    const account = await page.evaluate(async () => {
      const me = await (await fetch('/api/v1/auth/me')).json()
      const response = await fetch('/api/v1/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrf_token },
        body: JSON.stringify({ platform: 'toutiao', name: '头条号状态验收', content_format: 'long_article', type_note: '文章' }),
      })
      if (!response.ok) throw new Error(`创建头条状态账号失败：${response.status} ${await response.text()}`)
      return response.json()
    }) as { id: string }
    await page.goto(`${appUrl}/a/${account.id}`)
    await expect(page.getByTestId('desktop-dashboard')).toBeVisible()
    await page.goto(`${appUrl}/settings/accounts?id=${account.id}`)
    const loginButton = page.getByRole('button', { name: '打开头条官方登录页', exact: true })
    await expect(loginButton).toBeVisible()
    const settings = page.getByTestId('desktop-settings-window')
    const heading = () => electronLocalSettingsEvaluate<string>(app!, `document.getElementById('login-flow-heading')?.textContent ?? ''`)
    const text = (id: string) => electronLocalSettingsEvaluate<string>(app!, `document.getElementById('${id}')?.textContent ?? ''`)
    const dialogOpen = () => electronLocalSettingsEvaluate<boolean>(app!, `document.getElementById('platform-login-dialog')?.open === true`)
    // 每次状态都要从主窗当前账号重新发起：统一设置是模态，覆盖期间主窗按钮不可点。
    let settingsOpened = false
    const openLogin = async () => {
      if (settingsOpened) {
        await electronLocalSettingsWaitPanel(app!, 'account-device')
        await electronLocalSettingsWaitIdle(app!)
        await settings.getByRole('button', { name: '关闭设置' }).click()
        await expect(settings).toHaveCount(0)
        settingsOpened = false
      }
      await page.goto(`${appUrl}/settings/accounts?id=${account.id}`)
      await expect(loginButton).toBeVisible()
      await loginButton.click()
      await expect(settings).toBeVisible()
      await electronLocalSettingsWaitPanel(app!, 'account-device')
      await expect.poll(dialogOpen).toBe(true)
      await expect.poll(heading).toBe('选择专用登录浏览器')
      settingsOpened = true
    }

    // 1) 失败：打开专用窗口失败 → failed，不进入 connected；错误码映射为可读原因。
    await openLogin()
    await electronLocalSettingsClick(app, '#login-flow-primary')
    await expect.poll(heading).toBe('未能打开本次登录')
    await expect.poll(() => text('login-flow-message')).toContain('未找到需要的可信 Chrome')
    await expect.poll(() => text('login-flow-primary')).toBe('关闭')
    await captureSettingsView(app, testInfo, 'd131-platform-login-failed.png')
    await electronLocalSettingsClick(app, '#login-flow-cancel')
    await expect.poll(dialogOpen).toBe(false)
    await expect.poll(() => text('platform-login-status')).not.toContain('平台连接已验证')

    // 2) 账号不符：mismatch 必须禁止继续连接，并保留返回官方页切换账号的出口。
    await app.evaluate(() => { (globalThis as typeof globalThis & { __d131States: { mode: string } }).__d131States.mode = 'mismatch' })
    await openLogin()
    await electronLocalSettingsClick(app, '#login-flow-primary')
    await expect.poll(heading).toBe('请在官方窗口完成登录')
    await electronLocalSettingsClick(app, '#login-flow-primary')
    await expect.poll(heading).toBe('当前账号与原连接不符')
    await expect.poll(() => electronLocalSettingsEvaluate<boolean>(app!, `document.getElementById('login-flow-primary')?.disabled === true`)).toBe(true)
    await expect.poll(() => text('login-flow-secondary')).toBe('返回官方页切换账号')
    await captureSettingsView(app, testInfo, 'd131-platform-login-mismatch.png')
    await electronLocalSettingsClick(app, '#login-flow-cancel')
    await expect.poll(dialogOpen).toBe(false)

    // 3) 超时：expired 停止核对，不自动刷新二维码，也不写入“已验证”。
    await app.evaluate(() => { (globalThis as typeof globalThis & { __d131States: { mode: string } }).__d131States.mode = 'expired' })
    await openLogin()
    await electronLocalSettingsClick(app, '#login-flow-primary')
    await expect.poll(heading).toBe('请在官方窗口完成登录')
    await electronLocalSettingsClick(app, '#login-flow-primary')
    await expect.poll(heading).toBe('本次等待已超时')
    await expect.poll(() => text('login-flow-message')).toContain('不会自动刷新二维码')
    await expect.poll(() => text('login-flow-primary')).toBe('关闭')
    await captureSettingsView(app, testInfo, 'd131-platform-login-expired.png')
    await electronLocalSettingsClick(app, '#login-flow-cancel')
    await expect.poll(dialogOpen).toBe(false)
    await expect.poll(() => text('platform-login-status')).not.toContain('平台连接已验证')

    const calls = await app.evaluate(() => (globalThis as typeof globalThis & { __d131States: { calls: string[] } }).__d131States.calls)
    expect(calls.filter((call) => call === 'login-action:probe')).toHaveLength(2)
    expect(calls.filter((call) => call === 'open-login:')).toHaveLength(3)
  } finally {
    if (app) {
      try { execFileSync('taskkill', ['/PID', String(app.process().pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* 只清理本测试创建的进程。 */ }
      await Promise.race([app.close().catch(() => undefined), new Promise((resolveClose) => setTimeout(resolveClose, 2000))])
    }
    expect(profile.startsWith(join(tmpdir(), 'ops-d131-platform-states-'))).toBe(true)
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})
