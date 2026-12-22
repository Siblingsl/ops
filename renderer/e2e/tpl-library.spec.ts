import { expect, test } from '@playwright/test'
import { api, registerAccount } from './support'

// B-07 / UB-07-5/6：创作模板库 E2E。
// 覆盖：标签筛选、复制另存、历史版本查看、按画像推荐（只读建议）。
// 前置条件（由 UINT-W2 接线，见最终报告「接线请求清单」）：
//   1) 后端在 server.go 鉴权组注册 registerCreationTemplateEnhanceRoutes；
//   2) 前端 settings-registry 增加 /settings/templates 条目并在 App.tsx 路由渲染 Templates 页面。
// 未完成接线前，本用例无法在运行应用中导航到模板库；用例按计划路由与 data-testid 编写。

test('B-07 模板库：标签筛选、复制另存、版本查看与推荐区', async ({ page }) => {
  test.skip(process.env.OPS_E2E_TPL_LIBRARY !== '1', '模板库路由与后端接线完成后再启用（OPS_E2E_TPL_LIBRARY=1）')
  const account = await registerAccount(page, '长图文', 'wechat_mp', `tpl-library-${Date.now()}`)

  // 播种一个带标签的工作区模板，便于断言筛选与复制。
  const seeded = await api(page, 'POST', '/creation-templates', {
    platform: 'wechat_mp',
    content_format: 'long_article',
    name: 'E2E 模板',
    structure: [{ heading: '观点' }, { heading: '论据' }],
    prompt_addon: '保留本地例子。',
    section_min: 3,
    section_max: 6,
    tone: '平实',
    tags: ['观点', '清单'],
  }) as { id: string; revision: number; tags: string[] }

  await page.goto('/settings/templates')
  await expect(page.getByTestId('tpl-library')).toBeVisible()

  // 标签筛选：点「清单」只保留含该标签的卡片。
  const chip = page.getByTestId('tpl-filter-chip').filter({ hasText: '清单' })
  await expect(chip).toBeVisible()
  await chip.click()
  const cards = page.getByTestId('tpl-template-card')
  await expect(cards.first()).toBeVisible()

  // 复制另存：生成独立「副本」卡片，不复制运行时数据。
  const firstCard = cards.first()
  await firstCard.getByRole('button', { name: '复制', exact: true }).click()
  await expect(page.getByText('已复制为「E2E 模板 副本」').first()).toBeVisible()

  // 版本查看：详情面板展示历史版本快照。
  await firstCard.getByRole('button', { name: '版本', exact: true }).click()
  const detail = page.getByTestId('tpl-detail-panel')
  await expect(detail).toBeVisible()
  await expect(detail.getByText(`v${seeded.revision}`).first()).toBeVisible()

  // 推荐区：按账号画像返回打分建议，仅展示不自动套用。
  const recommend = page.getByTestId('tpl-recommended-list')
  await expect(recommend).toBeAttached()
})
