// BW-03：shared/browser-tools.ts 工具契约、JSON Schema 白名单与 classifyWindowAction 判定表守卫。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

const tools = await import('../../shared/browser-tools.ts')
const fixturesSource = JSON.parse(readFileSync(fileURLToPath(new URL('../../shared/browser-tools.fixtures.json', import.meta.url)), 'utf8'))
const toolsSource = readFileSync(fileURLToPath(new URL('../../shared/browser-tools.ts', import.meta.url)), 'utf8')

const EXPECTED_TOOLS = [
  'bwin_list',
  'bwin_ask_window',
  'bwin_launch',
  'bwin_batch_launch',
  'bwin_stop',
  'bwin_arrange',
  'bwin_tabs',
  'bwin_snapshot',
  'bwin_screenshot',
  'bwin_compare_snapshots',
  'bwin_wait_for',
  'bwin_navigate',
  'bwin_scroll',
  'bwin_hover',
  'bwin_click',
  'bwin_type',
  'bwin_select_option',
  'bwin_press_key',
  'bwin_handle_dialog',
  'bwin_upload',
  'bwin_save_memory',
  'bwin_run_steps',
  'bwin_batch_dispatch',
  'bwin_autofill_login',
  'bwin_fill_totp',
  'bwin_request_human_takeover',
  'bwin_read_memory',
]

const FORBIDDEN_PROPERTY = /(script|expression|eval|javascript|cdp|code|cookie|password|secret)/i

function collectPropertyNames(schema, out = [], path = 'schema') {
  assert.ok(schema && typeof schema === 'object', `${path} 必须是对象 schema`)
  if (schema.properties) {
    assert.equal(schema.type, 'object', `${path} 含 properties 时 type 必须为 object`)
    assert.equal(schema.additionalProperties, false, `${path} 必须 additionalProperties:false`)
    assert.ok(Array.isArray(schema.required), `${path} 必须有 required 数组（可为空）`)
    for (const key of Object.keys(schema.properties)) {
      out.push(key)
      collectPropertyNames(schema.properties[key], out, `${path}.${key}`)
    }
  }
  if (schema.items) collectPropertyNames(schema.items, out, `${path}[]`)
  for (const branchKey of ['anyOf', 'oneOf']) {
    if (Array.isArray(schema[branchKey])) {
      schema[branchKey].forEach((branch, index) => collectPropertyNames(branch, out, `${path}.${branchKey}[${index}]`))
    }
  }
  return out
}

function runFixture(fixture) {
  const input = fixture.input ?? {}
  const ctx = input.ctx ?? {}
  return tools.classifyWindowAction({ tool: input.tool, args: input.args ?? {} }, ctx)
}

test('BW-03: 27 个 bwin_* 工具名单完整、唯一，且全部有中文标题与静态闸门', () => {
  assert.deepEqual([...tools.WINDOW_TOOL_NAMES], EXPECTED_TOOLS)
  assert.equal(new Set(tools.WINDOW_TOOL_NAMES).size, tools.WINDOW_TOOL_NAMES.length)
  for (const name of tools.WINDOW_TOOL_NAMES) {
    assert.match(name, /^bwin_[a-z_]+$/)
    const title = tools.WINDOW_TOOL_TITLES[name]
    assert.equal(typeof title, 'string', `${name} 缺中文标题`)
    assert.match(title, /[\u4e00-\u9fff]/, `${name} 标题必须为中文`)
    assert.ok(
      ['L0', 'L1', 'L2', 'L2_CRED', 'L3', 'picker', 'takeover', 'dynamic'].includes(tools.WINDOW_TOOL_GATE_LEVELS[name]),
      `${name} 静态闸门值非法`,
    )
  }
  assert.equal(Object.keys(tools.WINDOW_TOOL_TITLES).length, EXPECTED_TOOLS.length)
  assert.equal(Object.keys(tools.WINDOW_TOOL_GATE_LEVELS).length, EXPECTED_TOOLS.length)
  assert.equal(tools.WINDOW_TOOL_GATE_LEVELS.bwin_autofill_login, 'L2_CRED')
  assert.equal(tools.WINDOW_TOOL_GATE_LEVELS.bwin_fill_totp, 'L2_CRED')
  assert.equal(tools.WINDOW_TOOL_GATE_LEVELS.bwin_run_steps, 'dynamic')
  assert.equal(tools.WINDOW_TOOL_GATE_LEVELS.bwin_batch_dispatch, 'dynamic')
  assert.equal(tools.WINDOW_TOOL_TITLES.bwin_run_steps, '执行窗口步骤')
})

