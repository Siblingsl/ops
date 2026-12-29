// AI-26（docs/53 §4.20、docs/52 §4.4/§5.4，Q4=A / D-279）：
// 能力徽标与自检弹窗统一（前端解析）守卫。
// 覆盖：
// 1) parseCapabilityDetail：server 新结构 / desktop 新结构 / 旧 server 字符串 / 旧桌面 5 布尔 / 缺字段 / 非法 JSON；
// 2) capabilityBadges 4 状态（可用/不可用/未测/未通过）与中文概括；usableSummary 原行为不变；
// 3) 7/5 探针 key+label 顺序与 server/internal/app 两个 Go 源文件一致；
// 4) SelfTestDialog SSR：全部 probes 字段、criteria、旧 detail 回退、实时 results 兼容；
// 5) onApplyRole 仅触发回调（不写路由）、无回调不渲染、能力门禁用、viewer 只读、语义化 aria；
// 6) CapabilityTag 旧 props 兼容；颜色沿用蓝色盘（无新 hex）。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const here = path.dirname(fileURLToPath(import.meta.url))
const rendererRoot = path.resolve(here, '..')
const repoRoot = path.resolve(rendererRoot, '..')
const require = createRequire(import.meta.url)
const ts = require('typescript')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

function readRenderer(relative) {
  return fs.readFileSync(path.join(rendererRoot, relative), 'utf8')
}
function readRepo(relative) {
  return fs.readFileSync(path.join(repoRoot, relative), 'utf8')
}

// vm 执行的模块返回对象带 vm realm 原型，deepStrictEqual 前 JSON 往返摊平到测试 realm。
function plain(value) {
  return JSON.parse(JSON.stringify(value))
}

// ---------------------------------------------------------------------------
// 轻量 TS/TSX 加载器：真实 react/react-dom，@/components 与 lucide 用桩替换，
// 相对路径 .ts/.tsx 经 typescript 转 CommonJS 后在 vm 执行。
// ---------------------------------------------------------------------------
const moduleCache = new Map()
const lucideStub = new Proxy({}, {
  get: (_t, key) => (key === '__esModule' ? true : () => null),
})
function DialogStub(props) {
  return React.createElement(
    'div',
    {
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': props.ariaLabel ?? (typeof props.title === 'string' ? props.title : undefined),
      'data-testid': 'stub-dialog',
    },
    props.children,
  )
}
function BadgeStub(props) {
  return React.createElement('span', { 'data-testid': 'stub-badge' }, props.children)
}
function NoticeStub(props) {
  const { icon: _icon, children, ...rest } = props
  return React.createElement('div', { ...rest, role: 'note' }, children)
}
function ButtonStub(props) {
  const { children, ...rest } = props
  return React.createElement('button', { type: 'button', ...rest }, children)
}

