// BW-13：运行时间线窗口投影、多窗口分组、中文步骤标题与窗口组件守卫（docs/50 §12.2 R8/R9/R14/R15）。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildRunTimeline } from '../lib/agent-ui.js'
import { WINDOW_TOOL_NAMES, WINDOW_TOOL_TITLES, windowToolTitle } from '../../shared/browser-tools.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (path) => readFileSync(join(root, path), 'utf8')
const lineCount = (path) => read(path).split('\n').length
const hasHan = (value) => /[\u4e00-\u9fff]/.test(String(value || ''))

const windowCall = (id, name, window, extra = {}) => ({
  id, name, summary: '不应展示的摘要 {"selector":"#secret"}', result_preview: '{"selector":"#secret"}',
  status: 'done', duration_ms: 500, window, ...extra,
})

test('R8：单窗口 bwin_* 步骤逐行投影 #N 徽标与共享中文标题，不泄露参数/ref', () => {
  const timeline = buildRunTimeline({
    toolCalls: [
      windowCall('c1', 'bwin_snapshot', { id: 'w1', label: '美区主号', ordinal: 1 }),
      windowCall('c2', 'bwin_click', { window_id: 'w1', window_label: '#1 美区主号', ordinal: 1 }, { status: 'running', duration_ms: 0 }),
    ],
  })
  assert.equal(timeline.rows.length, 2)
  assert.equal(timeline.rows[0].title, WINDOW_TOOL_TITLES.bwin_snapshot)
  assert.equal(timeline.rows[1].title, WINDOW_TOOL_TITLES.bwin_click)
  assert.equal(timeline.rows[0].window.ordinal, 1)
  assert.equal(timeline.rows[0].window.label, '#1 美区主号')
  assert.equal(timeline.rows[0].window.id, 'w1')
  assert.equal(timeline.multiWindow, false)
  assert.equal(timeline.groups.length, 1)
  assert.equal(timeline.status, 'running')
  assert.equal(timeline.rows[1].defaultOpen, true)
  assert.equal(JSON.stringify(timeline).includes('selector'), false)
  assert.equal(JSON.stringify(timeline).includes('result_preview'), false)
})

test('R9：同一窗口连续观察合并为一行，保留数量、耗时与失败状态', () => {
  const timeline = buildRunTimeline({
    toolCalls: [
      windowCall('c1', 'bwin_snapshot', { id: 'w1', label: '美区主号', ordinal: 1 }, { duration_ms: 300 }),
      windowCall('c2', 'bwin_screenshot', { id: 'w1', label: '美区主号', ordinal: 1 }, { duration_ms: 700 }),
      windowCall('c3', 'bwin_click', { id: 'w1', label: '美区主号', ordinal: 1 }, { status: 'error', duration_ms: 100 }),
      windowCall('c4', 'bwin_snapshot', { id: 'w1', label: '美区主号', ordinal: 1 }, { duration_ms: 100 }),
    ],
  })
  assert.equal(timeline.rows.length, 3)
  assert.equal(timeline.rows[0].title, '观察页面')
  assert.equal(timeline.rows[0].count, 2)
  assert.equal(timeline.rows[0].durationMs, 1000)
  assert.equal(timeline.rows[1].title, '点击元素')
  assert.equal(timeline.rows[1].status, 'failed')
  assert.equal(timeline.rows[2].title, WINDOW_TOOL_TITLES.bwin_snapshot)
})

test('R9：多窗口按 ordinal 分组并保持组内顺序，跨窗口交错仍按窗口分组', () => {
  const timeline = buildRunTimeline({
    toolCalls: [
      windowCall('a1', 'bwin_snapshot', { id: 'w4', label: '官号', ordinal: 4 }),
      windowCall('a2', 'bwin_type', { id: 'w1', label: '美区主号', ordinal: 1 }),
      windowCall('a3', 'bwin_snapshot', { id: 'w1', label: '美区主号', ordinal: 1 }),
      windowCall('a4', 'bwin_click', { id: 'w4', label: '官号', ordinal: 4 }),
    ],
  })
  assert.equal(timeline.multiWindow, true)
  assert.deepEqual(timeline.groups.map((group) => group.window.ordinal), [1, 4])
  assert.deepEqual(timeline.groups.map((group) => group.window.label), ['#1 美区主号', '#4 官号'])
  assert.deepEqual(timeline.groups.map((group) => group.rows.length), [2, 2])
  assert.deepEqual(timeline.rows.map((row) => row.window.ordinal), [1, 1, 4, 4])
  assert.equal(timeline.groups[0].status, 'done')
  assert.equal(timeline.groups[1].status, 'done')
})

test('R8/R9：跨窗口交错不合并观察，计划步骤可带 window 投影且旧字段不变', () => {
  const interleaved = buildRunTimeline({
    toolCalls: [
      windowCall('i1', 'bwin_snapshot', { id: 'w1', label: '美区主号', ordinal: 1 }),
      windowCall('i2', 'bwin_snapshot', { id: 'w4', label: '官号', ordinal: 4 }),
      windowCall('i3', 'bwin_snapshot', { id: 'w1', label: '美区主号', ordinal: 1 }),
    ],
  })
  assert.equal(interleaved.groups[0].rows.length, 2)
  assert.equal(interleaved.groups[1].rows.length, 1)

  const planned = buildRunTimeline({
    plan: { steps: [{ id: 's1', title: '打开创作页' }], step_states: [{ step_id: 's1', status: 'in_progress' }] },
    toolCalls: [windowCall('p1', 'bwin_navigate', { id: 'w1', label: '美区主号', ordinal: 1 }, { step_id: 's1', status: 'running' })],
  })
  assert.equal(planned.rows[0].title, '打开创作页')
  assert.equal(planned.rows[0].window.ordinal, 1)
  assert.equal(planned.rows[0].status, 'running')
  assert.equal(planned.rows[0].window.label, '#1 美区主号')
})

