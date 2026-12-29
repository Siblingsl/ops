// AI-31（W9 L8，docs/53 §4.25；docs/52 §5.4）：AI 接入简化改造主流程 E2E。
// 覆盖：F-19 空状态、三步向导、状态问题动作、角色卡最小保存与覆盖计数、权限只读、
// 高级深链/任务搜索/预算与提示词入口、三页签与旧路径/软引导、桌面执行位置条。
// 说明：本文件运行在 desktop-renderer Chromium project，不启动 Electron，不覆盖 desktop/public
// 原生 settings.js 的本机任务映射预设/旧全量横幅/自检队列。该部分由 d126-settings-electron.spec.ts
// 的 AI-31 真实 Electron 用例覆盖：①写作预设最小显式行 + 保存/清除 routes:[] 真实 IPC 与服务端状态；
// ②dev PG 播种 60 行历史配置验证旧全量停用横幅、徽标、批量改为继承（routes:[]）确认/取消与真实清空；
// ③无模型禁用、保存模型后启用与计费确认取消。严格串行队列顺序/失败继续/取消的纯逻辑另由
// desktop/test/ai-access-local-selftest.test.cjs 17 例静态覆盖（E2E 不真实发起计费自检）。
import { expect, test, type Page, type Browser } from '@playwright/test'
import { api, registerAccount } from './support'

// 与 d126-unified-settings 相同的桌面形态注入：Electron UA + 本机设置桥桩，
// 使 DesktopSettingsHost、ExecutionLocationBar 与三页签壳层按桌面形态渲染。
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

const settingsWindow = (page: Page) => page.getByTestId('desktop-settings-window')

async function openAiPage(page: Page, query = '') {
  await registerAccount(page)
  await electronPresentation(page)
  await page.goto(`/settings/models${query}`)
  await expect(settingsWindow(page)).toBeVisible()
  await expect(page.getByTestId('ai-access-status-panel')).toBeVisible()
}

// 透传真实 /ai/overview 响应后覆盖指定字段，保留 tasks/roles 等其余契约字段。
async function mockOverview(page: Page, override: (data: any) => void) {
  await page.route('**/api/v1/ai/overview', async (route) => {
    const response = await route.fetch()
    const data = await response.json()
    override(data)
    await route.fulfill({ response, json: data })
  })
}

const MOCK_PROVIDER = {
  id: 'p-e2e-1',
  name: 'E2E 主供应商',
  status: 'active',
  base_url: 'http://127.0.0.1:9/v1',
  api_key_mask: 'sk-****',
  key_mask: 'sk-****',
  models: ['m-main'],
  capabilities: [{ model: 'm-main', tools_ok: true, vision_ok: true, audio_ok: false, tested: true }],
  circuit_state: 'closed',
}

// ---------------------------------------------------------------------------
// 1. 首次接入：F-19 空状态 + 旧名关键词 + 状态面板
// ---------------------------------------------------------------------------
test('AI-31 首次接入展示 F-19 配置前确认卡、空供应商态与旧名关键词', async ({ page }) => {
  // ops-e2e 开发模式会为新工作区播种「本地模拟模型」供应商与路由；
  // F-19 空状态用例显式 mock 为空列表，确定性覆盖首次接入。
  await page.route('**/api/v1/model-providers', (route) => route.fulfill({ json: [] }))
  await openAiPage(page)
  // 桌面设置宿主（Electron UA）接管 h1：宿主标题取注册表 desktopLabel「服务器模型」，
  // 页面内 PageHeader 标题在 embedded 形态不渲染；旧名保留在三页签共享副标题。
  await expect(settingsWindow(page).getByRole('heading', { name: '服务器模型', exact: true })).toBeVisible()
  await expect(page.getByText(/原「模型配置/).first()).toBeVisible()
  // F-19：配置前先确认（服务器执行 vs 本机执行）。
  await expect(page.getByRole('heading', { name: '配置前先确认', exact: true })).toBeVisible()
  await expect(page.getByText('还没有配置模型')).toBeVisible()
  // 两个添加入口均保留：页头 + 空状态。
  await expect(page.getByRole('button', { name: '快速配置', exact: true }).first()).toBeVisible()
  await expect(page.getByTestId('ai-access-providers').getByRole('button', { name: '手动添加', exact: true })).toBeVisible()
  // 状态面板与问题修复区已挂载（新工作区由真实 overview 给出未配置类问题）。
  await expect(page.getByTestId('ai-access-repair-issues')).toBeVisible()
  await expect(page.getByTestId('ai-access-readiness-summary')).toBeVisible()
  // 角色卡默认展开，7 角色 + 联网搜索只读卡。
  await expect(page.getByTestId('ai-access-role-cards')).toBeVisible()
  await expect(page.getByTestId('role-card-writing')).toBeVisible()
  await expect(page.getByTestId('role-card-search')).toBeVisible()
})

