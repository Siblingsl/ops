// W7（B-02/B-13 收口补齐）：真实 Electron 客户端专用用例——
// 隐私 WARN 逐项本人回执 + 下载门禁（privacy_unacknowledged 409/无内容泄漏）+ manifest/evidence.csv 一致性。
// 与 cx02-desktop-build-panel.spec.ts（Chromium 桌面渲染器）互补：本用例在安装包同一 Electron 主/渲染进程里跑通整条链路。
import { _electron, expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { api, registerAccount } from './support'

type ElectronApp = Awaited<ReturnType<typeof _electron.launch>>

async function closeElectron(app: ElectronApp | undefined, profile: string, tag: string) {
  if (app) {
    try { execFileSync('taskkill', ['/PID', String(app.process().pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }) } catch { /* 只结束本用例启动的 Electron。 */ }
    await Promise.race([app.close().catch(() => undefined), new Promise(done => setTimeout(done, 2_000))])
  }
  const resolved = resolve(profile)
  if (!resolved.startsWith(resolve(tmpdir()) + '\\') || !profile.includes(`ops-b13-electron-${tag}-`)) throw new Error('拒绝清理测试目录之外的路径')
  await rm(profile, { recursive: true, force: true }).catch(() => undefined)
}

test('W7-B13 真实 Electron：隐私 WARN 逐项回执、下载门禁与 manifest/evidence.csv 校验', async ({ page, baseURL }) => {
  test.skip(process.platform !== 'win32', '真实 Electron 客户端验收需要 Windows')
  test.skip(process.env.OPS_E2E_PROD === '1', '该场景使用本地 E2E 服务与模拟模型')
  test.setTimeout(240_000)

  const username = `b13-electron-${Date.now()}`
  const account = await registerAccount(page, '长图文', 'wechat_mp', username, baseURL!)
  const work = await api(page, 'POST', `/accounts/${account.id}/works`, { title: 'Electron 隐私 WARN 回执与产物证据校验', content_format: 'long_article' }) as { id: string; revision: number }
  const viewed = await api(page, 'PATCH', `/works/${work.id}`, {
    viewpoint: '真实客户端在下载前逐项知悉隐私 WARN，并对离线产物留存 manifest 与图片证据。',
    base_revision: work.revision,
  }) as { revision: number }
  const outlined = await api(page, 'PUT', `/works/${work.id}/outline`, {
    confirm: true,
    base_revision: viewed.revision,
    items: [{ heading: '证据与回执', key_point: 'Electron 端逐项确认', material_ids: [] }],
  }) as { sections: Array<{ id: string; revision: number }> }
  const section = outlined.sections[0]
  // 邮箱候选触发隐私 WARN（同一正文进入 html 与 stable_html 两个 DOM，各报一条 WARN）。
  await api(page, 'PATCH', `/sections/${section.id}`, {
    content_md: '本段用于 Electron 客户端隐私回执验收，联系邮箱 ops-b13-electron@example.com 。',
    base_revision: section.revision,
  })

  const tag = `${Date.now()}`
  const profile = await mkdtemp(join(tmpdir(), `ops-b13-electron-${tag}-`))
  let app: ElectronApp | undefined
  try {
    app = await _electron.launch({
      executablePath: resolve(process.cwd(), '../desktop/node_modules/electron/dist/electron.exe'),
      args: [`--user-data-dir=${profile}`, resolve(process.cwd(), '../desktop/.build/main.js')],
      env: { ...process.env, OPS_DESKTOP_DEV_URL: baseURL! },
      timeout: 60_000,
    })
    const native = await app.firstWindow()
    const origin = baseURL ?? 'http://127.0.0.1:5287'
    await native.goto(`${origin}/login`)
    await native.getByLabel('用户名', { exact: true }).fill(username)
    await native.getByLabel('密码', { exact: true }).fill('local-e2e-password-123')
    await native.getByRole('button', { name: '登录', exact: true }).click()
    await expect.poll(() => native.evaluate(async () => (await fetch('/api/v1/auth/me')).status)).toBe(200)
    await native.evaluate(async (accountID) => {
      const me = await (await fetch('/api/v1/auth/me')).json()
      localStorage.setItem(`ops.currentAccount.v2:${me.user_id ?? me.username}:${me.workspace.id}`, accountID)
    }, account.id)

    await native.goto(`${origin}/works/${work.id}`)
    await expect(native.getByTestId('desktop-editor-layout')).toBeVisible()
    const panel = native.getByTestId('work-build-panel')
    await expect(panel).toBeVisible()
    await panel.getByRole('checkbox', { name: '离线稳定版 HTML' }).check()

    const completePromise = native.waitForResponse(response => response.url().includes('/complete') && response.request().method() === 'POST')
    await panel.getByRole('button', { name: '生成校验报告', exact: true }).click()
    const completion = await completePromise
    const completionBody = await completion.text()
    expect(completion.status(), completionBody).toBe(200)
    expect(completionBody).toContain('"status":"built"')

    const detailPanel = native.getByTestId('build-detail')
    await expect(detailPanel.getByText(/隐私扫描：warn · ERROR 0 · WARN [1-9]/)).toBeVisible()
    await expect(detailPanel.getByText('下载门禁：privacy_ack_required')).toBeVisible()
    await expect(detailPanel.getByRole('button', { name: '下载 manifest.json' })).toHaveCount(0)
    await expect(detailPanel.getByRole('button', { name: '下载图片证据 CSV' })).toHaveCount(0)

    const builds = await api(page, 'GET', `/works/${work.id}/builds?limit=8`) as { items: Array<{ id: string; status: string; error_code: string | null }> }
    expect(builds.items[0]).toMatchObject({ status: 'built', error_code: null })
    const buildID = builds.items[0].id
    const detail = await api(page, 'GET', `/builds/${buildID}`) as {
      download_gate: { allowed: boolean; reason: string; report_hash?: string }
      validation: { privacy: { report_hash: string; warnings: number; findings: Array<{ id: string; severity: string }> } }
    }
    const privacy = detail.validation.privacy
    expect(privacy.warnings).toBeGreaterThan(0)
    expect(privacy.findings.filter(item => item.severity === 'warn').length).toBe(privacy.warnings)
    expect(detail.download_gate).toMatchObject({ allowed: false, reason: 'privacy_ack_required' })

    // 未回执前：Electron 同源直取 manifest/evidence.csv 均 409 privacy_unacknowledged，且响应不含任何产物/内容片段。
    const preAck = await native.evaluate(async (id) => {
      const paths = [`/api/v1/builds/${id}/manifest.json`, `/api/v1/builds/${id}/evidence.csv`]
      const result: Array<{ path: string; status: number; body: string; shaHeader: string | null }> = []
      for (const path of paths) {
        const response = await fetch(path, { credentials: 'include' })
        result.push({ path, status: response.status, body: await response.text(), shaHeader: response.headers.get('X-Content-SHA256') })
      }
      return result
    }, buildID)
    for (const attempt of preAck) {
      expect(attempt.status, `${attempt.path}: ${attempt.body}`).toBe(409)
      expect(attempt.shaHeader).toBeNull()
      const payload = JSON.parse(attempt.body) as { error: { code: string; detail?: Record<string, unknown> } }
      expect(payload.error.code).toBe('privacy_unacknowledged')
      expect(payload.error.detail).toMatchObject({ allowed: false, reason: 'privacy_ack_required', gate_reason: 'privacy_ack_required', report_hash: privacy.report_hash })
      expect(attempt.body).not.toContain('ops.build-manifest/v1')
      expect(attempt.body).not.toContain('source_hash')
      expect(attempt.body).not.toContain('section_id')
    }

    // 逐项勾选 WARN 发现：未全部勾选时回执按钮保持禁用；全部勾选后提交本人回执。
    const warnBoxes = detailPanel.locator('input[type="checkbox"]')
    const boxCount = await warnBoxes.count()
    expect(boxCount).toBe(privacy.warnings)
    const ackButton = detailPanel.getByRole('button', { name: '提交本人逐项知悉回执' })
    await expect(ackButton).toBeDisabled()
    if (boxCount > 1) {
      await warnBoxes.nth(0).check()
      await expect(ackButton).toBeDisabled()
      for (let index = 1; index < boxCount; index += 1) await warnBoxes.nth(index).check()
    } else {
      await warnBoxes.nth(0).check()
    }
    await expect(ackButton).toBeEnabled()
    const ackPromise = native.waitForResponse(response => response.url().endsWith(`/builds/${buildID}/privacy-ack`) && response.request().method() === 'POST')
    await ackButton.click()
    const ackResponse = await ackPromise
    expect(ackResponse.status(), await ackResponse.text()).toBe(200)
    const ackBody = await ackResponse.json() as { acknowledged: boolean; reused: boolean; report_hash: string }
    expect(ackBody).toMatchObject({ acknowledged: true, reused: false, report_hash: privacy.report_hash })

    await expect(detailPanel.getByText('下载门禁：privacy_ack_required')).toHaveCount(0)
    await expect(detailPanel.getByRole('button', { name: '下载 manifest.json' })).toBeVisible()
    await expect(detailPanel.getByRole('button', { name: '下载图片证据 CSV' })).toBeVisible()
    const ackedDetail = await api(page, 'GET', `/builds/${buildID}`) as { download_gate: { allowed: boolean; reason: string; report_hash?: string } }
    expect(ackedDetail.download_gate).toMatchObject({ allowed: true, reason: 'acknowledged', report_hash: privacy.report_hash })

    // Electron 内点击「下载 manifest.json」→ 响应 200、附件头、X-Content-SHA256 与响应体一致；清单字段与隐私报告/证据 CSV 对齐。
    const manifestPromise = native.waitForResponse(response => response.url().endsWith(`/builds/${buildID}/manifest.json`) && response.request().method() === 'GET')
    await detailPanel.getByRole('button', { name: '下载 manifest.json' }).click()
    const manifestResponse = await manifestPromise
    expect(manifestResponse.status()).toBe(200)
    expect(manifestResponse.headers()['content-disposition'] ?? '').toContain('attachment')
    const manifestBytes = await manifestResponse.body()
    const manifestSHA = manifestResponse.headers()['x-content-sha256']
    expect(manifestSHA).toBe(createHash('sha256').update(manifestBytes).digest('hex'))
    const manifest = JSON.parse(manifestBytes.toString('utf8')) as {
      schema: string; build_id: string; work_id: string; source_hash: string; privacy_report_hash: string
      evidence_csv: { name: string; mime: string; bytes: number; sha256: string }
      artifacts: Array<{ kind: string; name: string; sha256: string; bytes: number }>
      privacy_report: { report_hash: string; warnings: number; findings: Array<{ severity: string; id: string }> }
    }
    expect(manifest.schema).toBe('ops.build-manifest/v1')
    expect(manifest.build_id).toBe(buildID)
    expect(manifest.work_id).toBe(work.id)
    expect(manifest.privacy_report_hash).toBe(privacy.report_hash)
    expect(manifest.privacy_report.report_hash).toBe(privacy.report_hash)
    expect(manifest.privacy_report.warnings).toBe(privacy.warnings)
    expect(manifest.evidence_csv).toMatchObject({ name: 'evidence.csv', mime: 'text/csv; charset=utf-8' })
    expect(manifest.evidence_csv.sha256).toMatch(/^[0-9a-f]{64}$/)
    expect(manifest.artifacts.some(item => item.kind === 'stable_html')).toBe(true)

    // Electron 内点击「下载图片证据 CSV」→ 200；再以 Electron 同源 fetch 读取原始字节核对 BOM、表头、字节数与 manifest.evidence_csv 哈希。
    const csvPromise = native.waitForResponse(response => response.url().endsWith(`/builds/${buildID}/evidence.csv`) && response.request().method() === 'GET')
    await detailPanel.getByRole('button', { name: '下载图片证据 CSV' }).click()
    const csvResponse = await csvPromise
    expect(csvResponse.status()).toBe(200)
    expect(csvResponse.headers()['content-disposition'] ?? '').toContain('attachment')
    const csvFetch = await native.evaluate(async (id) => {
      const response = await fetch(`/api/v1/builds/${id}/evidence.csv`, { credentials: 'include' })
      return { status: response.status, shaHeader: response.headers.get('X-Content-SHA256'), bytes: Array.from(new Uint8Array(await response.arrayBuffer())) }
    }, buildID)
    expect(csvFetch.status).toBe(200)
    const csvBytes = Buffer.from(csvFetch.bytes)
    expect(csvBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf]))).toBe(true)
    expect(csvBytes.length).toBe(manifest.evidence_csv.bytes)
    expect(createHash('sha256').update(csvBytes).digest('hex')).toBe(manifest.evidence_csv.sha256)
    expect(csvFetch.shaHeader).toBe(manifest.evidence_csv.sha256)
    expect(csvBytes.toString('utf8')).toMatch(/^\uFEFFindex,role,section_id/)
  } finally {
    await closeElectron(app, profile, tag)
  }
})