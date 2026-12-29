// AI-24（docs/53 §4.18，B05a）：高级任务覆盖表守卫。
// 覆盖：
// 1) 源码契约：容器 testid、overview.tasks 唯一清单来源、别名/外部项不建行、
//    单行 PUT /model-routes 最小载荷、改回继承 null/""、默认折叠懒挂载、
//    defaultOpen/focusTask 深链、owner/editor/viewer 权限与 roleReadOnlyHint、语义化 aria；
// 2) 纯函数运行时（vm 加载真实 TS）：分组中文标题/顺序、搜索过滤、来源徽标、
//    草稿初始化、单行载荷 fallback 保留与成对校验、reset 载荷、saveTaskRouteRow 调用；
// 3) SSR 渲染：折叠不挂载表格、展开分组/徽标/别名说明/外部项、深链过滤、只读禁用；
// 4) RoutesCard 旧导出与 s02-routing 旧 testid 兼容，且兼容转出 AdvancedTaskRoutes。
// 不删除/跳过/放宽任何既有测试；本文件只新增断言。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const here = path.dirname(fileURLToPath(import.meta.url))
const rendererRoot = path.resolve(here, '..')
const require = createRequire(import.meta.url)
const ts = require('typescript')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

// vm 执行的模块返回对象带 vm realm 原型，deepStrictEqual 前 JSON 往返摊平到测试 realm。
function plain(value) {
  return JSON.parse(JSON.stringify(value))
}

function readRenderer(relative) {
  return fs.readFileSync(path.join(rendererRoot, relative), 'utf8')
}

// ---------------------------------------------------------------------------
// 轻量 TS/TSX 加载器：真实 react/react-dom，@/ 与第三方副作用模块用桩替换。
// ---------------------------------------------------------------------------
const moduleCache = new Map()
let meFixture = { data: { role: 'owner' } }
const putCalls = []

function BadgeStub(props) {
  return React.createElement('span', { 'data-testid': props['data-testid'], className: props.className }, props.children)
}
function ButtonStub(props) {
  const { children, loading, disabledHint, ...rest } = props
  return React.createElement('button', { type: 'button', ...rest }, children)
}
function CardStub(props) {
  const { children, ...rest } = props
  return React.createElement('div', rest, children)
}
function CardHeaderStub(props) {
  return React.createElement('div', { 'data-testid': 'stub-card-header' },
    React.createElement('h3', null, props.title),
    props.desc ? React.createElement('p', null, props.desc) : null,
    props.action)
}
function NoticeStub(props) {
  return React.createElement('div', { role: 'note', ...props }, props.children)
}
function SelectStub(props) {
  const { children, disabledHint, ...rest } = props
  return React.createElement('select', rest, children)
}
function QueryStub() {
  return { data: undefined, refetch: async () => ({}) }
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
    if (name === '@tanstack/react-query') return { useQuery: QueryStub }
    if (name === 'sonner') return { toast: { success() {}, error() {} } }
    if (name === '@/components/ui') {
      return {
        Badge: BadgeStub,
        Button: ButtonStub,
        Card: CardStub,
        CardHeader: CardHeaderStub,
        Notice: NoticeStub,
        Select: SelectStub,
        roleReadOnlyHint: {
          owner: '只有工作区所有者可以修改',
          writer: '观察者只能查看，需要编辑者或所有者修改',
        },
      }
    }
    if (name === '@/lib/api') {
      return {
        get: async () => [],
        put: async (url, body) => { putCalls.push([url, body]); return [] },
        errorMessage: (e) => (e && e.message) || '保存失败，请稍后重试',
      }
    }
    if (name === '@/lib/session') {
      return {
        useMe: () => meFixture,
        useInvalidate: () => () => {},
      }
    }
    if (name === '@/lib/desktop-settings') return { useSettingsDraft: () => {} }
    if (name === '@/lib/ai-access') return { getAiOverview: async () => ({}) }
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
    Object, Array, JSON, Date, Math, Number, Boolean, String, Error, Map, Set, Promise, RegExp,
    parseInt, parseFloat, isNaN, setTimeout, clearTimeout,
  }, { filename: full })
  return mod.exports
}

