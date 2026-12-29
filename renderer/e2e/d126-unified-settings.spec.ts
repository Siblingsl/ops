import { openDesktopAccountSwitcher } from './support'
import { test, expect, type Page } from '@playwright/test'
import { api, createOutline, registerAccount, selectDesktopSetting } from './support'

async function electronPresentation(page: Page) {
  await page.addInitScript(() => {
    const agent = navigator.userAgent
    Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${agent} Electron/44.8.0` })
    Object.defineProperty(window, '__settingsIntents', { configurable: true, value: [] as string[] })
    window.open = ((url: string) => { (window as any).__settingsIntents.push(url); return null }) as typeof window.open
    const openListeners = new Set<() => void>()
    const stateListeners = new Set<(state: { dirty: boolean; busy: boolean }) => void>()
    Object.defineProperty(window, 'opsDesktopUI', { configurable: true, value: {
      onOpenSettings(listener: () => void) { openListeners.add(listener); return () => openListeners.delete(listener) },
      onLocalSettingsState(listener: (state: { dirty: boolean; busy: boolean }) => void) { stateListeners.add(listener); return () => stateListeners.delete(listener) },
      onClientHealth() { return () => {} },
    } })
    Object.defineProperty(window, '__emitNativeOpenSettings', { value: () => openListeners.forEach((listener) => listener()) })
    Object.defineProperty(window, '__emitNativeSettingsState', { value: (state: { dirty: boolean; busy: boolean }) => stateListeners.forEach((listener) => listener(state)) })
  })
}

const windowFor = (page: Page) => page.getByTestId('desktop-settings-window')
const section = (page: Page, name: string) => windowFor(page).getByRole('navigation', { name: '设置分类' }).getByRole('button', { name, exact: true })
async function openSettings(page: Page) {
  await page.getByRole('button', { name: /^用户菜单/ }).click()
  await page.getByRole('menuitem', { name: '设置…', exact: true }).click()
  await expect(windowFor(page)).toBeVisible()
}

test('DC12 未登录时原生设置入口仍能打开同窗本机连接面板', async ({ page }) => {
  await electronPresentation(page)
  await page.goto('/login')
  await page.evaluate(() => (window as any).__emitNativeOpenSettings())
  const settings = windowFor(page)
  await expect(settings).toBeVisible()
  await expect(settings.getByRole('heading', { name: '客户端连接', exact: true })).toBeVisible()
  await expect(settings.getByText('本机设置正在加载…', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => (window as any).__settingsIntents)).toContain('ops-desktop://ui/settings/connection')
  await expect(page.getByLabel('用户名', { exact: true })).toBeVisible()
})

test('DC12 本机面板 dirty/busy 状态纳入统一设置离开保护', async ({ page }) => {
  await electronPresentation(page)
  await page.goto('/login')
  await page.evaluate(() => (window as any).__emitNativeOpenSettings())
  const settings = windowFor(page)
  await expect(settings).toBeVisible()

  await page.evaluate(() => (window as any).__emitNativeSettingsState({ dirty: false, busy: true }))
  await settings.getByRole('button', { name: '关闭设置' }).click()
  await expect(page.getByText('正在保存设置，请稍候再离开')).toBeVisible()
  await expect(settings).toBeVisible()

  await page.evaluate(() => (window as any).__emitNativeSettingsState({ dirty: true, busy: false }))
  await settings.getByRole('button', { name: '关闭设置' }).click()
  const discard = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '放弃未保存的设置？', exact: true }) })
  await expect(discard).toBeVisible()
  await discard.getByRole('button', { name: '取消', exact: true }).click()
  await expect(settings).toBeVisible()

  await settings.getByRole('button', { name: '关闭设置' }).click()
  await page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '放弃未保存的设置？', exact: true }) })
    .getByRole('button', { name: '放弃修改', exact: true }).click()
  await expect(settings).toHaveCount(0)
})

test('D-136 Electron 设置窗按 OPT-U04 5+1 分组折叠导航并展开搜索结果', async ({ page }) => {
  const account = await registerAccount(page)
  await electronPresentation(page)
  await page.goto(`/a/${account.id}`)
  await openSettings(page)

  const settings = windowFor(page)
  const nav = settings.getByRole('navigation', { name: '设置分类' })
  const groups = ['账号与平台', 'AI 模型', '写作与风格', '团队与工作区', '本机客户端']
  const groupCounts = new Map([['账号与平台', 2], ['AI 模型', 5], ['写作与风格', 10], ['团队与工作区', 4], ['本机客户端', 5], ['高级与诊断', 4]])
  await expect(nav.locator('.desktop-settings-group-label')).toHaveCount(groups.length + 1)
  for (const name of groups) await expect(nav.getByRole('button', { name, exact: true })).toBeVisible()
  for (const [name, count] of groupCounts) await expect(nav.getByTestId(`desktop-settings-group-count-${name}`)).toHaveText(String(count))
  await expect(nav.getByRole('button', { name: '写作与风格', exact: true })).toHaveAttribute('aria-expanded', 'true')
  await expect(nav.getByRole('button', { name: '账号与平台', exact: true })).toHaveAttribute('aria-expanded', 'false')
  await expect(nav.getByRole('button', { name: '平台账号与凭证', exact: true })).toBeHidden()
  // OPT-U04 高级区默认折叠；D-224 软冻结项不出现在导航与搜索。
  const advanced = nav.getByTestId('desktop-settings-advanced-group')
  await expect(advanced.getByRole('button', { name: '高级与诊断', exact: true })).toHaveAttribute('aria-expanded', 'false')

  await nav.getByRole('button', { name: '账号与平台', exact: true }).click()
  await expect(nav.getByRole('button', { name: '账号与平台', exact: true })).toHaveAttribute('aria-expanded', 'true')
  await expect(nav.getByRole('button', { name: '写作与风格', exact: true })).toHaveAttribute('aria-expanded', 'false')
  await expect(nav.getByRole('button', { name: '平台账号与凭证', exact: true })).toBeVisible()

  // D-225：邀请邮件解冻并归入「团队与工作区」，展开后可见并可直达 /settings/mail。
  await nav.getByRole('button', { name: '团队与工作区', exact: true }).click()
  await expect(nav.getByRole('button', { name: '团队与工作区', exact: true })).toHaveAttribute('aria-expanded', 'true')
  await expect(nav.getByRole('button', { name: '邀请邮件', exact: true })).toBeVisible()

  // D-227：桌面 AI 策略解冻并归入「AI 模型」，展开后可见。
  await nav.getByRole('button', { name: 'AI 模型', exact: true }).click()
  await expect(nav.getByRole('button', { name: 'AI 模型', exact: true })).toHaveAttribute('aria-expanded', 'true')
  await expect(nav.getByRole('button', { name: '桌面 AI 策略', exact: true })).toBeVisible()

  await advanced.getByRole('button', { name: '高级与诊断', exact: true }).click()
  await expect(advanced.getByRole('button', { name: '高级与诊断', exact: true })).toHaveAttribute('aria-expanded', 'true')
  await expect(advanced.getByRole('button', { name: '完整用量报表', exact: true })).toBeVisible()
  // D-224 仍需保持软冻结的条目不属于可见导航，即使高级区已展开也不出现。
  await expect(nav.getByRole('button', { name: '插件与工具', exact: true })).toHaveCount(0)

  await settings.getByRole('textbox', { name: '搜索设置项' }).fill('RSS')
  await expect(nav.getByRole('button', { name: '热点来源', exact: true })).toBeVisible()
  await expect(nav.getByTestId('desktop-settings-group-count-写作与风格')).toHaveText('1')
  await expect(nav.getByTestId('desktop-settings-group-count-账号与平台')).toHaveCount(0)
  await expect(nav.getByRole('button', { name: '偏好设置', exact: true })).toHaveCount(0)
  await settings.getByRole('textbox', { name: '搜索设置项' }).fill('独立工具')
  await expect(nav.getByRole('button', { name: '完整用量报表', exact: true })).toBeVisible()
  await settings.getByRole('textbox', { name: '搜索设置项' }).fill('此电脑')
  await expect(nav.getByRole('button', { name: '客户端连接', exact: true })).toBeVisible()
  await expect(nav.getByRole('button', { name: '本机 AI 配置', exact: true })).toBeVisible()
  await settings.getByRole('textbox', { name: '搜索设置项' }).fill('邀请邮件')
  await expect(nav.getByRole('button', { name: '邀请邮件', exact: true })).toBeVisible()
  await settings.getByRole('textbox', { name: '搜索设置项' }).fill('桌面 AI 策略')
  await expect(nav.getByRole('button', { name: '桌面 AI 策略', exact: true })).toBeVisible()
  await settings.getByRole('textbox', { name: '搜索设置项' }).fill('插件与工具')
  await expect(nav.getByRole('button', { name: '插件与工具', exact: true })).toHaveCount(0)
  await expect(settings.getByText('没有匹配的设置项')).toBeVisible()
})

test('D-126 全部配置分类、搜索、工具分流与窄窗主题', async ({ page }) => {
  test.setTimeout(180_000)
  const account = await registerAccount(page)
  await electronPresentation(page)
  await page.goto(`/a/${account.id}`)
  await page.getByRole('button', { name: /^用户菜单/ }).click()
  const userMenu = page.getByRole('menu')
  await expect(userMenu.getByRole('menuitem', { name: '设置…', exact: true })).toBeVisible()
  await expect(userMenu.getByRole('button', { name: '高级设置', exact: true })).toHaveCount(0)
  await userMenu.getByRole('menuitem', { name: '设置…', exact: true }).click()
  const settings = windowFor(page)
  for (const [name, content] of [
    ['偏好设置', '每次生成几个候选'], ['登录与安全', '修改登录密码'],
    ['平台账号与凭证', '当前账号信息'], ['成员与邀请', '加入其他工作区'],
    ['服务器模型', '每日 token 上限'], ['智能体设置', '允许成员自选模型'],
    ['AI 用量与成本', '保存每日上限'], ['敏感词库', '添加自定义词'],
    ['热点来源', '添加 RSS'], ['每日推荐设置', '保存默认设置'],
    ['客户端连接', '本机设置正在加载…'], ['本机 AI 配置', '本机设置正在加载…'],
    ['账号与设备', '本机设置正在加载…'], ['诊断与关于', '本机设置正在加载…'],
  ]) {
    await test.step(name, async () => {
      await selectDesktopSetting(page, name)
      await expect(settings.getByRole('heading', { name, exact: true })).toBeVisible()
      if (name === '平台账号与凭证') {
        await expect(settings.getByRole('textbox', { name: '账号名称', exact: true })).toHaveValue(account.name)
        await expect(settings.getByPlaceholder('搜索账号名称或平台')).toHaveCount(0)
        await expect(settings.getByRole('button', { name: '添加账号', exact: true })).toHaveCount(0)
      }
      else if (name === '服务器模型') {
        // AI-31 等价更新（AI-25/AI-27）：采样温度与每日上限摘要收进默认折叠、懒挂载的
        // 「高级 AI 设置」，先展开再断言；旧断言「本页不出现『每日 token 上限』文案」的原意是
        // 每日上限编辑位已移至 /settings/budget，新 UI 改为只读摘要卡 + 跳转，故等价替换为
        // 「摘要卡可见、跳转存在、本页无任何上限编辑控件」，不删除覆盖意图。
        await settings.getByTestId('ai-access-advanced-toggle').click()
        await expect(settings.getByTestId('ai-access-advanced-panel')).toBeVisible()
        await expect(settings.getByText('采样温度', { exact: true })).toBeVisible()
        await expect(settings.getByTestId('ai-access-limit-card')).toBeVisible()
        await expect(settings.getByTestId('ai-access-limit-goto-budget')).toBeVisible()
        await expect(settings.getByRole('switch', { name: '启用每日 token 上限' })).toHaveCount(0)
        await expect(settings.getByLabel('每日上限（token）')).toHaveCount(0)
        // 旧关键词保留：只读摘要仍展示「每日 token 上限」标题。
        await expect(settings.getByText(content, { exact: true }).first()).toBeVisible()
      } else await expect(settings.getByText(content, { exact: true }).first()).toBeVisible()
    })
  }
  await selectDesktopSetting(page, '登录与安全')
  await expect(settings.getByLabel('当前密码')).toBeVisible()
  await expect(settings.getByLabel('SMTP 主机')).toHaveCount(0)
  // D-225：邀请邮件导航可见，且可按 D-224 深链语义直达 /settings/mail。
  await page.goto('/settings/mail')
  await expect(settings.getByRole('heading', { name: '邀请邮件', exact: true })).toBeVisible()
  await expect(settings.getByLabel('SMTP 主机')).toBeVisible()
  await expect(settings.getByLabel('当前密码')).toHaveCount(0)
  await selectDesktopSetting(page, '客户端连接')
  await expect.poll(() => page.evaluate(() => (window as any).__settingsIntents.includes('ops-desktop://ui/settings/connection'))).toBeTruthy()
  await expect(section(page, '系统管理')).toHaveCount(0)
  await expect(section(page, '热点采集与日志')).toHaveCount(0)
  await settings.getByRole('textbox', { name: '搜索设置项' }).fill('RSS')
  await expect(section(page, '热点来源')).toBeVisible()
  await expect(section(page, '偏好设置')).toHaveCount(0)
  await expect(section(page, '邀请邮件')).toHaveCount(0)
  await settings.getByRole('textbox', { name: '搜索设置项' }).fill('不存在的设置项')
  await expect(settings.getByText('没有匹配的设置项')).toBeVisible()
  await settings.getByRole('textbox', { name: '搜索设置项' }).fill('')
  await selectDesktopSetting(page, '偏好设置')
  await settings.screenshot({ path: '../output/playwright/d126-settings-light.png', animations: 'disabled' })
  for (const [width, height] of [[1440, 900], [960, 640], [740, 640]]) {
    await page.setViewportSize({ width, height })
    for (const name of ['偏好设置', '登录与安全', '平台账号与凭证', '成员与邀请', '服务器模型', '智能体设置', 'AI 用量与成本', '敏感词库', '热点来源', '每日推荐设置', '客户端连接', '本机 AI 配置', '账号与设备', '诊断与关于']) {
      await selectDesktopSetting(page, name)
      await expect(settings.getByRole('heading', { name, exact: true })).toBeVisible()
      const bounds = await settings.boundingBox()
      expect(bounds!.x).toBeGreaterThanOrEqual(0)
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width)
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(height - 25)
      const overflow = await settings.locator('.desktop-settings-body').evaluate((element) => ({ width: element.clientWidth, scroll: element.scrollWidth }))
      expect(overflow.scroll, `${name} at ${width}px`).toBeLessThanOrEqual(overflow.width + 1)
    }
  }
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark' })
  await selectDesktopSetting(page, '偏好设置')
  await expect(settings).toBeVisible()
  await settings.screenshot({ path: '../output/playwright/d126-settings-dark-narrow.png', animations: 'disabled' })
  await selectDesktopSetting(page, '操作日志')
  await expect(settings).toHaveCount(0)
  await expect(page).toHaveURL(/\/settings\/logs$/)
  await expect(page.getByRole('heading', { name: '操作日志', exact: true })).toBeVisible()
})

test('D-126 未保存确认、取消保留输入、保存中保护和失败恢复', async ({ page }) => {
  await registerAccount(page)
  await electronPresentation(page)
  await page.goto('/settings/daily')
  const settings = windowFor(page)
  const hour = settings.getByLabel('后台生成小时（北京时间）')
  await expect(hour).toBeVisible()
  const original = await hour.inputValue()
  const changed = String((Number(original) + 1) % 24)
  await hour.fill(changed)
  await selectDesktopSetting(page, '偏好设置')
  const discard = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '放弃未保存的设置？' }) })
  await expect(discard).toBeVisible()
  await discard.getByRole('button', { name: '取消', exact: true }).click()
  await expect(hour).toHaveValue(changed)
  await expect(page).toHaveURL(/\/settings\/daily$/)
  await page.route('**/api/v1/daily-settings', (route) => route.request().method() === 'PUT' ? route.fulfill({ status: 500, json: { error: { code: 'internal', message: '测试保存失败' } } }) : route.continue())
  await settings.getByRole('button', { name: '保存默认设置' }).click()
  await expect(page.getByText('测试保存失败', { exact: true })).toBeVisible()
  await expect(hour).toHaveValue(changed)
  await page.unroute('**/api/v1/daily-settings')
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/v1/daily-settings', async (route) => { if (route.request().method() === 'PUT') await pending; await route.continue() })
  await settings.getByRole('button', { name: '保存默认设置' }).click()
  await selectDesktopSetting(page, '偏好设置')
  await expect(page.getByText('正在保存设置，请稍候再离开')).toBeVisible()
  await expect(hour).toBeVisible()
  release()
  await expect(settings.getByText('有未保存的修改')).toHaveCount(0)
  await page.unroute('**/api/v1/daily-settings')
  await selectDesktopSetting(page, 'AI 用量与成本')
  await settings.getByRole('switch', { name: '启用每日 token 上限' }).click()
  await settings.getByLabel('每日上限（token）').fill('250000')
  await settings.getByRole('button', { name: '保存每日上限' }).click()
  await expect.poll(async () => (await api(page, 'GET', '/settings')).ai_limit.daily_tokens).toBe(250000)
  await selectDesktopSetting(page, '敏感词库')
  await settings.getByLabel(/^敏感词/).fill('未保存的测试词')
  await settings.getByRole('button', { name: '关闭设置' }).click()
  await expect(discard).toBeVisible()
  await discard.getByRole('button', { name: '放弃修改', exact: true }).click()
  await expect(settings).toHaveCount(0)
})

test('D-126 保留编辑器挂载、输入与返回路径，子弹窗 Escape 只关顶层', async ({ page }) => {
  await registerAccount(page)
  const workId = await createOutline(page)
  await electronPresentation(page)
  await page.setViewportSize({ width: 960, height: 640 })
  await page.goto(`/works/${workId}?from=desktop#draft`)
  const editor = page.getByTestId('desktop-editor-layout')
  await expect(editor).toBeVisible()
  await editor.evaluate((element) => element.setAttribute('data-preserved', 'original-editor'))
  const editable = editor.locator('#step-title input').first()
  await editable.fill('设置窗保留的作品标题')
  const content = page.getByTestId('desktop-editor-content')
  // W01 设计稿默认收起「本地规则预览」；这里显式点开，继续覆盖
  // “规则面板插入标题下方后 scroll anchoring 不丢失编辑位置”的原验收意图。
  await page.getByRole('button', { name: '规则预览', exact: true }).click()
  await expect(page.getByTestId('title-rule-preview')).toBeVisible()
  await content.evaluate((element) => { element.scrollTop = 200 })
  const scroll = await content.evaluate((element) => element.scrollTop)
  expect(scroll).toBeGreaterThan(0)
  await page.getByRole('button', { name: /^用户菜单/ }).click()
  await page.getByRole('menuitem', { name: '设置…', exact: true }).click()
  await expect(windowFor(page)).toBeVisible()
  await selectDesktopSetting(page, '平台账号与凭证')
  await expect(windowFor(page).getByRole('textbox', { name: '账号名称', exact: true })).toBeVisible()
  await expect(windowFor(page).getByRole('button', { name: '添加账号', exact: true })).toHaveCount(0)
  await windowFor(page).getByRole('button', { name: '关闭设置' }).click()
  await expect(windowFor(page)).toHaveCount(0)
  await openDesktopAccountSwitcher(page)
  await page.getByTestId('desktop-context-menu').getByTitle('添加账号').click()
  const add = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '添加平台账号', exact: true }) })
  await expect(add).toBeVisible()
  await add.getByLabel('账号名称').fill('尚未创建的账号')
  await page.keyboard.press('Escape')
  await expect(add).toHaveCount(0)
  await expect(windowFor(page)).toHaveCount(0)
  await page.getByRole('button', { name: /^用户菜单/ }).click()
  await page.getByRole('menuitem', { name: '设置…', exact: true }).click()
  await expect(windowFor(page)).toBeVisible()
  await selectDesktopSetting(page, '服务器模型')
  // AI-31 等价更新：空态下页头与供应商区并存两个「手动添加」（同一弹窗），有供应商时仅页头保留；
  // 取 DOM 顺序首个（PageHeader），避免 strict mode 与播种数据依赖。
  await windowFor(page).getByRole('button', { name: '手动添加', exact: true }).first().click()
  const provider = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '添加模型供应商', exact: true }) })
  await provider.getByLabel('名称', { exact: true }).fill('尚未保存的模型供应商')
  await page.keyboard.press('Escape')
  await expect(provider).toHaveCount(0)
  await expect(windowFor(page)).toBeVisible()
  await windowFor(page).getByRole('button', { name: '关闭设置' }).click()
  await expect(windowFor(page)).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`/works/${workId}\\?from=desktop#draft$`))
  await expect(editor).toHaveAttribute('data-preserved', 'original-editor')
  await expect(editable).toHaveValue('设置窗保留的作品标题')
  expect(await content.evaluate((element) => element.scrollTop)).toBe(scroll)
})

