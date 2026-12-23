# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: s04t07-admin-user-patch-guard.spec.ts >> DV2-94 成员禁用需密码确认，409 后刷新重试成功
- Location: e2e/s04t07-admin-user-patch-guard.spec.ts:15:1

# Error details

```
Error: expect(locator).toBeVisible() failed

Locator: getByTestId('admin-card-users').locator('li').filter({ hasText: 'dv294-target-1798021564390' })
Expected: visible
Timeout: 60000ms
Error: element(s) not found

Call log:
  - Expect "toBeVisible" getByTestId('admin-card-users').locator('li').filter({ hasText: 'dv294-target-1798021564390' }) with timeout 60000ms
  - waiting for getByTestId('admin-card-users').locator('li').filter({ hasText: 'dv294-target-1798021564390' })

```

```yaml
- complementary "主导航":
  - text: 内容运营助手 写得清楚，发得合规
  - navigation:
    - text: 创作
    - link "工作台":
      - /url: /settings/accounts
      - img
      - text: 工作台
    - link "选题池":
      - /url: /settings/accounts
      - img
      - text: 选题池
    - link "运营":
      - /url: /settings/accounts
      - img
      - text: 运营
    - link "内容日历":
      - /url: /settings/accounts
      - img
      - text: 内容日历
    - link "作品":
      - /url: /settings/accounts
      - img
      - text: 作品
    - link "素材库":
      - /url: /settings/accounts
      - img
      - text: 素材库
    - link "复盘":
      - /url: /settings/accounts
      - img
      - text: 复盘
    - link "账号档案":
      - /url: /settings/accounts
      - img
      - text: 账号档案
    - text: 工作区
    - link "图片库":
      - /url: /images
      - img
      - text: 图片库
  - text: 本地开发 · 模拟接口
  - link "AI 对话":
    - /url: /agent
    - img
    - text: AI 对话
- banner:
  - button "dv294-target-1798021564390 的工作区 · 选择账号":
    - text: dv294-target-1798021564390 的工作区 · 选择账号
    - img
  - navigation "当前位置": 设置 / 平台账号与凭证
  - button "搜索 Ctrl K":
    - img
    - text: 搜索 Ctrl K
  - button "AI 用量":
    - img
    - text: AI 用量
  - button "通知与 AI 任务":
    - img
  - button "用户菜单：dv294-target-1798021564390":
    - text: D dv294-target-1798021564390
    - img
- main:
  - heading "平台账号与凭证" [level=1]
  - paragraph: 增删改查都在这里：添加、搜索筛选、编辑资料与凭证；暂不用可停用（可恢复），确定不要再点删除（不可恢复）。
  - button "添加账号":
    - img
    - text: 添加账号
  - img
  - paragraph: 还没有平台账号
  - paragraph: 先添加平台账号。公众号凭证、定位档案、风格样本和模型可在添加后配置。
  - button "添加账号":
    - img
    - text: 添加账号
  - button "先用示例账号体验 5 分钟"
  - list:
    - listitem: 1. 添加账号 — 本页
    - listitem: 2. 平台凭证 — 仅公众号需要；小红书可手动发布（当前主推公众号与小红书）
    - listitem: 3. 定位档案 / 风格样本 — 左侧「账号档案」
    - listitem: 4. 模型 — 头像菜单 → 模型配置
- button "记一条灵感或存素材":
  - img
- region "Notifications alt+T"
```

# Test source

