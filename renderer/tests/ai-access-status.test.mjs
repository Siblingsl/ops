// AI-21（docs/53 §4.15 / §2.4 冻结契约；docs/52 §4.3 流程 D、§4.8、§5.2 B02、§5.4）：
// 顶部状态条 StatusPanel + 问题修复区 RepairIssues 守卫。
//
// 覆盖：
// 1) 源码静态契约：容器 testid、语义化标题/aria、getAiOverview + /ai/status 降级四字段、
//    内部 target 映射、未知 target 不渲染 href、无 any / 无密钥字段 / 无写调用、蓝色盘 token、roleReadOnlyHint；
// 2) 纯函数运行时（vm 加载真实 TS）：severity 排序、target→内部 key 映射与未知拒绝、角色只读差异；
// 3) 取数编排：overview 成功不调 status；overview 失败降级 /ai/status 并保留 4 字段；双失败 reject；
// 4) react-dom/server SSR + 元素树点击：issues 渲染/排序、动作回调、未知 target 纯文本无 href、
//    owner/editor/viewer 禁用差异与提示、空态、降级态、桌面 null/待应用摘要、错误重试。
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

const repairSource = readRenderer('pages/settings/ai-access/RepairIssues.tsx')
const statusSource = readRenderer('pages/settings/ai-access/StatusPanel.tsx')
const uiSource = readRenderer('components/ui.tsx')
const aiAccessSource = readRenderer('lib/ai-access.ts')

// ---------------------------------------------------------------------------
// 轻量 TS/TSX 加载器：真实 react/react-dom；@/components/ui 与 @/lib/api 用可控桩，
// @/lib/ai-access 加载 AI-15 真实模块（其 ./api 重定向到同一 apiStub）。
// ---------------------------------------------------------------------------
const moduleCache = new Map()
const lucideStub = new Proxy({}, {
  get: (_t, key) => (key === '__esModule' ? true : () => null),
})

const roleReadOnlyHint = {
  owner: '只有工作区所有者可以修改',
  writer: '观察者只能查看，需要编辑者或所有者修改',
}

function ButtonStub(props) {
  const { children, disabledHint, ...rest } = props
  return React.createElement('button', { type: 'button', ...rest }, children)
}
function NoticeStub(props) {
  const { icon, children, tone, ...rest } = props
  return React.createElement('div', { ...rest }, children)
}
function BadgeStub(props) {
  const { children, tone, ...rest } = props
  return React.createElement('span', rest, children)
}
const cnStub = (...args) => args.filter(Boolean).join(' ')
const uiStub = { Button: ButtonStub, Notice: NoticeStub, Badge: BadgeStub, cn: cnStub, roleReadOnlyHint }

/** 可控 /ai/overview 与 /ai/status 响应桩（不访问真实网络）。 */
const apiCalls = []
let overviewHandler = null
let statusHandler = null
const legacyFixture = { ready: false, vision_route: true, image_route: false, tokens_today: 123 }
const apiStub = {
  get: async (p, init) => {
    apiCalls.push({ path: p, init })
    if (p === '/ai/overview') {
      if (overviewHandler) return overviewHandler()
      throw new Error('stub: /ai/overview unavailable')
    }
    if (p === '/ai/status') {
      if (statusHandler) return statusHandler()
      return legacyFixture
    }
    throw new Error(`stub: unexpected GET ${p}`)
  },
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
    if (name === '@/components/ui') return uiStub
    if (name === '@/lib/api') return apiStub
    if (name === '@/lib/ai-access') return loadTs('lib/ai-access.ts')
    if (name.startsWith('@/')) return {}
    if (name.startsWith('.')) {
      const base = path.resolve(path.dirname(full), name)
      for (const candidate of [base + '.ts', base + '.tsx', path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          if (candidate === path.join(rendererRoot, 'lib', 'api.ts')) return apiStub
          return loadTs(path.relative(rendererRoot, candidate).split(path.sep).join('/'))
        }
      }
    }
    return require(name)
  }
  vm.runInNewContext(compiled, {
    exports: mod.exports,
    module: mod,
    require: localRequire,
    console,
    Object, Array, JSON, Date, Math, Number, Boolean, String, Error, Map, Set, Promise, RegExp,
    parseInt, parseFloat, isNaN,
  }, { filename: full })
  return mod.exports
}