test('D-126 添加账号深链初次挂载时 Escape 只关闭子窗', async ({ page }) => {
  const current = await registerAccount(page)
  await electronPresentation(page)
  await page.goto(`/a/${current.id}`)
  await expect(page.locator('.desktop-statusbar-context')).toContainText(current.name)
  await page.goto('/settings/accounts?new=1&platform=xhs')
  const add = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '添加平台账号', exact: true }) })
  await expect(add).toBeVisible()
  await expect.poll(() => add.evaluate((element) => element.contains(document.activeElement))).toBe(true)
  await add.getByLabel('账号名称').fill('直接打开时未保存的账号')
  await page.keyboard.press('Escape')
  await expect(add).toHaveCount(0)
  await expect(windowFor(page)).toBeVisible()
  await expect(page.getByRole('heading', { name: '放弃未保存的设置？', exact: true })).toHaveCount(0)
  await expect(page).toHaveURL(new RegExp(`/settings/accounts\\?id=${current.id}$`))
})

test('D-126 编辑者与观察者保持工作区只读设置权限，管理员工具按身份显示', async ({ page, browser }) => {
  test.setTimeout(120_000)
  await registerAccount(page)
  for (const role of ['editor', 'viewer']) {
    const invite = await api(page, 'POST', '/workspaces/current/invites', { role, max_uses: 1 })
    const context = await browser.newContext({ baseURL: new URL(page.url()).origin })
    try {
      const response = await context.request.post('/api/v1/auth/register', { data: { username: `d126-${role}-${Date.now()}`, password: 'local-e2e-password-123', invite_code: invite.code } })
      expect(response.ok()).toBeTruthy()
      const member = await context.newPage()
      const feishuRequests: string[] = []
      member.on('request', (request) => {
        if (new URL(request.url()).pathname === '/api/v1/feishu-bots') feishuRequests.push(request.url())
      })
      await electronPresentation(member)
      await member.goto('/settings/accounts')
      const settings = windowFor(member)
      await expect(settings).toBeVisible()
      await expect(settings.getByRole('button', { name: '添加账号', exact: true })).toHaveCount(0)
      await selectDesktopSetting(member, '智能体设置')
      await expect(settings.getByRole('switch', { name: '允许观察者使用', exact: true })).toBeDisabled()
      await selectDesktopSetting(member, '每日推荐设置')
      await expect(settings.getByLabel('后台生成小时（北京时间）')).toBeDisabled()
      await expect(settings.getByRole('button', { name: '保存默认设置' })).toHaveCount(0)
      // OPT-S03 / D-224：邀请邮件软冻结后不在导航出现，只读权限经深链核验。
      await member.goto('/settings/mail')
      await expect(settings.getByRole('heading', { name: '邀请邮件', exact: true })).toBeVisible()
      await expect(settings.getByText('邀请邮件配置仅工作区所有者可查看与修改。')).toBeVisible()
      await expect(settings.getByLabel('SMTP 主机')).toHaveCount(0)
      // S04D01：非 owner 不请求飞书机器人列表，直接显示只读权限面板。
      await member.goto('/settings/feishu')
      await expect(settings.getByRole('heading', { name: '飞书通知', exact: true })).toBeVisible()
      const readonly = settings.getByTestId('feishu-readonly')
      await expect(readonly).toBeVisible()
      await expect(readonly).toContainText('只有工作区所有者可以配置飞书机器人。')
      await expect(settings.getByRole('button', { name: '新建机器人', exact: true })).toHaveCount(0)
      await expect(settings.getByRole('alert')).toHaveCount(0)
      expect(feishuRequests, `${role} 不应请求 /feishu-bots`).toEqual([])
      await selectDesktopSetting(member, 'AI 用量与成本')
      await expect(settings.getByRole('button', { name: '保存每日上限' })).toHaveCount(0)
      await selectDesktopSetting(member, '热点来源')
      await expect(settings.getByLabel('搜索关键词')).toBeDisabled()
      await expect(section(member, '系统管理')).toHaveCount(0)
      const forbidden = await context.request.put('/api/v1/settings', { data: { ai_limit: { enabled: true, daily_tokens: 1000 } }, headers: { 'X-CSRF-Token': (await api(member, 'GET', '/auth/me')).csrf_token } })
      expect(forbidden.status()).toBe(403)
    } finally { await context.close() }
  }
  await electronPresentation(page)
  await page.route('**/api/v1/auth/me', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...await response.json(), is_system_admin: true } })
  })
  await page.goto('/settings/preferences')
  await section(page, '高级与诊断').click()
  await expect(section(page, '系统管理')).toBeVisible()
  // D-226：/settings/crawl 解冻后对系统管理员可见，对普通成员仍隐藏。
  await expect(section(page, '热点采集与日志')).toBeVisible()
})

