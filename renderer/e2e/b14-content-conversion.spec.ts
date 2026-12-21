import { test, expect } from '@playwright/test'
import { api, registerAccount } from './support'

// B-14 / D-242：多形态逐篇转换面板（选目标 → 预览大纲与保留事实 → 确认生成新作品）。
// 口径：逐篇显式确认，预览不写作品；面板随后端 content_conversion flag 关闭时整体隐藏。
// 本用例播种真实长图文作品后进入编辑器；转换记录 / 预览 / 提交响应按契约 mock，不冒充真实模型效果。

const samplePreview = {
  preview_id: 'conv-preview-b14',
  input_hash: 'h2-b14',
  target_platform: 'wechat_mp',
  target_format: 'briefing',
  rule: {
    retain: ['事实与关键数字', '引用来源与出处', '立场与核心结论'],
    rewrite: ['标题措辞', '段落切分与条目顺序', '篇幅与条目数量'],
    forbid: ['新增案例或亲身经历', '新增数据、百分比或金额', '新增引语、人物或机构'],
  },
  outline: [
    { heading: '先准备材料', key_point: '列出要用到的材料，避免中途反复寻找。' },
    { heading: '设定顺序', key_point: '先安排依赖关系，再开始执行各个步骤。' },
  ],
  structural_diff: ['长图文段落压缩为简报条目'],
  retained_facts: ['阅读 300', '收藏 12'],
  estimated_impact: '篇幅与条目数量按简报口径压缩，事实与关键数字保留。',
}

const sampleResult = {
  conversion: {
    id: 'conv-b14-1',
    source_work_id: '',
    target_work_id: 'new-work-b14',
    target_platform: 'wechat_mp',
    target_format: 'briefing',
    matrix_version: 'matrix-v1',
    prompt_version: 'prompt-v1',
    input_hash: 'h2-b14',
    status: 'created',
    needs_review: false,
    unverified: [],
    error_code: '',
    error_text: '',
    created_at: '2026-12-21T10:30:00Z',
  },
  target_work_id: 'new-work-b14',
  target_title: 'B14 公众号简报版本',
}

test('面板：目标形态列表可点选，预览展示大纲与保留事实，确认后出现新作品链接', async ({ page }) => {
  const account = await registerAccount(page, '长图文', 'wechat_mp')
  const work = await api(page, 'POST', `/accounts/${account.id}/works`, { title: 'B14 转换验收作品' }) as { id: string; revision: number }
  await api(page, 'PATCH', `/works/${work.id}`, { viewpoint: '把要做的事情拆成可检查的小步骤', base_revision: work.revision })
  const current = await api(page, 'GET', `/works/${work.id}`) as { revision: number }
  const outlined = await api(page, 'PUT', `/works/${work.id}/outline`, {
    confirm: true,
    base_revision: current.revision,
    items: [{ heading: '先准备材料', key_point: '列出要用到的材料，避免中途反复寻找。', material_ids: [] }],
  }) as { sections: Array<{ id: string; revision: number }> }
  await api(page, 'PATCH', `/sections/${outlined.sections[0].id}`, {
    content_md: '先列出要用到的材料，确认是否齐全。第一步完成后再确认材料数量。',
    base_revision: outlined.sections[0].revision,
  })

  await page.route(`**/api/v1/works/${work.id}/conversions`, (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ status: 200, json: [] })
    return route.fulfill({ status: 200, json: sampleResult })
  })
  await page.route(`**/api/v1/works/${work.id}/conversions/preview`, (route) =>
    route.fulfill({ status: 200, json: samplePreview }))

  await page.goto(`/works/${work.id}`)
  const panel = page.getByTestId('content-conversion-panel')
  await expect(panel).toBeVisible()

  // 目标形态列表可见；公众号 · 资讯简报是 allowed 目标，可点选。
  const target = panel.locator('button.conv-target', { hasText: '简报' })
  await expect(target).toBeVisible()
  await expect(target).toBeEnabled()

  // 点选目标后预览大纲与保留事实清单。
  await target.click()
  await expect(panel.getByText('大纲预览')).toBeVisible()
  await expect(panel.getByText('保留事实清单')).toBeVisible()
  await expect(panel.getByText('阅读 300')).toBeVisible()

  const confirm = panel.getByRole('button', { name: /确认生成新作品/ })
  await expect(confirm).toBeEnabled()

  // 逐篇确认后生成新作品，结果区出现新作品链接。
  const submit = page.waitForRequest((request) =>
    request.url().endsWith(`/api/v1/works/${work.id}/conversions`) && request.method() === 'POST')
  await confirm.click()
  await submit
  await expect(panel.getByRole('link', { name: sampleResult.target_title })).toBeVisible()
})
