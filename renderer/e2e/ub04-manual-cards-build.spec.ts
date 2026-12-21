// B-04 / UB-04-4：手工计划预览结果被既有 CardsBuildPanel 直接采用（受控上抛），
// 走既有创建构建接口提交 options.cards；校验构建记录冻结同一来源快照。
import { _electron, expect, test } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

async function api(page: import('@playwright/test').Page, origin: string, method: string, path: string, data?: unknown) {
  const me = await page.evaluate(async () => (await fetch('/api/v1/auth/me')).json())
  return page.evaluate(async ({ url, method, data, csrf }) => {
    const response = await fetch(url, {
      method, credentials: 'include',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    })
    const body = await response.text()
    if (!response.ok) throw new Error(`${method} ${url}: ${response.status} ${body}`)
    return body ? JSON.parse(body) : null
  }, { url: `${origin}/api/v1${path}`, method, data, csrf: me.csrf_token })
}

test('UB-04 手工预览 → 构建面板采用 cards → 创建组图交付构建', async ({ baseURL }) => {
  test.skip(process.platform !== 'win32', '真实 Electron 客户端验收需要 Windows')
  test.skip(process.env.OPS_E2E_PROD === '1', '该场景使用本地模拟模型')
  test.setTimeout(120_000)
  const userData = await mkdtemp(join(tmpdir(), 'ops-ub04-manual-build-'))
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
  try {
    app = await _electron.launch({
      executablePath: resolve(process.cwd(), '../desktop/node_modules/electron/dist/electron.exe'),
      args: [`--user-data-dir=${userData}`, resolve(process.cwd(), '../desktop/.build/main.js')],
      env: { ...process.env, OPS_DESKTOP_DEV_URL: baseURL! },
      timeout: 60_000,
    })
    const page = await app.firstWindow()
    const origin = baseURL ?? 'http://127.0.0.1:5287'
    await page.goto(`${origin}/register`)
    const username = `ub04-manual-build-${Date.now()}`
    await page.getByLabel('用户名', { exact: true }).fill(username)
    await page.getByLabel('密码（至少 12 位）').fill('local-e2e-password-123')
    await page.getByRole('button', { name: '创建账号', exact: true }).click()
    await expect.poll(() => page.evaluate(async () => (await fetch('/api/v1/auth/me')).status)).toBe(200)

    const account = await api(page, origin, 'POST', '/accounts', {
      platform: 'xhs', name: 'UB-04 手工组图构建号', content_format: 'image_note', type_note: '',
    }) as { id: string }
    const work = await api(page, origin, 'POST', `/accounts/${account.id}/works`, { title: '手工计划构建验收' }) as { id: string; revision: number }
    await api(page, origin, 'PATCH', `/works/${work.id}`, { viewpoint: '把要做的事情拆成可检查的小步骤', base_revision: work.revision })
    const current = await api(page, origin, 'GET', `/works/${work.id}`) as { revision: number }
    const outlined = await api(page, origin, 'PUT', `/works/${work.id}/outline`, {
      confirm: true, base_revision: current.revision,
      items: [
        { heading: '先准备材料', key_point: '列出要用到的材料，避免中途反复寻找。', material_ids: [] },
        { heading: '设定顺序', key_point: '先安排依赖关系，再开始执行各个步骤。', material_ids: [] },
        { heading: '逐步完成', key_point: '一次完成一个步骤，并检查实际结果。', material_ids: [] },
        { heading: '记录问题', key_point: '遇到问题时记录原因，不把猜测当作事实。', material_ids: [] },
        { heading: '核对结果', key_point: '按最初目标复核结果，说明尚未完成的事项。', material_ids: [] },
      ],
    }) as { sections: Array<{ id: string; revision: number }> }
    const sectionTexts = [
      '先列出要用到的材料，避免中途反复寻找。第一步完成后，再确认材料是否齐全。',
      '先安排依赖关系，再开始执行各个步骤。依赖未满足时应先补齐。',
      '一次完成一个步骤，并检查实际结果。完成后再进入下一步。',
      '遇到问题时记录原因，不把猜测当作事实。根据证据调整后续步骤。',
      '按最初目标复核结果，说明尚未完成的事项。必要时保留明确的缺失项。',
    ]
    for (const [index, section] of outlined.sections.entries()) {
      await api(page, origin, 'PATCH', `/sections/${section.id}`, {
        content_md: sectionTexts[index], base_revision: section.revision,
      })
    }

    await page.goto(`${origin}/works/${work.id}`)
    const panel = page.getByTestId('visual-plan-panel')
    await expect(panel).toBeVisible()
    await panel.getByRole('button', { name: '手工编排', exact: true }).click()
    const manual = panel.getByTestId('manual-visual-plan')
    await expect(manual).toBeVisible()
    const manualCards = manual.locator('[data-testid^="manual-visual-card-"]')
    const cardCount = await manualCards.count()
    expect(cardCount).toBeGreaterThanOrEqual(3)
    for (let index = 0; index < cardCount; index++) {
      await manualCards.nth(index).getByRole('button', { name: '确认此卡', exact: true }).click()
    }

    const previewResponse = page.waitForResponse((response) => response.url().includes(`/works/${work.id}/cards/preview`) && response.request().method() === 'POST')
    await manual.getByRole('button', { name: '预览手工计划', exact: true }).click()
    const previewBody = await (await previewResponse).json()
    expect(previewBody.cards).toHaveLength(cardCount)
    expect(previewBody.source_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(previewBody.params_hash).toMatch(/^[0-9a-f]{64}$/)

    // 手工预览结果受控上抛，被既有 CardsBuildPanel 直接采用。
    const buildPanel = panel.getByTestId('cards-build-panel')
    await expect(buildPanel).toBeVisible()

    const buildRequest = page.waitForResponse((response) => response.url().includes(`/works/${work.id}/builds`) && response.request().method() === 'POST')
    await buildPanel.getByRole('button', { name: '生成交付构建', exact: true }).click()
    const buildResponse = await buildRequest
    expect(buildResponse.ok()).toBeTruthy()
    const options = buildResponse.request().postDataJSON().options as Record<string, unknown>
    expect(options.cards).toHaveLength(cardCount)
    expect(options.template).toBe(previewBody.template)
    expect(options.ratio).toBe(previewBody.ratio)
    expect(options.dna_version).toBe(previewBody.dna_version)

    const builds = await api(page, origin, 'GET', `/works/${work.id}/builds`) as { items: Array<{ id: string; status: string; targets: string[]; error_code: string | null }> }
    expect(builds.items).toHaveLength(1)
    expect(builds.items[0].targets).toContain('xhs_cards')
  } finally {
    await app?.evaluate(({ app }) => app.exit(0)).catch(() => undefined)
    await app?.close().catch(() => {})
    await rm(userData, { recursive: true, force: true })
  }
})