test('D-126 各类配置实际保存、顶部账号子窗保存保护与原下载', async ({ page }) => {
  test.setTimeout(120_000)
  const originalAccount = await registerAccount(page)
  await electronPresentation(page)
  await page.goto(`/a/${originalAccount.id}`)
  await expect(page.locator('.desktop-statusbar-context')).toContainText(originalAccount.name)
  await openSettings(page)
  const settings = windowFor(page)
  await settings.getByRole('button', { name: '3 个', exact: true }).click()
  await expect.poll(async () => (await api(page, 'GET', '/me/preferences')).default_variants).toBe(3)
  await selectDesktopSetting(page, '智能体设置')
  const pick = settings.getByRole('switch', { name: '允许成员自选模型', exact: true })
  await expect(pick).toBeEnabled()
  const previous = await pick.getAttribute('aria-checked') === 'true'
  await pick.click()
  await expect.poll(async () => (await api(page, 'GET', '/agent/settings')).allow_model_pick).toBe(!previous)
  await selectDesktopSetting(page, '服务器模型')
  // AI-31 等价更新：采样温度卡移入默认折叠的高级 AI 设置，先展开懒挂载面板。
  await settings.getByTestId('ai-access-advanced-toggle').click()
  await expect(settings.getByTestId('ai-access-advanced-panel')).toBeVisible()
  await settings.getByRole('switch', { name: '统一温度', exact: true }).click()
  await settings.getByLabel('统一温度值').fill('0.4')
  const saveSampling = settings.getByRole('button', { name: '保存采样温度' })
  await saveSampling.click()
  await expect(saveSampling).toBeEnabled()
  await expect.poll(async () => (await api(page, 'GET', '/settings')).ai_sampling.temperature).toBe(0.4)
  // OPT-S03 / D-224：邀请邮件已软冻结，改由 /settings/mail 深链直达并验证真实保存。
  await page.goto('/settings/mail')
  await expect(settings.getByRole('heading', { name: '邀请邮件', exact: true })).toBeVisible()
  await settings.getByLabel('SMTP 主机').fill('smtp.example.invalid')
  await settings.getByLabel('发件人 From').fill('ops@example.invalid')
  await settings.getByRole('button', { name: '保存 SMTP' }).click()
  await expect.poll(async () => (await api(page, 'GET', '/settings')).smtp.host).toBe('smtp.example.invalid')
  await selectDesktopSetting(page, '敏感词库')
  await settings.getByLabel(/^敏感词/).fill('D126保存测试词')
  await settings.getByRole('button', { name: '添加', exact: true }).click()
  await expect(settings.getByText('D126保存测试词', { exact: true })).toBeVisible()
  await selectDesktopSetting(page, '热点来源')
  await settings.getByRole('button', { name: '添加 RSS' }).click()
  await settings.getByLabel('名称', { exact: true }).fill('隔离验收 RSS')
  await settings.getByLabel('订阅地址').fill('https://example.invalid/feed.xml')
  await settings.getByRole('button', { name: '保存来源', exact: true }).click()
  await expect.poll(async () => (await api(page, 'GET', '/hot-sources')).sources.some((source: { name: string }) => source.name === '隔离验收 RSS')).toBe(true)
  // D-224 / settings-registry：数据导出是 tool 类入口，渲染在主窗口工具页而非设置窗。
  await settings.getByRole('button', { name: '关闭设置' }).click()
  await expect(settings).toHaveCount(0)
  await page.goto('/settings/export')
  await expect(page.getByRole('heading', { name: '数据导出', exact: true })).toBeVisible()
  let challenge = true
  await page.route('**/api/v1/exports', async (route) => {
    if (challenge) { challenge = false; await route.fulfill({ status: 403, json: { error: { code: 'reauth_required', message: '请确认登录密码' } } }) }
    else await route.continue()
  })
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: '导出', exact: true }).click()
  const reauth = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '确认是你本人', exact: true }) })
  await expect(reauth).toBeVisible()
  await reauth.getByPlaceholder('登录密码').fill('local-e2e-password-123')
  await reauth.getByRole('button', { name: '确认', exact: true }).click()
  expect((await download).suggestedFilename()).toBe('works.csv')
  await openDesktopAccountSwitcher(page)
  await page.getByTestId('desktop-context-menu').getByTitle('添加账号').click()
  const add = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '添加平台账号', exact: true }) })
  await add.getByLabel('账号名称').fill('D126新增号')
  let release!: () => void
  const pending = new Promise<void>((resolve) => { release = resolve })
  await page.route('**/api/v1/accounts', async (route) => { if (route.request().method() === 'POST') await pending; await route.continue() })
  await add.getByRole('button', { name: '添加账号', exact: true }).click()
  await page.keyboard.press('Escape')
  await expect(add).toBeVisible()
  await add.getByRole('button', { name: '关闭', exact: true }).click()
  await expect(add).toBeVisible()
  release()
  await expect(settings).toHaveCount(0)
  await expect(page).toHaveURL(/\/a\/[a-f0-9-]+\/profile\?wizard=1$/)
  expect((await api(page, 'GET', '/accounts')).some((account: { name: string }) => account.name === 'D126新增号')).toBe(true)
  const added = (await api(page, 'GET', '/accounts')).find((account: { name: string }) => account.name === 'D126新增号')
  await page.goto(`/settings/accounts?id=${added.id}`)
  await expect(settings.getByRole('textbox', { name: '账号名称', exact: true })).toHaveValue('D126新增号')
  // D-232：原「修改类型 / 修改账号类型」类型迁移弹窗已改为「修改默认形态」注册表形态选择，无确认门。
  await settings.getByRole('button', { name: '修改默认形态', exact: true }).click()
  const migration = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '修改默认形态', exact: true }) })
  await expect(migration).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(migration).toHaveCount(0)
  await expect(settings).toBeVisible()
  await settings.getByRole('button', { name: '修改默认形态', exact: true }).click()
  // D-232：注册表形态列表首项即平台默认形态（image_note），不能再用 radio.first() 验证“已变更”；
  // 显式选一个非默认形态（card_post 图文卡片），断言账号默认形态确实被改写，原始账号保持不变。
  // 形态按钮可访问名附带简介文本，按 data-format-key 定位最稳。
  await migration.locator('[data-format-key="card_post"]').click()
  await migration.getByRole('button', { name: '确认修改', exact: true }).click()
  await expect(migration).toHaveCount(0)
  expect((await api(page, 'GET', '/accounts')).find((account: { id: string }) => account.id === added.id).content_format).not.toBe(added.content_format)
  expect((await api(page, 'GET', '/accounts')).find((account: { id: string }) => account.id === originalAccount.id).content_format).toBe(originalAccount.content_format)
})