const repairMod = loadTs('pages/settings/ai-access/RepairIssues.tsx')
const statusMod = loadTs('pages/settings/ai-access/StatusPanel.tsx')
const aiAccessMod = loadTs('lib/ai-access.ts')
const {
  RepairIssues,
  resolveIssueNavKey,
  sortIssuesBySeverity,
  resolveStatusPermission,
  AI_ACCESS_NAV_PATHS,
} = repairMod
const { StatusPanel, StatusPanelView, loadAiStatusData, dispatchIssueAction } = statusMod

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

function render(element) {
  // 去掉 SSR 在文本/表达式相邻处插入的 <!-- --> 注释，便于对插值文案做 includes 断言。
  return renderToStaticMarkup(element).replace(/<!--[\s\S]*?-->/g, '')
}

// ---------------------------------------------------------------------------
// 夹具：覆盖缺模型 / 未自检 / tools 未过 / vision 未过 / 桌面离线 / 预算 80% / 熔断 / 未知 target
// ---------------------------------------------------------------------------
const issues = [
  {
    code: 'ai_budget_near_limit', severity: 'warning',
    message: '今日 AI token 用量已达每日上限的 80%（800 / 1000），请注意用量。',
    action_label: '查看用量与上限', action_target: '/settings/budget',
  },
  {
    code: 'ai_default_route_missing', severity: 'error',
    message: '尚未设置「写作与对话」默认模型（default 路由缺失），AI 写作与智能体对话将无法调用。',
    action_label: '去设置默认模型', action_target: '/settings/models?focus=roles',
  },
  {
    code: 'ai_main_model_not_tested', severity: 'warning',
    message: '主写作模型尚未完成能力自检，建议先运行「对话 + 工具调用」自检。',
    action_label: '去自检', action_target: '/settings/models?focus=providers',
  },
  {
    code: 'ai_main_tools_unavailable', severity: 'error',
    message: '主写作模型自检未通过工具调用（tools_ok=false），不能用于写作与智能体工具。',
    action_label: '重新自检', action_target: '/settings/models?focus=providers',
  },
  {
    code: 'ai_vision_capability_failed', severity: 'error',
    message: '视觉模型自检未通过看图能力（vision_ok=false），请更换支持图片输入的模型。',
    action_label: '重新自检', action_target: '/settings/models?focus=providers',
  },
  {
    code: 'desktop_device_offline', severity: 'warning',
    message: '本机设备已登记但桌面通道当前离线，请打开桌面端并确认网络与登录状态。',
    action_label: '查看本机状态', action_target: '/settings/local/ai',
  },
  {
    code: 'ai_provider_circuit_open', severity: 'error',
    message: '以下 AI 服务处于熔断状态，短时间内不会继续请求：模拟供应商；恢复后会自动重试。',
    action_label: '查看供应商', action_target: '/settings/models?focus=providers',
  },
  {
    code: 'ai_vision_route_missing', severity: 'warning',
    message: '尚未配置视觉识图模型（metric_screenshot 路由缺失）。',
    action_label: '配置视觉模型', action_target: '/settings/models?focus=roles',
  },
  {
    code: 'custom_unknown_target', severity: 'info',
    message: '后端返回了前端不认识的动作目标，应只显示文本而不是链接。',
    action_label: '未知动作', action_target: 'https://evil.example.test/x',
  },
]

