import { _electron, expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { electronLocalSettingsEvaluate, electronLocalSettingsSetValue, electronLocalSettingsWaitIdle, electronLocalSettingsWaitPanel, selectDesktopSetting } from './support'

test('D-126/D-132 真实 Electron 设置、当前账号隔离、窄窗布局与受信任本机窗口', async () => {
  test.skip(process.platform !== 'win32', 'Windows 客户端验收')
  test.setTimeout(120_000)
  const profile = await mkdtemp(join(tmpdir(), 'ops-d126-settings-'))
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
  try {
    app = await _electron.launch({
      executablePath: resolve('../desktop/node_modules/electron/dist/electron.exe'),
      args: [`--user-data-dir=${profile}`, resolve('../desktop/.build/main.js')],
      env: { ...process.env, OPS_DESKTOP_DEV_URL: 'http://127.0.0.1:5287' },
      timeout: 60_000,
    })
    const page = await app.firstWindow()
    await page.goto('http://127.0.0.1:5287/register')
    await page.getByLabel('用户名', { exact: true }).fill(`d126-electron-${Date.now()}`)
    await page.getByLabel('密码（至少 12 位）').fill('local-e2e-password-123')
    await page.getByRole('button', { name: '创建账号', exact: true }).click()
    await expect.poll(() => page.evaluate(async () => (await fetch('/api/v1/auth/me')).status)).toBe(200)
    const createdAccounts = await page.evaluate(async () => {
      const me = await (await fetch('/api/v1/auth/me')).json()
      const create = async (name: string) => {
        const response = await fetch('/api/v1/accounts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrf_token },
          body: JSON.stringify({ platform: 'xhs', name, content_format: 'image_note', type_note: '' }),
        })
        if (!response.ok) throw new Error(`创建验收账号失败：${response.status}`)
        return response.json()
      }
      return {
        account: await create('真实客户端设置验收号'),
        other: await create('真实 Electron 不应显示的其他账号'),
      }
    }) as { account: { id: string }; other: { id: string; name: string } }
    const { account, other } = createdAccounts
    await page.goto(`http://127.0.0.1:5287/a/${account.id}`)
    const dashboard = page.getByTestId('desktop-dashboard')
    await expect(dashboard).toBeVisible()
    await dashboard.evaluate((element) => element.setAttribute('data-preserved', 'actual-electron'))
    await page.getByRole('button', { name: /^用户菜单/ }).click()
    await page.getByRole('menuitem', { name: '设置…', exact: true }).click()
    const settings = page.getByTestId('desktop-settings-window')
    await expect(settings).toBeVisible()
    await selectDesktopSetting(page, '平台账号与凭证')
    const currentName = settings.getByRole('textbox', { name: '账号名称', exact: true })
    await expect(currentName).toHaveValue('真实客户端设置验收号')
    await expect(settings.getByText(other.name, { exact: true })).toHaveCount(0)
    await expect(settings.getByPlaceholder('搜索账号名称或平台')).toHaveCount(0)
    await expect(settings.getByRole('button', { name: '添加账号', exact: true })).toHaveCount(0)
    const body = settings.locator('.desktop-settings-body')
    for (const [width, height] of [[1440, 900], [960, 640], [740, 640]]) {
      await page.setViewportSize({ width, height })
      await expect.poll(() => body.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBeTruthy()
      const bounds = await settings.boundingBox()
      expect(bounds).toBeTruthy()
      expect(bounds!.x).toBeGreaterThanOrEqual(0)
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width)
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(height - 24)
      await page.screenshot({ path: `../output/playwright/d132-electron-account-${width}x${height}.png`, animations: 'disabled' })
    }
    await page.setViewportSize({ width: 1024, height: 768 })
    await selectDesktopSetting(page, '每日推荐设置')
    await settings.getByLabel('后台生成小时（北京时间）').fill('9')
    const saved = page.waitForResponse((response) => response.url().endsWith('/api/v1/daily-settings') && response.request().method() === 'PUT')
    await settings.getByRole('button', { name: '保存默认设置', exact: true }).click()
    expect((await saved).ok()).toBeTruthy()
    await expect(settings.getByText('有未保存的修改')).toHaveCount(0)
    await page.setViewportSize({ width: 1024, height: 768 })
    await page.screenshot({ path: '../output/playwright/d126-electron-settings.png' })
    await selectDesktopSetting(page, '客户端连接')
    await expect(settings.getByRole('heading', { name: '客户端连接', exact: true })).toBeVisible()
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
    await expect.poll(() => app!.evaluate(({ webContents }) => webContents.getAllWebContents().map((item) => item.getURL())))
      .toContain('ops-desktop://settings/embedded/connection')
    await expect.poll(() => electronLocalSettingsEvaluate<{ loading: boolean; outline: string }>(app!,
      `(()=>{const panel=document.querySelector('[data-settings-panel="connection"]');const heading=panel.querySelector(':scope > h2');const fields=['origin','connection-state','version','ai-status'];return {loading:fields.some((id)=>document.getElementById(id)?.textContent==='读取中…'),outline:getComputedStyle(heading).outlineStyle}})()`))
      .toEqual({ loading: false, outline: 'none' })
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app!,
      `document.getElementById('origin').textContent`)).toBe('http://127.0.0.1:5287')
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app!,
      `document.getElementById('action-status').textContent`)).toBe('')
    const connectionPanel = await electronLocalSettingsEvaluate<{ panel: string; visiblePanels: string[]; hasLocalBridge: boolean }>(app,
      `({panel:document.body.dataset.embeddedPanel,visiblePanels:Array.from(document.querySelectorAll('[data-settings-panel]')).filter((item)=>!item.hidden).map((item)=>item.dataset.settingsPanel),hasLocalBridge:typeof window.opsDesktopSettings==='object'})`)
    expect(connectionPanel).toEqual({ panel: 'connection', visiblePanels: ['connection'], hasLocalBridge: true })
    expect(await page.evaluate(() => typeof (window as any).opsDesktopSettings)).toBe('undefined')

    await selectDesktopSetting(page, '本机 AI 配置')
    await expect.poll(() => electronLocalSettingsEvaluate<{ panel: string; visiblePanels: string[] }>(app,
      `({panel:document.body.dataset.embeddedPanel,visiblePanels:Array.from(document.querySelectorAll('[data-settings-panel]')).filter((item)=>!item.hidden).map((item)=>item.dataset.settingsPanel)})`))
      .toEqual({ panel: 'ai', visiblePanels: ['models', 'selftest', 'routes'] })
    await expect.poll(() => electronLocalSettingsEvaluate<boolean>(app,
      `document.getElementById('settings-content').inert === false`)).toBeTruthy()
    await electronLocalSettingsEvaluate(app,
      `(()=>{const input=document.querySelector('#model-name');input.value='等待离开保护';input.dispatchEvent(new Event('input',{bubbles:true}));return true})()`)
    await expect(settings.getByText('有未保存的修改', { exact: true })).toBeVisible()
    await selectDesktopSetting(page, '账号与设备')
    const leavePrompt = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '放弃未保存的设置？', exact: true }) })
    await expect(leavePrompt).toBeVisible()
    await leavePrompt.getByRole('button', { name: '取消', exact: true }).click()
    await expect(page).toHaveURL(/\/settings\/local\/ai$/)
    await expect.poll(() => electronLocalSettingsEvaluate<{ panel: string }>(app,
      `({panel:document.body.dataset.embeddedPanel})`)).toEqual({ panel: 'ai' })
    await selectDesktopSetting(page, '账号与设备')
    await page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '放弃未保存的设置？', exact: true }) })
      .getByRole('button', { name: '放弃修改', exact: true }).click()
    await expect(page).toHaveURL(/\/settings\/local\/account-device$/)
    await expect.poll(() => electronLocalSettingsEvaluate<{ panel: string; visiblePanels: string[] }>(app,
      `({panel:document.body.dataset.embeddedPanel,visiblePanels:Array.from(document.querySelectorAll('[data-settings-panel]')).filter((item)=>!item.hidden).map((item)=>item.dataset.settingsPanel)})`))
      .toEqual({ panel: 'account-device', visiblePanels: ['account'] })
    await expect.poll(() => electronLocalSettingsEvaluate<boolean>(app,
      `document.getElementById('settings-content').inert === false`)).toBeTruthy()
    await expect(settings.getByText('有未保存的修改', { exact: true })).toHaveCount(0)
    await selectDesktopSetting(page, '诊断与关于')
    await expect.poll(() => electronLocalSettingsEvaluate<{ panel: string; visiblePanels: string[] }>(app,
      `({panel:document.body.dataset.embeddedPanel,visiblePanels:Array.from(document.querySelectorAll('[data-settings-panel]')).filter((item)=>!item.hidden).map((item)=>item.dataset.settingsPanel)})`))
      .toEqual({ panel: 'diagnostics', visiblePanels: ['diagnostics'] })
    await expect.poll(() => electronLocalSettingsEvaluate<boolean>(app,
      `['about-client-version','about-service-version','about-service-mode','about-data-size'].every((id)=>{const value=document.getElementById(id)?.textContent;return Boolean(value)&&value!=='读取中…'})`)).toBeTruthy()
    expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1)
    await settings.getByRole('button', { name: '关闭设置' }).click()
    await expect(settings).toHaveCount(0)
    await expect(dashboard).toHaveAttribute('data-preserved', 'actual-electron')
    await expect(page).toHaveURL(`http://127.0.0.1:5287/a/${account.id}`)
  } finally {
    if (app) {
      try { execFileSync('taskkill', ['/PID', String(app.process().pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* 只清理本测试创建的进程。 */ }
      await Promise.race([app.close().catch(() => undefined), new Promise((resolveClose) => setTimeout(resolveClose, 2000))])
    }
    expect(profile.startsWith(join(tmpdir(), 'ops-d126-settings-'))).toBe(true)
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

test('本机配置不可读取时连接与诊断信息仍显示明确状态', async () => {
  test.skip(process.platform !== 'win32', 'Windows 客户端验收')
  test.setTimeout(120_000)
  const profile = await mkdtemp(join(tmpdir(), 'ops-settings-state-error-'))
  await writeFile(join(profile, 'desktop-config.json'), '{invalid json', 'utf8')
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
  try {
    app = await _electron.launch({
      executablePath: resolve('../desktop/node_modules/electron/dist/electron.exe'),
      args: [`--user-data-dir=${profile}`, resolve('../desktop/.build/main.js')],
      env: { ...process.env, OPS_DESKTOP_DEV_URL: 'http://127.0.0.1:5287' },
      timeout: 60_000,
    })
    const page = await app.firstWindow()
    await page.goto('http://127.0.0.1:5287/register')
    const username = `settings-state-error-${Date.now()}`
    await page.getByLabel('用户名', { exact: true }).fill(username)
    await page.getByLabel('密码（至少 12 位）').fill('local-e2e-password-123')
    await page.getByRole('button', { name: '创建账号', exact: true }).click()
    await expect.poll(() => page.evaluate(async () => (await fetch('/api/v1/auth/me')).status)).toBe(200)
    const account = await page.evaluate(async () => {
      const me = await (await fetch('/api/v1/auth/me')).json()
      const response = await fetch('/api/v1/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrf_token },
        body: JSON.stringify({ platform: 'xhs', name: '本机状态读取失败验收号', content_format: 'image_note', type_note: '' }),
      })
      if (!response.ok) throw new Error(`创建验收账号失败：${response.status}`)
      return response.json() as Promise<{ id: string }>
    })
    await page.goto(`http://127.0.0.1:5287/a/${account.id}`)
    await page.getByRole('button', { name: /^用户菜单/ }).click()
    await page.getByRole('menuitem', { name: '设置…', exact: true }).click()
    const settings = page.getByTestId('desktop-settings-window')
    await expect(settings).toBeVisible()
    await selectDesktopSetting(page, '诊断与关于')
    await expect.poll(() => app!.evaluate(({ webContents }) => webContents.getAllWebContents().map((item) => item.getURL())))
      .toContain('ops-desktop://settings/embedded/diagnostics')
    await expect.poll(() => electronLocalSettingsEvaluate<boolean>(app!,
      `['about-client-version','about-service-version','about-service-mode','about-data-size'].every((id)=>{const value=document.getElementById(id)?.textContent;return Boolean(value)&&value!=='读取中…'})`)).toBeTruthy()
    await selectDesktopSetting(page, '账号与设备')
    await expect.poll(() => app!.evaluate(({ webContents }) => webContents.getAllWebContents().map((item) => item.getURL())))
      .toContain('ops-desktop://settings/embedded/account-device')
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app!,
      `document.getElementById('account').textContent`)).toContain(username)
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app!,
      `document.getElementById('device-state').textContent`)).toBe('本机配置文件无法读取')
    await expect.poll(() => electronLocalSettingsEvaluate<boolean>(app!,
      `document.getElementById('mode-select').disabled`)).toBe(true)
  } finally {
    if (app) {
      try { execFileSync('taskkill', ['/PID', String(app.process().pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* 只清理本测试创建的进程。 */ }
      await Promise.race([app.close().catch(() => undefined), new Promise((resolveClose) => setTimeout(resolveClose, 2000))])
    }
    expect(profile.startsWith(join(tmpdir(), 'ops-settings-state-error-'))).toBe(true)
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

test('DEV-QA26 G7 智能体设置、桌面 AI 策略与提示词模板真实 Electron 验收', async ({ baseURL }) => {
  test.skip(process.platform !== 'win32', 'Windows 客户端验收')
  test.setTimeout(240_000)
  const appUrl = baseURL ?? 'http://127.0.0.1:5287'
  const profile = await mkdtemp(join(tmpdir(), 'ops-qa26-agent-settings-'))
  const userName = `qa26-agent-settings-${Date.now()}`
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
  let originalAgentPick: boolean | undefined
  let template: { task_type: string; content: string } | undefined
  try {
    app = await _electron.launch({
      executablePath: resolve('../desktop/node_modules/electron/dist/electron.exe'),
      args: [`--user-data-dir=${profile}`, resolve('../desktop/.build/main.js')],
      env: { ...process.env, OPS_DESKTOP_DEV_URL: appUrl },
      timeout: 60_000,
    })
    let page = await app.firstWindow()
    await page.goto(`${appUrl}/register`)
    await page.getByLabel('用户名', { exact: true }).fill(userName)
    await page.getByLabel('密码（至少 12 位）').fill('local-e2e-password-123')
    await page.getByRole('button', { name: '创建账号', exact: true }).click()
    await expect.poll(() => page.evaluate(async () => (await fetch('/api/v1/auth/me')).status)).toBe(200)
    const account = await page.evaluate(async () => {
      const me = await (await fetch('/api/v1/auth/me')).json()
      const response = await fetch('/api/v1/accounts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrf_token },
        body: JSON.stringify({ platform: 'xhs', name: 'DEV-QA26 本机 AI 设置验收号', content_format: 'image_note', type_note: '' }),
      })
      if (!response.ok) throw new Error(`创建验收账号失败：${response.status}`)
      return response.json() as Promise<{ id: string }>
    })

    await page.goto(`${appUrl}/settings/agent`)
    await expect(page.getByRole('heading', { name: '智能体设置', exact: true })).toBeVisible()
    const agentSetting = page.getByRole('switch', { name: '允许成员自选模型', exact: true })
    const initialAgent = await page.evaluate(async () => (await (await fetch('/api/v1/agent/settings')).json()) as { allow_model_pick: boolean })
    originalAgentPick = initialAgent.allow_model_pick
    const changedAgent = page.waitForResponse((response) => response.url().endsWith('/api/v1/agent/settings') && response.request().method() === 'PUT')
    await agentSetting.click()
    expect((await changedAgent).ok()).toBeTruthy()
    await expect.poll(() => page.evaluate(async () => ((await (await fetch('/api/v1/agent/settings')).json()) as { allow_model_pick: boolean }).allow_model_pick)).toBe(!initialAgent.allow_model_pick)
    await page.reload()
    await expect(agentSetting).toHaveAttribute('aria-checked', String(!initialAgent.allow_model_pick))
    await agentSetting.click()
    await expect.poll(() => page.evaluate(async () => ((await (await fetch('/api/v1/agent/settings')).json()) as { allow_model_pick: boolean }).allow_model_pick)).toBe(initialAgent.allow_model_pick)
    originalAgentPick = undefined

    await page.goto(`${appUrl}/settings/desktop-ai`)
    await expect(page.getByRole('heading', { name: '工作区桌面 AI 策略' })).toBeVisible()
    const policy = await page.evaluate(async () => (await (await fetch('/api/v1/desktop/policy')).json()) as {
      global_enabled: boolean
      policy: { enabled: boolean; allow_member_endpoints: boolean; authorization_revision: number }
    })
    await expect(page.getByRole('switch', { name: '允许此工作区使用桌面 AI', exact: true }))
      .toHaveAttribute('aria-checked', String(policy.policy.enabled))
    await expect(page.getByRole('switch', { name: '允许 editor 使用各自的桌面 AI 端点', exact: true }))
      .toHaveAttribute('aria-checked', String(policy.policy.allow_member_endpoints))
    await expect(page.getByText(`授权版本 ${policy.policy.authorization_revision}`, { exact: true })).toBeVisible()
    if (!policy.global_enabled) {
      await expect(page.getByText('服务端尚未全局启用桌面 AI；工作区开关当前不会生效。', { exact: true })).toBeVisible()
      await expect(page.getByRole('switch', { name: '允许此工作区使用桌面 AI', exact: true })).toBeDisabled()
    }
    // 本用例不打开工作区桌面 AI 或成员端点授权；下面验证策略关闭时本机模型保存会被拒绝。
    expect(policy.global_enabled).toBe(true)
    expect(policy.policy.enabled).toBe(false)

    await page.goto(`${appUrl}/settings/prompts`)
    const templates = await page.evaluate(async () => (await (await fetch('/api/v1/prompt-templates')).json()) as { task_type: string; content: string }[])
    template = templates[0]
    expect(template).toBeTruthy()
    const updatedContent = `${template.content}\n\nDEV-QA26 Electron 保存后重载 ${Date.now()}`
    const openTemplate = async (content: string) => {
      const row = page.locator('li').filter({ hasText: template!.task_type }).first()
      await row.getByRole('button', { name: '编辑', exact: true }).click()
      const editor = page.getByLabel('任务指令')
      await expect(editor).toHaveValue(content)
      return editor
    }
    let editor = await openTemplate(template.content)
    await editor.fill(updatedContent)
    const savedTemplate = page.waitForResponse((response) => response.url().endsWith(`/api/v1/prompt-templates/${template!.task_type}`) && response.request().method() === 'PUT')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    expect((await savedTemplate).ok()).toBeTruthy()
    await expect(page.getByText('已保存新版本（系统规则不可改）', { exact: true })).toBeVisible()
    await page.reload()
    editor = await openTemplate(updatedContent)
    await editor.fill(template.content)
    const restoredTemplate = page.waitForResponse((response) => response.url().endsWith(`/api/v1/prompt-templates/${template!.task_type}`) && response.request().method() === 'PUT')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    expect((await restoredTemplate).ok()).toBeTruthy()
    await expect.poll(() => page.evaluate(async (taskType) => {
      const current = (await (await fetch('/api/v1/prompt-templates')).json() as { task_type: string; content: string }[]).find((item) => item.task_type === taskType)
      return current?.content
    }, template.task_type)).toBe(template.content)
    template = undefined

    // 尝试保存无密钥的回环配置；工作区策略关闭时应由服务端拒绝，且不会连接端点或做模型自检。
    await page.goto(`${appUrl}/a/${account.id}`)
    await page.getByRole('button', { name: /^用户菜单/ }).click()
    await page.getByRole('menuitem', { name: '设置…', exact: true }).click()
    const settings = page.getByTestId('desktop-settings-window')
    await expect(settings).toBeVisible()
    await selectDesktopSetting(page, '本机 AI 配置')
    await electronLocalSettingsWaitPanel(app, 'ai')
    await electronLocalSettingsEvaluate(app,
      `(()=>{const input=document.getElementById('password');input.value='local-e2e-password-123';input.dispatchEvent(new Event('input',{bubbles:true}));document.getElementById('reauth').click();return true})()`)
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app!, `document.getElementById('action-status').textContent`))
      .toBe('账号已重新认证，有效期 5 分钟。')
    const localModelName = `QA26 无调用 ${Date.now()}`
    await electronLocalSettingsEvaluate(app,
      `(()=>{const fields={'model-name':${JSON.stringify(localModelName)},'base-url':'http://127.0.0.1:9/v1/','model-names':'qa26-no-call'};for(const [id,value] of Object.entries(fields)){const input=document.getElementById(id);input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}))}document.getElementById('save-model').click();return true})()`)
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app!, `document.getElementById('action-status').textContent`), { timeout: 30_000 })
      .toBe('当前工作区尚未启用桌面 AI')
    const rejectedLocalModel = await electronLocalSettingsEvaluate<{ options: string[]; name: string; baseUrl: string; models: string; key: string }>(app,
      `(()=>({options:Array.from(document.getElementById('model-select').options).map(option=>option.value),name:document.getElementById('model-name').value,baseUrl:document.getElementById('base-url').value,models:document.getElementById('model-names').value,key:document.getElementById('api-key').value}))()`)
    expect(rejectedLocalModel).toEqual({ options: [''], name: localModelName, baseUrl: 'http://127.0.0.1:9/v1/', models: 'qa26-no-call', key: '' })
    await electronLocalSettingsEvaluate(app, `document.getElementById('refresh-models').click();true`)
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app!, `document.getElementById('action-status').textContent`))
      .toBe('本机配置已刷新。')
    expect(await electronLocalSettingsEvaluate<string[]>(app,
      `Array.from(document.getElementById('model-select').options).map(option=>option.value)`)).toEqual([''])
    const policyAfterAttempt = await page.evaluate(async () => (await (await fetch('/api/v1/desktop/policy')).json()) as {
      global_enabled: boolean
      policy: { enabled: boolean; allow_member_endpoints: boolean; authorization_revision: number }
    })
    expect(policyAfterAttempt).toEqual(policy)

    // 只在本测试新建的 E2E 工作区打开 owner 本机 AI；成员自选端点保持关闭。
    // 先改回原值确认未保存的草稿不会写入，再经设置页保存开启状态。
    await electronLocalSettingsWaitIdle(app)
    // OPT-S03 / D-224：桌面 AI 策略已软冻结，导航不再可见；先点现存可见项验证
    // 本机面板的「放弃未保存的设置？」保护，再走深链直达冻结页继续原断言。
    await selectDesktopSetting(page, '智能体设置')
    const discardLocalDraft = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '放弃未保存的设置？', exact: true }) })
    await expect(discardLocalDraft).toBeVisible()
    await discardLocalDraft.getByRole('button', { name: '放弃修改', exact: true }).click()
    // 放弃后路由会继续切到「智能体设置」；等这次导航落地再走冻结项深链，避免 goto 被中断。
    await expect(page.getByRole('heading', { name: '智能体设置', exact: true })).toBeVisible()
    await page.goto(`${appUrl}/settings/desktop-ai`)
    await expect(page.getByRole('heading', { name: '工作区桌面 AI 策略', exact: true })).toBeVisible()
    await expect(settings.locator('footer')).toHaveText('配置按各项说明保存；独立工具在主窗口打开')
    const workspaceAI = page.getByRole('switch', { name: '允许此工作区使用桌面 AI', exact: true })
    const savePolicyButton = page.getByRole('button', { name: '保存工作区策略', exact: true })
    await workspaceAI.click()
    await expect(savePolicyButton).toBeEnabled()
    await workspaceAI.click()
    await expect(savePolicyButton).toBeDisabled()
    const policyBeforeSave = await page.evaluate(async () => (await (await fetch('/api/v1/desktop/policy')).json()) as {
      global_enabled: boolean
      policy: { enabled: boolean; allow_member_endpoints: boolean; authorization_revision: number }
    })
    expect(policyBeforeSave.policy.enabled).toBe(false)

    const saveWorkspacePolicy = async () => {
      const currentSaveButton = page.getByRole('button', { name: '保存工作区策略', exact: true })
      let saved = page.waitForResponse((response) => response.url().endsWith('/api/v1/desktop/policy') && response.request().method() === 'PUT')
      await currentSaveButton.click()
      let response = await saved
      if (response.status() === 403 && (await response.json()).error?.code === 'reauth_required') {
        const reauth = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '确认是你本人', exact: true }) })
        await expect(reauth).toBeVisible()
        await reauth.getByPlaceholder('登录密码').fill('local-e2e-password-123')
        saved = page.waitForResponse((item) => item.url().endsWith('/api/v1/desktop/policy') && item.request().method() === 'PUT')
        await reauth.getByRole('button', { name: '确认', exact: true }).click()
        response = await saved
      }
      expect(response.ok(), `保存工作区策略失败：${response.status()}`).toBeTruthy()
      await expect(currentSaveButton).toBeDisabled()
    }

    await workspaceAI.click()
    await saveWorkspacePolicy()
    const enabledPolicy = await page.evaluate(async () => (await (await fetch('/api/v1/desktop/policy')).json()) as {
      global_enabled: boolean
      policy: { enabled: boolean; allow_member_endpoints: boolean; authorization_revision: number }
    })
    expect(enabledPolicy).toMatchObject({ global_enabled: true, policy: { enabled: true, allow_member_endpoints: false } })
    await expect(workspaceAI).toHaveAttribute('aria-checked', 'true')

    // 仅写入本机临时 profile 和本地 mock manifest；不做自检、连接或模型调用。
    const mockBaseUrl = process.env.OPS_E2E_MOCK_BASE_URL ?? 'http://127.0.0.1:8297/v1'
    const mockHost = new URL(mockBaseUrl).hostname
    expect(['127.0.0.1', 'localhost', '::1']).toContain(mockHost)
    await expect(settings.locator('footer')).toHaveText('配置按各项说明保存；独立工具在主窗口打开')
    await page.getByRole('button', { name: '关闭设置', exact: true }).click()
    await expect(settings).toBeHidden()
    await expect(page.getByTestId('desktop-dashboard')).toBeVisible()
    await page.getByRole('button', { name: /^用户菜单/ }).click()
    await page.getByRole('menuitem', { name: '设置…', exact: true }).click()
    // 设置窗重开后同一本机面板可能已失去 sender 登记；先切到另一个本机面板再切回 AI，
    // 强制面板变更触发重新登记，避免后续本机调用被判为不可信窗口。
    await selectDesktopSetting(page, '客户端连接')
    await electronLocalSettingsWaitPanel(app, 'connection')
    await selectDesktopSetting(page, '本机 AI 配置')
    await electronLocalSettingsWaitPanel(app, 'ai')
    const savedMockModelName = `QA26 本地 mock ${Date.now()}`
    await electronLocalSettingsEvaluate(app,
      `(()=>{const fields={'model-name':${JSON.stringify(savedMockModelName)},'base-url':${JSON.stringify(mockBaseUrl)},'model-names':'mock-writer'};for(const [id,value] of Object.entries(fields)){const input=document.getElementById(id);input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}))}document.getElementById('save-model').click();return true})()`)
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app!, `document.getElementById('action-status').textContent`), { timeout: 30_000 })
      .toBe('配置已保存。密钥未返回页面。')
    const localModelBeforeRestart = await electronLocalSettingsEvaluate<{ value: string; label: string }>(app,
      `(()=>{const select=document.getElementById('model-select');const option=select.selectedOptions[0];return {value:select.value,label:option?.textContent??''}})()`)
    expect(localModelBeforeRestart.value).toBeTruthy()
    expect(localModelBeforeRestart.label).toContain(savedMockModelName)

    try { execFileSync('taskkill', ['/PID', String(app.process().pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* 仅结束本测试的 Electron 进程树。 */ }
    await Promise.race([app.close().catch(() => undefined), new Promise((resolveClose) => setTimeout(resolveClose, 2000))])
    app = await _electron.launch({
      executablePath: resolve('../desktop/node_modules/electron/dist/electron.exe'),
      args: [`--user-data-dir=${profile}`, resolve('../desktop/.build/main.js')],
      env: { ...process.env, OPS_DESKTOP_DEV_URL: appUrl },
      timeout: 60_000,
    })
    page = await app.firstWindow()
    await page.goto(`${appUrl}/login`)
    await page.getByLabel('用户名', { exact: true }).fill(userName)
    await page.getByLabel('密码', { exact: true }).fill('local-e2e-password-123')
    await expect(page.getByRole('button', { name: '登录', exact: true })).toBeEnabled()
    await page.getByRole('button', { name: '登录', exact: true }).click()
    await expect.poll(() => page.evaluate(async () => (await fetch('/api/v1/auth/me')).status)).toBe(200)
    await page.goto(`${appUrl}/a/${account.id}`)
    await expect(page.getByTestId('desktop-dashboard')).toBeVisible()
    await page.getByRole('button', { name: /^用户菜单/ }).click()
    await page.getByRole('menuitem', { name: '设置…', exact: true }).click()
    await expect(page.getByRole('heading', { name: '偏好设置', exact: true })).toBeVisible()
    // OPT-S03 / D-224：冻结项只能走 /settings/desktop-ai 深链。
    await page.goto(`${appUrl}/settings/desktop-ai`)
    await expect(page.getByRole('heading', { name: '工作区桌面 AI 策略', exact: true })).toBeVisible()
    const policyAfterRestart = await page.evaluate(async () => (await (await fetch('/api/v1/desktop/policy')).json()) as {
      global_enabled: boolean
      policy: { enabled: boolean; allow_member_endpoints: boolean; authorization_revision: number }
    })
    expect(policyAfterRestart.policy).toMatchObject({ enabled: true, allow_member_endpoints: false })
    await expect(page.getByRole('switch', { name: '允许此工作区使用桌面 AI', exact: true })).toHaveAttribute('aria-checked', 'true')

    await page.goto(`${appUrl}/a/${account.id}`)
    await page.getByRole('button', { name: /^用户菜单/ }).click()
    await page.getByRole('menuitem', { name: '设置…', exact: true }).click()
    await selectDesktopSetting(page, '本机 AI 配置')
    await electronLocalSettingsWaitPanel(app, 'ai')
    await electronLocalSettingsEvaluate(app, `document.getElementById('refresh-models').click();true`)
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app!, `document.getElementById('action-status').textContent`))
      .toBe('本机配置已刷新。')
    const localModelsAfterRestart = await electronLocalSettingsEvaluate<Array<{ value: string; label: string }>>(app,
      `Array.from(document.getElementById('model-select').options).map(option=>({value:option.value,label:option.textContent??''}))`)
    expect(localModelsAfterRestart.some((model) => model.value && model.label.includes(savedMockModelName))).toBe(true)

    await page.goto(`${appUrl}/settings/desktop-ai`)
    await page.getByRole('switch', { name: '允许此工作区使用桌面 AI', exact: true }).click()
    await saveWorkspacePolicy()
    const restoredPolicy = await page.evaluate(async () => (await (await fetch('/api/v1/desktop/policy')).json()) as {
      global_enabled: boolean
      policy: { enabled: boolean; allow_member_endpoints: boolean; authorization_revision: number }
    })
    expect(restoredPolicy.policy).toMatchObject({ enabled: false, allow_member_endpoints: false })
  } finally {
    if (app) {
      const page = await app.firstWindow().catch(() => undefined)
      if (page && originalAgentPick !== undefined) {
        await page.evaluate(async (value) => {
          const me = await (await fetch('/api/v1/auth/me')).json() as { csrf_token: string }
          await fetch('/api/v1/agent/settings', {
            method: 'PUT',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrf_token },
            body: JSON.stringify({ allow_model_pick: value }),
          })
        }, originalAgentPick).catch(() => undefined)
      }
      if (page && template) {
        await page.evaluate(async (value) => {
          const me = await (await fetch('/api/v1/auth/me')).json() as { csrf_token: string }
          await fetch(`/api/v1/prompt-templates/${encodeURIComponent(value.task_type)}`, {
            method: 'PUT',
            credentials: 'include',
            headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrf_token },
            body: JSON.stringify({ content: value.content }),
          })
        }, template).catch(() => undefined)
      }
    }
    if (app) {
      try { execFileSync('taskkill', ['/PID', String(app.process().pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* 只清理本测试创建的进程。 */ }
      await Promise.race([app.close().catch(() => undefined), new Promise((resolveClose) => setTimeout(resolveClose, 2000))])
    }
    expect(profile.startsWith(join(tmpdir(), 'ops-qa26-agent-settings-'))).toBe(true)
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

test('DEV-QA26 G7 全局桌面 AI 关闭时策略入口保持禁用', async ({ baseURL }) => {
  test.skip(process.platform !== 'win32', 'Windows 客户端验收')
  test.skip(process.env.OPS_DESKTOP_AI_ENABLED !== 'false', '仅在隔离 E2E 服务显式关闭全局桌面 AI 时运行')
  const appUrl = baseURL ?? 'http://127.0.0.1:5287'
  const profile = await mkdtemp(join(tmpdir(), 'ops-qa26-agent-global-off-'))
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
  try {
    app = await _electron.launch({
      executablePath: resolve('../desktop/node_modules/electron/dist/electron.exe'),
      args: [`--user-data-dir=${profile}`, resolve('../desktop/.build/main.js')],
      env: { ...process.env, OPS_DESKTOP_DEV_URL: appUrl },
      timeout: 60_000,
    })
    const page = await app.firstWindow()
    await page.goto(`${appUrl}/register`)
    await page.getByLabel('用户名', { exact: true }).fill(`qa26-global-off-${Date.now()}`)
    await page.getByLabel('密码（至少 12 位）').fill('local-e2e-password-123')
    await page.getByRole('button', { name: '创建账号', exact: true }).click()
    await expect.poll(() => page.evaluate(async () => (await fetch('/api/v1/auth/me')).status)).toBe(200)
    await page.goto(`${appUrl}/settings/desktop-ai`)

    const policy = await page.evaluate(async () => (await (await fetch('/api/v1/desktop/policy')).json()) as {
      global_enabled: boolean
      policy: { enabled: boolean; allow_member_endpoints: boolean; authorization_revision: number }
    })
    expect(policy.global_enabled).toBe(false)
    await expect(page.getByText('服务端尚未全局启用桌面 AI；工作区开关当前不会生效。', { exact: true })).toBeVisible()
    await expect(page.getByRole('switch', { name: '允许此工作区使用桌面 AI', exact: true })).toBeDisabled()
    await expect(page.getByRole('switch', { name: '允许 editor 使用各自的桌面 AI 端点', exact: true })).toBeDisabled()
    await expect(page.getByRole('button', { name: '保存工作区策略', exact: true })).toBeDisabled()

    let policyWrites = 0
    page.on('request', (request) => {
      if (request.url().endsWith('/api/v1/desktop/policy') && request.method() === 'PUT') policyWrites++
    })
    await page.reload()
    await expect(page.getByRole('switch', { name: '允许此工作区使用桌面 AI', exact: true })).toBeDisabled()
    expect(policyWrites).toBe(0)
  } finally {
    if (app) {
      try { execFileSync('taskkill', ['/PID', String(app.process().pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* 仅结束本测试创建的 Electron 进程树。 */ }
      await Promise.race([app.close().catch(() => undefined), new Promise((resolveClose) => setTimeout(resolveClose, 2000))])
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})

// ===== AI-31 补缺：本机任务映射预设/旧配置继承/清除覆盖 + 自检批量按钮（真实 Electron 原生设置页）=====

type Ai31ElectronApp = Awaited<ReturnType<typeof _electron.launch>>

async function ai31LaunchAndRegister(appUrl: string, prefix: string) {
  const profile = await mkdtemp(join(tmpdir(), prefix))
  const app = await _electron.launch({
    executablePath: resolve('../desktop/node_modules/electron/dist/electron.exe'),
    args: [`--user-data-dir=${profile}`, resolve('../desktop/.build/main.js')],
    env: { ...process.env, OPS_DESKTOP_DEV_URL: appUrl },
    timeout: 60_000,
  })
  const page = await app.firstWindow()
  await page.goto(`${appUrl}/register`)
  const username = `ai31-electron-${Date.now()}-${Math.floor(Math.random() * 1e6)}`
  await page.getByLabel('用户名', { exact: true }).fill(username)
  await page.getByLabel('密码（至少 12 位）').fill('local-e2e-password-123')
  await page.getByRole('button', { name: '创建账号', exact: true }).click()
  await expect.poll(() => page.evaluate(async () => (await fetch('/api/v1/auth/me')).status)).toBe(200)
  const account = await page.evaluate(async () => {
    const me = await (await fetch('/api/v1/auth/me')).json()
    const response = await fetch('/api/v1/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': me.csrf_token },
      body: JSON.stringify({ platform: 'xhs', name: 'AI31 本机映射验收号', content_format: 'image_note', type_note: '' }),
    })
    if (!response.ok) throw new Error(`创建验收账号失败：${response.status}`)
    return response.json() as Promise<{ id: string }>
  })
  await page.goto(`${appUrl}/a/${account.id}`)
  await page.getByRole('button', { name: /^用户菜单/ }).click()
  await page.getByRole('menuitem', { name: '设置…', exact: true }).click()
  await expect(page.getByTestId('desktop-settings-window')).toBeVisible()
  return { app, page, profile }
}

async function ai31Close(app: Ai31ElectronApp | undefined, profile: string) {
  if (app) {
    try { execFileSync('taskkill', ['/PID', String(app.process().pid), '/T', '/F'], { stdio: 'ignore' }) } catch { /* 仅清理本测试进程。 */ }
    await Promise.race([app.close().catch(() => undefined), new Promise((resolveClose) => setTimeout(resolveClose, 2000))])
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}

// 与 G7 相同的工作区策略开启流程（含 403 reauth 对话框），返回时策略已 enabled。
async function ai31EnablePolicy(page: import('@playwright/test').Page, appUrl: string) {
  await page.goto(`${appUrl}/settings/desktop-ai`)
  await expect(page.getByRole('heading', { name: '工作区桌面 AI 策略', exact: true })).toBeVisible()
  const workspaceAI = page.getByRole('switch', { name: '允许此工作区使用桌面 AI', exact: true })
  const savePolicyButton = page.getByRole('button', { name: '保存工作区策略', exact: true })
  await workspaceAI.click()
  await expect(savePolicyButton).toBeEnabled()
  const saveWorkspacePolicy = async () => {
    let saved = page.waitForResponse((response) => response.url().endsWith('/api/v1/desktop/policy') && response.request().method() === 'PUT')
    await savePolicyButton.click()
    let response = await saved
    if (response.status() === 403 && (await response.json()).error?.code === 'reauth_required') {
      const reauth = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '确认是你本人', exact: true }) })
      await expect(reauth).toBeVisible()
      await reauth.getByPlaceholder('登录密码').fill('local-e2e-password-123')
      saved = page.waitForResponse((item) => item.url().endsWith('/api/v1/desktop/policy') && item.request().method() === 'PUT')
      await reauth.getByRole('button', { name: '确认', exact: true }).click()
      response = await saved
    }
    expect(response.ok(), `保存工作区策略失败：${response.status()}`).toBeTruthy()
    await expect(savePolicyButton).toBeDisabled()
  }
  await saveWorkspacePolicy()
  await expect(workspaceAI).toHaveAttribute('aria-checked', 'true')
}

async function ai31NativeReauth(app: Ai31ElectronApp) {
  // 与 G7（本文件 305-308 行）同一范式：原生 #password 必须先填值并派发 input，
  // 否则 settings.js 的 reauth handler 只回“请输入当前账号密码后再重新认证。”。
  await electronLocalSettingsEvaluate(app,
    `(()=>{const input=document.getElementById('password');input.value='local-e2e-password-123';input.dispatchEvent(new Event('input',{bubbles:true}));const s=document.getElementById('action-status');if(s)s.textContent='';document.getElementById('reauth').click();return true})()`)
  await expect.poll(() => electronLocalSettingsEvaluate<string>(app, `document.getElementById('action-status').textContent`), { timeout: 30_000 })
    .toBe('账号已重新认证，有效期 5 分钟。')
}

// AI-31 补缺：dev 本机 PG（deploy/docker-compose.dev.yml：ops-dev-postgres-1 / ops / ops）。
// 旧全量配置（≥60 行且 ≥30 停用）无法经支持的 PUT /desktop/routes 构造：
// server/internal/app/desktop_models.go 按 desktopRouteTypes() 数量封顶，且 disabled 行不得带模型。
// 仅在 E2E 本机 dev 库用 psql 直接播种历史行，走真实 GET IPC + 页面渲染 + 真实 PUT 清空链路。
// ops-e2e（cmd/ops-e2e/main.go）在同一 PG 容器内使用独立库：playwright.config.ts 同时开启
// OPS_E2E_DESKTOP_AI_ENABLED=1 与 OPS_E2E_PLATFORM_ENABLED=1，库名为 ops_e2e_desktop_ui_platform。
const AI31_E2E_DB = process.env.OPS_E2E_DB_NAME ?? 'ops_e2e_desktop_ui_platform'

function ai31Psql(sql: string): string {
  return execFileSync('docker',
    ['exec', 'ops-dev-postgres-1', 'psql', '-U', 'ops', '-d', AI31_E2E_DB, '-tA', '-v', 'ON_ERROR_STOP=1', '-c', sql],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function ai31DockerPgAvailable(): boolean {
  try {
    const state = execFileSync('docker', ['inspect', 'ops-dev-postgres-1', '--format', '{{.State.Running}}'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    return state === 'true'
  } catch {
    return false
  }
}

async function ai31OpenAiPanelWithPolicy(appUrl: string, profilePrefix: string) {
  const launched = await ai31LaunchAndRegister(appUrl, profilePrefix)
  const { app, page, profile } = launched
  await ai31EnablePolicy(page, appUrl)
  await page.getByRole('button', { name: '关闭设置', exact: true }).click()
  await expect(page.getByTestId('desktop-settings-window')).toBeHidden()
  await page.getByRole('button', { name: /^用户菜单/ }).click()
  await page.getByRole('menuitem', { name: '设置…', exact: true }).click()
  await selectDesktopSetting(page, '本机 AI 配置')
  await electronLocalSettingsWaitPanel(app, 'ai')
  await ai31NativeReauth(app)
  // 首次刷新触发 challenge/device 注册并加载真实 routeTypes。
  await electronLocalSettingsEvaluate(app, `document.getElementById('refresh-routes').click(); true`)
  await expect.poll(() => electronLocalSettingsEvaluate<number>(app, `document.querySelectorAll('#route-list .route-item').length`), { timeout: 30_000 }).toBeGreaterThan(0)
  return { app, page, profile }
}

async function ai31IdentityAndDevice(page: import('@playwright/test').Page, app: Ai31ElectronApp) {
  const me = await page.evaluate(async () => {
    const response = await fetch('/api/v1/auth/me')
    if (!response.ok) throw new Error(`auth/me 失败：${response.status}`)
    return response.json() as Promise<{ user_id: string; workspace: { id: string } }>
  })
  const devices = await electronLocalSettingsEvaluate<{ devices?: Array<{ id: string }> }>(app,
    `(async()=>{try{return await window.opsDesktopSettings.getDevices()}catch(error){return {devices:[]}}})()`)
  const deviceId = devices.devices?.[0]?.id
  if (!deviceId) throw new Error('未从 settings:get-devices 取得已注册桌面设备 id')
  if (!/^[0-9a-f-]{36}$/i.test(me.user_id) || !/^[0-9a-f-]{36}$/i.test(me.workspace.id) || !/^[0-9a-f-]{36}$/i.test(deviceId)) {
    throw new Error('身份/设备 id 不是合法 UUID，拒绝拼接 SQL')
  }
  return { userId: me.user_id, workspaceId: me.workspace.id, deviceId }
}

function ai31RouteRowCount(ids: { userId: string; workspaceId: string; deviceId: string }): number {
  return Number(ai31Psql(`SELECT count(*) FROM desktop_route WHERE workspace_id='${ids.workspaceId}'::uuid AND user_id='${ids.userId}'::uuid AND device_id='${ids.deviceId}'::uuid`))
}

// settings:save-routes 只写 Electron 本机草稿（desktop-config.json 的 workspace.draftRoutes），
// 服务端 PUT /desktop/routes 在「应用模式」commitDesktopRoutes 时才发生（见 desktop/src/client/models.ts）。
async function ai31ReadRouteDraft(app: Ai31ElectronApp) {
  return electronLocalSettingsEvaluate<{ hasDraft: boolean; draft: Array<Record<string, unknown>>; server: Array<Record<string, unknown>>; revision: number | null }>(app,
    `(async()=>{const r=await window.opsDesktopSettings.getRoutes();const d=r.desktopRoutes??{};return {hasDraft:Boolean(d.has_draft),draft:Array.isArray(d.draft_routes)?d.draft_routes:[],server:Array.isArray(d.routes)?d.routes:[],revision:typeof d.draft_revision==='number'?d.draft_revision:(typeof d.policy_revision==='number'?d.policy_revision:null)}})()`)
}

function ai31ReadConfigDraft(profile: string, workspaceId: string): Array<Record<string, unknown>> | null {
  const configPath = join(profile, 'desktop-config.json')
  if (!existsSync(configPath)) return null
  const config = JSON.parse(readFileSync(configPath, 'utf8')) as {
    accounts?: Record<string, { workspaces?: Record<string, { draftRoutes?: Array<Record<string, unknown>> }> }>
  }
  for (const account of Object.values(config.accounts ?? {})) {
    const workspace = account.workspaces?.[workspaceId]
    if (workspace && Array.isArray(workspace.draftRoutes)) return workspace.draftRoutes
  }
  return null
}

function ai31SeedLegacyRoutes(ids: { userId: string; workspaceId: string; deviceId: string }): void {
  // 60 行全部为 disabled（含 default/agent_chat），满足 detectLegacyFullConfig 阈值 60/30；
  // disabled 行按 00040 迁移 CHECK 必须 provider NULL、model ''。
  const tasks = ['default', 'agent_chat', ...Array.from({ length: 58 }, (_, index) => `ai31_legacy_${String(index + 1).padStart(3, '0')}`)]
  const values = tasks.map((task) =>
    `('${ids.workspaceId}'::uuid,'${ids.userId}'::uuid,'${ids.deviceId}'::uuid,'${task}','disabled',NULL,'',NULL,'')`).join(',')
  ai31Psql(`INSERT INTO desktop_route (workspace_id,user_id,device_id,task_type,execution_location,provider_id,model,fallback_provider_id,fallback_model) VALUES ${values} ON CONFLICT DO NOTHING`)
}

test('AI-31 真实 Electron 本机任务映射：写作预设最小显式行、保存载荷与清除覆盖（真实 IPC+服务端）', async ({ baseURL }) => {
  test.skip(process.platform !== 'win32', 'Windows 客户端验收')
  test.setTimeout(300_000)
  const appUrl = baseURL ?? 'http://127.0.0.1:5287'
  const { app, page, profile } = await ai31OpenAiPanelWithPolicy(appUrl, 'ops-ai31-routes-')
  try {
    const ids = await ai31IdentityAndDevice(page, app)
    // 1) 保存一个指向 mock 模型服务的本机模型（与 G7 同范式，不跑真实自检）。
    const mockBaseUrl = process.env.OPS_E2E_MOCK_BASE_URL ?? 'http://127.0.0.1:8297/v1'
    await electronLocalSettingsEvaluate(app,
      `(()=>{const fields={'model-name':'AI31 路由预设 mock','base-url':${JSON.stringify(mockBaseUrl)},'model-names':'mock-writer'};for(const [id,value] of Object.entries(fields)){const input=document.getElementById(id);input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}))}document.getElementById('save-model').click();return true})()`)
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app, `document.getElementById('action-status').textContent`), { timeout: 30_000 })
      .toBe('配置已保存。密钥未返回页面。')

    // 3) 刷新任务映射，等待真实 routeTypes/desktopModels 渲染。
    await electronLocalSettingsEvaluate(app, `document.getElementById('refresh-routes').click(); true`)
    await expect.poll(() => electronLocalSettingsEvaluate<number>(app, `document.querySelectorAll('#route-list .route-item').length`), { timeout: 30_000 }).toBeGreaterThan(0)
    await expect.poll(() => electronLocalSettingsEvaluate<number>(app, `document.querySelectorAll('#preset-main-model option').length`)).toBeGreaterThan(1)

    // 清除覆盖会弹原生 confirm；覆盖为自动确认（仅测试进程内的页面 window）。
    await electronLocalSettingsEvaluate(app, `window.confirm=()=>true; true`)

    // 4) 初始：无显式覆盖，default 行继承默认/服务器，高级折叠。
    const initial = await electronLocalSettingsEvaluate<{ summary: string; badge: string; advancedOpen: boolean }>(app,
      `(()=>{const row=document.querySelector('.route-item[data-task-type="default"]');return {summary:document.getElementById('route-preset-summary').textContent,badge:row?.querySelector('.route-source-badge')?.dataset.source??'',advancedOpen:document.getElementById('routes-advanced').open}})()`)
    expect(initial.summary).toContain('显式覆盖 0 项')
    expect(initial.badge).toBe('inherit')
    expect(initial.advancedOpen).toBe(false)

    // 5) 选择预设主模型并应用「仅写作与对话用本机」：只生成 default 一条最小显式行。
    const modelValue = await electronLocalSettingsEvaluate<string>(app, `document.querySelector('#preset-main-model option:not([value=""])').value`)
    expect(modelValue).toBeTruthy()
    await electronLocalSettingsSetValue(app, '#preset-main-model', modelValue)
    await electronLocalSettingsEvaluate(app, `document.querySelector('.route-preset[data-preset="writing-local"]').click(); true`)
    const presetState = await electronLocalSettingsEvaluate<{ location: string; badge: string; source: string; summary: string; hint: string; status: string }>(app,
      `(()=>{const row=document.querySelector('.route-item[data-task-type="default"]');return {location:row.querySelector('[data-field-key="default:location"]').value,badge:row.querySelector('.route-source-badge').textContent,source:row.querySelector('.route-source-badge').dataset.source,summary:document.getElementById('route-preset-summary').textContent,hint:document.getElementById('route-preset-hint').textContent,status:document.getElementById('action-status').textContent}})()`)
    expect(presetState.location).toBe('desktop')
    expect(presetState.badge).toBe('本机覆盖（待保存）')
    expect(presetState.source).toBe('desktop')
    expect(presetState.summary).toContain('显式覆盖 1 项')
    // “最小显式行”在 applyRoutePreset 的状态条；#route-preset-hint 渲染影响说明（覆盖任务数）。
    expect(presetState.status).toContain('最小显式行')
    expect(presetState.hint).toContain('default 本机主模型行覆盖')

    // 6) 保存本机映射草稿：真实 settings:save-routes IPC 写 desktop-config.json；
    //    断言 IPC 读回的 draft_routes 为 1 条 default=desktop 最小行（含 provider/model 与版本号），
    //    且配置文件持久化一致。服务端 routes 此时仍为 0（应用模式才 commit，属设计边界）。
    await electronLocalSettingsEvaluate(app, `document.getElementById('save-routes').click(); true`)
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app, `document.getElementById('action-status').textContent`), { timeout: 30_000 })
      .toContain('本机映射草稿已保存（1 条显式覆盖')
    await expect.poll(async () => (await ai31ReadRouteDraft(app)).draft.length, { timeout: 15_000 }).toBe(1)
    const savedDraft = await ai31ReadRouteDraft(app)
    expect(savedDraft.hasDraft).toBe(true)
    expect(savedDraft.draft[0]).toMatchObject({ task_type: 'default', execution_location: 'desktop' })
    expect(savedDraft.draft[0].provider_id).toBeTruthy()
    expect(savedDraft.draft[0].model).toBe('mock-writer')
    expect(typeof savedDraft.revision).toBe('number')
    expect(savedDraft.server).toHaveLength(0)
    const persistedDraft = ai31ReadConfigDraft(profile, ids.workspaceId)
    expect(persistedDraft).toHaveLength(1)
    expect(persistedDraft?.[0]).toMatchObject({ task_type: 'default', execution_location: 'desktop', model: 'mock-writer' })
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app, `document.querySelector('.route-item[data-task-type="default"] .route-source-badge')?.dataset.source ?? ''`)).toBe('desktop')

    // 7) 「清除全部覆盖（routes: []）」：确认后保存空草稿，UI 回继承；配置文件 draftRoutes=[]。
    await electronLocalSettingsEvaluate(app, `document.getElementById('clear-routes-overrides').click(); true`)
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app, `document.getElementById('action-status').textContent`), { timeout: 30_000 })
      .toContain('routes: []')
    await expect.poll(async () => (await ai31ReadRouteDraft(app)).draft.length, { timeout: 15_000 }).toBe(0)
    const clearedDraft = await ai31ReadRouteDraft(app)
    expect(clearedDraft.hasDraft).toBe(true)
    expect(clearedDraft.draft).toEqual([])
    expect(clearedDraft.server).toHaveLength(0)
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app, `document.querySelector('.route-item[data-task-type="default"] .route-source-badge')?.dataset.source ?? ''`)).toBe('inherit')
    expect(ai31ReadConfigDraft(profile, ids.workspaceId)).toEqual([])
  } finally {
    await ai31Close(app, profile)
  }
})

