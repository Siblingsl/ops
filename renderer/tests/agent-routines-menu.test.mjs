import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// Batch 8 DV2-49：桌面输入台统一添加菜单必须保留“例行任务”入口。
// 行为由真实 Electron agent-routines E2E 覆盖；这里守住条件可见性与 action 派发接线。
const read = (path) => readFileSync(resolve(process.cwd(), path), 'utf8')

test('DV2-49：例行任务菜单项仅在 routinesEnabled 时渲染，复用 RoutinePanel', () => {
  const addMenu = read('pages/agent/AddMenu.tsx')
  assert.match(addMenu, /routinesEnabled\?: boolean/)
  assert.match(addMenu, /\.\.\.\(routinesEnabled \? \[\{ id: 'routine' as const, label: '例行任务', hint: '按计划只读查询并生成本人报告'/)
  assert.doesNotMatch(addMenu, /\{ id: 'routine', label: '例行任务'[^}]*disabled:/)

  const composer = read('pages/agent/AgentComposer.tsx')
  assert.match(composer, /routinesEnabled=\{v\.routinesEnabled\}/)
  assert.match(composer, /action === 'routine'\) v\.setRoutinePanelOpen\(true\)/)
})