test('R8：全部 bwin_* 工具行标题来自 shared 中文标题，不直出英文工具名', () => {
  const calls = WINDOW_TOOL_NAMES.map((name, index) => windowCall(`c-${index}`, name, {
    id: index % 2 ? 'w2' : 'w1', label: index % 2 ? '官号' : '美区主号', ordinal: index % 2 ? 2 : 1,
  }, { duration_ms: 10 }))
  const timeline = buildRunTimeline({ toolCalls: calls })
  assert.ok(timeline.rows.length >= WINDOW_TOOL_NAMES.length)
  for (const row of timeline.rows) {
    assert.equal(hasHan(row.title), true, `非中文标题：${row.title}`)
    assert.equal(row.title.startsWith('bwin_'), false)
    assert.equal(JSON.stringify(row).includes('bwin_'), false)
  }
  for (const name of WINDOW_TOOL_NAMES) {
    assert.equal(windowToolTitle(name), WINDOW_TOOL_TITLES[name])
  }
})

test('R8：Timeline 渲染行首 WindowBadge/独立状态图标/多窗口分组头，不展示参数', () => {
  const timelineSource = read('pages/agent/AgentRunTimeline.tsx')
  const badgeSource = read('pages/agent/browser-window/WindowBadge.tsx')
  assert.match(timelineSource, /WindowBadge/)
  assert.match(timelineSource, /LoaderCircle/)
  assert.match(timelineSource, /animate-spin/)
  assert.match(timelineSource, /<Check\b/)
  assert.match(timelineSource, /<X\b/)
  assert.match(timelineSource, /SkipForward/)
  assert.match(timelineSource, /timeline\.multiWindow/)
  assert.match(timelineSource, /bwin-timeline-group/)
  assert.equal(timelineSource.includes('result_preview'), false)
  assert.equal(timelineSource.includes('selector'), false)
  assert.match(badgeSource, /formatWindowLabel/)
  assert.match(badgeSource, /WINDOW_CONTROL_STATE_COPY/)
  assert.match(badgeSource, /WINDOW_SANDBOX_STATUS_COPY/)
  assert.match(badgeSource, /bg-ink-/)
  assert.ok(lineCount('pages/agent/browser-window/WindowBadge.tsx') <= 40, 'WindowBadge 超过 40 行预算')
})

test('R14：WindowControlBar 36px 控制条含接管/交还/停止、倒计时与真实 HTTP API', () => {
  const source = read('pages/agent/browser-window/WindowControlBar.tsx')
  assert.ok(lineCount('pages/agent/browser-window/WindowControlBar.tsx') <= 120, 'WindowControlBar 超过 120 行预算')
  assert.match(source, /h-9/)
  assert.match(source, /Agent 正在操作/)
  assert.match(source, /WINDOW_COPY\.takeover_button/)
  assert.match(source, /WINDOW_COPY\.handback_button/)
  assert.match(source, /停止任务/)
  assert.match(source, /bwin-control-bar/)
  assert.match(source, /bwin-control-takeover/)
  assert.match(source, /bwin-control-handback/)
  assert.match(source, /bwin-control-stop/)
  assert.match(source, /bwin-external-countdown/)
  assert.match(source, /\/agent\/windows\/\$\{windowInfo\.id\}\/takeover/)
  assert.match(source, /\/agent\/windows\/\$\{windowInfo\.id\}\/handback/)
  assert.match(source, /\/agent\/runs\/\$\{runId\}\/cancel/)
  assert.match(source, /window\.confirm\(/)
  assert.match(source, /windowErrorCopy/)
})

test('R15：WindowTakeoverCard 含接管/暂不处理/交还/中止、中文步骤、倒计时与超时态', () => {
  const source = read('pages/agent/browser-window/WindowTakeoverCard.tsx')
  assert.ok(lineCount('pages/agent/browser-window/WindowTakeoverCard.tsx') <= 140, 'WindowTakeoverCard 超过 140 行预算')
  for (const copy of ['我来接管', '暂不处理', '我已完成并交还 AI', '中止任务', '接管请求已超时']) {
    assert.match(source, new RegExp(copy), `缺少文案：${copy}`)
  }
  assert.match(source, /WINDOW_COPY\.takeover_card_title_template/)
  assert.match(source, /WINDOW_COPY\.takeover_confirm_handback/)
  assert.match(source, /WINDOW_COPY\.takeover_abort_run/)
  assert.match(source, /aria-live="polite"/)
  assert.match(source, /bwin-takeover-countdown/)
  assert.match(source, /bwin-takeover-start/)
  assert.match(source, /bwin-takeover-later/)
  assert.match(source, /bwin-takeover-handback/)
  assert.match(source, /bwin-takeover-abort/)
  assert.match(source, /\/agent\/windows\/\$\{request\.windowId\}\/takeover/)
  assert.match(source, /\/agent\/windows\/\$\{request\.windowId\}\/handback/)
  assert.match(source, /\/agent\/runs\/\$\{runId\}\/cancel/)
  assert.match(source, /windowErrorCopy/)
})

test('视觉守卫：新窗口组件不使用硬编码色值，沿用既有蓝盘/语义 token', () => {
  for (const path of [
    'pages/agent/browser-window/WindowBadge.tsx',
    'pages/agent/browser-window/WindowControlBar.tsx',
    'pages/agent/browser-window/WindowTakeoverCard.tsx',
  ]) {
    const source = read(path)
    assert.equal(/#[0-9a-fA-F]{3,8}\b/.test(source), false, `${path} 出现硬编码颜色`)
  }
})