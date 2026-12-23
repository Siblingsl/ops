import { expect, test, type Page } from '@playwright/test'

/**
 * DV2-94：系统管理的成员变更先二次确认并输入当前密码；请求带 updated_at 做乐观锁。
 * 第一次 PATCH 由路由桩返回 409，断言提示语与刷新后重试；第二次走真实服务端成功。
 */
async function loginAsSystemAdmin(page: Page) {
  await page.goto('/login')
  await page.getByLabel('用户名', { exact: true }).fill('skyeder')
  await page.getByLabel('密码', { exact: true }).fill('local-e2e-admin-pass-456')
  const login = page.waitForResponse((response) =>
    new URL(response.url()).pathname === '/api/v1/auth/login' && response.request().method() === 'POST')
  await page.getByRole('button', { name: '登录', exact: true }).click()
  expect((await login).ok()).toBeTruthy()
  // 本用例先注册了普通账号再登录超管：仅断言 /auth/me 返回 200 会命中旧会话并提前放行，
  // 导致 goto('/settings/admin') 被普通账号重定向。必须等到当前会话确实切到 skyeder。
  await expect.poll(() => page.evaluate(async () => {
    const response = await fetch('/api/v1/auth/me')
    if (!response.ok) return ''
    const me = (await response.json()) as { username?: string }
    return me.username ?? ''
  })).toBe('skyeder')
}

test('DV2-94 成员禁用需密码确认，409 后刷新重试成功', async ({ page }) => {
  test.setTimeout(120_000)
  const username = `dv294-target-${Date.now()}`
  // 先注册再登录管理员：/auth/register 会 startSession 切换当前会话，
  // 若放在管理员登录之后会把系统管理页重定向到普通账号页，成员行永远不出现。
  const registered = await page.request.post('/api/v1/auth/register', {
    data: { username, password: 'local-e2e-password-123' },
  })
  expect(registered.ok()).toBeTruthy()
  await loginAsSystemAdmin(page)

  // 本地库用户量大，只裁剪展示列表；PATCH 仍走真实服务端。
  // T20/P2（D-232 收尾）：不用 APIRequestContext（cookie 罐与会话隔离会 401，代理响应体偶发释放），
  // route.fetch() 在 Chromium 下也偶发返回空/已释放代理响应；也不冻结快照（PATCH 成功后前端 refetch
  // 仍拿到旧状态，徽标/角色不回显）。每次 GET 在页面上下文里同源 fetch（带页面会话 cookie、不经过
  // APIResponse 对象）实时拉取真实后端，再按目标用户与管理员裁剪后回填；带 x-e2e-passthrough 标记的
  // 内部请求由 handler 直接 continue 直达服务端，避免被同一 route 再次拦截形成递归。
  await page.route('**/api/v1/admin/users', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    if (route.request().headers()['x-e2e-passthrough'] === '1') return route.continue()
    const users = await page.evaluate(async () => {
      const response = await fetch('/api/v1/admin/users', { headers: { 'x-e2e-passthrough': '1' } })
      if (!response.ok) throw new Error(`拉取管理员用户列表失败 ${response.status}`)
      return (await response.json()) as Array<{ username: string }>
    })
    const filtered = users.filter((user) => user.username === username || user.username === 'skyeder')
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(filtered),
    })
  })
  const patches: Array<Record<string, unknown>> = []
  await page.route('**/api/v1/admin/users/*', async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue()
    patches.push(route.request().postDataJSON() as Record<string, unknown>)
    if (patches.length === 1) {
      await route.fulfill({
        status: 409,
        json: { error: { code: 'version_conflict', message: '该成员状态已被他人修改，请刷新后重试' } },
      })
      return
    }
    await route.continue()
  })

  try {
    await page.goto('/settings/admin')
    const row = page.getByTestId('admin-card-users').locator('li').filter({ hasText: username })
    await expect(row).toBeVisible({ timeout: 60_000 })

    await row.getByRole('button', { name: '禁用', exact: true }).click()
    const dialog = page.getByRole('dialog').filter({ has: page.getByTestId('admin-user-action-dialog') })
    await expect(dialog).toBeVisible()
    await expect(dialog.getByTestId('admin-user-action-password')).toHaveAttribute('placeholder', '当前登录密码')
    await dialog.getByTestId('admin-user-action-password').fill('local-e2e-admin-pass-456')
    await dialog.getByRole('button', { name: '禁用', exact: true }).click()

    await expect(dialog.getByTestId('admin-user-action-error')).toHaveText('该成员状态已被他人修改，请刷新后重试')
    expect(typeof patches[0]?.updated_at).toBe('string')

    // 409 后已刷新版本；同一弹层直接重试，走真实服务端成功。
    await dialog.getByRole('button', { name: '禁用', exact: true }).click()
    await expect(dialog).toHaveCount(0)
    await expect(row.getByText('已禁用', { exact: true })).toBeVisible({ timeout: 60_000 })
    expect(patches).toHaveLength(2)
    expect(typeof patches[1]?.updated_at).toBe('string')
  } finally {
    // 收尾时解除全部 route，避免收尾阶段迟到的 GET 让仍在进行的回调卡住 teardown。
    await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => undefined)
  }
})