function loadTs(relative) {
  const full = path.join(rendererRoot, relative)
  if (moduleCache.has(full)) return moduleCache.get(full).exports
  const source = fs.readFileSync(full, 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText
  const mod = { exports: {} }
  moduleCache.set(full, mod)
  const localRequire = (name) => {
    if (name === 'react' || name === 'react/jsx-runtime' || name === 'react-dom/server') return require(name)
    if (name === 'lucide-react') return lucideStub
    if (name === '@/components/dialog') return { Dialog: DialogStub }
    if (name === '@/components/ui') return { Badge: BadgeStub, Notice: NoticeStub, Button: ButtonStub }
    if (name.startsWith('.')) {
      const base = path.resolve(path.dirname(full), name)
      for (const candidate of [base + '.ts', base + '.tsx', path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return loadTs(path.relative(rendererRoot, candidate).split(path.sep).join('/'))
        }
      }
    }
    if (name.startsWith('@/')) return {}
    return require(name)
  }
  vm.runInNewContext(compiled, {
    exports: mod.exports,
    module: mod,
    require: localRequire,
    console,
    // 复用外层内建原型，避免 vm realm 对象与测试字面量 deepStrictEqual 原型不一致。
    Object, Array, JSON, Date, Math, Number, Boolean, String, Error, Map, Set, Promise, RegExp,
    parseInt, parseFloat, isNaN,
  }, { filename: full })
  return mod.exports
}

const cap = loadTs('pages/settings/ai-access/capability.ts')
const tagMod = loadTs('pages/settings/ai-access/CapabilityTag.tsx')
const dialogMod = loadTs('pages/settings/ai-access/SelfTestDialog.tsx')
const {
  parseCapabilityDetail,
  capabilityBadges,
  usableSummary,
  buildSelfTestViewModel,
  resolveRoleApply,
  SERVER_PROBE_DEFS,
  DESKTOP_PROBE_DEFS,
  CAPABILITY_STATUS_TEXT,
  APPLY_ROLE_WRITING,
  APPLY_ROLE_VISION,
} = cap
const { CapabilityTag } = tagMod
const { SelfTestDialog } = dialogMod

// ---------------------------------------------------------------------------
// 夹具：与 AI-07/AI-08 落库结构一致（server 7 / desktop 5）
// ---------------------------------------------------------------------------
const serverProbes = [
  { key: 'chat', label: '对话连通', ok: true, skipped: false, latency_ms: 120, detail: '回复：连接正常' },
  { key: 'json', label: 'JSON 模式', ok: true, skipped: false, latency_ms: 88, detail: 'JSON 输出可解析' },
  { key: 'stream', label: '流式输出', ok: true, skipped: false, latency_ms: 200, detail: '收到 12 个流式分块' },
  { key: 'image', label: '文生图', ok: false, skipped: false, latency_ms: 1500, detail: '出图失败（模拟）' },
  { key: 'search', label: '原生联网搜索', ok: false, skipped: true, latency_ms: 0, detail: '该接口地址没有已核验的原生联网搜索契约，已跳过' },
  { key: 'tools', label: '工具调用', ok: true, skipped: false, latency_ms: 300, detail: '工具调用与结果回传正常' },
  { key: 'vision', label: '看图', ok: true, skipped: false, latency_ms: 420, detail: '识别到红色' },
]
const serverDetail = {
  probes: serverProbes,
  derived: {
    text_ok: true, json_ok: true, stream_ok: true, tools_ok: true, vision_ok: true,
    image_gen_ok: false, search_ok: false, audio_ok: false,
  },
  criteria: 'server-core-chat-tools-vision',
  tested_at: '2026-12-28T12:00:00Z',
  chat: '回复：连接正常',
  tools: '工具调用与结果回传正常',
  vision: '识别到红色',
}

const desktopProbes = [
  { key: 'text', label: '文本与流式输出', ok: true, skipped: false, latency_ms: 110, detail: '收到有效文本响应' },
  { key: 'json', label: 'JSON 输出', ok: true, skipped: false, latency_ms: 90, detail: 'JSON 可解析' },
  { key: 'tools', label: '原生工具调用', ok: false, skipped: false, latency_ms: 260, detail: '模型没有返回预期的虚拟工具调用' },
  { key: 'vision', label: '图片识别', ok: true, skipped: false, latency_ms: 380, detail: '识别到红色' },
  { key: 'image_gen', label: '图片生成', ok: false, skipped: false, latency_ms: 1400, detail: '模型返回图片格式或尺寸不符合限制' },
]
const desktopDetail = {
  probes: desktopProbes,
  derived: { text_ok: true, json_ok: true, tools_ok: false, vision_ok: true, image_gen_ok: false },
  criteria: 'desktop-core-text-json',
  tested_at: '2026-12-28T12:05:00Z',
  text_ok: true,
  json_ok: true,
  tools_ok: false,
  vision_ok: true,
  image_gen_ok: false,
}

const liveResult = {
  model: 'mock-model',
  summary: '自检完成：7/7 项通过（模型 mock-model）',
  ok: true,
  results: serverProbes,
  chat_ok: true,
  tools_ok: true,
  vision_ok: true,
  core_ok: true,
}

function renderDialog(props) {
  return renderToStaticMarkup(React.createElement(SelfTestDialog, {
    result: liveResult,
    onClose: () => {},
    ...props,
  }))
}

function findByTestId(node, id, acc = []) {
  if (Array.isArray(node)) {
    for (const child of node) findByTestId(child, id, acc)
    return acc
  }
  if (!node || typeof node !== 'object' || !node.props) return acc
  if (node.props['data-testid'] === id) acc.push(node)
  if (node.props.children !== undefined) findByTestId(node.props.children, id, acc)
  return acc
}

function dialogElement(props) {
  return SelfTestDialog({ result: liveResult, onClose: () => {}, ...props })
}

// ---------------------------------------------------------------------------
// 1. parseCapabilityDetail 兼容解析
// ---------------------------------------------------------------------------
test('AI-26 parse：server 新统一结构（probes/derived/criteria/旧字符串键）完整解析', () => {
  const parsed = parseCapabilityDetail(serverDetail)
  assert.equal(parsed.kind, 'server')
  assert.equal(parsed.criteria, 'server-core-chat-tools-vision')
  assert.equal(parsed.testedAt, '2026-12-28T12:00:00Z')
  assert.deepEqual(parsed.probes.map((p) => p.key), ['chat', 'json', 'stream', 'image', 'search', 'tools', 'vision'])
  assert.equal(parsed.probes[0].label, '对话连通')
  assert.equal(parsed.probes[4].skipped, true)
  assert.equal(parsed.probes[6].latency_ms, 420)
  assert.equal(parsed.derived.tools_ok, true)
  assert.equal(parsed.derived.audio_ok, false)
  assert.equal(parsed.legacyStrings.chat, '回复：连接正常')
  assert.equal(parsed.legacyStrings.vision, '识别到红色')
})

test('AI-26 parse：server detail 为 JSON 字符串时同样解析（DB detail 为 text）', () => {
  const parsed = parseCapabilityDetail(JSON.stringify(serverDetail))
  assert.equal(parsed.kind, 'server')
  assert.equal(parsed.probes.length, 7)
  assert.equal(parsed.derived.vision_ok, true)
})

test('AI-26 parse：desktop 新统一结构（5 probes/derived/顶层旧 5 布尔）解析', () => {
  const parsed = parseCapabilityDetail(desktopDetail)
  assert.equal(parsed.kind, 'desktop')
  assert.equal(parsed.criteria, 'desktop-core-text-json')
  assert.deepEqual(parsed.probes.map((p) => p.key), ['text', 'json', 'tools', 'vision', 'image_gen'])
  assert.deepEqual(Object.keys(parsed.legacyBools).sort(), ['image_gen_ok', 'json_ok', 'text_ok', 'tools_ok', 'vision_ok'])
  assert.equal(parsed.legacyBools.text_ok, true)
  assert.equal(parsed.legacyBools.tools_ok, false)
  assert.equal(parsed.derived.image_gen_ok, false)
})

test('AI-26 parse：旧 server {chat,tools,vision} 字符串摘要兼容', () => {
  const parsed = parseCapabilityDetail({ chat: '对话摘要', tools: '工具摘要', vision: '看图摘要' })
  assert.equal(parsed.kind, 'server')
  assert.equal(parsed.probes.length, 0)
  assert.equal(parsed.legacyStrings.chat, '对话摘要')
  assert.equal(parsed.legacyStrings.tools, '工具摘要')
  assert.equal(parsed.legacyStrings.vision, '看图摘要')
})

test('AI-26 parse：旧桌面 5 布尔 map 兼容', () => {
  const parsed = parseCapabilityDetail({
    text_ok: true, json_ok: true, tools_ok: false, vision_ok: true, image_gen_ok: false,
  })
  assert.equal(parsed.kind, 'desktop')
  assert.equal(parsed.probes.length, 0)
  assert.equal(parsed.legacyBools.text_ok, true)
  assert.equal(parsed.legacyBools.tools_ok, false)
  assert.equal(parsed.legacyBools.image_gen_ok, false)
})

test('AI-26 parse：null/undefined/{}/空串/空白/非对象均不崩且给空结构', () => {
  for (const input of [null, undefined, {}, '', '   ', 42, true]) {
    const parsed = parseCapabilityDetail(input)
    assert.equal(Array.isArray(parsed.probes), true)
    assert.equal(parsed.probes.length, 0)
    assert.equal(parsed.kind, 'unknown')
    assert.deepEqual(plain(parsed.derived), {})
    assert.deepEqual(plain(parsed.legacyBools), {})
  }
})

test('AI-26 parse：非法 JSON 字符串不抛错并标记 invalidJson', () => {
  const parsed = parseCapabilityDetail('{not-json')
  assert.equal(parsed.invalidJson, true)
  assert.equal(parsed.probes.length, 0)
  assert.equal(parsed.raw, '{not-json')
})

test('AI-26 parse：异常 probes 元素被过滤，缺 label 时回退中文探针名不崩', () => {
  const parsed = parseCapabilityDetail({
    criteria: 'server-core-chat-tools-vision',
    probes: [null, 'x', 42, { key: 'chat' }, { key: 'unknown_x', label: '自定义探针', ok: 'yes', latency_ms: '12' }],
  })
  assert.equal(parsed.probes.length, 2)
  assert.equal(parsed.probes[0].label, '对话连通')
  assert.equal(parsed.probes[0].ok, false)
  assert.equal(parsed.probes[1].label, '自定义探针')
  assert.equal(parsed.probes[1].latency_ms, 0)
})

// ---------------------------------------------------------------------------
// 2. 4 态徽标与中文概括
// ---------------------------------------------------------------------------
test('AI-26 badges：4 状态中文文案固定为 可用/不可用/未测/未通过', () => {
  assert.deepEqual(plain(CAPABILITY_STATUS_TEXT), {
    available: '可用', unavailable: '不可用', untested: '未测', failed: '未通过',
  })
})

test('AI-26 badges：全部通过 → available + 可用徽标 + 中文概括', () => {
  const result = capabilityBadges(
    { model: 'm1', tools_ok: true, vision_ok: true, tested_at: '2026-12-28T12:00:00Z' },
    true,
  )
  assert.equal(result.overall, 'available')
  assert.equal(result.warn, false)
  assert.equal(result.canWrite, true)
  assert.equal(result.canVision, true)
  assert.ok(result.badges.every((b) => b.status === 'available'))
  assert.match(result.summary, /核心能力可用/)
  assert.match(result.summary, /对话|工具调用|看图/)
})

test('AI-26 badges：tools_ok=false → failed 且概括含「缺工具调用，不能用于写作与对话」', () => {
  const result = capabilityBadges(
    { model: 'm1', tools_ok: false, vision_ok: true, tested_at: '2026-12-28T12:00:00Z' },
    true,
  )
  assert.equal(result.overall, 'failed')
  assert.equal(result.canWrite, false)
  assert.equal(result.canVision, true)
  const tools = result.badges.find((b) => b.key === 'tools')
  assert.equal(tools.status, 'failed')
  assert.equal(tools.statusText, '未通过')
  assert.match(result.summary, /缺工具调用/)
  assert.match(result.summary, /写作与对话/)
})

test('AI-26 badges：无自检记录 → untested + 引导文案', () => {
  const result = capabilityBadges(undefined, true)
  assert.equal(result.overall, 'untested')
  assert.equal(result.canWrite, false)
  assert.match(result.summary, /还没有自检结果/)
  assert.ok(result.badges.every((b) => b.status === 'untested'))
})

test('AI-26 badges：providerOK=false → unavailable（供应商级不可用）', () => {
  const result = capabilityBadges(
    { model: 'm1', tools_ok: true, vision_ok: true, tested_at: null },
    false,
  )
  assert.equal(result.overall, 'unavailable')
  assert.ok(result.badges.every((b) => b.status === 'unavailable'))
  assert.match(result.summary, /供应商测试未通过/)
})

test('AI-26 badges：桌面口径按 text/json 核心判定，旧 5 布尔可识别', () => {
  const result = capabilityBadges({
    model: 'local-m',
    text_ok: true, json_ok: true, tools_ok: false, vision_ok: true, image_gen_ok: false,
  }, true)
  assert.equal(result.kind, 'desktop')
  assert.equal(result.overall, 'available')
  assert.match(result.summary, /文本与 JSON/)
  assert.ok(result.badges.some((b) => b.key === 'text' && b.status === 'available'))
  assert.ok(result.badges.some((b) => b.key === 'image_gen' && b.status === 'failed'))
})

test('AI-26 usableSummary：原行为与返回形状逐字保持', () => {
  assert.deepEqual(plain(usableSummary(undefined, false)), {
    text: '还不能用于：写作、智能体、看图（供应商测试未通过）', warn: true,
  })
  assert.deepEqual(plain(usableSummary(undefined, true)), {
    text: '还没有自检结果，先点「自检」确认能不能用', warn: true,
  })
  assert.deepEqual(plain(usableSummary({ model: 'm', tools_ok: true, vision_ok: true, tested_at: null }, true)), {
    text: '可用于：写作 / 智能体 / 看图', warn: false,
  })
  assert.deepEqual(plain(usableSummary({ model: 'm', tools_ok: false, vision_ok: false, tested_at: null }, true)), {
    text: '可用于：写作；不可用于：智能体 / 看图', warn: true,
  })
  assert.deepEqual(plain(usableSummary({ model: 'm', tools_ok: null, vision_ok: null, tested_at: null }, true)), {
    text: '还不能用：自检未通过任何一项', warn: true,
  })
})

// ---------------------------------------------------------------------------
// 3. 探针顺序/文案与 Go 源码锁定
// ---------------------------------------------------------------------------
test('AI-26：前端 7/5 探针定义与 selftest.go / desktop_model_check.go 源码顺序文案一致', () => {
  const serverGo = readRepo('server/internal/app/selftest.go')
  const desktopGo = readRepo('server/internal/app/desktop_model_check.go')
  const serverFromGo = [...serverGo.matchAll(/\brun\("([a-z_]+)",\s*"([^"]+)"/g)]
    .map((m) => ({ key: m[1], label: m[2] }))
  const desktopFromGo = [...desktopGo.matchAll(/\bprobe\("([a-z_]+)",\s*"([^"]+)"/g)]
    .map((m) => ({ key: m[1], label: m[2] }))
  assert.equal(serverFromGo.length, 7, 'selftest.go 应提取到 7 个 run 探针')
  assert.equal(desktopFromGo.length, 5, 'desktop_model_check.go 应提取到 5 个 probe 探针')
  assert.deepEqual(plain(SERVER_PROBE_DEFS), serverFromGo)
  assert.deepEqual(plain(DESKTOP_PROBE_DEFS), desktopFromGo)
  assert.deepEqual(plain(SERVER_PROBE_DEFS.map((p) => p.key)), ['chat', 'json', 'stream', 'image', 'search', 'tools', 'vision'])
  assert.deepEqual(plain(DESKTOP_PROBE_DEFS.map((p) => p.key)), ['text', 'json', 'tools', 'vision', 'image_gen'])
})

test('AI-26：解析结果保持 detail.probes 原始顺序（server/desktop 夹具）', () => {
  assert.deepEqual(parseCapabilityDetail(serverDetail).probes.map((p) => p.key), serverProbes.map((p) => p.key))
  assert.deepEqual(parseCapabilityDetail(desktopDetail).probes.map((p) => p.key), desktopProbes.map((p) => p.key))
})

// ---------------------------------------------------------------------------
// 4. SelfTestDialog 运行时渲染
// ---------------------------------------------------------------------------
test('AI-26 Dialog：server 新 detail 展示全部 7 探针 label/耗时/detail/跳过与 criteria', () => {
  const html = renderDialog({ detail: serverDetail })
  for (const p of serverProbes) {
    assert.ok(html.includes(p.label), `缺少探针 label：${p.label}`)
    assert.ok(html.includes(p.detail), `缺少探针 detail：${p.detail}`)
  }
  assert.ok(html.includes('120 ms'), '应展示 latency_ms')
  assert.ok(html.includes('1500 ms'))
  assert.ok(html.includes('已跳过'), 'skipped 探针应显示已跳过')
  assert.ok(html.includes('ai-access-selftest-probes'))
  assert.ok(html.includes('ai-access-selftest-probe-search'))
  assert.ok(html.includes('对话连通 + 工具调用 + 看图'), 'criteria 中文说明应为服务器核心口径')
  assert.ok(html.includes('ai-access-selftest-core-chat'))
  assert.ok(html.includes('ai-access-selftest-core-tools'))
  assert.ok(html.includes('ai-access-selftest-core-vision'))
  // 语义化 dialog 与 aria-label（Dialog 桩渲染 role=dialog）。
  assert.match(html, /role="dialog"/)
  assert.ok(html.includes('aria-label="供应商能力自检详情"'))
  assert.match(html, /role="list"/)
})

test('AI-26 Dialog：desktop 新 detail 展示全部 5 探针与文本+JSON criteria', () => {
  const html = renderDialog({ detail: desktopDetail })
  for (const p of desktopProbes) {
    assert.ok(html.includes(p.label), `缺少桌面探针 label：${p.label}`)
    assert.ok(html.includes(p.detail), `缺少桌面探针 detail：${p.detail}`)
  }
  assert.ok(html.includes('文本 + JSON'), '桌面 criteria 应为文本+JSON')
  assert.ok(html.includes('ai-access-selftest-core-text'))
  assert.ok(html.includes('ai-access-selftest-core-json'))
  assert.ok(!html.includes('ai-access-selftest-core-chat'), '桌面视图不应渲染服务器 chat 核心格')
})

test('AI-26 Dialog：旧 server 字符串 detail 无 probes 时回退摘要渲染', () => {
  const html = renderDialog({
    detail: { chat: '旧对话摘要', tools: '旧工具摘要', vision: '旧看图摘要' },
  })
  assert.ok(html.includes('ai-access-selftest-legacy'))
  assert.ok(html.includes('旧对话摘要'))
  assert.ok(html.includes('旧工具摘要'))
  assert.ok(html.includes('旧看图摘要'))
  assert.ok(html.includes('ai-access-selftest-legacy-chat'))
})

test('AI-26 Dialog：旧桌面 5 布尔 map 回退为能力徽标', () => {
  const html = renderDialog({
    detail: { text_ok: true, json_ok: true, tools_ok: false, vision_ok: true, image_gen_ok: false },
  })
  assert.ok(html.includes('ai-access-selftest-legacy'))
  assert.ok(html.includes('工具调用·未通过'))
  assert.ok(html.includes('看图·通过'))
  assert.ok(html.includes('图片生成·未通过'))
})

test('AI-26 Dialog：无 detail 时兼容当前自检响应 result.results（线上旧接口形状）', () => {
  const html = renderDialog({})
  assert.ok(html.includes('ai-access-selftest-probes'))
  assert.ok(html.includes('对话连通'))
  assert.ok(html.includes('工具调用与结果回传正常'))
  assert.ok(html.includes('ai-access-selftest-core-tools'))
})

test('AI-26 Dialog：非法 JSON detail 回退原文不崩', () => {
  const html = renderDialog({ detail: '{broken' })
  assert.ok(html.includes('ai-access-selftest-legacy'))
  assert.ok(html.includes('{broken'))
})

// ---------------------------------------------------------------------------
// 5. onApplyRole 回调 / 权限 / 无回调
// ---------------------------------------------------------------------------
test('AI-26 Dialog：无 onApplyRole 时不渲染套用区域（AiAccessPage 现调用保持不变）', () => {
  const html = renderDialog({ detail: serverDetail })
  assert.ok(!html.includes('ai-access-apply-roles'))
})

test('AI-26 Dialog：能力通过时按钮可用，点击仅以 (role,providerId,model) 触发回调', () => {
  const calls = []
  const tree = dialogElement({
    detail: serverDetail,
    providerId: 'prov-1',
    model: 'm1',
    onApplyRole: (...args) => calls.push(args),
  })
  const writing = findByTestId(tree, 'ai-access-apply-writing')[0]
  const vision = findByTestId(tree, 'ai-access-apply-vision')[0]
  assert.ok(writing && vision)
  assert.equal(writing.props.disabled, false)
  assert.equal(vision.props.disabled, false)
  writing.props.onClick()
  vision.props.onClick()
  assert.deepEqual(calls, [
    [APPLY_ROLE_WRITING, 'prov-1', 'm1'],
    [APPLY_ROLE_VISION, 'prov-1', 'm1'],
  ])
  assert.equal(APPLY_ROLE_WRITING, 'agent_chat')
  assert.equal(APPLY_ROLE_VISION, 'metric_screenshot')
})

test('AI-26 Dialog：tools/vision 不满足时按钮禁用且点击不触发回调', () => {
  const calls = []
  const tree = dialogElement({
    detail: desktopDetail, // tools=false, vision=true
    providerId: 'p',
    onApplyRole: (...args) => calls.push(args),
  })
  const writing = findByTestId(tree, 'ai-access-apply-writing')[0]
  const vision = findByTestId(tree, 'ai-access-apply-vision')[0]
  assert.equal(writing.props.disabled, true)
  assert.equal(vision.props.disabled, false)
  writing.props.onClick()
  assert.equal(calls.length, 0)
  vision.props.onClick()
  assert.equal(calls.length, 1)
  const html = renderDialog({ detail: desktopDetail, onApplyRole: () => {} })
  assert.ok(html.includes('工具调用自检未通过'))
})

test('AI-26 Dialog：未自检（null）时按钮禁用并提示先自检', () => {
  const tree = dialogElement({
    detail: { criteria: 'server-core-chat-tools-vision', probes: [] },
    onApplyRole: () => {},
  })
  const writing = findByTestId(tree, 'ai-access-apply-writing')[0]
  assert.equal(writing.props.disabled, true)
  const html = renderDialog({ detail: { probes: [] }, onApplyRole: () => {} })
  assert.ok(html.includes('尚未完成工具调用自检'))
})

test('AI-26 Dialog：viewer（readOnly）两按钮禁用、显示只读原因且点击不回调', () => {
  const calls = []
  const tree = dialogElement({
    detail: serverDetail,
    readOnly: true,
    roleReadOnlyHint: '你是观察者，只能查看。',
    onApplyRole: (...args) => calls.push(args),
  })
  for (const id of ['ai-access-apply-writing', 'ai-access-apply-vision']) {
    const el = findByTestId(tree, id)[0]
    assert.equal(el.props.disabled, true, `${id} 应对 viewer 禁用`)
    el.props.onClick()
  }
  assert.equal(calls.length, 0)
  const html = renderDialog({ detail: serverDetail, readOnly: true, roleReadOnlyHint: '你是观察者，只能查看。', onApplyRole: () => {} })
  assert.ok(html.includes('你是观察者，只能查看。'))
})

test('AI-26 Dialog：canApplyRole=false 时禁用；无回调时即使 readOnly 也不渲染区域', () => {
  const tree = dialogElement({ detail: serverDetail, canApplyRole: false, onApplyRole: () => {} })
  assert.equal(findByTestId(tree, 'ai-access-apply-writing')[0].props.disabled, true)
  const html = renderDialog({ detail: serverDetail, readOnly: true })
  assert.ok(!html.includes('ai-access-apply-roles'))
})

test('AI-26 Dialog：resolveRoleApply 纯函数闸门与回调无关（无回调不启用）', () => {
  const noCb = resolveRoleApply({ flags: { tools: true, vision: true }, hasCallback: false })
  assert.equal(noCb.writing.enabled, false)
  const ok = resolveRoleApply({ flags: { tools: true, vision: true }, hasCallback: true })
  assert.equal(ok.writing.enabled, true)
  const viewer = resolveRoleApply({ flags: { tools: true }, hasCallback: true, readOnly: true })
  assert.equal(viewer.writing.enabled, false)
  assert.match(viewer.writing.reason, /观察者/)
})

test('AI-26 源码守卫：SelfTestDialog 不直接调用任何写路由 API', () => {
  const source = readRenderer('pages/settings/ai-access/SelfTestDialog.tsx')
  assert.ok(!source.includes("@/lib/api"), '弹窗不得引入 @/lib/api')
  assert.ok(!/\b(?:post|put|patch|fetch)\s*\(/.test(source), '弹窗不得出现 post/put/patch/fetch 调用')
  assert.ok(source.includes('onApplyRole?.(role, pid, modelName)'), '点击必须只转交 onApplyRole 回调')
})

// ---------------------------------------------------------------------------
// 6. CapabilityTag 旧 props 兼容 + 颜色/语义
// ---------------------------------------------------------------------------
test('AI-26 CapabilityTag：旧 {label,ok} 三态文案/class 完全保留', () => {
  const pass = renderToStaticMarkup(React.createElement(CapabilityTag, { label: '工具调用', ok: true }))
  assert.ok(pass.includes('工具调用·通过'))
  assert.ok(pass.includes('bg-ink-50 text-ink-700'))
  const fail = renderToStaticMarkup(React.createElement(CapabilityTag, { label: '看图', ok: false }))
  assert.ok(fail.includes('看图·未通过'))
  assert.ok(fail.includes('text-danger'))
  const unknown = renderToStaticMarkup(React.createElement(CapabilityTag, { label: '看图', ok: null }))
  assert.ok(unknown.includes('看图·未测试'))
  assert.ok(unknown.includes('text-mist-400'))
  const undef = renderToStaticMarkup(React.createElement(CapabilityTag, { label: '看图' }))
  assert.ok(undef.includes('看图·未测试'))
})

test('AI-26 CapabilityTag：新增 status 4 态中文渲染且带 aria-label', () => {
  for (const [status, text] of [
    ['available', '可用'], ['unavailable', '不可用'], ['untested', '未测'], ['failed', '未通过'],
  ]) {
    const html = renderToStaticMarkup(React.createElement(CapabilityTag, { label: '工具调用', status }))
    assert.ok(html.includes(`工具调用·${text}`), `${status} 应渲染 ${text}`)
    assert.match(html, /role="status"/)
    assert.ok(html.includes('aria-label='))
  }
})

test('AI-26 颜色盘：三个写集源文件不引入新 hex 色值，沿用 ink/mist 蓝色 token', () => {
  for (const file of [
    'pages/settings/ai-access/CapabilityTag.tsx',
    'pages/settings/ai-access/capability.ts',
    'pages/settings/ai-access/SelfTestDialog.tsx',
  ]) {
    const source = readRenderer(file)
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(source), `${file} 不得内联 hex 颜色（沿用蓝色盘 token）`)
  }
  const tagSource = readRenderer('pages/settings/ai-access/CapabilityTag.tsx')
  const dialogSource = readRenderer('pages/settings/ai-access/SelfTestDialog.tsx')
  assert.ok(tagSource.includes('bg-ink-50'), 'CapabilityTag 应沿用 ink 蓝 token')
  assert.ok(dialogSource.includes('bg-ink-50'), 'SelfTestDialog 应沿用 ink 蓝 token')
})

test('AI-26/F-15：自检触发按钮仍仅 owner/editor 可见（viewer 只读），弹窗 readOnly 为 additive 能力', () => {
  const providerCard = readRenderer('pages/settings/ai-access/ProviderCard.tsx')
  assert.match(providerCard, /\(isOwner \|\| me\?\.role === 'editor'\)/, '自检/测试操作区必须保持 owner/editor 门控')
  assert.ok(providerCard.includes('onSelfTest(p)'), '自检按钮接线不得丢失')
  // viewer 只读说明仍在页面层（AiAccessPage 既有 Notice）。
  const page = readRenderer('pages/settings/ai-access/AiAccessPage.tsx')
  assert.ok(page.includes("me?.role === 'viewer'"), 'AiAccessPage 必须保留 viewer 只读提示')
})

test('AI-27 装配后：AiAccessPage 以 result/onClose/onApplyRole 接线 SelfTestDialog（显式确认保存契约）', () => {
  // 主窗口 2026-12-28 裁决 A：本用例由 AI-26「装配前快照」等价更新为 AI-27 装配后断言；
  // 其余 AI-26 探针/徽标/权限断言一律不动。
  const page = readRenderer('pages/settings/ai-access/AiAccessPage.tsx')
  assert.match(page, /<SelfTestDialog[\s\S]*?result=\{selfTest\.result\}[\s\S]*?onClose=\{\(\) => setSelfTest\(null\)\}[\s\S]*?onApplyRole=\{handleApplyRole\}/)
  assert.ok(page.includes('onApplyRole'), 'AI-27 必须正向接线 onApplyRole，弹窗才显示显式套用区')
  assert.ok(page.includes('planRoleApply'), '套用必须先经 AI-22 planRoleApply 判定空槽位/占用')
  assert.ok(page.includes('applyRoleFromSelfTest'), '保存必须走 AI-22 applyRoleFromSelfTest 显式入口')
  assert.ok(page.includes('confirm('), '已有自定义路由占用时必须弹显式确认，禁止自动覆盖')
})