```ts
  1  | import { expect, test, type Page } from '@playwright/test'
  2  | 
  3  | /**
  4  |  * DV2-94：系统管理的成员变更先二次确认并输入当前密码；请求带 updated_at 做乐观锁。
  5  |  * 第一次 PATCH 由路由桩返回 409，断言提示语与刷新后重试；第二次走真实服务端成功。
  6  |  */
  7  | async function loginAsSystemAdmin(page: Page) {
  8  |   await page.goto('/login')
  9  |   await page.getByLabel('用户名', { exact: true }).fill('skyeder')
  10 |   await page.getByLabel('密码', { exact: true }).fill('local-e2e-admin-pass-456')
  11 |   await page.getByRole('button', { name: '登录', exact: true }).click()
  12 |   await expect.poll(() => page.evaluate(async () => (await fetch('/api/v1/auth/me')).status)).toBe(200)
  13 | }
  14 | 
  15 | test('DV2-94 成员禁用需密码确认，409 后刷新重试成功', async ({ page }) => {
  16 |   test.setTimeout(120_000)
  17 |   const username = `dv294-target-${Date.now()}`
  18 |   // 先注册再登录管理员：/auth/register 会 startSession 切换当前会话，
  19 |   // 若放在管理员登录之后会把系统管理页重定向到普通账号页，成员行永远不出现。
  20 |   const registered = await page.request.post('/api/v1/auth/register', {
  21 |     data: { username, password: 'local-e2e-password-123' },
  22 |   })
  23 |   expect(registered.ok()).toBeTruthy()
  24 |   await loginAsSystemAdmin(page)
  25 | 
  26 |   // 本地库用户量大，只裁剪展示列表；PATCH 仍走真实服务端。
  27 |   // T20/P2（D-232 收尾）：不用 APIRequestContext（cookie 罐与会话隔离会 401，代理响应体偶发释放），
  28 |   // route.fetch() 在 Chromium 下也偶发返回空/已释放代理响应；也不冻结快照（PATCH 成功后前端 refetch
  29 |   // 仍拿到旧状态，徽标/角色不回显）。每次 GET 在页面上下文里同源 fetch（带页面会话 cookie、不经过
  30 |   // APIResponse 对象）实时拉取真实后端，再按目标用户与管理员裁剪后回填；带 x-e2e-passthrough 标记的
  31 |   // 内部请求由 handler 直接 continue 直达服务端，避免被同一 route 再次拦截形成递归。
  32 |   await page.route('**/api/v1/admin/users', async (route) => {
  33 |     if (route.request().method() !== 'GET') return route.continue()
  34 |     if (route.request().headers()['x-e2e-passthrough'] === '1') return route.continue()
  35 |     const users = await page.evaluate(async () => {
  36 |       const response = await fetch('/api/v1/admin/users', { headers: { 'x-e2e-passthrough': '1' } })
  37 |       if (!response.ok) throw new Error(`拉取管理员用户列表失败 ${response.status}`)
  38 |       return (await response.json()) as Array<{ username: string }>
  39 |     })
  40 |     const filtered = users.filter((user) => user.username === username || user.username === 'skyeder')
  41 |     await route.fulfill({
  42 |       status: 200,
  43 |       contentType: 'application/json',
  44 |       body: JSON.stringify(filtered),
  45 |     })
  46 |   })
  47 |   const patches: Array<Record<string, unknown>> = []
  48 |   await page.route('**/api/v1/admin/users/*', async (route) => {
  49 |     if (route.request().method() !== 'PATCH') return route.continue()
  50 |     patches.push(route.request().postDataJSON() as Record<string, unknown>)
  51 |     if (patches.length === 1) {
  52 |       await route.fulfill({
  53 |         status: 409,
  54 |         json: { error: { code: 'version_conflict', message: '该成员状态已被他人修改，请刷新后重试' } },
  55 |       })
  56 |       return
  57 |     }
  58 |     await route.continue()
  59 |   })
  60 | 
  61 |   try {
  62 |     await page.goto('/settings/admin')
  63 |     const row = page.getByTestId('admin-card-users').locator('li').filter({ hasText: username })
> 64 |     await expect(row).toBeVisible({ timeout: 60_000 })
     |                       ^ Error: expect(locator).toBeVisible() failed
  65 | 
  66 |     await row.getByRole('button', { name: '禁用', exact: true }).click()
  67 |     const dialog = page.getByRole('dialog').filter({ has: page.getByTestId('admin-user-action-dialog') })
  68 |     await expect(dialog).toBeVisible()
  69 |     await expect(dialog.getByTestId('admin-user-action-password')).toHaveAttribute('placeholder', '当前登录密码')
  70 |     await dialog.getByTestId('admin-user-action-password').fill('local-e2e-admin-pass-456')
  71 |     await dialog.getByRole('button', { name: '禁用', exact: true }).click()
  72 | 
  73 |     await expect(dialog.getByTestId('admin-user-action-error')).toHaveText('该成员状态已被他人修改，请刷新后重试')
  74 |     expect(typeof patches[0]?.updated_at).toBe('string')
  75 | 
  76 |     // 409 后已刷新版本；同一弹层直接重试，走真实服务端成功。
  77 |     await dialog.getByRole('button', { name: '禁用', exact: true }).click()
  78 |     await expect(dialog).toHaveCount(0)
  79 |     await expect(row.getByText('已禁用', { exact: true })).toBeVisible({ timeout: 60_000 })
  80 |     expect(patches).toHaveLength(2)
  81 |     expect(typeof patches[1]?.updated_at).toBe('string')
  82 |   } finally {
  83 |     // 收尾时解除全部 route，避免收尾阶段迟到的 GET 让仍在进行的回调卡住 teardown。
  84 |     await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => undefined)
  85 |   }
  86 | })
  87 | 
```