test('BW-03: 每个工具都有严格 draft-07 JSON Schema，无禁用字段且全部 additionalProperties:false', () => {
  assert.deepEqual(Object.keys(tools.WINDOW_TOOL_SCHEMAS).sort(), [...EXPECTED_TOOLS].sort())
  for (const name of EXPECTED_TOOLS) {
    const schema = tools.WINDOW_TOOL_SCHEMAS[name]
    assert.equal(schema.type, 'object', `${name} 根类型应为 object`)
    assert.equal(schema.$schema, 'http://json-schema.org/draft-07/schema#', `${name} 应声明 draft-07`)
    assert.equal(schema.additionalProperties, false, `${name} 必须拒绝未知参数`)
    assert.ok(Array.isArray(schema.required), `${name} 缺 required 数组`)
    const names = collectPropertyNames(schema, [], name)
    for (const prop of names) {
      assert.equal(FORBIDDEN_PROPERTY.test(prop), false, `${name} 含禁用字段 ${prop}`)
    }
    for (const req of schema.required) {
      assert.ok(schema.properties && schema.properties[req], `${name} required 字段 ${req} 不在 properties`)
    }
  }
  // 关键上限与词表契约
  assert.equal(tools.WINDOW_TOOL_SCHEMAS.bwin_snapshot.properties.max_elements.maximum, 120)
  assert.equal(tools.WINDOW_TOOL_SCHEMAS.bwin_run_steps.properties.steps.maxItems, 20)
  assert.equal(tools.WINDOW_TOOL_SCHEMAS.bwin_batch_dispatch.properties.tasks.maxItems, 6)
  assert.equal(tools.WINDOW_TOOL_SCHEMAS.bwin_compare_snapshots.properties.window_ids.minItems, 2)
  assert.equal(tools.WINDOW_TOOL_SCHEMAS.bwin_compare_snapshots.properties.window_ids.maxItems, 8)
  assert.equal(tools.WINDOW_TOOL_SCHEMAS.bwin_type.properties.text.maxLength, 2000)
  assert.equal(tools.WINDOW_TOOL_SCHEMAS.bwin_save_memory.properties.persona.maxLength, 800)
  assert.equal(tools.WINDOW_TOOL_SCHEMAS.bwin_save_memory.properties.sop_playbook.maxLength, 1200)
  assert.equal(tools.WINDOW_TOOL_SCHEMAS.bwin_save_memory.properties.facts.maxItems, 25)
  assert.match(tools.WINDOW_TOOL_SCHEMAS.bwin_navigate.properties.url.pattern, /about:blank/)
  const pressKey = tools.WINDOW_TOOL_SCHEMAS.bwin_press_key.properties.key.anyOf[0].enum
  assert.ok(pressKey.includes('Enter'))
})

