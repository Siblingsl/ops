import { expect, test } from '@playwright/test'
import { api, registerAccount } from './support'

/**
 * DV2-91：S04T02 历史 verdict 仅 owner 可写。
 * 用路由桩固定 cases / runs，避免为了权限用例先跑真实模型；
 * PATCH 仍断言真实请求体与刷新，非 owner 的 403 走真实服务端。
 */

const caseID = '11111111-1111-4111-8111-111111111111'
const runID = '22222222-2222-4222-8222-222222222222'

async function stubEval(page: import('@playwright/test').Page, state: { verdict: string | null; runsGets: number; saved: Record<string, unknown> | null }) {
  await page.route('**/api/v1/prompt-eval/cases', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    await route.fulfill({
      json: [{ id: caseID, task_type: 'topic_suggest', name: 'E2E 结论用例', chars: 120, created_at: new Date().toISOString() }],
    })
  })
  await page.route('**/api/v1/prompt-eval/cases/*/runs', async (route) => {
    state.runsGets += 1
    await route.fulfill({
      json: [{
        id: runID, case_id: caseID, template_version_a: 3,
        output_a: '旧版提示词的输出。', output_b: '新版提示词的输出。',
        verdict: state.verdict, created_at: new Date().toISOString(),
      }],
    })
  })
  await page.route('**/api/v1/prompt-eval/runs/*', async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue()
    state.saved = route.request().postDataJSON() as Record<string, unknown>
    state.verdict = String(state.saved.verdict)
    await route.fulfill({ json: { ok: true } })
  })
}

test('DV2-91 owner 可见 verdict 按钮并能保存结论', async ({ page }) => {
  await registerAccount(page)
  const state = { verdict: null as string | null, runsGets: 0, saved: null as Record<string, unknown> | null }
  await stubEval(page, state)

  await page.goto('/settings/quality?tab=eval')
  await page.getByRole('button', { name: /E2E 结论用例/ }).click()

  const actions = page.getByTestId('quality-verdict-actions')
  await expect(actions).toBeVisible()
  await expect(actions.getByRole('button')).toHaveCount(3)
  await expect(page.getByTestId('quality-verdict-readonly')).toHaveCount(0)

  const patch = page.waitForRequest((request) =>
    request.method() === 'PATCH' && new URL(request.url()).pathname.endsWith('/prompt-eval/runs/' + runID))
  await actions.getByRole('button', { name: 'B 更好', exact: true }).click()
  const saved = (await patch).postDataJSON() as Record<string, unknown>
  expect(saved).toEqual({ verdict: 'b_better' })
  expect(state.saved).toEqual({ verdict: 'b_better' })
  // 保存成功后 runs.refetch()，至少再次读取一次历史。
  await expect.poll(() => state.runsGets).toBeGreaterThan(1)
})

test('DV2-91 editor 看不到 verdict 按钮，只读说明可见且直接 PATCH 返回 403', async ({ page, browser }) => {
  await registerAccount(page)
  const invite = await api(page, 'POST', '/workspaces/current/invites', { role: 'editor', max_uses: 1, days: 1 }) as { code: string }
  const context = await browser.newContext({ baseURL: new URL(page.url()).origin })
  try {
    await context.addInitScript(() => {
      const userAgent = navigator.userAgent
      Object.defineProperty(navigator, 'userAgent', { configurable: true, get: () => `${userAgent} Electron/44.8.0` })
    })
    const registered = await context.request.post('/api/v1/auth/register', {
      data: { username: `dv291-editor-${Date.now()}`, password: 'local-e2e-password-123', invite_code: invite.code },
    })
    expect(registered.ok()).toBeTruthy()
    const editor = await context.newPage()
    const state = { verdict: 'b_better' as string | null, runsGets: 0, saved: null as Record<string, unknown> | null }
    await stubEval(editor, state)

    await editor.goto('/settings/quality?tab=eval')
    const readonly = editor.getByTestId('quality-verdict-readonly')
    await expect(readonly).toBeVisible()
    await expect(readonly).toContainText('结论标记由所有者执行')
    await editor.getByRole('button', { name: /E2E 结论用例/ }).click()
    await expect(editor.getByText('新版提示词的输出。', { exact: true })).toBeVisible()
    await expect(editor.getByTestId('quality-verdict-actions')).toHaveCount(0)

    const me = await api(editor, 'GET', '/auth/me') as { csrf_token: string }
    const denied = await editor.request.patch(`/api/v1/prompt-eval/runs/${runID}`, {
      data: { verdict: 'a_better' }, headers: { 'X-CSRF-Token': me.csrf_token },
    })
    expect(denied.status()).toBe(403)
    const body = await denied.json() as { error: { code: string; message: string } }
    expect(body.error.code).toBe('forbidden')
    expect(body.error.message).toContain('需要工作区所有者权限')
    expect(state.saved).toBeNull()
  } finally {
    await context.close()
  }
})