// ---------------------------------------------------------------------------
// 2. 三步向导：必填禁用、手动模型、保存后自动连通测试与 assigned/kept 引导
// ---------------------------------------------------------------------------
test('AI-31 添加 AI 服务三步向导：必填禁用、手动模型、保存结果与非阻断引导', async ({ page }) => {
  await registerAccount(page)
  await electronPresentation(page)
  await page.goto('/settings/models')
  await expect(settingsWindow(page)).toBeVisible()

  // 保存与连通测试全部 mock，避免真实计费调用；向导只验证前端编排与结果文案。
  await page.route('**/api/v1/model-providers', async (route) => {
    if (route.request().method() === 'POST') {
      return route.fulfill({ json: { ...MOCK_PROVIDER, assigned: ['default'], kept: [] } })
    }
    return route.continue()
  })
  // 创建响应的 id 固定为 MOCK_PROVIDER.id；测试端点按任意 id 通配，避免落到真实服务 404。
  await page.route('**/api/v1/model-providers/*/test', (route) =>
    route.fulfill({ json: { ok: true, result: '连通正常（E2E mock）' } }))

  await page.getByRole('button', { name: '快速配置', exact: true }).first().click()
  const wizard = page.getByTestId('ai-access-wizard')
  await expect(wizard).toBeVisible()
  await expect(wizard).toHaveAttribute('data-step', '1')

  // 第一步：必填未齐时「下一步」禁用；模板与自定义入口存在。
  // 注意：next/save 位于 Dialog footer，在 data-testid=ai-access-wizard 容器之外，用 page 级定位。
  const nextBtn = page.getByTestId('ai-access-wizard-next')
  const saveBtn = page.getByTestId('ai-access-wizard-save')
  await expect(nextBtn).toBeDisabled()
  await expect(wizard.getByRole('group', { name: '服务模板' })).toBeVisible()
  // 切换到「其他 OpenAI 兼容接口」模板（名称/地址被清空），验证模板入口真实可用。
  await wizard.getByRole('button', { name: /其他 OpenAI 兼容接口/ }).click()
  // Field 必填项的 label 内带「*」标记，accessible name 为「名称 *」，用非精确匹配。
  await wizard.getByLabel('名称', { exact: false }).fill('E2E 向导供应商')
  await wizard.getByLabel('API 密钥', { exact: false }).fill('local-e2e-key-123')
  await wizard.getByLabel('接口地址', { exact: false }).fill('http://127.0.0.1:8297/v1')
  await expect(nextBtn).toBeEnabled()
  await nextBtn.click()

  // 第二步：模型发现只读区 + 手动模型；模板可能预填模型，先全部移除验证空选禁用，再手动添加。
  await expect(wizard).toHaveAttribute('data-step', '2')
  await expect(wizard.getByRole('button', { name: '获取可用模型' })).toBeVisible()
  const removeChips = wizard.getByRole('button', { name: /^移除 / })
  while (await removeChips.count()) {
    await removeChips.first().click()
  }
  await expect(nextBtn).toBeDisabled()
  await wizard.getByPlaceholder('手动添加模型名').fill('m-wiz')
  await wizard.getByRole('button', { name: '添加', exact: true }).click()
  await expect(wizard.getByText('m-wiz', { exact: true }).first()).toBeVisible()
  await expect(nextBtn).toBeEnabled()
  await nextBtn.click()

  // 第三步：移除模型会清空用途选择，主力模型未选时保存禁用；选择后启用。
  await expect(wizard).toHaveAttribute('data-step', '3')
  await expect(saveBtn).toBeDisabled()
  await wizard.getByLabel('主力模型', { exact: false }).selectOption('m-wiz')
  await expect(saveBtn).toBeEnabled()
  await saveBtn.click()

  // 完成态：自动连通测试结果、assigned/kept 文案、非阻断引导按钮。
  await expect(wizard).toHaveAttribute('data-step', 'done')
  await expect(wizard.getByTestId('ai-access-wizard-test-result')).toContainText('连通测试通过')
  await expect(wizard.getByTestId('ai-access-wizard-assign-result')).toContainText('已设置：主力模型')
  await expect(wizard.getByTestId('ai-access-wizard-kept-text')).toContainText('保留原有：无')
  await expect(wizard.getByTestId('ai-access-wizard-goto-selftest')).toBeVisible()
  await expect(wizard.getByTestId('ai-access-wizard-goto-roles')).toBeVisible()
  // 「去角色卡」关闭向导（AI-27 未传 onGoRoles 时等价于关闭），不阻断页面。
  await wizard.getByTestId('ai-access-wizard-goto-roles').click()
  await expect(wizard).toHaveCount(0)
})

