import { expect, test, type Page } from '@playwright/test'
import { api, registerAccount } from './support'

// REF41 C3-A6（桌面工作台）：OPT-S03 收敛后，桌面 BuildPanel 只暴露三个核心交付目标，
// PPTX/DOCX 与模板版本提示块不再回到界面。Office 渲染链路的端到端覆盖仍在
// server/internal/app/cx_office_export_test.go，这里锁死“冻结不可回退”。
const TITLE = 'C3 桌面 Office 导出验收'

async function useDesktopPresentation(page: Page) {
  await page.addInitScript(() => {
    const apply = () => {
      document.documentElement.dataset.presentation = 'ops-creative-desktop'
      document.documentElement.dataset.theme = 'light'
      document.documentElement.dataset.reducedMotion = 'soft'
    }
    if (document.documentElement) apply()
    else document.addEventListener('DOMContentLoaded', apply, { once: true })
  })
}

async function officeWork(page: Page, accountID: string) {
  const work = await api(page, 'POST', `/accounts/${accountID}/works`, { title: TITLE, content_format: 'long_article' }) as { id: string; revision: number }
  const viewed = await api(page, 'PATCH', `/works/${work.id}`, {
    viewpoint: '桌面构建面板只生成核心交付目标，历史 Office 产物仍按原记录回读。',
    base_revision: work.revision,
  }) as { revision: number }
  const outlined = await api(page, 'PUT', `/works/${work.id}/outline`, {
    confirm: true,
    base_revision: viewed.revision,
    items: [
      { heading: '桌面导出', key_point: '核心交付目标', material_ids: [] },
      { heading: '下载验收', key_point: '文件名与 SHA256', material_ids: [] },
    ],
  }) as { sections: Array<{ id: string; revision: number }> }
  for (const [index, section] of outlined.sections.entries()) {
    await api(page, 'PATCH', `/sections/${section.id}`, {
      content_md: index === 0
        ? '桌面端只勾选公众号预览、离线稳定版与长图三个核心目标。'
        : '下载 helper 使用服务端文件名，并显示大小和 SHA256 前 12 位。',
      base_revision: section.revision,
    })
  }
  return await api(page, 'GET', `/works/${work.id}`) as { id: string; revision: number; title: string }
}

test('C3 桌面导出面板收敛为三个核心目标且 Office 冻结项不可见', async ({ page, baseURL }) => {
  test.setTimeout(120_000)
  const origin = baseURL ?? 'http://127.0.0.1:5287'
  const account = await registerAccount(page, '长图文', 'wechat_mp', undefined, origin)
  const work = await officeWork(page, account.id)
  await useDesktopPresentation(page)
  await page.goto(`${origin}/works/${work.id}`)
  await expect(page.getByTestId('desktop-editor-layout')).toBeVisible()

  const panel = page.getByTestId('work-build-panel')
  await expect(panel).toBeVisible()
  for (const name of ['公众号预览 HTML', '离线稳定版 HTML', '390px 真实长图（仅桌面）']) {
    await expect(panel.getByRole('checkbox', { name })).toBeVisible()
  }
  await expect(panel.getByRole('checkbox', { name: 'PPTX 演示文稿' })).toHaveCount(0)
  await expect(panel.getByRole('checkbox', { name: 'DOCX 文档' })).toHaveCount(0)
  await expect(panel.getByTestId('office-export-template-version')).toHaveCount(0)
  await expect(panel.getByTestId('office-export-deterministic-note')).toHaveCount(0)

  await panel.getByRole('checkbox', { name: '离线稳定版 HTML' }).check()
  const completion = page.waitForResponse(response => response.url().includes('/complete') && response.request().method() === 'POST')
  await panel.getByRole('button', { name: '生成校验报告', exact: true }).click()
  const completed = await completion
  expect(completed.status(), await completed.text()).toBe(200)

  const builds = await api(page, 'GET', `/works/${work.id}/builds?limit=8`) as { items: Array<{ id: string; status: string }> }
  expect(builds.items[0]).toMatchObject({ status: 'built' })
  const build = await api(page, 'GET', `/builds/${builds.items[0].id}`) as {
    artifacts: Array<{ kind: string; name: string; bytes: number; sha256: string; downloadable: boolean }>
    download_gate: { allowed: boolean }
  }
  const kinds = build.artifacts.map(item => item.kind)
  expect(kinds).toContain('html')
  expect(kinds).toContain('stable_html')
  // 长图只在真实 Electron 客户端渲染，Chromium 形态在这里只验证核心 HTML 链路。
  expect(kinds).not.toContain('pptx')
  expect(kinds).not.toContain('docx')
  expect(build.download_gate.allowed).toBe(true)
  for (const artifact of build.artifacts) {
    expect(artifact.name.length).toBeGreaterThan(0)
    expect(artifact.bytes).toBeGreaterThan(0)
    expect(artifact.sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(artifact.downloadable).toBe(true)
  }
})
