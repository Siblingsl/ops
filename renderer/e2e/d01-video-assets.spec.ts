import { expect, test } from '@playwright/test'
import { api, registerAccount } from './support'

// D-01 / UD-01-1～UD-01-5：视频资产底座本地旅程（媒体资产登记、规格预检、双封面安全区、移除）。
// 说明：视频平台当前在注册表中为 planned，界面不能直接创建视频形态作品；本用例通过拦截作品详情
// 注入视频形态响应，使已挂载的媒体资产面板可达，后端资产 CRUD 仍走真实本地 API。只验证本地能力，
// 不表示视频号/B 站/YouTube 等平台已开放或真实平台渲染已验证。
test('D-01 媒体资产本地登记、预检、双封面安全区与移除旅程', async ({ page }) => {
  const account = await registerAccount(page)
  const work = await api(page, 'POST', `/accounts/${account.id}/works`, { title: 'D-01 本地视频资产旅程' }) as { id: string }
  await page.route(`**/api/v1/works/${work.id}`, async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const data = await (await route.fetch()).json() as Record<string, unknown>
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...data, platform: 'bilibili', content_format: 'long_video', format_family: 'video' }) })
  })

  await page.goto(`/works/${work.id}`)
  const panel = page.getByTestId('video-assets-panel')
  await expect(panel).toBeVisible()
  await expect(panel.getByText('暂无媒体资产', { exact: true })).toBeVisible()
  // 浏览器环境无桌面本机导入桥：入口禁用并如实提示，不伪造导入结果。
  await expect(panel.getByText('本机文件选择与探测仅桌面客户端提供', { exact: false })).toBeVisible()
  await expect(panel.getByRole('button', { name: '导入本机视频', exact: true })).toBeDisabled()

  const base = `/works/${work.id}/media-assets`
  const video = await api(page, 'POST', base, {
    role: 'primary_video', storage_mode: 'desktop_local', local_path_hash: 'local-hash-d01', file_name: 'd01-demo.mp4', mime: 'video/mp4',
    container: 'mp4', video_codec: 'h264', file_bytes: 1048576, sha256: 'a'.repeat(64), duration_ms: 60000,
    width: 1080, height: 1920, fps: 30, bitrate_kbps: 2400,
  }) as { asset: { id: string; spec_check: { passed: boolean } } }
  expect(video.asset.spec_check.passed).toBe(true)
  const portrait = await api(page, 'POST', base, {
    role: 'cover_portrait', storage_mode: 'desktop_local', local_path_hash: 'local-cover-portrait', file_name: 'cover-portrait.jpg', mime: 'image/jpeg',
    width: 1080, height: 1440, sha256: 'b'.repeat(64),
  }) as { asset: { id: string } }
  await api(page, 'POST', base, {
    role: 'cover_landscape', storage_mode: 'desktop_local', local_path_hash: 'local-cover-landscape', file_name: 'cover-landscape.jpg', mime: 'image/jpeg',
    width: 1600, height: 900, sha256: 'c'.repeat(64),
  })
  await api(page, 'POST', base, {
    role: 'subtitle_track', storage_mode: 'inline_text', language_code: 'zh-CN', file_name: 'zh.vtt', mime: 'text/vtt',
    subtitle_content: 'WEBVTT\n\n00:00.000 --> 00:01.000\nD-01 字幕轨',
  })

  await page.reload()
  await expect(panel).toBeVisible()
  const videoCard = panel.getByTestId('media-asset-primary_video')
  await expect(videoCard).toContainText('主视频')
  await expect(videoCard).toContainText('本机')
  await expect(videoCard).toContainText('规格通过')
  await expect(videoCard).toContainText('d01-demo.mp4')
  await expect(videoCard).toContainText('1080×1920 · 1:00 · h264')
  await expect(panel.getByTestId('media-asset-cover_portrait')).toContainText('竖版封面')
  await expect(panel.getByTestId('media-asset-cover_portrait').getByTestId('cover-safe-area-3:4')).toBeVisible()
  await expect(panel.getByTestId('media-asset-cover_landscape')).toContainText('横版封面')
  await expect(panel.getByTestId('media-asset-cover_landscape').getByTestId('cover-safe-area-16:9')).toBeVisible()
  await expect(panel.getByTestId('media-asset-subtitle_track')).toContainText('字幕轨')
  await expect(panel.getByTestId('media-asset-subtitle_track')).toContainText('内联文本')

  // 移除登记：仅删除资产记录，不影响作品与其它角色。
  const removed = page.waitForResponse((response) =>
    response.url().endsWith(`/api/v1${base}/${video.asset.id}`) && response.request().method() === 'DELETE')
  await videoCard.getByRole('button', { name: '移除登记', exact: true }).click()
  expect((await removed).status()).toBe(200)
  await expect(panel.getByTestId('media-asset-primary_video')).toHaveCount(0)
  await expect(panel.getByTestId('media-asset-cover_portrait')).toBeVisible()
  const removedPortrait = page.waitForResponse((response) =>
    response.url().endsWith(`/api/v1${base}/${portrait.asset.id}`) && response.request().method() === 'DELETE')
  await panel.getByTestId('media-asset-cover_portrait').getByRole('button', { name: '移除登记', exact: true }).click()
  expect((await removedPortrait).status()).toBe(200)
  await expect(panel.getByTestId('media-asset-cover_portrait')).toHaveCount(0)
  const list = await api(page, 'GET', base) as { assets: Array<{ role: string }> }
  expect(list.assets.map((asset) => asset.role).sort()).toEqual(['cover_landscape', 'subtitle_track'])
})