test('D-126 焦点循环、历史返回、独立工具与关闭焦点恢复', async ({ page }) => {
  const account = await registerAccount(page)
  await electronPresentation(page)
  await page.goto(`/a/${account.id}`)
  await openSettings(page)
  const settings = windowFor(page)
  const search = settings.getByRole('textbox', { name: '搜索设置项' })
  await expect(search).toBeFocused()
  await search.press('Shift+Tab')
  expect(await settings.evaluate((element) => element.contains(document.activeElement))).toBe(true)
  await page.keyboard.press('Tab')
  await expect(search).toBeFocused()
  await selectDesktopSetting(page, '诊断与关于')
  await page.goBack()
  await expect(settings.getByRole('heading', { name: '偏好设置', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(settings).toHaveCount(0)
  await expect(page.getByRole('button', { name: /^用户菜单/ })).toBeFocused()
  for (const [label, path] of [['完整用量报表', 'usage'], ['AI 质量看板', 'quality'], ['提示词模板与测试集', 'prompts'], ['操作日志', 'logs'], ['回收站', 'trash']]) {
    await openSettings(page)
    await selectDesktopSetting(page, label)
    await expect(settings).toHaveCount(0)
    await expect(page).toHaveURL(new RegExp(`/settings/${path}$`))
  }
})

test('S04T02 质量看板任务行支持 Enter/Space 展开收起且空态文案逐字', async ({ page }) => {
  await registerAccount(page)
  const board = {
    days: 30,
    tasks: [{
      task_type: 'review', label: 'AI 复盘', calls: 1, with_feedback: 1, adopted: 1, regenerated: 0, thumbs_down: 0,
      avg_edit_ratio: 0.1, adoption_rate: 1, retry_rate: 0, down_reasons: {}, fallback_calls: 0,
    }],
    trend: [],
    avg_pending_per_work: 0,
    ux_events: {},
    metrics: { first_accept_rate: 1, retry_rate: 0, avg_edit_ratio: 0.1, first_draft_hours: null, first_draft_works: 0, section_ai_calls: 1, feedback_samples: 1 },
  }
  await page.route('**/api/v1/quality?*', (route) => route.fulfill({ json: board }))
  await page.route('**/api/v1/quality/calls?*', (route) => route.fulfill({ json: [] }))
  await page.goto('/settings/quality')
  await expect(page.getByRole('heading', { name: '各任务效果', exact: true })).toBeVisible()
  const row = page.getByRole('button', { name: /AI 复盘/ })
  await expect(row).toHaveAttribute('aria-expanded', 'false')
  await row.focus()
  await page.keyboard.press('Enter')
  await expect(row).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('heading', { name: '最近调用', exact: true })).toBeVisible()
  await expect(page.getByTestId('quality-drill-empty')).toHaveText('没有调用记录')
  await row.focus()
  await page.keyboard.press('Space')
  await expect(row).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('heading', { name: '最近调用', exact: true })).toHaveCount(0)
  await row.click()
  await expect(row).toHaveAttribute('aria-expanded', 'true')
})

async function loginAsSystemAdmin(page: Page) {
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill('skyeder')
  await page.getByLabel('密码', { exact: true }).fill('local-e2e-admin-pass-456')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  await expect.poll(() => page.evaluate(async () => (await fetch('/api/v1/auth/me')).status)).toBe(200)
}

/**
 * S04T07 设计稿 §3.3 / §4：概览四卡、9 锚点粘性页内定位、卡头 meta、开关文案统一、整页失败态。
 * 1440 / 960 两档同一条用例内验证，截图落在 .playwright-results/dv2/s04-design-restoration/。
 */
test('S04T07 系统管理设计补齐：概览四卡、九锚点与失败态（1440/960）', async ({ page }) => {
  test.setTimeout(120_000)
  await electronPresentation(page)
  await loginAsSystemAdmin(page)
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/settings/admin')
  await expect(page.getByRole('heading', { name: '系统管理', exact: true })).toBeVisible()
  const summary = page.getByTestId('admin-summary')
  await expect(summary).toBeVisible()
  const stats = ['admin-stat-users', 'admin-stat-workspaces', 'admin-stat-breakers', 'admin-stat-features']
  await Promise.all(stats.map((id) => expect(page.getByTestId(id)).toBeVisible()))
  // 1440：四列同排。
  const wide = await Promise.all(stats.map((id) => page.getByTestId(id).boundingBox()))
  expect(new Set(wide.map((box) => Math.round(box!.y))).size).toBe(1)
  expect(new Set(wide.map((box) => Math.round(box!.x))).size).toBe(4)
  // UI-AUDIT 基线：数值 16px、meta 12px（原设计稿 20px/11px 已被 UI-AUDIT 字号 6 档收敛）。
  const userStat = page.getByTestId('admin-stat-users')
  expect(await userStat.locator('div').nth(1).evaluate((el) => getComputedStyle(el).fontSize)).toBe('16px')
  expect(await userStat.locator('div').nth(2).evaluate((el) => getComputedStyle(el).fontSize)).toBe('12px')
  // 9 锚点单行、sticky -18px、canvas 实底向上补 18px。
  const toc = page.getByTestId('admin-toc')
  await expect(toc.getByRole('button')).toHaveCount(9)
  const tocStyle = await toc.evaluate((el) => {
    const style = getComputedStyle(el)
    return {
      position: style.position, top: style.top, overflowX: style.overflowX, overflowY: style.overflowY,
      flexWrap: style.flexWrap, background: style.backgroundColor, shadow: style.boxShadow,
    }
  })
  expect(tocStyle.position).toBe('sticky')
  expect(tocStyle.top).toBe('-18px')
  expect(tocStyle.overflowX).toBe('auto')
  expect(tocStyle.overflowY).toBe('hidden')
  expect(tocStyle.flexWrap).toBe('nowrap')
  expect(tocStyle.background).toBe('rgb(248, 250, 253)')
  expect(tocStyle.shadow).toContain('-18px')
  // 卡头 meta 胶囊：UI-AUDIT 后 12px（text-xs）且文案存在。
  const globalMeta = page.getByTestId('admin-card-global').locator('span', { hasText: '即时生效' })
  await expect(globalMeta).toBeVisible()
  expect(await globalMeta.evaluate((el) => getComputedStyle(el).fontSize)).toBe('12px')
  await expect(page.getByTestId('admin-card-global').getByText('服务端二次校验', { exact: true })).toBeVisible()
  await expect(page.getByTestId('admin-card-desktop').getByText('默认关闭', { exact: true })).toBeVisible()
  // UI-AUDIT 基线：九张业务卡卡头统一 16px（text-lg；原设计稿 18px 已随字号 6 档收敛）。
  const cardIds = ['global', 'desktop', 'agent', 'platform', 'users', 'workspaces', 'breakers', 'usage', 'logs']
  for (const key of cardIds) {
    await expect(page.getByTestId(`admin-card-${key}`).locator('h3')).toHaveCSS('font-size', '16px')
  }
  const headerTitleBox = await page.getByTestId('admin-card-global').locator('h3').boundingBox()
  await page.screenshot({
    path: '../.playwright-results/dv2/s04-design-restoration/admin-card-header-1440.png',
    clip: { x: headerTitleBox!.x - 24, y: headerTitleBox!.y - 18, width: 620, height: 76 },
  })
  // 开关状态文案统一「已开启 / 已关闭」。
  await expect(page.getByTestId('admin-card-global')).toContainText('已开启')
  await page.screenshot({ path: '../.playwright-results/dv2/s04-design-restoration/admin-1440.png' })

  // 滚动到日志卡：TOC 吸附在 main 顶部 -18px，文字仍完整可见（顶部 18px 被 canvas 实底覆盖）。
  const main = page.locator('main')
  await main.evaluate((el) => { el.scrollTop = el.scrollHeight })
  await expect.poll(async () => {
    const tocBox = await toc.boundingBox()
    const mainBox = await main.boundingBox()
    return Math.round((tocBox!.y - mainBox!.y) * 10) / 10
  }).toBe(-18)
  const labelBox = await toc.getByText('页内定位', { exact: true }).boundingBox()
  const mainBox = await main.boundingBox()
  expect(labelBox!.y).toBeGreaterThanOrEqual(mainBox!.y)
  await expect(page.getByTestId('admin-toc-logs')).toHaveAttribute('aria-current', 'location')
  await page.screenshot({ path: '../.playwright-results/dv2/s04-design-restoration/admin-1440-sticky.png' })

  // 960：两列。
  await page.setViewportSize({ width: 960, height: 1000 })
  await page.goto('/settings/admin')
  await expect(page.getByTestId('admin-summary')).toBeVisible()
  for (const key of cardIds) {
    await expect(page.getByTestId(`admin-card-${key}`).locator('h3')).toHaveCSS('font-size', '16px')
  }
  const narrowTitleBox = await page.getByTestId('admin-card-global').locator('h3').boundingBox()
  await page.screenshot({
    path: '../.playwright-results/dv2/s04-design-restoration/admin-card-header-960.png',
    clip: { x: narrowTitleBox!.x - 24, y: narrowTitleBox!.y - 18, width: 560, height: 76 },
  })
  const narrow = await Promise.all(stats.map((id) => page.getByTestId(id).boundingBox()))
  expect(new Set(narrow.map((box) => Math.round(box!.y))).size).toBe(2)
  expect(new Set(narrow.map((box) => Math.round(box!.x))).size).toBe(2)
  expect(await page.evaluate(() => document.body.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: '../.playwright-results/dv2/s04-design-restoration/admin-960.png' })

  // 整页失败：概览全部 —，状态栏进入「部分数据读取失败」，页面仍保留九卡。
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.route('**/api/v1/admin/**', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ status: 503, json: { error: { message: '503 Service Unavailable' } } })
    } else await route.continue()
  })
  await page.goto('/settings/admin')
  await expect(page.getByTestId('admin-error-banner')).toBeVisible()
  await expect(page.getByTestId('admin-error-banner')).toContainText('部分管理数据读取失败')
  await expect(page.getByTestId('admin-error-banner')).toContainText('共 6 个查询失败')
  for (const id of stats) {
    await expect(page.getByTestId(id).locator('div').nth(1)).toHaveText('—')
  }
  await expect(page.getByTestId('admin-stat-users').locator('div').nth(2)).toHaveText('读取失败')
  await expect(page.getByTestId('admin-card-agent')).toContainText('系统设置读取失败')
  await expect(page.getByTestId('desktop-statusbar-page')).toContainText('系统管理')
  await expect(page.getByTestId('desktop-statusbar-page')).toContainText('部分数据读取失败')
  await expect(page.getByTestId('admin-card-logs')).toBeVisible()
  await page.screenshot({ path: '../.playwright-results/dv2/s04-design-restoration/admin-error-1440.png' })
})

