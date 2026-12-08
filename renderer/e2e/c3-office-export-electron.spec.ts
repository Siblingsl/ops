import { _electron, expect, test } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { api, registerAccount } from './support'

// REF41 C3-A6（真实 Electron 窗口）：OPT-S03 收敛后，桌面只暴露三个核心交付目标。
// 本用例在安装包同一主进程/渲染进程里确认冻结项不可回退，并核对构建产物清单；
// Office 渲染链路的端到端覆盖在 server/internal/app/cx_office_export_test.go。
const TITLE = 'C3 Electron Office 导出验收'

async function officeWork(page: import('@playwright/test').Page, accountID: string) {
  const work = await api(page, 'POST', `/accounts/${accountID}/works`, { title: TITLE, content_format: 'long_article' }) as { id: string; revision: number }
  const viewed = await api(page, 'PATCH', `/works/${work.id}`, {
    viewpoint: '真实 Electron 窗口只生成核心交付目标，历史 Office 产物仍按原记录回读。',
    base_revision: work.revision,
  }) as { revision: number }
  const outlined = await api(page, 'PUT', `/works/${work.id}/outline`, {
    confirm: true,
    base_revision: viewed.revision,
    items: [
      { heading: 'Electron 导出', key_point: '核心交付目标', material_ids: [] },
      { heading: '下载验收', key_point: '文件名、字节数与 SHA256', material_ids: [] },
    ],
  }) as { sections: Array<{ id: string; revision: number }> }
  for (const [index, section] of outlined.sections.entries()) {
    await api(page, 'PATCH', `/sections/${section.id}`, {
      content_md: index === 0
        ? '真实 Electron 窗口只勾选公众号预览、离线稳定版与长图三个核心目标。'
        : '下载 helper 使用服务端文件名，并显示大小和 SHA256 前 12 位。',
      base_revision: section.revision,
    })
  }
  return await api(page, 'GET', `/works/${work.id}`) as { id: string; revision: number }
}

test('C3 真实 Electron 窗口按收敛后的目标构建并核对产物清单', async ({ page, baseURL }) => {
  test.skip(process.platform !== 'win32', '真实 Electron 客户端验收需要 Windows')
  test.setTimeout(180_000)
  const username = `c3-electron-${Date.now()}`
  const account = await registerAccount(page, '长图文', 'wechat_mp', username, baseURL!)
  const work = await officeWork(page, account.id)

  const profile = await mkdtemp(join(tmpdir(), 'ops-c3-electron-'))
  const resultDir = resolve('../.playwright-results/desktop-renderer')
  await mkdir(resultDir, { recursive: true })
  let app: Awaited<ReturnType<typeof _electron.launch>> | undefined
  try {
    app = await _electron.launch({
      executablePath: resolve('../desktop/node_modules/electron/dist/electron.exe'),
      args: [`--user-data-dir=${profile}`, resolve('../desktop/.build/main.js')],
      env: { ...process.env, OPS_DESKTOP_DEV_URL: baseURL! },
      timeout: 60_000,
    })
    const native = await app.firstWindow()
    await native.goto(`${baseURL}/login`)
    await native.getByLabel('用户名', { exact: true }).fill(username)
    await native.getByLabel('密码', { exact: true }).fill('local-e2e-password-123')
    await native.getByRole('button', { name: '登录', exact: true }).click()
    await expect.poll(() => native.evaluate(async () => (await fetch('/api/v1/auth/me')).status)).toBe(200)
    await native.evaluate(async (accountId) => {
      const me = await (await fetch('/api/v1/auth/me')).json()
      localStorage.setItem(`ops.currentAccount.v2:${me.user_id ?? me.username}:${me.workspace.id}`, accountId)
    }, account.id)
    await native.goto(`${baseURL}/works/${work.id}`)
    await expect(native.getByTestId('desktop-editor-layout')).toBeVisible()

    const panel = native.getByTestId('work-build-panel')
    await expect(panel).toBeVisible()
    for (const name of ['公众号预览 HTML', '离线稳定版 HTML', '390px 真实长图（仅桌面）']) {
      await expect(panel.getByRole('checkbox', { name })).toBeVisible()
    }
    await expect(panel.getByRole('checkbox', { name: 'PPTX 演示文稿' })).toHaveCount(0)
    await expect(panel.getByRole('checkbox', { name: 'DOCX 文档' })).toHaveCount(0)
    await expect(panel.getByTestId('office-export-template-version')).toHaveCount(0)
    await expect(panel.getByTestId('office-export-deterministic-note')).toHaveCount(0)

    await panel.getByRole('checkbox', { name: '离线稳定版 HTML' }).check()
    await panel.getByRole('checkbox', { name: '390px 真实长图（仅桌面）' }).check()
    const completion = native.waitForResponse(response => response.url().includes('/complete') && response.request().method() === 'POST')
    await panel.getByRole('button', { name: '生成校验报告', exact: true }).click()
    expect((await completion).status()).toBe(200)

    const builds = await api(page, 'GET', `/works/${work.id}/builds?limit=8`) as { items: Array<{ id: string; status: string }> }
    expect(builds.items[0]).toMatchObject({ status: 'built' })
    const build = await api(page, 'GET', `/builds/${builds.items[0].id}`) as {
      artifacts: Array<{ kind: string; name: string; bytes: number; sha256: string }>
      download_gate: { allowed: boolean }
    }
    const kinds = build.artifacts.map(item => item.kind)
    expect(kinds).toContain('html')
    expect(kinds).toContain('stable_html')
    expect(kinds).toContain('png')
    expect(kinds).not.toContain('pptx')
    expect(kinds).not.toContain('docx')
    expect(build.download_gate.allowed).toBe(true)
    for (const artifact of build.artifacts) {
      expect(artifact.bytes).toBeGreaterThan(0)
      expect(artifact.sha256).toMatch(/^[a-f0-9]{64}$/)
    }

    await native.screenshot({ path: join(resultDir, 'c3-electron-office-export.png'), fullPage: true })
  } finally {
    if (app) {
      try { execFileSync('taskkill', ['/PID', String(app.process().pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }) } catch { /* 只结束本用例创建的 Electron。 */ }
      await Promise.race([app.close().catch(() => undefined), new Promise((done) => setTimeout(done, 2000))])
    }
    const resolvedProfile = resolve(profile)
    if (!resolvedProfile.startsWith(resolve(tmpdir()) + '\\') || !profile.includes('ops-c3-electron-')) {
      throw new Error('拒绝清理测试目录之外路径')
    }
    await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
})
