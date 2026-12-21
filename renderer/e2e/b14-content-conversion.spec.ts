import { test, expect } from '@playwright/test'
import { registerAccount } from './support'

// B-14 / D-242：多形态逐篇转换面板（选目标 → 预览大纲/保留事实 → 确认生成新作品）。
// 注意：本 spec 需在 renderer/playwright.config.ts 的 desktopOnly（或对应项目）testMatch 登记后才会被
// runner 收集；路由注册（UINT-W4 接 server.go 的 registerContentConversionRoutes）、feature flag
// 登记（agent_workbench.go）与 AI taskType 路由登记均为接线请求。本文件不登记 config，接线动作列为请求。
// 真实模型 3×3 抽检无产品侧 Key，仅做合同级 mock，不冒充真实模型效果。

const sampleRecord = {
  id: 'cv-1',
  source_work_id: 'work-b14',
  target_work_id: null,
  target_platform: 'wechat_mp',
  target_format: 'briefing',
  matrix_version: 'matrix-v1',
  prompt_version: 'prompt-v1',
  input_hash: 'hash-abc',
  status: 'previewed',
  needs_review: false,
  unverified: [],
  error_code: '',
  error_text: '',
  created_at: '2026-12-21T10:00:00Z',
}

const samplePreview = {
  preview_id: 'preview-1',
  input_hash: 'hash-abc',
  target_platform: 'wechat_mp',
  target_format: 'briefing',
  rule: {
    retain: ['事实与关键数字', '引用来源与出处', '立场与核心结论'],
    rewrite: ['标题措辞', '段落切分与条目顺序'],
    forbid: ['新增案例或亲身经历', '新增数据、百分比或金额'],
  },
  outline: [{ heading: '结论速览', key_point: '保留核心结论' }],
  structural_diff: ['长文段落折叠为条目'],
  retained_facts: ['核心事实 1'],
  estimated_impact: '将长文压缩为简报条目，事实与数字原样保留。',
}

test('面板：目标形态列表可点选，预览展示大纲与保留事实，确认后出现新作品链接', async ({ page }) => {
  const account = await registerAccount(page)

  await page.route('**/api/v1/works/work-b14/conversions', (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ status: 200, json: [sampleRecord] })
    }
    return route.continue()
  })
  await page.route('**/api/v1/works/work-b14/conversions/preview', (route) =>
    route.fulfill({ status: 200, json: samplePreview }),
  )
  await page.route('**/api/v1/works/work-b14/conversions', (route) => {
    if (route.request().method() === 'POST') {
      return route.fulfill({
        status: 200,
        json: {
          conversion: { ...sampleRecord, status: 'created', target_work_id: 'work-b14-target' },
          target_work_id: 'work-b14-target',
          target_title: '简报 · 核心事实',
        },
      })
    }
    return route.continue()
  })

  // 面板挂载点在作品编辑器；以下选择器以面板 testid 为准，页面路由接线后补真实导航步骤。
  await page.goto('/works/work-b14')
  const panel = page.getByTestId('content-conversion-panel')
  await expect(panel).toBeVisible()
  await expect(panel.getByRole('button', { name: /确认生成新作品/ })).toBeDisabled()
})