// ---------------------------------------------------------------------------
// 3. 状态与修复：7 类 issue 动作映射到向导/自检/预算/本机/热点等内部目标
// ---------------------------------------------------------------------------
test('AI-31 状态面板 issue 动作按白名单导航（预算/供应商/高级）', async ({ page }) => {
  await registerAccount(page)
  await electronPresentation(page)
  await mockOverview(page, (data) => {
    data.issues = [
      { code: 'provider_missing', severity: 'error', message: '尚未配置任何 AI 服务（未配置）', action_label: '去添加 AI 服务', action_target: '/settings/models?focus=providers' },
      { code: 'self_test_missing', severity: 'warning', message: '供应商已配置但尚未完成能力自检', action_label: '去自检', action_target: '/settings/models?focus=providers' },
      { code: 'tools_failed', severity: 'warning', message: '工具调用能力未通过', action_label: '查看自检', action_target: '/settings/models?focus=providers' },
      { code: 'vision_missing', severity: 'warning', message: '视觉识图路由缺失', action_label: '去角色卡', action_target: '/settings/models?focus=roles' },
      { code: 'desktop_offline', severity: 'warning', message: '桌面本机离线', action_label: '去此电脑', action_target: '/settings/local/ai' },
      { code: 'budget_80', severity: 'warning', message: '今日预算已用 80%', action_label: '去预算设置', action_target: '/settings/budget' },
      { code: 'hot_search_missing', severity: 'info', message: '联网搜索来源未配置', action_label: '去热点来源', action_target: '/settings/hot-sources' },
      { code: 'advanced_hint', severity: 'info', message: '采样与任务覆盖可在高级设置调整', action_label: '去高级设置', action_target: '/settings/models?focus=advanced' },
    ]
    data.readiness = { ...(data.readiness ?? {}), issues: data.issues }
  })
  await page.goto('/settings/models')
  await expect(settingsWindow(page)).toBeVisible()

  const issues = page.getByTestId('ai-access-issue-item')
  await expect(issues).toHaveCount(8)
  const actions = page.getByTestId('ai-access-issue-action')
  await expect(actions).toHaveCount(8)
  await expect(page.locator('[data-testid="ai-access-issue-action"][data-nav-key]')).toHaveCount(8)
  await expect(page.locator('[data-testid="ai-access-issue-action"][data-nav-key="budget"]')).toBeVisible()
  await expect(page.locator('[data-testid="ai-access-issue-action"][data-nav-key="local-ai"]')).toBeVisible()
  await expect(page.locator('[data-testid="ai-access-issue-action"][data-nav-key="hot-sources"]')).toBeVisible()

  // 预算动作走内部路由（不跳外部）。
  await page.locator('[data-testid="ai-access-issue-action"][data-nav-key="budget"]').click()
  await expect(page).toHaveURL(/\/settings\/budget$/)

  // 供应商动作回到 AI 接入并定位供应商区。
  await page.goto('/settings/models')
  await expect(page.getByTestId('ai-access-status-panel')).toBeVisible()
  await page.locator('[data-testid="ai-access-issue-action"][data-nav-key="providers"]').first().click()
  await expect(page).toHaveURL(/focus=providers/)
  await expect(page.getByTestId('ai-access-providers')).toBeVisible()

  // 高级动作展开高级区。
  await page.goto('/settings/models')
  await page.locator('[data-testid="ai-access-issue-action"][data-nav-key="advanced"]').first().click()
  await expect(page).toHaveURL(/focus=advanced/)
  await expect(page.getByTestId('ai-access-advanced-panel')).toBeVisible()
})