test('AI-31 真实 Electron 旧全量停用横幅：DB 播种 60 行历史配置、批量改为继承走 routes:[] 与取消路径', async ({ baseURL }) => {
  test.skip(process.platform !== 'win32', 'Windows 客户端验收')
  test.skip(!ai31DockerPgAvailable(), '本机 dev PG 容器 ops-dev-postgres-1 不可用；旧全量横幅 E2E 无法播种，静态覆盖见 desktop/test/ai-access-local-selftest.test.cjs')
  test.setTimeout(300_000)
  const appUrl = baseURL ?? 'http://127.0.0.1:5287'
  const { app, page, profile } = await ai31OpenAiPanelWithPolicy(appUrl, 'ops-ai31-legacy-')
  let ids: Awaited<ReturnType<typeof ai31IdentityAndDevice>> | null = null
  try {
    ids = await ai31IdentityAndDevice(page, app)
    expect(ai31RouteRowCount(ids)).toBe(0)
    ai31SeedLegacyRoutes(ids)
    expect(ai31RouteRowCount(ids)).toBe(60)

    // 真实 GET IPC（主进程带设备证明请求服务端）装载历史行，触发 settings.js 旧配置检测。
    await electronLocalSettingsEvaluate(app, `document.getElementById('refresh-routes').click(); true`)
    await expect.poll(() => electronLocalSettingsEvaluate<boolean>(app, `!document.getElementById('legacy-routes-banner').hidden`), { timeout: 20_000 }).toBe(true)
    await electronLocalSettingsEvaluate(app, `document.getElementById('routes-advanced').open=true; true`)
    const banner = await electronLocalSettingsEvaluate<{ title: string; summary: string; defaultBadge: string; defaultSource: string; legacyClass: boolean; advancedOpen: boolean }>(app,
      `(()=>{const row=document.querySelector('.route-item[data-task-type="default"]');return {title:document.querySelector('#legacy-routes-banner strong').textContent,summary:document.getElementById('legacy-routes-summary').textContent,defaultBadge:row.querySelector('.route-source-badge').textContent,defaultSource:row.querySelector('.route-source-badge').dataset.source,legacyClass:row.classList.contains('is-legacy-disabled'),advancedOpen:document.getElementById('routes-advanced').open}})()`)
    expect(banner.title).toBe('已停用（旧配置）')
    expect(banner.summary).toContain('共 60 行')
    expect(banner.summary).toContain('60 行被显式停用')
    expect(banner.defaultBadge).toBe('已停用（旧配置）')
    expect(banner.defaultSource).toBe('legacy-disabled')
    expect(banner.legacyClass).toBe(true)
    expect(banner.advancedOpen).toBe(true)

    // 显式「批量改为继承」：展开二次确认区，确认按钮明示 routes: [] 清空语义。
    await electronLocalSettingsEvaluate(app, `document.getElementById('batch-inherit-legacy-routes').click(); true`)
    await expect.poll(() => electronLocalSettingsEvaluate<boolean>(app, `!document.getElementById('legacy-batch-confirm').hidden`)).toBe(true)
    const batchPreview = await electronLocalSettingsEvaluate<{ list: string; confirmButton: string }>(app,
      `({list:document.getElementById('legacy-batch-list').textContent,confirmButton:document.getElementById('confirm-batch-inherit-routes').textContent})`)
    expect(batchPreview.list).toContain('60 个旧停用任务改为继承')
    expect(batchPreview.confirmButton).toContain('routes: []')

    // 取消路径：确认区收起；不写本机草稿（has_draft=false），服务端 60 行原样保留。
    await electronLocalSettingsEvaluate(app, `document.getElementById('cancel-batch-inherit-routes').click(); true`)
    await expect.poll(() => electronLocalSettingsEvaluate<boolean>(app, `document.getElementById('legacy-batch-confirm').hidden`)).toBe(true)
    const afterCancel = await ai31ReadRouteDraft(app)
    expect(afterCancel.hasDraft).toBe(false)
    expect(afterCancel.draft).toHaveLength(60)
    expect(ai31RouteRowCount(ids)).toBe(60)

    // 再次打开并确认：planLegacyBatch 固定 payload:[]，经 settings:save-routes 持久化空草稿，
    // 页面重载后横幅隐藏；注意服务端 desktop_route 行在「应用模式」commit 前仍保留（设计边界，
    // 服务端 routes:[] 清空契约由 server/internal/app/desktop_route_contract_test.go Q10 覆盖）。
    await electronLocalSettingsEvaluate(app, `document.getElementById('batch-inherit-legacy-routes').click(); true`)
    await expect.poll(() => electronLocalSettingsEvaluate<boolean>(app, `!document.getElementById('legacy-batch-confirm').hidden`)).toBe(true)
    await electronLocalSettingsEvaluate(app, `document.getElementById('confirm-batch-inherit-routes').click(); true`)
    await expect.poll(() => electronLocalSettingsEvaluate<boolean>(app, `document.getElementById('legacy-routes-banner').hidden`), { timeout: 30_000 }).toBe(true)
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app, `document.getElementById('action-status').textContent`), { timeout: 30_000 })
      .toContain('已按 Q10 发送 routes: []')
    const afterConfirm = await ai31ReadRouteDraft(app)
    expect(afterConfirm.hasDraft).toBe(true)
    expect(afterConfirm.draft).toEqual([])
    expect(afterConfirm.server).toHaveLength(60)
    expect(ai31ReadConfigDraft(profile, ids.workspaceId)).toEqual([])
    expect(ai31RouteRowCount(ids)).toBe(60)
  } finally {
    await ai31Close(app, profile)
    // 清理直接播种的 dev E2E 历史行，避免污染后续同库用例（仅删本用例设备）。
    if (ids) {
      try {
        ai31Psql(`DELETE FROM desktop_route WHERE workspace_id='${ids.workspaceId}'::uuid AND user_id='${ids.userId}'::uuid AND device_id='${ids.deviceId}'::uuid`)
      } catch { /* 清理失败不掩盖用例结果 */ }
    }
  }
})