// DV2-65：空库（无任何 agent_feature.* 覆盖）按服务端 D-187 默认返回 13 开 / 22 关（含 D-245/D-246 与 D-263 新窗口开关默认关）。
test('S04T07 空库默认口径：概览 13 / 35 特性开启', async ({ page }) => {
  test.setTimeout(90_000)
  const defaultOn = [
    'workbench_ui', 'conversation_organize', 'context_refs', 'skill_requests', 'artifacts',
    'run_control', 'event_resume', 'plans', 'goals', 'routines', 'document_parse',
    'agent_roles', 'workflow_templates',
  ]
  const all = [
    ...defaultOn,
    'chrome_connect', 'browser_workspace', 'personal_memories', 'plugin_mcp', 'subagents',
    'voice_dictation', 'voice_realtime', 'computer_use', 'operations_directory', 'side_chat', 'today_ops',
    'device_connector', 'conversation_share',
    'content_conversion', 'agent_routines', 'external_provider_sync', 'agent_batch_grant',
    'agent_window_browser_enabled', 'agent_window_batch_approve', 'agent_window_external_publish',
    'agent_browser_mcp_gateway', 'agent_window_cdp_expose',
  ]
  await electronPresentation(page)
  await loginAsSystemAdmin(page)
  await page.route('**/api/v1/admin/system-settings', async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    body.agent_features = Object.fromEntries(all.map((name) => [name, defaultOn.includes(name)]))
    await route.fulfill({ response, json: body })
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/settings/admin')
  const featureStat = page.getByTestId('admin-stat-features')
  await expect(featureStat).toContainText('13')
  await expect(featureStat).toContainText('/ 35')
  await expect(page.getByTestId('admin-card-agent')).toContainText('13 / 35 开')
  await expect(page.getByTestId('admin-card-agent')).toContainText('22 项默认关')
})

// DV2-71：S04T07 §9.3 熔断恢复弹层——不再用 window.prompt，预填可编辑版本号、正整数校验、备注随提交写入。
test('S04T07 熔断恢复使用自定义弹层：预填版本号、正整数校验、提交带备注', async ({ page }) => {
  test.setTimeout(120_000)
  await electronPresentation(page)
  await loginAsSystemAdmin(page)
  const breaker = {
    id: 'br-e2e-1', platform: 'xhs', adapter_version: 'xhs-2026-11', state: 'open', error_code: 'mapping_mismatch',
    mapping_version: 3, affected_connections: 2, opened_at: new Date().toISOString(), resolved_at: null, note: '',
  }
  const posts: { url: string; body: unknown }[] = []
  await page.route('**/api/v1/admin/platform/breakers**', (route) => {
    if (route.request().method() === 'POST') {
      posts.push({ url: route.request().url(), body: route.request().postDataJSON() })
      return route.fulfill({ json: { ...breaker, state: 'resolved', resolved_at: new Date().toISOString() } })
    }
    return route.fulfill({ json: { breakers: [breaker] } })
  })
  await page.setViewportSize({ width: 1440, height: 1000 })
  await page.goto('/settings/admin')
  await page.getByTestId('admin-card-breakers').getByRole('button', { name: '恢复', exact: true }).click()
  const dialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '恢复适配器熔断', exact: true }) })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('只翻状态不换映射')
  const versionInput = dialog.locator('input[inputmode="numeric"]')
  const noteInput = dialog.locator('input:not([inputmode="numeric"])')
  await expect(versionInput).toHaveValue('4')
  await versionInput.fill('0')
  await expect(dialog.getByRole('alert')).toHaveText('mapping_version 必须是正整数')
  await expect(dialog.getByRole('button', { name: '确认恢复', exact: true })).toBeDisabled()
  await versionInput.fill('5')
  await expect(dialog.getByRole('alert')).toHaveCount(0)
  await noteInput.fill('已发布 5 并重新实测通过')
  await dialog.getByRole('button', { name: '确认恢复', exact: true }).click()
  await expect(dialog).toHaveCount(0)
  expect(posts).toHaveLength(1)
  expect(posts[0].url).toContain('/admin/platform/breakers/br-e2e-1/resolve')
  expect(posts[0].body).toEqual({ mapping_version: 5, note: '已发布 5 并重新实测通过' })
})