const mod = loadTs('pages/settings/ai-access/AdvancedTaskRoutes.tsx')
const {
  TASK_GROUP_TITLES,
  taskGroupTitle,
  taskSourceBadge,
  filterTaskItems,
  groupTaskItems,
  draftFromTask,
  buildRowPayload,
  buildResetPayload,
  saveTaskRouteRow,
  resolveTaskRouteAccess,
  AdvancedTaskRoutes,
} = mod

const cardMod = loadTs('pages/settings/ai-access/RoutesCard.tsx')

// ---------------------------------------------------------------------------
// 夹具：与 server ai_overview.go AIOverviewTask JSON tag 一致（4 个代表性任务）
// ---------------------------------------------------------------------------
function makeTask(over = {}) {
  return {
    task_type: 'outline',
    label: '大纲生成',
    group: 'writing',
    inherit_key: 'default',
    requires: '',
    desktop_supported: true,
    agent_perm: true,
    kind: 'task',
    inferred_source: 'inherit_default',
    provider_id: null,
    model: '',
    fallback_provider_id: null,
    fallback_model: '',
    ...over,
  }
}

const tasks = [
  makeTask({
    task_type: 'agent_chat', label: '智能体对话', group: 'agent',
    inferred_source: 'custom', provider_id: 'p1', model: 'm1',
    fallback_provider_id: 'p2', fallback_model: 'fb1',
  }),
  makeTask({ task_type: 'outline', label: '大纲生成', group: 'writing' }),
  makeTask({
    task_type: 'embedding', label: '向量检索（embedding）', group: 'utility',
    desktop_supported: false, inferred_source: 'unconfigured',
  }),
  makeTask({
    task_type: 'daily_brief', label: '今日智能简报', group: 'ops',
    inherit_key: 'tier_economy', inferred_source: 'inherit_tier_economy',
  }),
]

const providers = [
  { id: 'p1', name: '供应商甲', status: 'active', models: ['m1'] },
  { id: 'p2', name: '供应商乙', status: 'active', models: ['fb1'] },
]

const ownRoutes = [
  {
    task_type: 'agent_chat', label: '智能体对话', provider_id: 'p1', model: 'm1',
    fallback_provider_id: 'p2', fallback_model: 'fb1',
  },
]

const overview = {
  tasks,
  task_aliases: [
    { task_type: 'image_alt', label: '图片替代文字建议', alias_of: 'metric_screenshot' },
  ],
  external_tasks: [
    { task_type: 'hot_search', label: '原生联网搜索', external_config: 'search_source' },
  ],
}

function render(props = {}) {
  return renderToStaticMarkup(React.createElement(AdvancedTaskRoutes, {
    overviewData: overview,
    routesData: ownRoutes,
    providersData: providers,
    role: 'owner',
    ...props,
  }))
}

function tagFor(html, testid) {
  const match = html.match(new RegExp(`<(?:select|button|input|div|span|p|table|section|h3|tr)[^>]*data-testid="${testid}"[^>]*>`))
  return match ? match[0] : null
}