test('AI-31 真实 Electron 本机自检：无模型时测试全部按钮禁用；保存模型后启用，计费确认取消不启动串行队列', async ({ baseURL }) => {
  test.skip(process.platform !== 'win32', 'Windows 客户端验收')
  test.setTimeout(300_000)
  const appUrl = baseURL ?? 'http://127.0.0.1:5287'
  const { app, profile } = await ai31OpenAiPanelWithPolicy(appUrl, 'ops-ai31-selftest-')
  try {
    // A) 无本机模型：批量自检按钮禁用 + 空态徽标（真实 getModels 空配置）。
    const emptySelftest = await electronLocalSettingsEvaluate<{ disabled: boolean; badge: string }>(app,
      `({disabled:document.getElementById('test-all-models').disabled,badge:document.getElementById('selftest-badge-list').textContent.trim()})`)
    expect(emptySelftest.disabled).toBe(true)
    expect(emptySelftest.badge).toContain('暂无本机模型')

    // B) 保存一个指向 mock 模型服务的本机模型（真实 IPC+服务端落库），刷新后按钮启用、徽标行渲染。
    const mockBaseUrl = process.env.OPS_E2E_MOCK_BASE_URL ?? 'http://127.0.0.1:8297/v1'
    await electronLocalSettingsEvaluate(app,
      `(()=>{const fields={'model-name':'AI31 自检 mock','base-url':${JSON.stringify(mockBaseUrl)},'model-names':'mock-writer'};for(const [id,value] of Object.entries(fields)){const input=document.getElementById(id);input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}))}document.getElementById('save-model').click();return true})()`)
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app, `document.getElementById('action-status').textContent`), { timeout: 30_000 })
      .toBe('配置已保存。密钥未返回页面。')
    await electronLocalSettingsEvaluate(app, `document.getElementById('refresh-models').click(); true`)
    await expect.poll(() => electronLocalSettingsEvaluate<boolean>(app, `!document.getElementById('test-all-models').disabled`), { timeout: 20_000 }).toBe(true)
    await expect.poll(() => electronLocalSettingsEvaluate<number>(app, `document.querySelectorAll('[data-testid="selftest-model-row"]').length`)).toBe(1)
    const badgeRow = await electronLocalSettingsEvaluate<string>(app, `document.querySelector('[data-testid="selftest-model-row"]').textContent`)
    expect(badgeRow).toContain('mock-writer')

    // C) 点击「测试全部模型」先弹计费/串行确认；取消（返回 false）后不得启动队列：
    //    取消按钮保持隐藏、进度为空、按钮仍可用。严格串行队列顺序由 desktop/test 下 cjs 17 例静态覆盖。
    await electronLocalSettingsEvaluate(app, `(()=>{window.__ai31ConfirmMessage='';window.confirm=(message)=>{window.__ai31ConfirmMessage=message;return false;};document.getElementById('test-all-models').click();return true})()`)
    await expect.poll(() => electronLocalSettingsEvaluate<string>(app, `window.__ai31ConfirmMessage`), { timeout: 10_000 }).toContain('费用')
    const state = await electronLocalSettingsEvaluate<{ message: string; cancelHidden: boolean; progress: string; disabled: boolean }>(app,
      `({message:window.__ai31ConfirmMessage,cancelHidden:document.getElementById('cancel-test-all').hidden,progress:document.getElementById('test-all-progress').textContent,disabled:document.getElementById('test-all-models').disabled})`)
    expect(state.message).toContain('串行')
    expect(state.cancelHidden).toBe(true)
    expect(state.progress).toBe('')
    expect(state.disabled).toBe(false)
    // 未启动任何自检：取消按钮保持隐藏、进度区无文本（严格串行/失败继续/取消语义见 cjs 17 例）。
  } finally {
    await ai31Close(app, profile)
  }
})