test('BW-03: classifyWindowAction fixtures 不少于 30 条且每级至少 4 条', () => {
  const fixtures = fixturesSource.fixtures
  assert.ok(Array.isArray(fixtures))
  assert.ok(fixtures.length >= 30, `样例数应 ≥30，当前 ${fixtures.length}`)
  const names = new Set()
  const levelCounts = { L0: 0, L1: 0, L2: 0, L2_CRED: 0, L3: 0, HUMAN_HANDOFF: 0 }
  for (const fixture of fixtures) {
    assert.deepEqual(Object.keys(fixture).sort(), ['expect', 'input', 'name'], `${fixture.name} 字段应为 name/input/expect`)
    assert.equal(typeof fixture.name, 'string')
    assert.equal(names.has(fixture.name), false, `fixture 名称重复：${fixture.name}`)
    names.add(fixture.name)
    assert.equal(typeof fixture.input.tool, 'string', `${fixture.name} 缺 input.tool`)
    assert.ok(fixture.expect && typeof fixture.expect === 'object')
    const expect = fixture.expect
    assert.ok(expect.gate_level in levelCounts, `${fixture.name} gate_level 非法：${expect.gate_level}`)
    levelCounts[expect.gate_level] += 1
    const result = runFixture(fixture)
    for (const key of Object.keys(expect)) {
      assert.deepEqual(result[key], expect[key], `${fixture.name} 的 ${key} 不符（实际 ${JSON.stringify(result[key])}）`)
    }
  }
  for (const level of ['L0', 'L1', 'L2', 'L2_CRED', 'L3', 'HUMAN_HANDOFF']) {
    assert.ok(levelCounts[level] >= 4, `样例应每级 ≥4：${level} 当前 ${levelCounts[level]}`)
  }
})

test('BW-03: 关键闸门不变量（L2_CRED/L3 永不可信任、无全选、定时发布拒绝、本地例外）', () => {
  const fixtures = fixturesSource.fixtures
  const results = fixtures.map((fixture) => ({ fixture, result: runFixture(fixture) }))
  for (const { fixture, result } of results) {
    if (result.gate_level === 'L2_CRED' || result.gate_level === 'L3') {
      assert.equal(result.allowsTrust, false, `${fixture.name}: ${result.gate_level} 永不可信任`)
    }
    if (result.decision === 'human_handoff') {
      assert.equal(result.gate_level, 'HUMAN_HANDOFF', `${fixture.name}: 人工交接级别应为 HUMAN_HANDOFF`)
      assert.equal(result.allowsManifest, false, `${fixture.name}: 人工交接不可清单`)
      assert.equal(result.confirm_required, false, `${fixture.name}: 人工交接不是可执行确认`)
    }
    if (result.decision === 'refuse' && result.reason_code === 'external_publish_scheduled_forbidden') {
      assert.equal(result.gate_level, 'L3')
      assert.equal(result.allowsTrust, false)
      assert.equal(result.allowsManifest, false)
    }
  }
  // localhost/127/about:blank 发布词降为 L2 本地例外，不转人工交接
  const local = results.find(({ fixture }) => fixture.name === 'L2_click_publish_word_on_localhost_is_local_exception')
  assert.equal(local.result.gate_level, 'L2')
  assert.equal(local.result.decision, 'confirm')
  assert.equal(local.result.local_exception, true)
  // 无全选/全部批准工具语义：工具名列表不含任何批量确认入口
  for (const name of tools.WINDOW_TOOL_NAMES) {
    assert.equal(/all|select_all|approve_all/.test(name), false, `工具名不应含全选语义：${name}`)
  }
})

test('BW-03: URL 本地例外严格按主机与 about:blank 判定', () => {
  assert.equal(tools.isLocalExceptionUrl('about:blank'), true)
  assert.equal(tools.isLocalExceptionUrl('about:blank?x=1'), true)
  assert.equal(tools.isLocalExceptionUrl('http://localhost:3000/publish'), true)
  assert.equal(tools.isLocalExceptionUrl('https://127.0.0.1/form'), true)
  assert.equal(tools.isLocalExceptionUrl('https://localhost.example.com/publish'), false)
  assert.equal(tools.isLocalExceptionUrl('https://example.com/localStorage'), false)
  assert.equal(tools.isLocalExceptionUrl(''), false)
  assert.equal(tools.isLocalExceptionUrl(null), false)
})

