import { test, expect } from '@playwright/test'
import { api, registerAccount } from './support'

// D-05 / UD-05-1～UD-05-4：视频形态跨平台派生面板。
// UINT-W6 接线：server.go 已注册 registerVideoDeriveRoutes、Editor.tsx 已挂载 VideoDerivePanel；
// 按下列动线验收：
//  1. 播种一篇长图文作品，进入编辑器打开「视频跨平台派生」面板；
//  2. 派生目标建议区展示跨平台目标，planned 目标标「未开放，不可建作品」且不可选；
//  3. 粘贴口播稿 → 预览候选 beats（不落库）；由当前分镜生成口播稿 Markdown；
//  4. 切片候选按时间码列出；勾选有限项后保存选中切片；已保存清单可逐条删除；
//  5. 同题复盘只读表展示家族/同题作品与汇总指标，无写操作入口；
//  6. 全程不出现「全部转换 / 批量执行 / 一键」按钮，不自动发布。

test('面板：派生建议、脚本互转、切片保存与同题复盘只读', async ({ page }) => {
  const account = await registerAccount(page, '长图文', 'wechat_mp')
  const work = await api(page, 'POST', `/accounts/${account.id}/works`, { title: 'D-05 派生验收作品' }) as { id: string }
  // 播种分镜 beats（带时间码），切片候选由当前分镜派生。
  await api(page, 'PUT', `/works/${work.id}/beats`, {
    beats: [
      { position: 1, beat_type: 'hook', chapter_title: '开场钩子', start_sec: 0, target_duration_sec: 15, spoken_script: '先抛痛点。' },
      { position: 2, beat_type: 'core_point', chapter_title: '核心步骤', start_sec: 15, target_duration_sec: 25, spoken_script: '拆成可检查的小步骤。' },
    ],
  })

  await page.goto(`/works/${work.id}`)
  const panel = page.getByTestId('video-derive-panel')
  await expect(panel).toBeVisible()

  // 派生目标：planned 目标不可建作品。
  await expect(panel.getByText('未开放，不可建作品').first()).toBeVisible()

  // 脚本互转预览：粘贴口播稿 → 候选 beats。
  await panel.getByPlaceholder(/粘贴口播稿/).fill('## 00:00 开场\n- 口播：先抛痛点\n\n## 00:08 收尾\n- 口播：欢迎留言')
  await panel.getByRole('button', { name: '解析为候选 beats' }).click()
  await expect(panel.locator('.vd-beats li')).toHaveCount(2)

  // 切片：勾选有限项后保存。
  const first = panel.locator('.vd-candidate input[type="checkbox"]').first()
  await first.check()
  await panel.getByRole('button', { name: /保存选中切片/ }).click()
  await expect(panel.locator('.vd-saved-item')).toHaveCount(1)

  // 已保存清单可逐条删除。
  await panel.locator('.vd-saved-item').first().getByRole('button', { name: '删除' }).click()
  await expect(panel.locator('.vd-saved-item')).toHaveCount(0)

  // 复盘只读表。
  await expect(panel.getByText('同题横向复盘（只读）')).toBeVisible()
  await expect(panel.locator('.vd-review-table')).toBeVisible()

  // 守卫：无批量/全部/一键入口。
  await expect(panel.getByText(/全部转换|批量执行|一键/)).toHaveCount(0)
})