// ---------------------------------------------------------------------------
// 1. 源码契约
// ---------------------------------------------------------------------------
test('AI-24 源码：容器 testid、overview.tasks 唯一清单来源、别名/外部项分区展示', () => {
  const source = readRenderer('pages/settings/ai-access/AdvancedTaskRoutes.tsx')
  assert.ok(source.includes('data-testid="ai-access-task-routes"'), '容器必须有 ai-access-task-routes testid')
  assert.ok(source.includes('getAiOverview'), '必须使用 GET /ai/overview 客户端')
  assert.ok(source.includes('overview?.tasks'), '任务表必须基于 overview.tasks')
  assert.ok(source.includes('overview.task_aliases') || source.includes('overview?.task_aliases'), '必须渲染别名说明区')
  assert.ok(source.includes('overview.external_tasks') || source.includes('overview?.external_tasks'), '必须渲染外部项说明区')
  // 不允许在前端硬编码第二份 68 任务清单（只允许分组标题映射与少量固定键）。
  assert.ok(!/const\s+TASK_TYPES\s*=\s*\[\s*['"]default['"]/.test(source), '不得硬编码任务键清单')
})

test('AI-24 源码：单行 PUT 最小载荷、改回继承 null/""、默认折叠懒挂载与深链 props', () => {
  const source = readRenderer('pages/settings/ai-access/AdvancedTaskRoutes.tsx')
  assert.ok(source.includes("put<ModelRoute[]>('/model-routes', [row])"), '保存必须 PUT 单行数组 [row]')
  assert.ok(source.includes("put<ModelRoute[]>('/model-routes', buildResetPayload(task.task_type))"), '改回继承走 reset 载荷')
  assert.match(source, /provider_id:\s*null[\s\S]{0,120}model:\s*''/, 'reset 载荷必须 provider_id:null + model:""')
  assert.ok(source.includes('enabled: mounted'), 'overview/routes/providers 查询必须在首次展开后才启用')
  assert.ok(source.includes('defaultOpen'), '必须支持 defaultOpen prop')
  assert.ok(source.includes('focusTask'), '必须支持 focusTask 深链 prop')
  assert.ok(source.includes('setMounted(true)'), '首次展开必须挂载表格')
  assert.ok(source.includes('ai-access-task-routes-toggle'), '折叠开关 testid')
  assert.ok(source.includes('ai-access-task-routes-table'), '表格 testid')
})

test('AI-24 源码：owner 写 / editor·viewer 只读 + roleReadOnlyHint + 语义化 aria', () => {
  const source = readRenderer('pages/settings/ai-access/AdvancedTaskRoutes.tsx')
  assert.ok(source.includes('resolveTaskRouteAccess'), '必须经过统一权限闸门')
  assert.ok(source.includes('roleReadOnlyHint'), '必须复用 roleReadOnlyHint 文案体系')
  assert.ok(source.includes('ai-access-task-routes-readonly-hint'), '只读提示容器 testid')
  assert.ok(source.includes('aria-label="搜索任务（名称或任务键）"'), '搜索框必须有 aria-label')
  assert.ok(source.includes('aria-expanded={open}'), '折叠开关必须有 aria-expanded')
  assert.ok(source.includes('scope="col"') && source.includes('scope="row"'), '表格必须使用语义化 th scope')
  assert.ok(source.includes('role="alert"'), '行内错误必须 role=alert')
})

test('AI-24 兼容：RoutesCard 保留旧导出与 s02-routing testid，并转出 AdvancedTaskRoutes', () => {
  const card = readRenderer('pages/settings/ai-access/RoutesCard.tsx')
  assert.match(card, /export\s+function\s+RoutesCard\s*\(/, '旧 RoutesCard 具名导出必须保留')
  assert.ok(card.includes('data-testid="s02-routing"'), '旧 s02-routing testid 必须保留')
  assert.ok(card.includes('data-testid="s02-routing-all"'), '旧 s02-routing-all testid 必须保留')
  assert.ok(card.includes("export { AdvancedTaskRoutes } from './AdvancedTaskRoutes'"), '必须兼容转出 AdvancedTaskRoutes')
  assert.equal(typeof cardMod.RoutesCard, 'function', 'vm 加载后 RoutesCard 必须是函数组件')
  assert.equal(typeof cardMod.AdvancedTaskRoutes, 'function', 'vm 加载后 AdvancedTaskRoutes 必须可从 RoutesCard 导入')
})

// ---------------------------------------------------------------------------
// 2. 纯函数运行时
// ---------------------------------------------------------------------------
test('AI-24 分组：9 个 group 中文标题齐全，未知 group 回退原值', () => {
  assert.equal(taskGroupTitle('writing'), '写作与改写')
  assert.equal(taskGroupTitle('planning'), '选题与策划')
  assert.equal(taskGroupTitle('quality'), '质量与复盘')
  assert.equal(taskGroupTitle('cx'), '内容诊断与运营')
  assert.equal(taskGroupTitle('media'), '漫画、配图与出图')
  assert.equal(taskGroupTitle('agent'), '智能体')
  assert.equal(taskGroupTitle('voice'), '语音')
  assert.equal(taskGroupTitle('utility'), '实用工具')
  assert.equal(taskGroupTitle('ops'), '默认、档位与系统')
  assert.equal(taskGroupTitle('future_group'), 'future_group')
  assert.deepEqual(Object.keys(TASK_GROUP_TITLES).sort(), [
    'agent', 'cx', 'media', 'ops', 'planning', 'quality', 'utility', 'voice', 'writing',
  ].sort())
})

test('AI-24 分组：groupTaskItems 按注册表分组顺序输出并保持组内顺序', () => {
  const groups = groupTaskItems(tasks)
  assert.deepEqual(plain(groups.map((g) => g.group)), ['writing', 'agent', 'utility', 'ops'])
  assert.equal(groups[0].title, '写作与改写')
  assert.deepEqual(plain(groups[0].items.map((t) => t.task_type)), ['outline'])
  assert.deepEqual(plain(groups[1].items.map((t) => t.task_type)), ['agent_chat'])
})

test('AI-24 搜索：匹配中文 label、任务键、分组中文标题与继承键', () => {
  assert.deepEqual(plain(filterTaskItems(tasks, '大纲').map((t) => t.task_type)), ['outline'])
  assert.deepEqual(plain(filterTaskItems(tasks, 'agent_chat').map((t) => t.task_type)), ['agent_chat'])
  assert.deepEqual(plain(filterTaskItems(tasks, '智能体').map((t) => t.task_type)), ['agent_chat'])
  assert.deepEqual(plain(filterTaskItems(tasks, '写作').map((t) => t.task_type)), ['outline'])
  assert.deepEqual(plain(filterTaskItems(tasks, 'TIER_ECONOMY').map((t) => t.task_type)), ['daily_brief'])
  assert.equal(filterTaskItems(tasks, '不存在的任务xyz').length, 0)
  // 空查询返回全部且不修改原数组。
  assert.equal(filterTaskItems(tasks, '   ').length, tasks.length)
})

test('AI-24 来源徽标：custom / inherit_default / inherit_tier_* / unconfigured 中文映射', () => {
  assert.equal(taskSourceBadge('custom').label, '自定义覆盖')
  assert.equal(taskSourceBadge('inherit_default').label, '继承默认模型')
  assert.equal(taskSourceBadge('inherit_tier_economy').label, '继承经济档')
  assert.equal(taskSourceBadge('inherit_tier_quality').label, '继承质量档')
  assert.equal(taskSourceBadge('unconfigured').label, '未配置')
  assert.equal(taskSourceBadge('inherit_special_key').label, '继承自 special_key')
})

test('AI-24 草稿初始化：自有行优先，缺省回退 overview 有效解析值', () => {
  const own = draftFromTask(tasks[0], ownRoutes[0])
  assert.deepEqual(plain(own), {
    provider_id: 'p1', model: 'm1', fallback_provider_id: 'p2', fallback_model: 'fb1',
  })
  // 无自有行（继承任务）时使用 overview 下发的有效主/备值。
  const inherited = draftFromTask(tasks[1], null)
  assert.equal(inherited.provider_id, '')
  assert.equal(inherited.model, '')
  // 自有行 provider_id 为 null 视同无行。
  const fallback = draftFromTask(tasks[0], { task_type: 'agent_chat', provider_id: null, model: '' })
  assert.equal(fallback.provider_id, 'p1')
  assert.equal(fallback.model, 'm1')
})

test('AI-24 单行载荷：只改主模型时 fallback 原值随单行保留，且数组仅 1 行', () => {
  const draft = {
    provider_id: 'p3', model: 'm3', fallback_provider_id: 'p2', fallback_model: 'fb1',
  }
  const row = buildRowPayload('agent_chat', draft, ownRoutes[0])
  assert.deepEqual(plain(row), {
    task_type: 'agent_chat',
    provider_id: 'p3',
    model: 'm3',
    fallback_provider_id: 'p2',
    fallback_model: 'fb1',
  })
  // 其他任务行不出现在载荷中（PUT 后端逐行处理，省略行 byte-level 不动）。
  const payload = [row]
  assert.equal(payload.length, 1)
  assert.equal(payload[0].task_type, 'agent_chat')
})

test('AI-24 单行载荷：草稿省略 fallback 字段时用 baseline 合并保留', () => {
  const row = buildRowPayload(
    'agent_chat',
    { provider_id: 'p3', model: 'm3' },
    { task_type: 'agent_chat', provider_id: 'p1', model: 'm1', fallback_provider_id: 'p2', fallback_model: 'fb1' },
  )
  assert.equal(row.fallback_provider_id, 'p2')
  assert.equal(row.fallback_model, 'fb1')
})

test('AI-24 单行载荷：主/备成对校验，错误为中文', () => {
  assert.throws(() => buildRowPayload('x', { provider_id: 'p1', model: '' }), /主模型/)
  assert.throws(() => buildRowPayload('x', { provider_id: '', model: 'm1' }), /主供应商/)
  assert.throws(() => buildRowPayload('x', {
    provider_id: 'p1', model: 'm1', fallback_provider_id: 'p2', fallback_model: '',
  }), /备用供应商与备用模型必须成对/)
  assert.throws(() => buildRowPayload('x', {
    provider_id: 'p1', model: 'm1', fallback_provider_id: '', fallback_model: 'fb1',
  }), /备用模型必须与备用供应商成对/)
})

test('AI-24 改回继承：reset 载荷精确为 provider_id:null、model:"" 并清空 fallback', () => {
  assert.deepEqual(plain(buildResetPayload('agent_chat')), [{
    task_type: 'agent_chat',
    provider_id: null,
    model: '',
    fallback_provider_id: null,
    fallback_model: '',
  }])
  // 空主选择构造的普通载荷与 reset 等价（后端 DELETE 语义）。
  const row = buildRowPayload('agent_chat', {
    provider_id: '', model: '', fallback_provider_id: 'p2', fallback_model: 'fb1',
  })
  assert.deepEqual(plain(row), {
    task_type: 'agent_chat',
    provider_id: null,
    model: '',
    fallback_provider_id: null,
    fallback_model: '',
  })
})

test('AI-24 saveTaskRouteRow：spy 验证 PUT /model-routes 仅发送单行数组并返回响应', async () => {
  putCalls.length = 0
  const calls = []
  const fakePut = async (url, body) => { calls.push([url, body]); return [{ task_type: 'agent_chat' }] }
  const result = await saveTaskRouteRow({
    put: fakePut,
    taskType: 'agent_chat',
    draft: { provider_id: 'p3', model: 'm3', fallback_provider_id: 'p2', fallback_model: 'fb1' },
    baseline: ownRoutes[0],
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], '/model-routes')
  assert.equal(Array.isArray(calls[0][1]), true)
  assert.equal(calls[0][1].length, 1)
  assert.equal(calls[0][1][0].task_type, 'agent_chat')
  assert.equal(calls[0][1][0].provider_id, 'p3')
  assert.deepEqual(result, [{ task_type: 'agent_chat' }])
})

test('AI-24 权限矩阵：owner 可写；editor/viewer/未加载角色只读且给中文原因', () => {
  const owner = resolveTaskRouteAccess('owner')
  assert.equal(owner.readOnly, false)
  const editor = resolveTaskRouteAccess('editor')
  assert.equal(editor.readOnly, true)
  assert.match(editor.hint, /编辑者/)
  const viewer = resolveTaskRouteAccess('viewer')
  assert.equal(viewer.readOnly, true)
  assert.match(viewer.hint, /观察者/)
  const unknown = resolveTaskRouteAccess(undefined)
  assert.equal(unknown.readOnly, true, '角色未加载时安全默认只读')
  const overridden = resolveTaskRouteAccess('viewer', false)
  assert.equal(overridden.readOnly, false, '显式 readOnly=false 可供父容器覆盖（服务端仍鉴权）')
  const customHint = resolveTaskRouteAccess('viewer', true, '自定义只读原因')
  assert.equal(customHint.hint, '自定义只读原因')
})

// ---------------------------------------------------------------------------
// 3. SSR 渲染
// ---------------------------------------------------------------------------
test('AI-24 SSR：默认折叠时只渲染容器与开关，不挂载表格/搜索/查询面板', () => {
  const html = render({ defaultOpen: false, focusTask: null })
  assert.ok(html.includes('data-testid="ai-access-task-routes"'), '容器 testid 必须始终存在')
  assert.ok(html.includes('data-testid="ai-access-task-routes-toggle"'))
  assert.ok(html.includes('展开任务覆盖表'))
  assert.ok(!html.includes('data-testid="ai-access-task-routes-table"'), '折叠态不得挂载重表')
  assert.ok(!html.includes('data-testid="ai-access-task-routes-search"'), '折叠态不得挂载搜索框')
  assert.ok(!html.includes('ai-access-task-row-agent_chat'), '折叠态不得渲染任务行')
  assert.ok(html.includes('ai-access-task-routes-collapsed-hint'))
})

test('AI-24 SSR：defaultOpen 展开后渲染分组中文标题、任务行、来源徽标与计数', () => {
  const html = render({ defaultOpen: true })
  assert.ok(html.includes('data-testid="ai-access-task-routes-table"'))
  assert.ok(html.includes('data-testid="ai-access-task-routes-search"'))
  // 分组中文标题（按 TASK_GROUP_ORDER 顺序）。
  const iWriting = html.indexOf('写作与改写')
  const iAgent = html.indexOf('智能体')
  const iUtility = html.indexOf('实用工具')
  const iOps = html.indexOf('默认、档位与系统')
  assert.ok(iWriting >= 0 && iAgent >= 0 && iUtility >= 0 && iOps >= 0)
  assert.ok(iWriting < iAgent && iAgent < iUtility && iUtility < iOps, '分组应按注册表组顺序排列')
  // 任务行与来源徽标。
  assert.ok(html.includes('data-testid="ai-access-task-row-agent_chat"'))
  assert.ok(html.includes('data-testid="ai-access-task-row-outline"'))
  assert.ok(html.includes('data-testid="ai-access-task-source-agent_chat"'))
  assert.ok(html.includes('自定义覆盖'))
  assert.ok(html.includes('继承默认模型'))
  assert.ok(html.includes('继承经济档'))
  assert.ok(html.includes('未配置'))
  // 计数与仅服务器标记。
  assert.match(html, /共 4 个可配置任务/)
  assert.match(html, /1 个自定义覆盖/)
  assert.ok(html.includes('仅服务器'), 'desktop_supported=false 的 embedding 应有标记')
  // 语义化 aria。
  assert.ok(html.includes('aria-label="搜索任务（名称或任务键）"'))
  assert.ok(html.includes('aria-expanded="true"'))
  assert.ok(html.includes('aria-label="智能体对话 主供应商"'))
  assert.ok(html.includes('aria-label="智能体对话 备用模型"'))
})

test('AI-24 SSR：image_alt 与 hot_search 不建路由行，仅在说明区展示跟随/外部配置', () => {
  const html = render({ defaultOpen: true })
  assert.ok(!html.includes('data-testid="ai-access-task-row-image_alt"'), 'image_alt 不得生成路由行')
  assert.ok(!html.includes('data-testid="ai-access-task-row-hot_search"'), 'hot_search 不得混入路由表')
  assert.ok(html.includes('data-testid="ai-access-task-alias-image_alt"'))
  assert.ok(html.includes('跟随「metric_screenshot」的视觉识图路由'))
  assert.ok(html.includes('data-testid="ai-access-task-external-hot_search"'))
  assert.ok(html.includes('search_source'))
  assert.ok(html.includes('不进入模型任务路由表'))
})

test('AI-24 SSR：focusTask 深链自动展开、填入搜索并只显示命中行', () => {
  const html = render({ defaultOpen: false, focusTask: 'agent_chat' })
  assert.ok(html.includes('data-testid="ai-access-task-routes-table"'), 'focusTask 必须自动展开挂载')
  assert.ok(html.includes('value="agent_chat"'), '搜索框应预填 focusTask')
  assert.ok(html.includes('data-testid="ai-access-task-row-agent_chat"'))
  assert.ok(!html.includes('data-testid="ai-access-task-row-outline"'), '深链过滤后不显示其他任务')
  assert.ok(html.includes('aria-expanded="true"'))
})

test('AI-24 SSR：owner 控件可写；editor/viewer 全部禁用并显示 roleReadOnlyHint', () => {
  const ownerHtml = render({ defaultOpen: true, role: 'owner' })
  const ownerSelect = tagFor(ownerHtml, 'ai-access-task-primary-provider-agent_chat')
  assert.ok(ownerSelect, 'owner 主供应商 select 应渲染')
  assert.ok(!/\bdisabled\b/.test(ownerSelect), 'owner 主供应商不应禁用')
  const ownerReset = tagFor(ownerHtml, 'ai-access-task-row-reset-agent_chat')
  assert.ok(ownerReset && !/\bdisabled\b/.test(ownerReset), 'owner 对自有覆盖行可改回继承')
  assert.ok(!ownerHtml.includes('ai-access-task-routes-readonly-hint'))

  for (const role of ['editor', 'viewer']) {
    const html = render({ defaultOpen: true, role })
    assert.ok(html.includes('data-testid="ai-access-task-routes-readonly-hint"'), `${role} 必须显示只读提示容器`)
    const select = tagFor(html, 'ai-access-task-primary-provider-agent_chat')
    assert.ok(select && /\bdisabled\b/.test(select), `${role} 主供应商必须禁用`)
    const reset = tagFor(html, 'ai-access-task-row-reset-agent_chat')
    assert.ok(reset && /\bdisabled\b/.test(reset), `${role} 改回继承按钮必须禁用`)
    const save = tagFor(html, 'ai-access-task-row-save-agent_chat')
    assert.ok(save && /\bdisabled\b/.test(save), `${role} 保存按钮必须禁用`)
    if (role === 'editor') assert.ok(html.includes('编辑者'))
    if (role === 'viewer') assert.ok(html.includes('观察者'))
  }
})

test('AI-24 SSR：未传 role 时回退 useMe（owner 夹具可写），me 为 viewer 时只读', () => {
  meFixture = { data: { role: 'viewer' } }
  try {
    const html = render({ defaultOpen: true, role: undefined })
    assert.ok(html.includes('data-testid="ai-access-task-routes-readonly-hint"'))
    assert.ok(html.includes('观察者'))
  } finally {
    meFixture = { data: { role: 'owner' } }
  }
})
