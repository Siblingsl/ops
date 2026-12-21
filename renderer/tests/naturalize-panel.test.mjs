import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

// B-05 / D-234：自然化改写侧栏守卫。
// 口径：分析 → 逐条线索 → 单条候选 → 逐条采用/忽略；采用走既有段落保存对比闸门。
// 红线：不做整篇自动覆盖、不做任何对抗性操作、无批量/全部执行入口、可见文案与指标不承诺通过平台判定。

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const panel = readFileSync(join(root, 'pages/work/NaturalizePanel.tsx'), 'utf8')
const css = readFileSync(join(root, 'styles/naturalize-panel.css'), 'utf8')

test('UB-05-3：面板调用 analyze 与 suggest 两个端点', () => {
  assert.match(panel, /\/naturalize\/analyze/)
  assert.match(panel, /\/naturalize\/suggest/)
})

test('UB-05-3：采用走既有 apply 事件（段落保存对比闸门），面板不直接写段落', () => {
  assert.match(panel, /type: 'apply'/)
  assert.equal(/patch\(`\/sections\//.test(panel), false, '面板不应直接调用段落保存接口')
  assert.equal(/patch\(["']\/sections\//.test(panel), false)
})

test('UB-05-3：无批量/全部执行入口', () => {
  assert.equal(/全部采用|全部忽略|全部应用|全部修改|全部改写|批量执行|executeAll|executeBatch|batchApply|applyAll/.test(panel), false)
})

test('UB-05-3：文案不含规避检测/过 AI 检测/拟人化承诺', () => {
  for (const bad of ['规避', '绕过检测', '绕过 AI', '过检测', '过 AI 检测', '过AI检测', '检测器', '拟人', '骗过', '反检测']) {
    assert.equal(panel.includes(bad), false, `出现违规措辞：${bad}`)
  }
})

test('UB-05-3：所有操作按钮为原生 type=button，键盘可达', () => {
  const buttons = panel.match(/<button\b[^>]*>/g) ?? []
  assert.ok(buttons.length > 0)
  for (const b of buttons) assert.match(b, /type="button"/)
})

test('UB-05-3：本地台账统计包含命中/建议/采用/忽略', () => {
  assert.match(panel, /命中/)
  assert.match(panel, /建议/)
  assert.match(panel, /采用/)
  assert.match(panel, /忽略/)
  assert.match(panel, /counters\.hit/)
  assert.match(panel, /counters\.suggestions/)
  assert.match(panel, /counters\.adopted/)
  assert.match(panel, /counters\.ignored/)
})

test('UB-05-3：面板引入自有 CSS', () => {
  assert.match(panel, /@\/styles\/naturalize-panel\.css/)
})

test('UB-05-3：自有 CSS 字号不低于 12px', () => {
  const sizes = [...css.matchAll(/font-size:\s*([0-9.]+)px/g)].map((m) => Number(m[1]))
  assert.ok(sizes.length > 0)
  assert.equal(sizes.some((s) => s < 12), false, `字号低于 12px：${sizes.filter((s) => s < 12).join(',')}`)
})
