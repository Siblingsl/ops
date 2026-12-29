// AI-29（B07a，docs/53 §4.23、§6.3 Q7=A / D-279；docs/52 §4.2、§4.9 第 2 条、§5.2 B07、§5.4、§5.5 去重风险行）：
// 每日 token 上限唯一编辑位置去重守卫。
//
// 已拍板口径（Q7=A）：唯一可编辑表单保留在 /settings/budget 的
// renderer/pages/settings/DesktopPanels.tsx::BudgetSettings；AI 接入高级区
// ai-access/LimitCard.tsx（AI-25）只做只读摘要 + 跳转；Usage.tsx 仅只读进度与链接。
//
// 本文件全部为静态/结构断言（源码扫描 + 路由/契约字符串），不挂载组件、不发请求：
// 1) 全 renderer/pages 扫描：ai_limit 写表单/上限状态编辑只出现在 DesktopPanels.tsx；
// 2) LimitCard 无 Input/Switch/put，保留 GET ['settings'] 摘要与 /settings/budget 跳转；
// 3) BudgetSettings 旧路径、稳定定位（label/按钮/标题）、PUT 契约、queryKey 与保存失效保留；
// 4) 非 owner 只读 Notice 与 roleReadOnlyHint 体系保留（含 AI-25 高级区用法）；
// 5) F-24/F-25/F-26/F-49 相关既有设置/用量行为锚点未被本次去重改动破坏。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const here = path.dirname(fileURLToPath(import.meta.url))
const rendererRoot = path.resolve(here, '..')
const repoRoot = path.resolve(rendererRoot, '..')

const readRenderer = (rel) => fs.readFileSync(path.join(rendererRoot, rel), 'utf8')
const readRepo = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8')

function walkFiles(dir, exts) {
  const out = []
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.git')) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkFiles(full, exts))
    else if (exts.includes(path.extname(entry.name))) out.push(full)
  }
  return out
}

const pagesDir = path.join(rendererRoot, 'pages')
const pageFiles = walkFiles(pagesDir, ['.ts', '.tsx']).map((full) => ({
  abs: full,
  rel: path.relative(rendererRoot, full).split(path.sep).join('/'),
  src: fs.readFileSync(full, 'utf8'),
}))

const desktopPanels = readRenderer('pages/settings/DesktopPanels.tsx')
const limitCard = readRenderer('pages/settings/ai-access/LimitCard.tsx')
const usage = readRenderer('pages/settings/Usage.tsx')
const advancedSettings = readRenderer('pages/settings/ai-access/AdvancedSettings.tsx')
const samplingCard = readRenderer('pages/settings/ai-access/SamplingCard.tsx')
const weeklyDraftCard = readRenderer('pages/settings/ai-access/WeeklyDraftCard.tsx')
const settingsContent = readRenderer('layout/DesktopSettingsContent.tsx')
const settingsRegistry = readRenderer('lib/settings-registry.ts')
const ui = readRenderer('components/ui.tsx')

