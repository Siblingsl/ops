import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

// BW-45：确认卡拆分与审阅抽屉（renderer）的源码契约守卫。
// 仓库无 jsdom，按既有 renderer 测试惯例直接断言组件源码导出的符号、调用与中文文案。
const root = fileURLToPath(new URL('..', import.meta.url))
const read = (path) => readFileSync(root + path, 'utf8')
const cards = read('pages/agent/ActionCards.tsx')
const drawer = read('pages/agent/ActionReviewDrawer.tsx')
const extras = read('pages/agent/WindowActionExtras.tsx')
const pending = read('pages/agent/PendingList.tsx')

test('BW-45 拆分：既有导出保留，审阅抽屉与窗口扩展独立成模块', () => {
  assert.match(cards, /export interface AgentActionCardsProps/)
  assert.match(cards, /export function AgentActionCards\(/)
  assert.match(cards, /import \{ ActionCardContent, ActionReviewDrawer, agentActionStatusText, type ReviewDraft \} from '\.\/ActionReviewDrawer'/)
  assert.match(drawer, /export type ReviewDraft/)
  assert.match(drawer, /export interface ActionCardContentProps/)
  assert.match(drawer, /export function ActionCardContent\(/)
  assert.match(drawer, /export interface ActionReviewDrawerProps/)
  assert.match(drawer, /export function ActionReviewDrawer\(/)
  assert.match(extras, /export function windowActionMeta\(/)
  assert.match(extras, /export function WindowActionExtras\(/)
  const lines = cards.split('\n').length
  assert.ok(lines <= 350, `ActionCards.tsx 拆分后须 <=350 行，当前 ${lines}`)
})

test('BW-45 审阅抽屉：唯一 600px 浮层、打开/编辑/执行/拒绝/结果与草稿保留', () => {
  // 旧 600px 审阅浮层样式类只由对话页统一传入抽屉，不复制第二份实现。
  assert.match(cards, /overlayClassName="desktop-agent-review-overlay"/)
  assert.match(drawer, /desktop-agent-review-overlay/)
  assert.match(drawer, /desktop-agent-review-panel/)
  assert.match(drawer, /aria-modal="true" aria-label="审阅修改"/)
  // 打开：摘要卡“查看修改”触发，抽屉仅由 reviewAction 渲染唯一实例。
  assert.match(cards, /function ActionSummaryCard/)
  assert.match(cards, /查看修改/)
  assert.match(cards, /onReview=\{\(\) => requestReview\(action\.id\)\}/)
  assert.match(cards, /desktopPresentation && reviewAction && <ActionReviewDrawer/)
  // 编辑：可编辑字段沿用受控草稿，抽屉关闭/切换仍按 actionId 存在对话页。
  assert.match(drawer, /change\.editable && action\.editable_fields\.includes\(change\.field\)/)
  assert.match(drawer, /onChange=\{\(event\) => setEdits\(/)
  assert.match(cards, /const \[drafts, setDrafts\]/)
  assert.match(cards, /reviewDraft=\{reviewDraft\}/)
  assert.match(cards, /shouldPromptDraftSwitch/)
  assert.match(cards, /保留草稿/)
  assert.match(cards, /丢弃草稿/)
  // 执行 / 拒绝 / 结果 / 进度 / 一次性值仍由既有确认接口承载。
  assert.match(drawer, /request = \{ confirm: true, gate_ack: ack, second_confirm: secondRequired, confirm_text: confirmText, edits: values \}/)
  assert.match(drawer, /await onExecute\(request\)/)
  assert.match(cards, /onExecute=\{\(request\) => decide\(action, request\)\}/)
  assert.match(cards, /onExecute=\{\(request\) => decide\(reviewAction, request\)\}/)
  assert.match(drawer, /onClick=\{\(\) => void execute\(\)\}/)
  assert.match(drawer, /onClick=\{\(\) => void onReject\(\)\}>拒绝/)
  assert.match(drawer, /action\.result_summary/)
  assert.match(drawer, /action\.status === 'succeeded' && safeLink/)
  assert.match(cards, /trackAgentEvent\('agent_review_execute', action\.kind\)/)
})

test('BW-45 窗口动作扩展：窗口 #N、平台/域名、目标/动作、草稿摘要与编辑 key、中文文案', () => {
  assert.match(extras, /windowLabel/)
  assert.match(extras, /platform/)
  assert.match(extras, /domain/)
  assert.match(extras, /targetDesc/)
  assert.match(extras, /actionDesc/)
  assert.match(extras, /data-testid="window-action-badge"/)
  assert.match(extras, /data-testid="window-action-platform"/)
  assert.match(extras, /data-testid="window-action-domain"/)
  assert.match(extras, /data-testid="window-action-target"/)
  assert.match(extras, /data-testid="window-action-desc"/)
  assert.match(extras, /data-testid="window-action-drafts"/)
  assert.match(extras, /data-draft-key=\{draft\.key\}/)
  assert.match(extras, /编辑 key：/)
  assert.match(extras, /关联草稿/)
  assert.match(extras, /草稿摘要/)
  // 识别 call:/autofill:/:task:/:step: 等草稿编辑 key，并限制摘要长度与条数。
  assert.match(extras, /key\.startsWith\('call:'\)/)
  assert.match(extras, /key\.startsWith\('autofill:'\)/)
  assert.match(extras, /key\.includes\(':task:'\)/)
  assert.match(extras, /key\.includes\(':step:'\)/)
  assert.match(extras, /limit\(summary, 40\)/)
  assert.match(extras, /\.slice\(0, 8\)/)
  // 中文字段标签，不引入英文界面文案。
  for (const label of ['目标摘要：', '将执行：', '平台：', '域名：', '人工交接']) {
    assert.ok(extras.includes(label), `缺少中文文案 ${label}`)
  }
})

test('BW-45 外部发布红标与人工交接卡：handoff_ack:true、按钮在抽屉内、摘要只读', () => {
  assert.match(extras, /meta\.externalPublish && <Badge tone="red">外部发布<\/Badge>/)
  assert.match(extras, /action\.kind === 'X' \|\| action\.gate === 'window_publish'/)
  assert.match(extras, /params\.purpose === 'publish_or_submit'/)
  assert.match(extras, /const handoff = action\.gate === 'window_handoff'/)
  assert.match(extras, /data-testid="window-handoff-notice"/)
  assert.match(extras, /我已完成发布/)
  assert.match(extras, /const showHandoffButton = allowHandoffAction && meta\.handoff && !!onHandoffAck/)
  assert.match(extras, /onClick=\{onHandoffAck\}/)
  // 摘要卡传 compact 且不传 onHandoffAck，因此永不渲染执行按钮。
  assert.match(cards, /<WindowActionExtras action=\{action\} compact \/>/)
  assert.match(drawer, /allowHandoffAction=\{handoff && live && !locked && !preparing\}/)
  assert.match(drawer, /onHandoffAck=\{\(\) => void execute\(\)\}/)
  // handoff 执行只发 handoff_ack:true，不要求 gate 勾选或二次确认框。
  assert.match(drawer, /const gateAckRequired = !!action\.gate && !handoff/)
  assert.match(drawer, /const secondRequired = !handoff && /)
  assert.match(drawer, /if \(handoff\) \{\s*request = \{ handoff_ack: true \}/)
})

test('BW-45 单张执行守卫：无全部批准/全选入口，摘要卡无执行/门槛文案', () => {
  for (const [name, source] of [['ActionCards.tsx', cards], ['ActionReviewDrawer.tsx', drawer], ['WindowActionExtras.tsx', extras], ['PendingList.tsx', pending]]) {
    assert.equal(/全部批准|全部确认|全选|全部执行|批量执行|全部起草|批量确认|executeAll|executeBatch|batchExecute/.test(source), false, `${name} 出现批量入口`)
  }
  const summary = cards.slice(cards.indexOf('function ActionSummaryCard'), cards.indexOf('function ActionCard'))
  assert.equal(summary.includes('gateLabel('), false)
  assert.equal(summary.includes('executeLabel('), false)
  assert.equal(summary.includes('onExecute'), false)
  assert.equal(summary.includes('我已完成发布'), false)
})

test('BW-45 PendingList 窗口分组：窗口标题/序号/动作数，保留单张定位与 external_mcp 扩展点', () => {
  assert.match(pending, /export function groupPendingEntries\(/)
  assert.match(pending, /data-testid="pending-window-group"/)
  assert.match(pending, /group\.label/)
  assert.match(pending, /group\.count/)
  assert.match(pending, /windowActionMeta\(action\)/)
  assert.match(pending, /meta\.windowLabel/)
  assert.match(pending, /meta\.ordinal/)
  // 单张定位操作保持原样。
  assert.match(pending, /getElementById\(`agent-action-\$\{entry\.id\}`\)/)
  assert.match(pending, /scrollIntoView\(\{ behavior: 'smooth', block: 'center' \}\)/)
  assert.match(pending, /data-highlight/)
  assert.match(pending, /!entry\.expired && <button/)
  // external_mcp 来源扩展点：保留 source 字段与来源徽标。
  assert.match(pending, /source\?: string/)
  assert.match(pending, /entry\.source === 'external_mcp'/)
  assert.match(pending, /外部 MCP/)
  assert.match(pending, /data-window-id=\{entry\.window\?\.key\}/)
})

test('BW-45 视觉约束：新文件不引入硬编码色值或低于 12px 字号', () => {
  for (const [name, source] of [['ActionCards.tsx', cards], ['ActionReviewDrawer.tsx', drawer], ['WindowActionExtras.tsx', extras], ['PendingList.tsx', pending]]) {
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(source), false, `${name} 出现硬编码色值`)
    assert.equal(/text-\[(10|10\.5|11)px\]/.test(source), false, `${name} 出现低于 12px 字号`)
  }
  // 继续沿用既有 ink/mist/gamboge/danger 语义 token 与桌面蓝盘。
  assert.match(extras, /border-ink-200 bg-ink-50/)
  assert.match(extras, /border-gamboge-300 bg-gamboge-50/)
})