test('BW-03: batch_dispatch 输出 per_window 逐窗结果，整体取最严级别', () => {
  const w1 = '11111111-1111-4111-8111-111111111111'
  const w2 = '22222222-2222-4222-8222-222222222222'
  const result = tools.classifyWindowAction(
    {
      tool: 'bwin_batch_dispatch',
      args: {
        tasks: [
          { window_id: w1, purpose: 'normal', steps: [{ action: 'fill', target: { loc: "role:textbox[name='标题']" }, text: '文案A' }] },
          { window_id: w2, purpose: 'normal', steps: [{ action: 'click', target: { loc: 'text=删除' } }] },
        ],
        concurrency: 2,
      },
    },
    { flagA: true, trustedWindows: [w1] },
  )
  assert.equal(result.decision, 'confirm')
  assert.equal(result.gate_level, 'L2')
  assert.deepEqual(result.window_ids, [w1, w2])
  assert.equal(result.per_window[w1].decision, 'auto_trusted')
  assert.equal(result.per_window[w1].allowsTrust, true)
  assert.equal(result.per_window[w2].decision, 'confirm')
  assert.equal(result.per_window[w2].gate_level, 'L2')
  // 批任务里 L3 时整体为 L3/human_handoff 且永不可信任
  const publish = tools.classifyWindowAction(
    {
      tool: 'bwin_batch_dispatch',
      args: {
        tasks: [{ window_id: w1, steps: [{ action: 'click', target: { loc: 'text=发布' } }] }],
      },
    },
    { flagB: false, window_urls: { [w1]: 'https://example.com/publish' } },
  )
  assert.equal(publish.decision, 'human_handoff')
  assert.equal(publish.gate_level, 'HUMAN_HANDOFF')
  assert.equal(publish.per_window[w1].gate_level, 'HUMAN_HANDOFF')
})

test('BW-03: 草稿 key 与标题 helper 符合 §7.7', () => {
  assert.equal(tools.windowDraftKeyForType('tc1'), 'call:tc1')
  assert.equal(tools.windowDraftKeyForStep('tc1', 2), 'call:tc1:step:2')
  assert.equal(tools.windowDraftKeyForBatchStep('tc1', 'w-1', 3), 'call:tc1:task:w-1:step:3')
  assert.equal(tools.windowDraftKeyForMemory('tc1', 'persona'), 'call:tc1:persona')
  assert.equal(tools.windowToolTitle('bwin_click'), '点击元素')
  assert.equal(tools.windowToolTitle('bwin_unknown'), '浏览器窗口操作')
  assert.equal(tools.windowToolStepTitle('bwin_tabs', { action: 'list' }), '查看页签')
  assert.equal(tools.windowToolStepTitle('bwin_tabs', { action: 'new' }), '切换/新建/刷新页签')
  assert.equal(tools.windowToolStepTitle('bwin_press_key', { key: 'Tab' }), '按键')
  assert.equal(tools.windowToolStepTitle('bwin_press_key', { key: 'Enter' }), '提交表单')
  assert.equal(tools.windowToolStepTitle('bwin_click', { target: { text: '发布' } }), '发布 / 提交')
  assert.equal(tools.windowToolStepTitle('bwin_click', { target: { selector: '#save' } }), '点击元素')
})

test('BW-03: 共享文件无 Node 专属导入/运行时副作用/any 兜底', () => {
  assert.equal(/from\s+['"]node:/.test(toolsSource), false)
  assert.equal(/require\s*\(/.test(toolsSource), false)
  assert.equal(/\bany\b/.test(toolsSource), false)
  const importLines = toolsSource.split(/\r?\n/).filter((line) => line.trim().startsWith('import '))
  assert.equal(importLines.length, 1)
  assert.match(importLines[0], /^import type \{[^}]+\} from '\.\/browser-window'$/)
})