const overviewFixture = {
  readiness: { ready: false, server_ready: false, desktop_applied: false, issues: [] },
  issues,
  roles: [],
  tasks: [],
  task_aliases: [],
  external_tasks: [],
  providers: [],
  settings: {
    ai_limit_enabled: true, ai_limit_daily_tokens: 1000,
    ai_sampling_configured: false, review_weekly_draft_enabled: false,
  },
  search: { configured: false, provider_kind: '', status: 'unconfigured' },
  desktop: {
    available: true, global_enabled: true, policy_enabled: true, allow_member_endpoints: true,
    authorization_revision: 3, device_count: 1, online_connections: 0, route_revision: 1,
    stale_route_devices: 0, stale_auth_connections: 0, draft_pending: false, applied: false,
  },
}

function resetStubs() {
  apiCalls.length = 0
  overviewHandler = null
  statusHandler = null
}

// ---------------------------------------------------------------------------
// 1. 源码静态契约
// ---------------------------------------------------------------------------
test('AI-21 源码：容器固定 testid、语义化 section/h2/h3/ul 与 aria-label', () => {
  assert.match(statusSource, /data-testid="ai-access-status-panel"/)
  assert.match(statusSource, /<section[\s\S]*?aria-label="AI 接入状态与问题修复"/)
  assert.match(statusSource, /<h2[\s\S]*?AI 接入状态/)
  assert.match(repairSource, /<h3[^>]*>问题修复<\/h3>/)
  assert.match(repairSource, /<ul[^>]*aria-label="AI 接入问题列表"/)
  // 状态区使用 role=status / role=alert / role=note 语义。
  assert.match(statusSource, /role="status"/)
  assert.match(statusSource, /role="alert"/)
  assert.match(repairSource, /role="note"/)
})

test('AI-21 源码：优先 getAiOverview，失败降级 /ai/status 且保留旧四字段与降级中文案', () => {
  assert.match(statusSource, /import\s*\{[^}]*getAiOverview[^}]*\}\s*from\s*'@\/lib\/ai-access'/)
  assert.match(statusSource, /getAiOverview\(\)/)
  assert.match(statusSource, /get\s*<\s*AiStatusLegacy\s*>\s*\(\s*'\/ai\/status'/)
  for (const field of ['ready', 'vision_route', 'image_route', 'tokens_today']) {
    assert.ok(statusSource.includes(`status.${field}`), `降级视图必须读取 status.${field}`)
  }
  assert.match(statusSource, /概览暂不可用，已显示基础状态/)
  assert.match(statusSource, /GET \/ai\/overview 读取失败/)
})