// 写 /settings 且载荷含 ai_limit（允许换行/空白与对象内其它键）。
const PUT_SETTINGS_AI_LIMIT = /put\(\s*['"]\/settings['"]\s*,\s*\{[^}]*ai_limit/s
// 上限本地状态编辑（setLimit + daily_tokens 同时出现，排除纯只读摘要/类型声明）。
const LIMIT_STATE_EDITOR = /setLimit\s*\(/

// ===========================================================================
// 1. 全 renderer/pages：ai_limit 可编辑表单唯一位置
// ===========================================================================
test('AI-29/Q7=A：全 renderer/pages 中 PUT /settings ai_limit 写表单只在 DesktopPanels.tsx', () => {
  const writers = pageFiles.filter((f) => PUT_SETTINGS_AI_LIMIT.test(f.src)).map((f) => f.rel)
  assert.deepEqual(
    writers,
    ['pages/settings/DesktopPanels.tsx'],
    `ai_limit 写表单必须唯一位于 DesktopPanels.tsx，实际：${writers.join(', ')}`,
  )
})

test('AI-29/Q7=A：上限本地状态编辑器（setLimit）只在 DesktopPanels.tsx，无第二套重复控件', () => {
  const editors = pageFiles
    .filter((f) => LIMIT_STATE_EDITOR.test(f.src) && /daily_tokens/.test(f.src))
    .map((f) => f.rel)
  assert.deepEqual(editors, ['pages/settings/DesktopPanels.tsx'])

  // 旧「启用每日 token 上限」开关在整个 pages 目录只允许出现一次（BudgetSettings）。
  const switchLabelFiles = pageFiles.filter((f) => f.src.includes('启用每日 token 上限')).map((f) => f.rel)
  assert.deepEqual(switchLabelFiles, ['pages/settings/DesktopPanels.tsx'])

  // 任何页面都不得再出现第二个「保存每日上限」按钮。
  const saveButtonFiles = pageFiles.filter((f) => f.src.includes('保存每日上限')).map((f) => f.rel)
  assert.deepEqual(saveButtonFiles, ['pages/settings/DesktopPanels.tsx'])
})

test('AI-29/Q7=A：其余引用 ai_limit 的页面仅只读展示（Dashboard/Security/LimitCard 等不得写上限）', () => {
  const aiLimitFiles = pageFiles.filter((f) => /ai_limit/.test(f.src)).map((f) => f.rel).sort()
  assert.ok(aiLimitFiles.includes('pages/settings/DesktopPanels.tsx'))
  assert.ok(aiLimitFiles.includes('pages/settings/ai-access/LimitCard.tsx'))
  for (const rel of aiLimitFiles) {
    if (rel === 'pages/settings/DesktopPanels.tsx') continue
    const src = pageFiles.find((f) => f.rel === rel).src
    assert.ok(!PUT_SETTINGS_AI_LIMIT.test(src), `${rel} 不得 PUT ai_limit`)
    assert.ok(!LIMIT_STATE_EDITOR.test(src), `${rel} 不得持有上限编辑状态 setLimit`)
  }
  // 已知只读引用点仍然存在（防止误删展示能力，F-25 摘要/入口不丢失）。
  assert.ok(aiLimitFiles.includes('pages/Dashboard.tsx'), 'Dashboard 今日 AI 用量只读统计应保留')
  assert.ok(aiLimitFiles.includes('pages/settings/Security.tsx'), 'Security 的 GET /settings 类型引用应保留')
})

// ===========================================================================
// 2. AI 接入 LimitCard（AI-25 产物）保持只读摘要 + 跳转
// ===========================================================================
test('AI-29：LimitCard 无 Input/Switch/put，保留 GET ai_limit 摘要、共用 queryKey 与 /settings/budget 跳转', () => {
  assert.ok(limitCard.includes('data-testid="ai-access-limit-card"'))
  assert.ok(limitCard.includes('data-testid="ai-access-limit-goto-budget"'))
  assert.ok(limitCard.includes('/settings/budget'), '必须跳转唯一编辑页 /settings/budget')
  assert.match(limitCard, /queryKey:\s*\[\s*'settings'\s*\]/, '必须与 BudgetSettings 共用 [settings] queryKey')
  assert.ok(limitCard.includes("get<{ ai_limit: AILimit }>('/settings')"), '保留 GET /settings 的 ai_limit 读取')
  assert.ok(!/<Input\b/.test(limitCard), 'LimitCard 不得出现可编辑 Input')
  assert.ok(!/<Switch\b/.test(limitCard), 'LimitCard 不得出现可编辑 Switch')
  assert.ok(!/\bput\s*\(/.test(limitCard), 'LimitCard 不得直接 PUT /settings')
  assert.match(limitCard, /import\s*\{\s*get\s*\}\s*from\s*'@\/lib\/api'/, '只允许导入 get')
  // 摘要文案与跳转按钮保留。
  assert.ok(limitCard.includes('当前每日上限为'))
  assert.ok(limitCard.includes('去 AI 用量与成本设置'))
})

// ===========================================================================
// 3. BudgetSettings 旧路径 / 稳定定位 / 保存契约保留
// ===========================================================================
test('AI-29：BudgetSettings 仍为 /settings/budget 唯一编辑表单，旧 label/按钮/标题与 PUT 契约不变', () => {
  assert.ok(desktopPanels.includes('export function BudgetSettings()'))
  // 旧 E2E（d126）与测试依赖的稳定可访问名/文案。
  assert.ok(desktopPanels.includes('title="AI 用量与成本"'), 'PageHeader 标题「AI 用量与成本」必须保留')
  assert.ok(desktopPanels.includes('label="启用每日 token 上限"'), '开关 aria-label 必须保留')
  assert.ok(desktopPanels.includes('label="每日上限（token）"'), '数字输入 label 必须保留')
  assert.ok(desktopPanels.includes('保存每日上限'), '保存按钮文案必须保留')
  assert.ok(desktopPanels.includes('每日上限已保存'), '保存成功 toast 必须保留')
  // 接口契约：键名/载荷/queryKey/失效刷新不变（不改 PUT /settings 与 ai_limit 键）。
  assert.ok(desktopPanels.includes("put('/settings', { ai_limit: limit })"))
  assert.match(desktopPanels, /queryKey:\s*\[\s*'settings'\s*\]/)
  assert.ok(desktopPanels.includes("qc.invalidateQueries({ queryKey: ['settings'] })"))
  assert.ok(desktopPanels.includes("qc.invalidateQueries({ queryKey: ['usage'] })"))
  // 校验与重置语义保留（最低 1,000 整数、次日重置说明）。
  assert.ok(desktopPanels.includes('min={1000}'))
  assert.ok(desktopPanels.includes('最低 1,000'))
})

test('AI-29：/settings/budget 路由与导航注册保留（DesktopSettingsContent + settings-registry）', () => {
  assert.ok(
    settingsContent.includes("import { BudgetSettings } from '@/pages/settings/DesktopPanels'"),
    'DesktopSettingsContent 必须继续导入 BudgetSettings',
  )
  assert.ok(
    settingsContent.includes('<Route path="budget" element={<BudgetSettings />} />'),
    '旧路由 /settings/budget 必须原样挂载 BudgetSettings',
  )
  assert.ok(settingsRegistry.includes("path: '/settings/budget'"), 'settings-registry 必须保留 /settings/budget 条目')
  assert.ok(settingsRegistry.includes("label: 'AI 用量与成本'"))
})

// ===========================================================================
// 4. 非 owner 只读 + roleReadOnlyHint 体系保留
// ===========================================================================
test('AI-29：BudgetSettings owner 门控与非 owner 只读 Notice 保留，保存控件只在 owner 分支', () => {
  assert.ok(desktopPanels.includes("const owner = me?.role === 'owner'"))
  const ownerBranchStart = desktopPanels.indexOf('{owner ?')
  const noticeStart = desktopPanels.indexOf(': <Notice>', ownerBranchStart)
  assert.ok(ownerBranchStart > 0 && noticeStart > ownerBranchStart, '必须存在 owner 三元分支与只读 Notice 回退')
  const ownerBranch = desktopPanels.slice(ownerBranchStart, noticeStart)
  assert.ok(ownerBranch.includes('保存每日上限'), 'owner 分支包含保存按钮')
  assert.ok(ownerBranch.includes('启用每日 token 上限'), 'owner 分支包含启用开关')
  assert.ok(ownerBranch.includes('每日上限（token）'), 'owner 分支包含数字输入')

  const noticeEnd = desktopPanels.indexOf('</Notice>', noticeStart)
  const noticeBranch = desktopPanels.slice(noticeStart, noticeEnd)
  assert.ok(noticeBranch.includes('每日上限仅所有者可修改'), '非 owner 只读说明文案必须保留')
  assert.ok(!noticeBranch.includes('保存每日上限'), '非 owner 分支不得渲染保存按钮')
  assert.ok(!noticeBranch.includes('<Switch'), '非 owner 分支不得渲染开关')
})

test('AI-29：roleReadOnlyHint 统一文案体系与 AI-25 高级区用法保留', () => {
  assert.ok(ui.includes("owner: '只有工作区所有者可以修改'"), 'ui.tsx roleReadOnlyHint.owner 必须保留')
  assert.ok(ui.includes("writer: '观察者只能查看，需要编辑者或所有者修改'"), 'ui.tsx roleReadOnlyHint.writer 必须保留')
  assert.ok(advancedSettings.includes('roleReadOnlyHint'), 'AdvancedSettings 必须继续沿用 roleReadOnlyHint（AI-25 产物）')
  assert.ok(advancedSettings.includes('data-testid="ai-access-settings"'))
  assert.ok(advancedSettings.includes('data-testid="ai-access-advanced"'))
})

// ===========================================================================
// 5. Usage 只读报表与 F-24/F-25/F-26/F-49 既有行为锚点
// ===========================================================================
test('AI-29/F-49：Usage.tsx 保持只读报表，费用/智能体成本/进度条/testid 与日期校验不被改', () => {
  // Usage 页不得新增任何写请求（本次只改链接文案）。
  assert.match(usage, /import\s*\{\s*get\s*\}\s*from\s*'@\/lib\/api'/)
  assert.ok(!/\b(?:put|post|patch|del)\s*\(/.test(usage), 'Usage.tsx 必须保持只读，不得出现写请求')

  for (const id of [
    'usage-page',
    'usage-panel',
    'usage-limit-progress',
    'usage-table',
    'usage-row',
    'usage-table-footer',
    'agent-cost',
    'agent-cost-table',
    'agent-cost-unpriced',
  ]) {
    assert.ok(usage.includes(`data-testid="${id}"`), `Usage.tsx 缺少既有 testid：${id}`)
  }
  // F-49 费用汇总与智能体成本接口/格式化保留。
  assert.ok(usage.includes('/usage?group_by='))
  assert.ok(usage.includes('/usage/agent-cost'))
  assert.ok(usage.includes('fmtCostMicros'))
  assert.ok(usage.includes('估算费用'))
  assert.ok(usage.includes('智能体成本'))
  // S04T01 客户端日期区间校验保留（settings-closeout-states 既有守卫）。
  assert.ok(usage.includes('开始日期不能晚于结束日期'))
  assert.ok(usage.includes('结束日期不能早于开始日期'))
  assert.ok(usage.includes('changeFrom(e.target.value)'))
  assert.ok(usage.includes('changeTo(e.target.value)'))
})

test('AI-29：Usage 上限区只放只读进度与跳转链接（budget 编辑 + AI 接入高级摘要深链）', () => {
  // 启用态：进度条与数值文案保留，新增的是链接而非表单。
  assert.ok(usage.includes('data-testid="usage-limit-progress"'))
  assert.ok(usage.includes('上限 {fmtNum(data.limit.daily_tokens)} token · 已用 {Math.round(pct)}%'))
  assert.ok(usage.includes('data-testid="usage-limit-edit-link"'))
  assert.ok(usage.includes('to="/settings/budget"'), 'Usage 上限链接必须指向唯一编辑页 /settings/budget')
  assert.ok(usage.includes('data-testid="usage-limit-ai-access-link"'))
  assert.ok(usage.includes('to="/settings/models?focus=advanced"'), '可回链 AI 接入高级区摘要深链')
  // 未启用态「设置」入口同样指向唯一编辑页（旧 /settings/models 直连已随 AI-25 摘要化而更正）。
  assert.ok(usage.includes('data-testid="usage-limit-setting-link"'))
  assert.ok(!/<Switch\b/.test(usage), 'Usage 页不得出现上限开关')
  assert.ok(!/setLimit/.test(usage), 'Usage 页不得持有上限编辑状态')
})

test('AI-29/F-24/F-26：采样温度与周报草稿的既有 PUT 契约仍在 AI-25 卡片中（本次未改这些文件）', () => {
  assert.match(
    samplingCard,
    /put\(\s*['"]\/settings['"]\s*,\s*\{\s*ai_sampling/,
    'F-24 SamplingCard 的 ai_sampling PUT 契约必须保留',
  )
  assert.match(
    weeklyDraftCard,
    /put\(\s*['"]\/settings['"]\s*,\s*\{\s*review_weekly_draft/,
    'F-26 WeeklyDraftCard 的 review_weekly_draft PUT 契约必须保留',
  )
})

test('AI-29/F-25：后端 429 ai_quota_exceeded 执行锚点仍在（本任务不改后端，git 自查另证零改动）', () => {
  const appDir = path.join(repoRoot, 'server', 'internal', 'app')
  const goFiles = walkFiles(appDir, ['.go'])
  const hit = goFiles.some((f) => fs.readFileSync(f, 'utf8').includes('ai_quota_exceeded'))
  assert.ok(hit, 'server/internal/app 必须保留 ai_quota_exceeded 配额执行/错误码锚点')
  assert.ok(fs.readFileSync(path.join(appDir, 'aicore.go'), 'utf8').includes('ai_quota_exceeded'))
})
