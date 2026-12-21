import { expect, test, type Page } from '@playwright/test'
import { api, registerAccount } from './support'

// B-03 / UB-03-3：正式下载用户旅程（桌面渲染器形态）。
// 前置 B-02 双条件门禁：flag cx_formal_downloads（env OPS_CX_FORMAL_DOWNLOADS=1）+ 扫描器健康。
// 接线请求：playwright.config.ts webServer.env 需由 UINT-W2 加入 OPS_CX_FORMAL_DOWNLOADS=1；
// flag 尚未登记 agent_workbenchFeatureNames / G-02 基线（UINT 收口项，本工单不登记）。
// flag 未注入时本用例 skip，不伪造 built 结果。
// 四类产物（stable_html / long_image / xhs_cards ZIP / cover_images ZIP）的服务端旅程 +
// 逐条打开校验见 server/internal/app/cx_artifact_journey_open_test.go。

const formalDownloadsEnabled = process.env.OPS_CX_FORMAL_DOWNLOADS === '1'

interface ManifestArtifact {
  id: string
  kind: string
  name: string
  mime: string
  bytes: number
  sha256: string
  downloadable?: boolean
}

async function fetchArtifactBytes(page: Page, buildID: string, id: string): Promise<Buffer> {
  const response = await page.request.fetch(`/api/v1/builds/${buildID}/artifacts/${id}`)
  expect(response.status(), `下载产物 ${id}`).toBe(200)
  return Buffer.from(await response.body())
}

async function sha256Hex(buffer: Buffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function assertPngOpen(buffer: Buffer, wantWidth: number) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  expect(buffer.subarray(0, 8).equals(signature), 'PNG 签名无效').toBe(true)
  expect(buffer.readUInt32BE(16), 'PNG 宽度').toBe(wantWidth)
  expect(buffer.readUInt32BE(20), 'PNG 高度').toBeGreaterThan(0)
}

function assertHtmlOpen(buffer: Buffer, sectionID: string) {
  const text = buffer.toString('utf8')
  expect(text, 'HTML 缺少根节点').toContain('<html')
  expect(text, 'HTML 未包含冻结段落').toContain(sectionID)
}

test('UB-03 正式下载旅程：稳定 HTML 与长图逐一下载并打开校验', async ({ page, baseURL }) => {
  test.skip(!formalDownloadsEnabled, 'OPS_CX_FORMAL_DOWNLOADS=1 未注入（UINT-W2 接线项）')
  test.setTimeout(120_000)
  const origin = baseURL ?? 'http://127.0.0.1:5287'
  const account = await registerAccount(page, '长图文', 'wechat_mp', undefined, origin)

  const work = await api(page, 'POST', `/accounts/${account.id}/works`, { title: 'UB-03 正式下载旅程' }) as { id: string; revision: number }
  const viewed = await api(page, 'PATCH', `/works/${work.id}`, {
    viewpoint: '正式下载旅程验收：稳定 HTML 与长图逐一下载并打开。', base_revision: work.revision,
  }) as { revision: number }
  const outlined = await api(page, 'PUT', `/works/${work.id}/outline`, {
    confirm: true, base_revision: viewed.revision,
    items: [{ heading: '固定段落', key_point: '校验冻结来源与产物打开', material_ids: [] }],
  }) as { sections: Array<{ id: string; revision: number }> }
  const section = outlined.sections[0]
  await api(page, 'PATCH', `/sections/${section.id}`, { content_md: '固定快照中的正文。', base_revision: section.revision })

  await page.goto(`${origin}/works/${work.id}`)
  await page.evaluate(() => {
    Object.defineProperty(window, 'opsDesktopUI', {
      configurable: true,
      value: {
        captureLongImage: async (buildId: string) => {
          const sourceHash = document.getElementById('ops-cx-long-image-source')?.getAttribute('data-source-hash') || ''
          const canvas = document.createElement('canvas')
          canvas.width = 780
          canvas.height = 2
          const ctx = canvas.getContext('2d')!
          ctx.fillStyle = '#ffffff'
          ctx.fillRect(0, 0, canvas.width, canvas.height)
          ctx.fillStyle = '#000000'
          ctx.fillRect(390, 1, 1, 1)
          const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error('PNG encode failed')), 'image/png'))
          return {
            ok: true as const, buildId, sourceHash, png: new Uint8Array(await blob.arrayBuffer()),
            width: 780, height: 2, heightCss: 1, dpr: 2, viewportWidth: 390, viewportHeight: 844, segments: 1,
            captureEngine: 'chromium-cdp' as const, captureEngineVersion: 'mock-electron',
            captureCheckScope: 'font_ready,image_decode,layout_stable_2_frames,segment_png_decode,final_png_dimensions,non_uniform_pixels',
            capturedAt: new Date().toISOString(), fontFamily: 'Arial, sans-serif',
          }
        },
      },
    })
  })

  const panel = page.getByTestId('work-build-panel')
  await expect(panel).toBeVisible()
  await panel.getByRole('checkbox', { name: '离线稳定版 HTML' }).check()
  await panel.getByRole('checkbox', { name: '390px 真实长图（仅桌面）' }).check()
  const completion = page.waitForResponse((response) => response.url().includes('/complete') && response.request().method() === 'POST')
  await panel.getByRole('button', { name: '生成校验报告', exact: true }).click()
  const completed = await completion
  expect(completed.status(), await completed.text()).toBe(200)
  expect(await completed.text()).toContain('"status":"built"')

  const builds = await api(page, 'GET', `/works/${work.id}/builds?limit=8`) as { items: Array<{ id: string; status: string }> }
  expect(builds.items[0]).toMatchObject({ status: 'built' })
  const detail = await api(page, 'GET', `/builds/${builds.items[0].id}`) as {
    artifacts: ManifestArtifact[]
    download_gate: { allowed: boolean; reason: string }
  }
  expect(detail.download_gate.allowed).toBe(true)
  expect(detail.artifacts.some((item) => item.kind === 'stable_html')).toBe(true)
  expect(detail.artifacts.some((item) => item.kind === 'png')).toBe(true)

  for (const artifact of detail.artifacts) {
    expect(artifact.bytes).toBeGreaterThan(0)
    expect(artifact.sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(artifact.downloadable ?? true).toBe(true)
    const bytes = await fetchArtifactBytes(page, builds.items[0].id, artifact.id)
    expect(bytes.length).toBe(artifact.bytes)
    expect(await sha256Hex(bytes)).toBe(artifact.sha256)
    if (artifact.kind === 'stable_html') assertHtmlOpen(bytes, section.id)
    else if (artifact.kind === 'png') assertPngOpen(bytes, 780)
  }
})