test('AI-21 源码：action_target 经白名单校验，不渲染 href/外部 URL，无写调用', () => {
  assert.match(repairSource, /isAiIssueActionTarget/)
  assert.match(repairSource, /resolveIssueNavKey/)
  for (const source of [repairSource, statusSource]) {
    assert.doesNotMatch(source, /href\s*=/, '问题区不得渲染任何 href（动作只走回调按钮）')
    assert.doesNotMatch(source, /https?:\/\//, '不得出现外部 URL 字面量')
    assert.doesNotMatch(source, /\bany\b/, '不得使用 any（未知 JSON 用 unknown）')
    assert.doesNotMatch(source, /api_key_enc|api[_-]?key/i, '不得读取密钥字段')
    assert.doesNotMatch(source, /\b(?:post|put|patch|del)\s*[<(]/, '状态条/修复区不得出现写方法调用')
    assert.doesNotMatch(source, /\bfetch\s*\(/, '不得绕过 api helper 裸 fetch')
  }
  // 未知 target 分支必须是纯文本 testid，而不是锚点。
  assert.match(repairSource, /ai-access-issue-action-text/)
})

test('AI-21 源码：9 个内部导航 key 与 7 个冻结路径映射齐全，且沿用 roleReadOnlyHint', () => {
  for (const key of [
    'overview', 'roles', 'providers', 'advanced', 'desktop-policy',
    'local-ai', 'admin', 'budget', 'hot-sources',
  ]) {
    assert.ok(repairSource.includes(`'${key}'`), `缺少导航 key：${key}`)
  }
  for (const target of [
    '/settings/models?focus=providers',
    '/settings/models?focus=roles',
    '/settings/models?focus=advanced',
    '/settings/budget',
    '/settings/desktop-ai',
    '/settings/local/ai',
    '/settings/hot-sources',
  ]) {
    assert.ok(repairSource.includes(`'${target}'`), `缺少冻结 target 映射：${target}`)
  }
  assert.match(repairSource, /roleReadOnlyHint\.owner/)
  assert.match(repairSource, /roleReadOnlyHint\.writer/)
  // 文案唯一来源仍在 components/ui.tsx，防止复制漂移。
  assert.match(uiSource, /owner:\s*'只有工作区所有者可以修改'/)
  assert.match(uiSource, /writer:\s*'观察者只能查看，需要编辑者或所有者修改'/)
})

test('AI-21 源码：不内联 hex 品牌色，沿用 ink/mist/语义 token 蓝色盘', () => {
  for (const source of [repairSource, statusSource]) {
    assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b/, '新组件不得内联 hex，沿用既有 token 类')
    assert.match(source, /text-ink-|bg-ink-|border-mist-|text-mist-|bg-white/, '应使用 ink/mist/白卡 token')
  }
})

// ---------------------------------------------------------------------------
// 2. 纯函数运行时
// ---------------------------------------------------------------------------
test('AI-21 纯函数：sortIssuesBySeverity 按 error→warning→info 稳定排序', () => {
  const plain = (value) => JSON.parse(JSON.stringify(value))
  const input = [
    { code: 'w1', severity: 'warning' },
    { code: 'e1', severity: 'error' },
    { code: 'i1', severity: 'info' },
    { code: 'e2', severity: 'error' },
    { code: 'w2', severity: 'warning' },
  ]
  const sorted = sortIssuesBySeverity(input)
  assert.deepEqual(plain(sorted.map((i) => i.code)), ['e1', 'e2', 'w1', 'w2', 'i1'])
  // 不修改原数组。
  assert.deepEqual(input.map((i) => i.code), ['w1', 'e1', 'i1', 'e2', 'w2'])
  // 未知级别排最后且不抛错。
  const weird = sortIssuesBySeverity([{ code: 'x', severity: 'mystery' }, { code: 'e', severity: 'error' }])
  assert.deepEqual(plain(weird.map((i) => i.code)), ['e', 'x'])
})

test('AI-21 纯函数：resolveIssueNavKey 七个白名单路径映射到内部 key，未知/外部值返回 null', () => {
  const cases = [
    ['/settings/models?focus=providers', 'providers'],
    ['/settings/models?focus=roles', 'roles'],
    ['/settings/models?focus=advanced', 'advanced'],
    ['/settings/budget', 'budget'],
    ['/settings/desktop-ai', 'desktop-policy'],
    ['/settings/local/ai', 'local-ai'],
    ['/settings/hot-sources', 'hot-sources'],
  ]
  for (const [target, key] of cases) {
    assert.equal(resolveIssueNavKey(target), key, `${target} → ${key}`)
  }
  for (const bad of [
    'https://evil.example.test/x',
    'http://127.0.0.1:8080/ai/overview',
    '/settings/unknown',
    '/settings/models?focus=roles&task=default',
    '',
    null,
    undefined,
    42,
  ]) {
    assert.equal(resolveIssueNavKey(bad), null, `非法 target 必须返回 null：${String(bad)}`)
  }
  // 9 个内部 key 都有内部路径（含 overview/admin 预留），且全部为站内路径。
  for (const key of Object.keys(AI_ACCESS_NAV_PATHS)) {
    assert.ok(AI_ACCESS_NAV_PATHS[key].startsWith('/settings/'), `${key} 路径必须是站内 /settings/...`)
    assert.doesNotMatch(AI_ACCESS_NAV_PATHS[key], /https?:\/\//)
  }
})

test('AI-21 纯函数：owner/editor/viewer/未知角色只读差异与 roleReadOnlyHint', () => {
  const owner = resolveStatusPermission('owner')
  assert.equal(owner.canWrite, true)
  assert.equal(owner.readOnly, false)
  assert.equal(owner.hint, null)

  const editor = resolveStatusPermission('editor')
  assert.equal(editor.canWrite, false)
  assert.equal(editor.readOnly, true)
  assert.equal(editor.hint, roleReadOnlyHint.owner)
  assert.equal(editor.roleLabel, '编辑者')

  const viewer = resolveStatusPermission('viewer')
  assert.equal(viewer.canWrite, false)
  assert.equal(viewer.readOnly, true)
  assert.equal(viewer.hint, roleReadOnlyHint.writer)
  assert.equal(viewer.roleLabel, '观察者')

  const unknown = resolveStatusPermission(undefined)
  assert.equal(unknown.readOnly, true, '角色未加载时保守只读')
  assert.equal(unknown.hint, roleReadOnlyHint.writer)
})

// ---------------------------------------------------------------------------
// 3. 取数编排：overview 优先 + /ai/status 降级
// ---------------------------------------------------------------------------
test('AI-21 loader：overview 成功时只调 /ai/overview，不调 /ai/status', async () => {
  resetStubs()
  const calls = []
  const data = await loadAiStatusData({
    getOverview: async () => { calls.push('/ai/overview'); return overviewFixture },
    getLegacyStatus: async () => { calls.push('/ai/status'); return legacyFixture },
  })
  assert.equal(data.kind, 'overview')
  assert.equal(data.overview, overviewFixture)
  assert.deepEqual(calls, ['/ai/overview'])
})

test('AI-21 loader：overview 失败降级 /ai/status，保留 ready/vision_route/image_route/tokens_today', async () => {
  resetStubs()
  const calls = []
  const data = await loadAiStatusData({
    getOverview: async () => { calls.push('/ai/overview'); throw new Error('500') },
    getLegacyStatus: async () => {
      calls.push('/ai/status')
      return { ready: true, vision_route: false, image_route: true, tokens_today: 88 }
    },
  })
  assert.equal(data.kind, 'fallback')
  assert.deepEqual(calls, ['/ai/overview', '/ai/status'], '必须先 overview 后降级 status')
  assert.deepEqual(
    {
      ready: data.status.ready,
      vision_route: data.status.vision_route,
      image_route: data.status.image_route,
      tokens_today: data.status.tokens_today,
    },
    { ready: true, vision_route: false, image_route: true, tokens_today: 88 },
  )
})

test('AI-21 loader：overview 与 status 都失败时 reject（组件展示错误态）', async () => {
  resetStubs()
  await assert.rejects(loadAiStatusData({
    getOverview: async () => { throw new Error('overview down') },
    getLegacyStatus: async () => { throw new Error('status down') },
  }))
})

test('AI-21 集成：默认依赖走真实 AI-15 getAiOverview 与 apiStub，失败后请求 /ai/status', async () => {
  resetStubs()
  overviewHandler = async () => { throw new Error('network error') }
  statusHandler = async () => legacyFixture
  const data = await loadAiStatusData()
  assert.equal(data.kind, 'fallback')
  assert.equal(data.status.tokens_today, 123)
  assert.deepEqual(apiCalls.map((c) => c.path), ['/ai/overview', '/ai/status'])
  // AI-15 模块确实被加载且导出收窄函数（契约未被改动）。
  assert.equal(typeof aiAccessMod.getAiOverview, 'function')
  assert.equal(typeof aiAccessMod.isAiIssueActionTarget, 'function')
})

// ---------------------------------------------------------------------------
// 4. RepairIssues SSR / 元素树
// ---------------------------------------------------------------------------
function repairElement(props) {
  return RepairIssues({ issues: [], role: 'owner', ...props })
}

test('AI-21 RepairIssues：按 severity 排序渲染全部中文 message 与严重度徽标', () => {
  const html = render(React.createElement(RepairIssues, { issues, role: 'owner' }))
  // 排序后 error 项（default 缺失）必须出现在 warning（budget 80%）之前。
  const posError = html.indexOf('尚未设置「写作与对话」默认模型')
  const posWarning = html.indexOf('今日 AI token 用量已达每日上限的 80%')
  assert.ok(posError >= 0 && posWarning >= 0)
  assert.ok(posError < posWarning, 'error 必须排在 warning 之前')
  for (const message of [
    '主写作模型尚未完成能力自检',
    '工具调用（tools_ok=false）',
    '看图能力（vision_ok=false）',
    '桌面通道当前离线',
    '处于熔断状态',
    '视觉识图模型（metric_screenshot 路由缺失）',
  ]) {
    assert.ok(html.includes(message), `缺少 issue 文案：${message}`)
  }
  assert.ok(html.includes('错误') && html.includes('警告') && html.includes('提示'))
  assert.match(html, /data-severity="error"/)
  assert.match(html, /data-severity="warning"/)
  assert.match(html, /data-severity="info"/)
  // 英文 code 不直出到 DOM（仅用于 React key 与后端契约，用户只看中文 message/徽标）。
  assert.ok(!html.includes('ai_default_route_missing'), 'issue code 不得渲染到 DOM')
})

test('AI-21 RepairIssues：合法 target 渲染按钮，点击经 onNavigate 映射到内部 key', () => {
  const navigated = []
  const tree = repairElement({
    issues: [issues[1]], // ai_default_route_missing → roles
    role: 'owner',
    onNavigate: (key) => navigated.push(key),
  })
  const buttons = findByTestId(tree, 'ai-access-issue-action')
  assert.equal(buttons.length, 1)
  assert.equal(buttons[0].props.disabled, false)
  assert.equal(buttons[0].props['data-nav-key'], 'roles')
  buttons[0].props.onClick()
  assert.deepEqual(navigated, ['roles'])

  // onAction 优先：RepairIssues 调用 onAction(issue)；StatusPanel 再做映射（见下一测试）。
  const actionCalls = []
  const tree2 = repairElement({
    issues: [issues[0]], // budget
    role: 'owner',
    onAction: (issue) => actionCalls.push(issue.code),
    onNavigate: (key) => navigated.push(`nav:${key}`),
  })
  findByTestId(tree2, 'ai-access-issue-action')[0].props.onClick()
  assert.deepEqual(actionCalls, ['ai_budget_near_limit'])
  assert.deepEqual(navigated, ['roles'], '提供 onAction 时 RepairIssues 不直接调 onNavigate')
})

test('AI-21 RepairIssues：未知 target 只渲染文本，无按钮/无 href', () => {
  const tree = repairElement({ issues: [issues[8]], role: 'owner', onNavigate: () => {} })
  const texts = findByTestId(tree, 'ai-access-issue-action-text')
  assert.equal(texts.length, 1)
  assert.equal(texts[0].props.children, '未知动作')
  assert.equal(findByTestId(tree, 'ai-access-issue-action').length, 0)
  const html = render(React.createElement(RepairIssues, {
    issues: [issues[8]], role: 'owner', onNavigate: () => {},
  }))
  assert.ok(html.includes('未知动作'))
  assert.ok(!/<a\b/i.test(html), '不得渲染锚点')
  assert.ok(!/href=/.test(html), '不得出现 href 属性')
  assert.ok(!html.includes('evil.example.test'), '不得把外部 target 字符串渲染到 DOM')
})

test('AI-21 RepairIssues：owner 可点；editor/viewer 按钮禁用并显示 roleReadOnlyHint 差异', () => {
  // owner
  const ownerTree = repairElement({ issues: [issues[1]], role: 'owner', onNavigate: () => {} })
  assert.equal(findByTestId(ownerTree, 'ai-access-issue-action')[0].props.disabled, false)
  assert.equal(findByTestId(ownerTree, 'ai-access-readonly-hint').length, 0)

  // editor：owner 口径提示
  const editorNav = []
  const editorTree = repairElement({
    issues: [issues[1]], role: 'editor', onNavigate: (k) => editorNav.push(k),
  })
  const editorBtn = findByTestId(editorTree, 'ai-access-issue-action')[0]
  assert.equal(editorBtn.props.disabled, true)
  assert.equal(editorBtn.props.title, roleReadOnlyHint.owner)
  assert.equal(findByTestId(editorTree, 'ai-access-readonly-hint').length, 1)
  const editorHtml = render(React.createElement(RepairIssues, {
    issues: [issues[1]], role: 'editor', onNavigate: () => {},
  }))
  assert.ok(editorHtml.includes(roleReadOnlyHint.owner))
  assert.ok(editorHtml.includes('编辑者'))
  assert.ok(editorHtml.includes('不能修改供应商、路由或策略'))
  assert.ok(!editorHtml.includes(roleReadOnlyHint.writer), 'editor 不应使用观察者口径文案')
  // 禁用按钮的点击不产生导航（React 禁用态；直接校验 disabled 契约）。
  assert.equal(editorNav.length, 0)

  // viewer：writer 口径提示
  const viewerTree = repairElement({ issues: [issues[1]], role: 'viewer', onNavigate: () => {} })
  const viewerBtn = findByTestId(viewerTree, 'ai-access-issue-action')[0]
  assert.equal(viewerBtn.props.disabled, true)
  assert.equal(viewerBtn.props.title, roleReadOnlyHint.writer)
  const viewerHtml = render(React.createElement(RepairIssues, {
    issues: [issues[1]], role: 'viewer', onNavigate: () => {},
  }))
  assert.ok(viewerHtml.includes(roleReadOnlyHint.writer))
  assert.ok(viewerHtml.includes('观察者'))
  assert.ok(!viewerHtml.includes(roleReadOnlyHint.owner))
})

test('AI-21 RepairIssues：空列表渲染空态且不渲染 ul', () => {
  const html = render(React.createElement(RepairIssues, { issues: [], role: 'owner' }))
  assert.ok(html.includes('ai-access-issues-empty'))
  assert.ok(html.includes('当前没有需要处理的问题'))
  assert.ok(!/<ul\b/.test(html))
})

// ---------------------------------------------------------------------------
// 5. StatusPanelView SSR：overview / 降级 / 桌面 null / 加载 / 错误
// ---------------------------------------------------------------------------
function panelView(props) {
  return StatusPanelView({ view: null, role: 'owner', ...props })
}

test('AI-21 StatusPanel：overview 正常渲染容器、就绪摘要、桌面摘要与问题区', () => {
  const html = render(React.createElement(StatusPanelView, {
    view: { kind: 'overview', overview: overviewFixture },
    role: 'owner',
    onNavigate: () => {},
  }))
  assert.ok(html.includes('data-testid="ai-access-status-panel"'))
  assert.ok(html.includes('AI 接入状态'))
  assert.ok(html.includes('ai-access-readiness-summary'))
  assert.match(html, /data-ready="false"/)
  assert.ok(html.includes('AI 尚未就绪'))
  assert.ok(html.includes('ai-access-desktop-summary'))
  assert.match(html, /data-state="pending"/)
  assert.ok(html.includes('在线连接 0 个'))
  // 问题区已装配。
  assert.ok(html.includes('ai-access-repair-issues'))
  assert.ok(html.includes('尚未设置「写作与对话」默认模型'))
  // owner 徽标。
  assert.ok(html.includes('所有者 · 可修改'))
})

test('AI-21 StatusPanel：desktop=null（admin_override）显示不可读态且不崩', () => {
  const overview = { ...overviewFixture, desktop: null }
  const html = render(React.createElement(StatusPanelView, {
    view: { kind: 'overview', overview },
    role: 'owner',
    adminOverride: true,
  }))
  assert.match(html, /data-testid="ai-access-desktop-summary"[^>]*data-state="unreadable"/)
  assert.ok(html.includes('系统管理员代访工作区时不能读取桌面 AI 状态'))

  const htmlMember = render(React.createElement(StatusPanelView, {
    view: { kind: 'overview', overview },
    role: 'viewer',
  }))
  assert.ok(htmlMember.includes('桌面 AI 状态当前不可读'))
})

test('AI-21 StatusPanel：desktop.applied=true 显示已应用摘要', () => {
  const overview = {
    ...overviewFixture,
    desktop: { ...overviewFixture.desktop, applied: true, online_connections: 2, device_count: 2 },
  }
  const html = render(React.createElement(StatusPanelView, {
    view: { kind: 'overview', overview }, role: 'owner',
  }))
  assert.match(html, /data-state="applied"/)
  assert.ok(html.includes('此电脑 AI 运行中 · 已应用'))
  assert.ok(html.includes('在线连接 2 个'))
})

test('AI-21 StatusPanel：降级态展示四字段与降级文案，不渲染 issues 列表', () => {
  const html = render(React.createElement(StatusPanelView, {
    view: {
      kind: 'fallback',
      status: { ready: false, vision_route: true, image_route: false, tokens_today: 123 },
    },
    role: 'viewer',
  }))
  assert.ok(html.includes('ai-access-status-degraded'))
  assert.ok(html.includes('概览暂不可用，已显示基础状态'))
  assert.ok(html.includes('ai-access-degraded-ready'))
  assert.ok(html.includes('未就绪'))
  assert.ok(html.includes('ai-access-degraded-vision'))
  assert.ok(html.includes('已配置'))
  assert.ok(html.includes('ai-access-degraded-image'))
  assert.ok(html.includes('未配置'))
  assert.ok(html.includes('ai-access-degraded-tokens'))
  assert.ok(html.includes('123'))
  // 降级态没有 overview issues。
  assert.ok(!html.includes('ai-access-repair-issues'))
})

test('AI-21 StatusPanel：加载中与错误态（含重试按钮回调）', () => {
  const loadingHtml = render(React.createElement(StatusPanelView, { view: null, role: 'owner' }))
  assert.ok(loadingHtml.includes('ai-access-status-loading'))
  assert.ok(loadingHtml.includes('正在读取 AI 接入状态'))

  const retries = []
  const tree = panelView({ failed: true, onRetry: () => retries.push(1) })
  const errorHtml = render(tree)
  assert.ok(errorHtml.includes('ai-access-status-error'))
  const retryButtons = findByTestId(tree, 'ai-access-status-retry')
  assert.equal(retryButtons.length, 1)
  retryButtons[0].props.onClick()
  assert.deepEqual(retries, [1])
})

test('AI-21 StatusPanel：容器与视图均导出，容器为函数组件（SSR 初始为加载态）', () => {
  assert.equal(typeof StatusPanel, 'function')
  assert.equal(typeof StatusPanelView, 'function')
  const html = render(React.createElement(StatusPanel, { role: 'owner' }))
  assert.ok(html.includes('data-testid="ai-access-status-panel"'))
  assert.ok(html.includes('ai-access-status-loading'))
})

test('AI-21 集成：dispatchIssueAction 先通知 onAction，再把合法 target 映射为 onNavigate key', () => {
  const navigated = []
  const actionCalls = []
  const callbacks = {
    onNavigate: (key) => navigated.push(key),
    onAction: (issue) => actionCalls.push(issue.code),
  }
  // default 缺失 issue → roles。
  dispatchIssueAction(issues[1], callbacks)
  assert.deepEqual(actionCalls, ['ai_default_route_missing'])
  assert.deepEqual(navigated, ['roles'])

  // 预算 80% → budget。
  dispatchIssueAction(issues[0], callbacks)
  assert.deepEqual(navigated, ['roles', 'budget'])

  // 未知 target：仍通知 onAction（UI 不会渲染按钮），但绝不产生导航。
  dispatchIssueAction(issues[8], callbacks)
  assert.equal(navigated.length, 2)
  assert.deepEqual(actionCalls, [
    'ai_default_route_missing',
    'ai_budget_near_limit',
    'custom_unknown_target',
  ])

  // 无回调时不抛错。
  assert.doesNotThrow(() => dispatchIssueAction(issues[1], {}))
})