// ---------------------------------------------------------------------------
// 4. 角色卡保存：最小单行载荷、保留其它路由/fallback、toast 计数与查看覆盖入口
// ---------------------------------------------------------------------------
test('AI-31 写作卡保存仅提交 default/agent_chat 并保留 fallback，toast 可查看覆盖任务', async ({ page }) => {
  await registerAccount(page)
  await electronPresentation(page)

  const routesStore: any[] = [
    { task_type: 'agent_chat', provider_id: 'p-old', model: 'm-old', fallback_provider_id: 'p-fb', fallback_model: 'm-fb' },
    { task_type: 'tier_economy', provider_id: 'p-econ', model: 'm-econ', fallback_provider_id: null, fallback_model: '' },
  ]
  let capturedPut: any[] | null = null
  await page.route('**/api/v1/model-providers', (route) => route.fulfill({ json: [MOCK_PROVIDER] }))
  await page.route('**/api/v1/model-routes', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: routesStore })
    if (route.request().method() === 'PUT') {
      capturedPut = route.request().postDataJSON()
      for (const row of capturedPut) {
        const idx = routesStore.findIndex((r) => r.task_type === row.task_type)
        if (idx >= 0) routesStore[idx] = { ...routesStore[idx], ...row }
        else routesStore.push(row)
      }
      return route.fulfill({ json: routesStore })
    }
    return route.continue()
  })
  await mockOverview(page, (data) => {
    data.roles = Array.isArray(data.roles) ? data.roles : []
    const writing = data.roles.find((r: any) => r.key === 'writing') ?? { key: 'writing' }
    Object.assign(writing, { affected_count: 3, override_count: 2 })
    if (!data.roles.some((r: any) => r.key === 'writing')) data.roles.push(writing)
  })

  await page.goto('/settings/models')
  await expect(settingsWindow(page)).toBeVisible()
  const writingCard = page.getByTestId('role-card-writing')
  await expect(writingCard).toBeVisible()

  await page.getByTestId('role-provider-default').selectOption('p-e2e-1')
  await expect(page.getByTestId('role-model-default')).toHaveValue('m-main')
  await page.getByTestId('role-save-writing').click()

  await expect.poll(() => capturedPut, { timeout: 15_000 }).toBeTruthy()
  expect(capturedPut!.map((r) => r.task_type).sort()).toEqual(['agent_chat', 'default'])
  // 仅提交写作卡两个绑定 key；无关 tier_economy 不出现在载荷。
  expect(capturedPut!.some((r) => r.task_type === 'tier_economy')).toBe(false)
  // agent_chat 原有 fallback 随单行保留。
  const agentChat = capturedPut!.find((r) => r.task_type === 'agent_chat')
  expect(agentChat.fallback_provider_id).toBe('p-fb')
  expect(agentChat.fallback_model).toBe('m-fb')

  const toast = page.locator('[data-sonner-toast]').filter({ hasText: '继承任务生效' })
  await expect(toast).toBeVisible()
  await expect(toast).toContainText('3 个继承任务生效')
  await expect(toast).toContainText('2 个任务有自定义覆盖不受影响')
  await toast.getByRole('button', { name: '查看覆盖任务' }).click()
  await expect(page).toHaveURL(/focus=advanced/)
  await expect(page).toHaveURL(/task=default/)
  await expect(page.getByTestId('ai-access-task-routes-table')).toBeVisible()
  await expect(page.getByTestId('ai-access-task-routes-search')).toHaveValue('default')
})

