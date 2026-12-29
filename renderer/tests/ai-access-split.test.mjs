import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

// AI-20（B01）：Models.tsx 纯拆分薄壳化守卫。
// 只锁定结构契约：薄 re-export、拆分文件齐全、单文件 ≤800 行、既有稳定 testid 仍在源码中；
// 不校验具体实现细节（后续 AI-21～AI-27 可在各自所有权文件内演进）。

const here = path.dirname(fileURLToPath(import.meta.url))
const rendererRoot = path.resolve(here, '..')
const settingsDir = path.join(rendererRoot, 'pages/settings')
const aiAccessDir = path.join(settingsDir, 'ai-access')

function read(relative) {
  return fs.readFileSync(path.join(rendererRoot, relative), 'utf8')
}

function lineCount(source) {
  return source.split(/\r\n|\n/).length - (source.endsWith('\n') ? 1 : 0)
}

const REQUIRED_FILES = [
  'types.ts',
  'AiAccessPage.tsx',
  'ProviderDialog.tsx',
  'QuickSetupDialog.tsx',
  'ProviderCard.tsx',
  'ProviderList.tsx',
  'ExecutionLocationBar.tsx',
  'SelfTestDialog.tsx',
  'CapabilityTag.tsx',
  'capability.ts',
  'ThreeSlotCard.tsx',
  'RoutesCard.tsx',
  'SamplingCard.tsx',
  'LimitCard.tsx',
  'WeeklyDraftCard.tsx',
]

const STABLE_TESTIDS = [
  'model-execution-location-bar',
  'model-dialog-execution-switch',
  'model-loopback-warning',
  'model-usable-row',
  'model-usable',
  // 既有路由卡 testid（原 Models.tsx 内，随 RoutesCard 搬移，零变化保留）
  's02-routing',
  's02-routing-all',
]

test('AI-20：Models.tsx 仅为指向 ai-access/AiAccessPage 的薄默认导出壳', () => {
  const shell = read('pages/settings/Models.tsx')
  assert.match(
    shell,
    /export\s*\{\s*default\s*\}\s*from\s*['"]\.\/ai-access\/AiAccessPage['"]\s*/,
    'Models.tsx 必须保留 `export { default } from ./ai-access/AiAccessPage` 薄壳',
  )
  assert.ok(lineCount(shell) <= 20, `薄壳应 ≤20 行，实际 ${lineCount(shell)} 行`)
  assert.ok(!shell.includes('data-testid'), '薄壳不得再内联页面 DOM/testid')
  assert.ok(!/function\s+Models\s*\(/.test(shell), '薄壳不得保留原 Models 组件实现')
})

test('AI-20：§2.4 指定的 15 个 ai-access 拆分文件全部存在且为文件', () => {
  for (const file of REQUIRED_FILES) {
    const full = path.join(aiAccessDir, file)
    assert.ok(fs.existsSync(full), `缺少拆分文件：pages/settings/ai-access/${file}`)
    assert.ok(fs.statSync(full).isFile(), `${file} 必须是文件`)
  }
})

test('AI-20：每个 ai-access 源文件 ≤800 行（仓库 800 行上限约定）', () => {
  for (const file of REQUIRED_FILES) {
    const source = read(path.join('pages/settings/ai-access', file))
    const count = lineCount(source)
    assert.ok(count <= 800, `pages/settings/ai-access/${file} 共 ${count} 行，超过 800 行上限`)
  }
})

test('AI-20：既有稳定 testid 字符串在薄壳 + ai-access 全部源码拼接中保留', () => {
  const sources = [
    read('pages/settings/Models.tsx'),
    ...fs.readdirSync(aiAccessDir)
      .filter((f) => /\.(tsx|ts)$/.test(f))
      .sort()
      .map((f) => read(path.join('pages/settings/ai-access', f))),
  ].join('\n')
  for (const testid of STABLE_TESTIDS) {
    assert.ok(sources.includes(`data-testid="${testid}"`), `缺少稳定 testid：${testid}`)
  }
})

test('AI-20/AI-27：AiAccessPage 保留默认导出且按最终装配集合组装区块组件', () => {
  const page = read('pages/settings/ai-access/AiAccessPage.tsx')
  assert.match(page, /export\s+default\s+function\s+AiAccessPage\s*\(/)
  // AI-27（主窗口 2026-12-28 裁决 A）：清单由 AI-20 旧区块更新为 §4.21 最终装配集合；
  // ThreeSlotCard/RoutesCard/SamplingCard/LimitCard/WeeklyDraftCard 的能力分别由
  // RoleCards（AI-22）、AdvancedTaskRoutes（AI-24）、AdvancedSettings（AI-25）承接，
  // 旧组件文件与稳定 testid 仍由本文件其余断言与相邻守卫锁定，不在页面直接渲染。
  for (const component of [
    'StatusPanel',
    'RoleCards',
    'ProviderList',
    'AdvancedSettings',
    'AdvancedTaskRoutes',
    'ExecutionLocationBar',
    'ProviderDialog',
    'QuickSetupDialog',
    'SelfTestDialog',
  ]) {
    assert.ok(page.includes(`<${component}`), `AiAccessPage 必须继续渲染 <${component}>`)
  }
})