// ---------------------------------------------------------------------------
// 5. 角色卡全貌：视觉/图像/语音/向量 + 联网搜索只读卡
// ---------------------------------------------------------------------------
test('AI-31 七张角色卡与联网搜索只读卡均渲染', async ({ page }) => {
  await openAiPage(page)
  for (const key of ['writing', 'economy', 'quality', 'vision', 'image_gen', 'voice', 'embedding']) {
    await expect(page.getByTestId(`role-card-${key}`)).toBeVisible()
  }
  await expect(page.getByTestId('role-card-search')).toBeVisible()
  await expect(page.getByTestId('role-search-link')).toHaveAttribute('href', '/settings/hot-sources')
  // 视觉卡保留 image_alt 别名说明。
  await expect(page.getByTestId('role-image-alt-note')).toBeVisible()
})

// ---------------------------------------------------------------------------
// 6. 权限：editor 可测试/自检但不可写；viewer 只读并显示 roleReadOnlyHint
// ---------------------------------------------------------------------------
test('AI-31 editor/viewer 只读矩阵与 roleReadOnlyHint', async ({ page, browser }) => {
  await registerAccount(page)
  await electronPresentation(page)
  await page.route('**/api/v1/model-providers', (route) => route.fulfill({ json: [MOCK_PROVIDER] }))
  await mockOverview(page, (data) => {
    data.issues = [{ code: 'provider_missing', severity: 'error', message: 'x', action_label: '去添加', action_target: '/settings/models?focus=providers' }]
    data.readiness = { ...(data.readiness ?? {}), issues: data.issues }
  })

  for (const role of ['editor', 'viewer'] as const) {
    const invite = await api(page, 'POST', '/workspaces/current/invites', { role, max_uses: 1 })
    const context = await browser.newContext({ baseURL: new URL(page.url()).origin })
    try {
      const response = await context.request.post('/api/v1/auth/register', {
        data: { username: `ai31-${role}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, password: 'local-e2e-password-123', invite_code: invite.code },
      })
      expect(response.ok(), await response.text()).toBeTruthy()
      const memberPage = await context.newPage()
      await electronPresentation(memberPage)
      await memberPage.route('**/api/v1/model-providers', (route) => route.fulfill({ json: [MOCK_PROVIDER] }))
      await memberPage.route('**/api/v1/ai/overview', async (route) => {
        const res = await route.fetch()
        const data = await res.json()
        data.issues = [{ code: 'provider_missing', severity: 'error', message: 'x', action_label: '去添加', action_target: '/settings/models?focus=providers' }]
        data.readiness = { ...(data.readiness ?? {}), issues: data.issues }
        await route.fulfill({ response: res, json: data })
      })
      await memberPage.goto('/settings/models')
      await expect(memberPage.getByTestId('desktop-settings-window')).toBeVisible()

      const notice = memberPage.getByTestId('ai-access-role-notice')
      await expect(notice).toBeVisible()
      await expect(notice).toContainText(role === 'editor' ? '编辑者' : '观察者')

      // 页头写入口消失；只读角色卡不渲染保存按钮（canEdit=false 时 action 为 undefined）；只读提示存在。
      await expect(memberPage.getByRole('button', { name: '手动添加', exact: true })).toHaveCount(0)
      await expect(memberPage.getByRole('button', { name: '快速配置', exact: true })).toHaveCount(0)
      await expect(memberPage.getByTestId('role-save-writing')).toHaveCount(0)
      await expect(memberPage.getByTestId('role-save-economy')).toHaveCount(0)
      await expect(memberPage.getByTestId('role-readonly-notice')).toBeVisible()

      // 问题动作对非 owner 禁用并给出原因。
      await expect(memberPage.getByTestId('ai-access-issue-action').first()).toBeDisabled()

      // 展开任务路由表，只读提示可见且行内保存禁用。
      await memberPage.getByTestId('ai-access-task-routes-toggle').click()
      await expect(memberPage.getByTestId('ai-access-task-routes-readonly-hint')).toBeVisible()
      await expect(memberPage.getByTestId('ai-access-task-row-save-default')).toBeDisabled()

      const providerCard = memberPage.getByTestId('ai-access-providers')
      if (role === 'editor') {
        // editor 可触发连通测试与能力自检，但无编辑/删除/启停。
        await expect(providerCard.getByRole('button', { name: '测试', exact: true })).toBeEnabled()
        await expect(providerCard.getByRole('button', { name: '自检', exact: true })).toBeEnabled()
        await expect(providerCard.getByRole('button', { name: '编辑', exact: true })).toHaveCount(0)
        await expect(providerCard.getByRole('button', { name: '删除', exact: true })).toHaveCount(0)
        await expect(providerCard.getByRole('switch', { name: '启用' })).toHaveCount(0)
      } else {
        await expect(providerCard.getByRole('button', { name: '测试', exact: true })).toHaveCount(0)
        await expect(providerCard.getByRole('button', { name: '自检', exact: true })).toHaveCount(0)
      }
    } finally {
      await context.close()
    }
  }
})

// ---------------------------------------------------------------------------
// 7. 高级区：深链展开、任务搜索、改回继承禁用态、预算/提示词/价格入口
// ---------------------------------------------------------------------------
test('AI-31 高级设置默认折叠，focus=advanced/task 深链展开并可搜索任务', async ({ page }) => {
  await registerAccount(page)
  await electronPresentation(page)
  // ops-e2e 会播种 10 条 model_route；本用例验证「无独立覆盖行 → 改回继承禁用」，显式 mock 空路由。
  await page.route('**/api/v1/model-routes', (route) => route.fulfill({ json: [] }))
  await mockOverview(page, (data) => {
    data.tasks = [
      { task_type: 'default', label: '默认写作', group: 'writing', requires: null, inferred_source: 'unconfigured', inherit_key: null, provider_id: null, model: null, fallback_provider_id: null, fallback_model: null, desktop_supported: true },
      { task_type: 'agent_chat', label: '智能体对话', group: 'agent', requires: 'tools', inferred_source: 'inherit_default', inherit_key: 'default', provider_id: null, model: null, fallback_provider_id: null, fallback_model: null, desktop_supported: true },
      { task_type: 'tier_economy', label: '轻量档位', group: 'writing', requires: null, inferred_source: 'unconfigured', inherit_key: null, provider_id: null, model: null, fallback_provider_id: null, fallback_model: null, desktop_supported: true },
    ]
    data.task_aliases = []
    data.external_tasks = []
  })

  // 默认折叠：高级面板与任务表未挂载。
  await page.goto('/settings/models')
  await expect(settingsWindow(page)).toBeVisible()
  await expect(page.getByTestId('ai-access-advanced-panel')).toHaveCount(0)
  await expect(page.getByTestId('ai-access-task-routes-table')).toHaveCount(0)

  // focus=advanced 自动展开两块。
  await page.goto('/settings/models?focus=advanced')
  await expect(page.getByTestId('ai-access-advanced-panel')).toBeVisible()
  await expect(page.getByTestId('ai-access-task-routes-table')).toBeVisible()
  await expect(page.getByTestId('ai-access-provider-pricing')).toBeVisible()
  await expect(page.getByTestId('ai-access-limit-card')).toBeVisible()

  // 任务搜索过滤。
  const search = page.getByTestId('ai-access-task-routes-search')
  await search.fill('agent_chat')
  await expect(page.getByTestId('ai-access-task-row-agent_chat')).toBeVisible()
  await expect(page.getByTestId('ai-access-task-row-default')).toHaveCount(0)
  await expect(page.getByTestId('ai-access-task-routes-count')).toContainText('匹配 1 个')
  search.fill('')
  await expect(page.getByTestId('ai-access-task-row-default')).toBeVisible()

  // 未自定义的继承行「改回继承」禁用（无独立覆盖行）。
  await expect(page.getByTestId('ai-access-task-row-reset-default')).toBeDisabled()

  // 预算只读摘要跳转唯一编辑位。
  await page.getByTestId('ai-access-limit-goto-budget').click()
  await expect(page).toHaveURL(/\/settings\/budget$/)

  // 提示词模板入口。
  await page.goto('/settings/models?focus=advanced')
  await expect(page.getByTestId('ai-access-prompts-link')).toBeVisible()
  await page.getByTestId('ai-access-prompts-link').click()
  await expect(page).toHaveURL(/\/settings\/prompts$/)

  // task 深链：自动展开、填入搜索并定位行。
  await page.goto('/settings/models?task=agent_chat')
  await expect(page.getByTestId('ai-access-task-routes-search')).toHaveValue('agent_chat')
  await expect(page.getByTestId('ai-access-task-row-agent_chat')).toBeVisible()
})

// ---------------------------------------------------------------------------
// 8. 三页签共享壳层、旧路径可达、设置搜索旧关键词、软引导链接
// ---------------------------------------------------------------------------
test('AI-31 三页签共享状态条、旧路径与旧入口软引导均可达', async ({ page }) => {
  // /settings/hot-sources（Crawl）仅系统管理员可进入，普通 owner 会被重定向到账号页；
  // 这里透传真实 /auth/me 后仅提升 is_system_admin，以覆盖 AI-30 软引导条（不触碰真实权限数据）。
  await page.route('**/api/v1/auth/me', async (route) => {
    const response = await route.fetch()
    const data = await response.json()
    data.is_system_admin = true
    await route.fulfill({ response, json: data })
  })
  await openAiPage(page)

  // 三页签 + 共享状态条。
  await expect(page.getByTestId('ai-access-tab-server')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByTestId('ai-access-tab-local')).toBeVisible()
  await expect(page.getByTestId('ai-access-tab-policy')).toBeVisible()
  await expect(page.getByTestId('ai-access-shared-status')).toBeVisible()

  await page.getByTestId('ai-access-tab-local').click()
  await expect(page).toHaveURL(/\/settings\/local\/ai$/)
  await expect(page.getByTestId('ai-access-tab-local')).toHaveAttribute('aria-current', 'page')
  await expect(page.getByText('本机设置正在加载…')).toBeVisible()

  await page.getByTestId('ai-access-tab-policy').click()
  await expect(page).toHaveURL(/\/settings\/desktop-ai$/)
  await expect(page.getByRole('heading', { name: '工作区桌面 AI 策略' })).toBeVisible()
  await expect(page.getByTestId('desktop-policy-ai-access-guide')).toBeVisible()

  await page.getByTestId('ai-access-tab-server').click()
  await expect(page).toHaveURL(/\/settings\/models$/)

  // 旧路径全部可达（不 404、关键内容存在）。
  await page.goto('/settings/budget')
  await expect(page.getByRole('button', { name: '保存每日上限' })).toBeVisible()
  await page.goto('/settings/hot-sources')
  await expect(page.getByLabel('搜索关键词')).toBeVisible()
  // AI-30 软引导条挂在系统管理员的「热点采集与日志」页（/settings/crawl，Crawl 默认导出）；
  // /settings/hot-sources 是 HotSources 组件，不含该引导条。
  await page.goto('/settings/crawl')
  await expect(page.getByTestId('crawl-ai-access-guide')).toBeVisible()
  await page.goto('/settings/agent')
  await expect(page.getByRole('switch', { name: '允许成员自选模型' })).toBeVisible()
  await page.goto('/settings/desktop-ai')
  await expect(page.getByTestId('desktop-policy-ai-access-guide')).toBeVisible()

  // 旧名搜索：设置窗导航搜索保留 模型配置 / AI 接入 / 本机 AI 关键词。
  await page.goto('/settings/models')
  const navSearch = settingsWindow(page).getByRole('textbox', { name: '搜索设置项' })
  await navSearch.fill('模型配置')
  await expect(settingsWindow(page).getByRole('button', { name: '服务器模型', exact: true })).toBeVisible()
  await navSearch.fill('AI 接入')
  await expect(settingsWindow(page).getByRole('button', { name: '服务器模型', exact: true })).toBeVisible()
  await navSearch.fill('本机 AI')
  await expect(settingsWindow(page).getByRole('button', { name: '本机 AI 配置', exact: true })).toBeVisible()
  await navSearch.fill('')

  // AI-30 软引导：偏好设置 → 角色卡深链。
  await page.goto('/settings/preferences')
  const prefGuide = page.getByTestId('preferences-ai-access-guide')
  await expect(prefGuide).toBeVisible()
  await prefGuide.getByRole('link', { name: /AI 接入 · 用途与模型/ }).click()
  await expect(page).toHaveURL(/focus=roles/)
})

// ---------------------------------------------------------------------------
// 9. 桌面执行位置条：五要素 + 四入口（唯一 testid）
// ---------------------------------------------------------------------------
test('AI-31 执行位置条五要素状态与服务器/本机/策略入口', async ({ page }) => {
  await openAiPage(page)
  const bar = page.getByTestId('model-execution-location-bar')
  await expect(bar).toBeVisible()
  // 全仓唯一声明由源码守卫保证；这里验证五要素行。
  for (const row of ['execution-readiness-global', 'execution-readiness-policy', 'execution-readiness-reauth', 'execution-readiness-channel', 'execution-readiness-mode']) {
    await expect(bar.getByTestId(row)).toBeVisible()
  }
  await expect(bar.getByTestId('execution-entry-server')).toBeVisible()
  await expect(bar.getByTestId('execution-entry-local')).toBeVisible()
  await expect(bar.getByTestId('execution-entry-policy')).toBeVisible()

  await bar.getByTestId('execution-entry-local').click()
  await expect(page).toHaveURL(/\/settings\/local\/ai$/)
  await page.goto('/settings/models')
  await page.getByTestId('model-execution-location-bar').getByTestId('execution-entry-policy').click()
  await expect(page).toHaveURL(/\/settings\/desktop-ai$/)
})

// ---------------------------------------------------------------------------
// 10. 自检套用显式确认：已有占用路由时必须二次确认，取消则不发 PUT
// ---------------------------------------------------------------------------
test('AI-31 自检套用角色在已有路由时弹覆盖确认，取消不保存', async ({ page }) => {
  await registerAccount(page)
  await electronPresentation(page)

  const routesStore: any[] = [
    { task_type: 'default', provider_id: 'p-old', model: 'm-old', fallback_provider_id: null, fallback_model: '' },
  ]
  let putCount = 0
  await page.route('**/api/v1/model-providers', (route) => route.fulfill({ json: [MOCK_PROVIDER] }))
  await page.route('**/api/v1/model-providers/p-e2e-1/selftest', (route) =>
    route.fulfill({ json: { model: 'm-main', summary: '全部通过', ok: true, results: [], chat_ok: true, tools_ok: true, vision_ok: true, core_ok: true } }))
  await page.route('**/api/v1/model-routes', async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: routesStore })
    if (route.request().method() === 'PUT') { putCount += 1; return route.fulfill({ json: routesStore }) }
    return route.continue()
  })

  await page.goto('/settings/models')
  await expect(settingsWindow(page)).toBeVisible()
  await page.getByTestId('ai-access-providers').getByRole('button', { name: '自检', exact: true }).click()

  const dialog = page.getByRole('dialog').filter({ has: page.getByTestId('ai-access-apply-roles') })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByTestId('ai-access-apply-writing')).toBeEnabled()
  await dialog.getByTestId('ai-access-apply-writing').click()

  // 占用 default 槽位 → 显式覆盖确认弹窗；取消不得产生 PUT。
  const confirmDialog = page.getByRole('dialog').filter({ has: page.getByRole('heading', { name: '确认套用并覆盖已有角色路由？' }) })
  await expect(confirmDialog).toBeVisible()
  await expect(confirmDialog).toContainText('default')
  await confirmDialog.getByRole('button', { name: '取消', exact: true }).click()
  expect(putCount).toBe(0)
})
