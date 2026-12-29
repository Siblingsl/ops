// AI-27（docs/53 §4.21 / §2.4；docs/52 §4.1/§4.3/§4.8/§4.9）：
// AiAccessPage 页面装配与查询参数深链守卫。
// 三层覆盖：
// 1) source 契约：标题、最终装配顺序、冻结 testid、深链解析、权限矩阵、
//    onApplyRole 显式确认保存、查询去重、F-01/F-03/F-19、旧 testid、CSS 响应式；
// 2) VM 运行时：真实 react SSR 渲染装配页（子组件桩记录 props），验证容器/顺序/
//    默认折叠/深链 props/owner-editor-viewer-admin 权限差异；
// 3) 纯函数运行时：AI-22 planRoleApply 空槽位 save / 占用 confirm / 确认后 save。
// 说明：仓库无 jsdom/testing-library，交互以源码契约 + 纯函数 + SSR 初始结构锁定
// （与 ai-access-wizard / ai-access-capability 测试同法）。

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const here = path.dirname(fileURLToPath(import.meta.url))
const rendererRoot = path.resolve(here, '..')
const require = createRequire(import.meta.url)
const ts = require('typescript')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

const readRenderer = (relative) => fs.readFileSync(path.join(rendererRoot, relative), 'utf8')
const pageSource = readRenderer('pages/settings/ai-access/AiAccessPage.tsx')
const cssSource = readRenderer('styles/ai-access.css')
const aiAccessDir = path.join(rendererRoot, 'pages/settings/ai-access')
const dirSources = fs.readdirSync(aiAccessDir)
  .filter((f) => /\.(tsx|ts)$/.test(f))
  .sort()
  .map((f) => readRenderer(path.join('pages/settings/ai-access', f)))
  .join('\n')
const providerListSource = readRenderer('pages/settings/ai-access/ProviderList.tsx')
const providerCardSource = readRenderer('pages/settings/ai-access/ProviderCard.tsx')
const capabilitySource = readRenderer('pages/settings/ai-access/capability.ts')

// ---------------------------------------------------------------------------
// 1) 源码契约
// ---------------------------------------------------------------------------

test('AI-27：默认导出组件且标题为 Q1=A「AI 接入（模型配置）」', () => {
  assert.match(pageSource, /export\s+default\s+function\s+AiAccessPage\s*\(/)
  assert.ok(pageSource.includes('title="AI 接入（模型配置）"'), 'PageHeader 标题必须逐字为「AI 接入（模型配置）」')
  assert.ok(pageSource.includes('模型配置'), '描述/关键词必须保留旧名「模型配置」')
})

test('AI-27：§4.21 最终装配顺序（页头→状态→角色卡→供应商→高级→执行位置条→弹窗）', () => {
  const order = [
    '<PageHeader',
    '<StatusPanel',
    '<RoleCards',
    'data-testid="ai-access-providers"',
    '<ProviderList',
    '<AdvancedSettings',
    '<AdvancedTaskRoutes',
    '<ExecutionLocationBar',
    '<ProviderDialog',
    '<QuickSetupDialog',
    '<SelfTestDialog',
  ]
  let prev = -1
  for (const token of order) {
    const idx = pageSource.indexOf(token)
    assert.ok(idx >= 0, `页面缺少装配节点：${token}`)
    assert.ok(idx > prev, `装配顺序错误：${token} 应位于上一节点之后`)
    prev = idx
  }
})

test('AI-27：旧区块组件不再由页面直接渲染（能力由 AI-22/24/25 组件承接，文件仍保留）', () => {
  for (const legacy of ['ThreeSlotCard', 'RoutesCard', 'SamplingCard', 'LimitCard', 'WeeklyDraftCard']) {
    assert.ok(!pageSource.includes(`<${legacy}`), `AiAccessPage 不应再直接渲染旧区块 <${legacy}`)
  }
  for (const file of ['ThreeSlotCard.tsx', 'RoutesCard.tsx', 'SamplingCard.tsx', 'LimitCard.tsx', 'WeeklyDraftCard.tsx']) {
    assert.ok(fs.existsSync(path.join(aiAccessDir, file)), `旧组件文件必须保留：${file}`)
  }
})

test('AI-27：§2.4 冻结 testid 锚点齐全（新值由对应组件持有，providers 容器由装配层落下）', () => {
  for (const testid of [
    'ai-access-status-panel',
    'ai-access-role-cards',
    'ai-access-providers',
    'ai-access-advanced',
    'ai-access-settings',
    'ai-access-task-routes',
    'ai-access-wizard',
  ]) {
    assert.ok(dirSources.includes(testid), `ai-access 目录缺少稳定 testid 字符串：${testid}`)
  }
  // role-cards 由 RoleCards 以常量 ROLE_CARDS_TESTID 动态绑定，需同时锁定常量与 JSX 绑定。
  const roleCardsSource = readRenderer('pages/settings/ai-access/RoleCards.tsx')
  assert.ok(roleCardsSource.includes("export const ROLE_CARDS_TESTID = 'ai-access-role-cards'"))
  assert.ok(roleCardsSource.includes('data-testid={ROLE_CARDS_TESTID}'))
  for (const literal of [
    'ai-access-status-panel',
    'ai-access-advanced',
    'ai-access-settings',
    'ai-access-task-routes',
    'ai-access-wizard',
  ]) {
    assert.ok(dirSources.includes(`data-testid="${literal}"`), `缺少字面量 data-testid：${literal}`)
  }
  assert.ok(pageSource.includes('data-testid="ai-access-providers"'), '装配层必须落下 ai-access-providers 区块容器')
  // ai-access-advanced 已由 AI-25 AdvancedSettings 内部持有；装配层不得再放同名容器造成 DOM 重复 testid。
  assert.ok(!pageSource.includes('data-testid="ai-access-advanced"'), '页面不得重复声明 ai-access-advanced（AdvancedSettings 已持有）')
})

test('AI-27：旧 testid 与执行位置条全部保留', () => {
  for (const testid of [
    'model-execution-location-bar',
    'model-dialog-execution-switch',
    'model-loopback-warning',
    'model-usable-row',
    'model-usable',
    's02-routing',
  ]) {
    assert.ok(dirSources.includes(`data-testid="${testid}"`), `旧 testid 丢失：${testid}`)
  }
  assert.ok(pageSource.includes('<ExecutionLocationBar'), '页面必须保留 ExecutionLocationBar 装配')
})

test('AI-27：高级区默认折叠，深链 focus=advanced 才展开并传 task 给任务表', () => {
  assert.ok(pageSource.includes('focus={focus === \'advanced\' ? \'advanced\' : null}'), 'AdvancedSettings 必须按深链 focus 初始化展开')
  assert.ok(pageSource.includes('defaultOpen={advancedDeep}'), 'AdvancedTaskRoutes 默认折叠，仅深链 advanced/task 展开')
  assert.ok(pageSource.includes('focusTask={task}') && pageSource.includes('initialTask={task}'), 'task 必须同时传给 focusTask/initialTask')
  assert.ok(pageSource.includes("const advancedDeep = focus === 'advanced' || !!task"), '仅带 task 时也应展开高级任务表')
})

test('AI-27：深链解析白名单与未知值忽略（源码导出纯函数）', () => {
  assert.match(pageSource, /export\s+function\s+parseAiAccessDeepLink\s*\(/)
  assert.ok(pageSource.includes("'overview', 'roles', 'providers', 'advanced'"), 'focus 白名单必须为四个冻结值')
  assert.ok(pageSource.includes('URLSearchParams'), '必须使用 URLSearchParams 解析查询串')
})

test('AI-27：权限矩阵 owner 全写 / editor 可自检不可写 / viewer 只读 / admin_override 只读', () => {
  assert.ok(pageSource.includes("const canWrite = isOwner && !me?.admin_override"), '写权限必须排除 admin_override')
  assert.ok(pageSource.includes("me?.role === 'viewer'"), '必须保留 viewer 只读 Notice 分支')
  assert.ok(pageSource.includes('roleReadOnlyHint'), '必须沿用 roleReadOnlyHint 原因文案')
  assert.ok(pageSource.includes('readOnly={!canWrite}'), '新组件必须接收 readOnly 覆盖')
  assert.ok(pageSource.includes('canApplyRole={canWrite}'), '自检套用按钮必须按写权限门控')
  assert.ok(pageSource.includes('admin_override'), '必须有 admin_override 只读提示/限制')
  // editor 可自检：ProviderCard 冻结逻辑保持 owner||editor 自检入口，页面仍传 me。
  assert.ok(providerCardSource.includes("(isOwner || me?.role === 'editor')"), 'ProviderCard 自检操作区 owner/editor 门控不得破坏')
})

test('AI-27：SelfTestDialog.onApplyRole 走 AI-22 显式确认保存，绝不自动写/覆盖', () => {
  assert.ok(pageSource.includes('onApplyRole={handleApplyRole}'), '必须把 onApplyRole 接到页面保存编排')
  assert.ok(pageSource.includes('planRoleApply({ roleKey, provider_id: providerId, model, routes })'), '必须先 plan 判定空槽位/占用')
  assert.ok(pageSource.includes('applyRoleFromSelfTest('), '保存必须走 AI-22 显式入口')
  assert.ok(pageSource.includes("plan.action === 'confirm'"), '已有占用必须进入 confirm 分支')
  assert.ok(pageSource.includes('occupiedKeys'), '确认弹窗必须列出将被覆盖的已有路由槽位')
  assert.ok(pageSource.includes('将写入角色槽位'), '确认弹窗必须说明将写哪些 key')
  assert.ok(pageSource.includes('确认覆盖并保存'), '确认按钮必须明确覆盖语义')
  // handleApplyRole 只允许在定义与 JSX 回调处出现（共 2 次）；若被 useEffect 自动调用会出现第 3 次。
  const occurrences = pageSource.match(/handleApplyRole/g) || []
  assert.equal(occurrences.length, 2, 'handleApplyRole 只能定义一次并由弹窗回调触发，不得在 effect 中自动执行')
})

test('AI-27：保存/测试/自检/删除/启停后刷新 overview/providers/routes/agent-bootstrap', () => {
  for (const key of ["['providers']", "['routes']", "['ai-overview']", "['agent-bootstrap']"]) {
    assert.ok(pageSource.includes(key), `失效查询键缺少：${key}`)
  }
  assert.ok(pageSource.includes('await inv(['), 'invalidate 必须经 useInvalidate 批量调用')
})

test('AI-27：overview/routes 查询页面统一持有并下传，避免重复冲突 query', () => {
  assert.equal((pageSource.match(/queryKey: \['ai-overview'\]/g) || []).length, 1, '页面只能有一个 ai-overview query')
  assert.equal((pageSource.match(/queryKey: \['routes'\]/g) || []).length, 1, '页面只能有一个 routes query')
  assert.ok(pageSource.includes('data={statusData}'), 'StatusPanel 必须接收受控 overview 数据')
  assert.ok(pageSource.includes('overview={overview}'), 'RoleCards 必须接收页面 overview')
  assert.ok(pageSource.includes('routes={routes}'), 'RoleCards 必须接收页面 routes')
  assert.ok(pageSource.includes('overviewData={overview}'), 'AdvancedTaskRoutes 必须接收 overviewData')
  assert.ok(pageSource.includes('routesData={routes}'), 'AdvancedTaskRoutes 必须接收 routesData')
  assert.ok(pageSource.includes('getAiOverview'), 'overview queryFn 必须使用 getAiOverview')
})

test('AI-27：F-01/F-03 删除二次确认 confirm_required→confirm=true 保留', () => {
  assert.ok(pageSource.includes("e.code === 'confirm_required'"), '必须处理 confirm_required')
  assert.ok(pageSource.includes('return remove(p, true)'), '二次确认后必须以 confirm=true 重试删除')
  assert.ok(pageSource.includes('{ confirm: confirmed }'), '删除请求必须透传 confirm 标志')
})

test('AI-27：F-19 空状态与「未配置模型 vs 配置但未自检」区分保留；密钥仅 key_mask', () => {
  assert.ok(providerListSource.includes('还没有配置模型'), 'ProviderList 必须保留未配置空状态文案')
  assert.ok(providerListSource.includes('配置前先确认'), '必须保留配置前确认卡')
  assert.ok(providerCardSource.includes('data-testid="model-usable"'), '已配置供应商必须展示能力结论行（含未自检态）')
  assert.ok(capabilitySource.includes("untested: '未测'"), '能力解析必须保留未测状态')
  assert.ok(providerCardSource.includes('{p.key_mask}'), '密钥只能展示 key_mask')
})

test('AI-27：shared/ai-error 错误分类链路保留，页面错误仍走 errorMessage 展示', () => {
  assert.ok(fs.existsSync(path.join(rendererRoot, '..', 'shared', 'ai-error.ts')), 'shared/ai-error.ts 必须存在')
  assert.ok(readRenderer('lib/ai-error.ts').includes("export * from '../../shared/ai-error'"), 'renderer/lib/ai-error 必须继续转出 shared/ai-error')
  assert.ok(pageSource.includes('errorMessage(e)'), '页面 catch 必须继续使用统一 errorMessage 展示中文错误')
})

test('AI-27：CSS 仅页面布局/响应式，1024+ 两列、窄屏单列，且无颜色字面量', () => {
  assert.ok(pageSource.includes("import '@/styles/ai-access.css'"), '页面必须引入 ai-access.css')
  assert.ok(cssSource.includes('@media (min-width: 1024px)'), '必须声明 1024px 两列断点')
  assert.ok(cssSource.includes('@media (max-width: 1023.98px)'), '必须声明窄屏单列回退')
  assert.ok(cssSource.includes('repeat(2, minmax(0, 1fr))'), '1024+ 供应商网格必须两列')
  assert.ok(!/#[0-9a-fA-F]{3,8}\b|(?:rgb|hsl)a?\(/i.test(cssSource), '新 CSS 不得写颜色字面量（只用既有 token/类）')
  assert.ok(cssSource.includes('scroll-margin-top'), '锚点滚动必须预留粘性页头偏移')
})

test('AI-27：语义化 aria 容器与标题层级', () => {
  assert.ok(pageSource.includes('aria-label="模型供应商"'), '供应商区块必须有 aria-label')
  assert.ok(pageSource.includes('role="region" aria-label="高级 AI 设置与任务路由覆盖"'), '高级区必须是带标签 region')
  assert.ok(pageSource.includes('<PageHeader'), '页面标题必须经 PageHeader 输出 h1 语义')
})

// ---------------------------------------------------------------------------
// 2) VM 运行时：SSR 装配 + 子组件 props 记录
// ---------------------------------------------------------------------------

const runtime = {
  me: { role: 'owner', workspace: { id: 'ws-1' } },
  search: '',
  providers: [],
  routes: [],
  overview: null,
  providersLoading: false,
  routesLoading: false,
  overviewLoading: false,
  rendered: [],
  invalidateCalls: [],
}

const lucideStub = new Proxy({}, { get: (_t, key) => (key === '__esModule' ? true : () => null) })

function childStub(name, testid) {
  function Stub(props) {
    runtime.rendered.push({ name, props: props || {} })
    return React.createElement('div', { 'data-testid': testid, 'data-stub': name }, props?.children ?? null)
  }
  return Stub
}

const uiStub = {
  PageHeader: (props) => React.createElement(
    'header',
    { 'data-testid': 'stub-page-header' },
    React.createElement('h1', null, props.title),
    props.desc ? React.createElement('p', null, props.desc) : null,
    props.action ?? null,
  ),
  Button: (props) => React.createElement('button', { type: 'button', disabled: !!props.disabled, onClick: props.onClick }, props.children),
  Notice: (props) => React.createElement('div', { role: 'note', 'data-testid': props['data-testid'] ?? 'stub-notice' }, props.children),
  PageLoading: () => React.createElement('div', { 'data-testid': 'stub-page-loading' }, 'loading'),
  roleReadOnlyHint: { owner: '只有工作区所有者可以修改', writer: '观察者只能查看，需要编辑者或所有者修改' },
}

function pageUseQuery(opts) {
  const key = opts.queryKey?.[0]
  if (key === 'providers') return { data: runtime.providers, isLoading: runtime.providersLoading, refetch: async () => {} }
  if (key === 'routes') return { data: runtime.routes, isLoading: runtime.routesLoading, refetch: async () => {} }
  if (key === 'ai-overview') return { data: runtime.overview, isLoading: runtime.overviewLoading, refetch: async () => {} }
  return { data: undefined, isLoading: false, refetch: async () => {} }
}

const navPaths = {
  overview: '/settings/models?focus=overview',
  roles: '/settings/models?focus=roles',
  providers: '/settings/models?focus=providers',
  advanced: '/settings/models?focus=advanced',
  'desktop-policy': '/settings/desktop-ai',
  'local-ai': '/settings/local/ai',
  admin: '/settings/admin',
  budget: '/settings/budget',
  'hot-sources': '/settings/hot-sources',
}

function makeLoader(stubs) {
  const moduleCache = new Map()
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
      if (Object.prototype.hasOwnProperty.call(stubs, name)) return stubs[name]
      if (name.startsWith('@/')) return new Proxy({}, { get: (_t, k) => (k === '__esModule' ? true : () => null) })
      if (name.endsWith('.css')) return {}
      if (name.startsWith('.')) {
        const base = path.resolve(path.dirname(full), name)
        for (const candidate of [base + '.ts', base + '.tsx', path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
          if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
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
      Object, Array, JSON, Date, Math, Number, Boolean, String, Error, Map, Set, Promise, RegExp, URLSearchParams,
      navigator: { userAgent: 'Mozilla/5.0 (Node test)' },
      parseInt, parseFloat, isNaN,
    }, { filename: full })
    return mod.exports
  }
  return loadTs
}

const pageStubs = {
  'react-router-dom': {
    useNavigate: () => () => {},
    useSearchParams: () => [new URLSearchParams(runtime.search), () => {}],
  },
  '@tanstack/react-query': { useQuery: pageUseQuery },
  'lucide-react': lucideStub,
  sonner: { toast: { success() {}, error() {}, info() {} } },
  '@/components/dialog': { confirm: async () => true, Dialog: () => null },
  '@/components/ui': uiStub,
  '@/lib/api': {
    ApiError: class ApiError extends Error { constructor(code) { super(code); this.code = code } },
    del: async () => ({}),
    get: async () => [],
    patch: async () => ({}),
    post: async () => ({}),
    errorMessage: (e) => e?.message ?? String(e),
  },
  '@/lib/desktop-presentation.js': { isElectronDesktop: () => true },
  '@/lib/platform-bridge': { getDesktopClientDiagnostics: async () => ({ ok: false }), hasDesktopBridgeMethod: () => false },
  '@/lib/session': {
    useMe: () => ({ data: runtime.me }),
    useInvalidate: () => (...keys) => { runtime.invalidateCalls.push(keys); return Promise.resolve() },
  },
  '@/lib/desktop-settings': { useEmbeddedSettings: () => false, useSettingsDraft: () => () => {} },
  '@/lib/page-poll': { pagePollIntervalMs: () => 5000 },
  '@/lib/visibility': { usePageVisible: () => true },
  '@/lib/ai-access': { getAiOverview: async () => ({}) },
  '@/styles/ai-access.css': {},
  './ExecutionLocationBar': { ExecutionLocationBar: childStub('ExecutionLocationBar', 'model-execution-location-bar') },
  './ProviderDialog': { ProviderDialog: childStub('ProviderDialog', 'provider-dialog') },
  './ProviderList': { ProviderList: childStub('ProviderList', 'ai-access-provider-list') },
  './QuickSetupDialog': { QuickSetupDialog: childStub('QuickSetupDialog', 'quick-setup-dialog') },
  './SelfTestDialog': { SelfTestDialog: childStub('SelfTestDialog', 'self-test-dialog') },
  './StatusPanel': { StatusPanel: childStub('StatusPanel', 'ai-access-status-panel') },
  './RoleCards': {
    RoleCards: childStub('RoleCards', 'ai-access-role-cards'),
    planRoleApply: () => { throw new Error('page stub should not call plan in SSR') },
    applyRoleFromSelfTest: async () => { throw new Error('page stub should not save in SSR') },
  },
  './AdvancedSettings': { AdvancedSettings: childStub('AdvancedSettings', 'ai-access-settings') },
  './AdvancedTaskRoutes': { AdvancedTaskRoutes: childStub('AdvancedTaskRoutes', 'ai-access-task-routes') },
  './RepairIssues': { AI_ACCESS_NAV_PATHS: navPaths },
}

const loadPage = makeLoader(pageStubs)
const pageModule = loadPage('pages/settings/ai-access/AiAccessPage.tsx')
const AiAccessPage = pageModule.default
const { parseAiAccessDeepLink } = pageModule

function renderPage() {
  runtime.rendered.length = 0
  return renderToStaticMarkup(React.createElement(AiAccessPage))
}
const propsOf = (name) => runtime.rendered.find((r) => r.name === name)?.props

test('AI-27 运行时：parseAiAccessDeepLink 白名单/未知忽略/task 清洗', () => {
  // VM realm 返回对象原型与外层不同，deepStrictEqual 前经 JSON 归一化（与 wizard 测试同法）。
  const plain = (v) => JSON.parse(JSON.stringify(v))
  assert.deepEqual(plain(parseAiAccessDeepLink('?focus=advanced&task=metric_screenshot')), { focus: 'advanced', task: 'metric_screenshot' })
  for (const focus of ['overview', 'roles', 'providers', 'advanced']) {
    assert.equal(parseAiAccessDeepLink(`?focus=${focus}`).focus, focus)
  }
  assert.deepEqual(plain(parseAiAccessDeepLink('?focus=evil&task=x')), { focus: null, task: 'x' }, '未知 focus 必须忽略但保留合法 task')
  assert.deepEqual(plain(parseAiAccessDeepLink('')), { focus: null, task: null })
  assert.equal(parseAiAccessDeepLink('?task=%20%20').task, null, '空白 task 归为 null')
  assert.equal(parseAiAccessDeepLink(`?task=${'a'.repeat(200)}`).task.length, 128, 'task 必须截断到 128')
  assert.doesNotThrow(() => parseAiAccessDeepLink('???not-a-query'))
})

test('AI-27 运行时：owner 初始装配顺序、容器与默认折叠 props', () => {
  runtime.me = { role: 'owner', workspace: { id: 'ws-1' } }
  runtime.search = ''
  runtime.overview = null
  const html = renderPage()

  assert.ok(html.includes('AI 接入（模型配置）'), 'SSR 必须输出标题')
  assert.ok(html.includes('data-testid="ai-access-providers"'), '必须输出 providers 容器')
  const order = [
    'data-testid="ai-access-status-panel"',
    'data-testid="ai-access-role-cards"',
    'data-testid="ai-access-providers"',
    'data-testid="ai-access-provider-list"',
    'data-testid="ai-access-settings"',
    'data-testid="ai-access-task-routes"',
    'data-testid="model-execution-location-bar"',
  ]
  let prev = -1
  for (const token of order) {
    const idx = html.indexOf(token)
    assert.ok(idx >= 0, `SSR 缺少 ${token}`)
    assert.ok(idx > prev, `SSR 顺序错误：${token}`)
    prev = idx
  }
  assert.ok(html.includes('手动添加') && html.includes('快速配置'), 'owner 必须看到写入口')

  assert.equal(propsOf('RoleCards').readOnly, false)
  assert.equal(propsOf('RoleCards').role, 'owner')
  assert.equal(propsOf('AdvancedSettings').readOnly, false)
  assert.equal(propsOf('AdvancedSettings').focus, null, '无深链时高级设置不展开')
  assert.equal(propsOf('AdvancedTaskRoutes').readOnly, false)
  assert.equal(propsOf('AdvancedTaskRoutes').defaultOpen, false, '高级任务表默认折叠')
  assert.equal(propsOf('AdvancedTaskRoutes').focusTask, null)
  assert.equal(propsOf('ProviderList').isOwner, true)
  assert.equal(propsOf('StatusPanel').data, undefined, 'overview 未就绪且非 loading 时交面板自取降级')
})

test('AI-27 运行时：overview 就绪后受控注入 StatusPanel/RoleCards/TaskRoutes', () => {
  runtime.me = { role: 'owner', workspace: { id: 'ws-1' } }
  runtime.overview = { roles: [], tasks: [], readiness: {}, issues: [], providers: [], settings: {}, search: {}, desktop: null }
  runtime.routes = [{ task_type: 'default', provider_id: 'p1', model: 'm1' }]
  renderPage()
  assert.equal(propsOf('StatusPanel').data.kind, 'overview')
  assert.equal(propsOf('RoleCards').overview, runtime.overview)
  assert.equal(propsOf('RoleCards').routes, runtime.routes)
  assert.equal(propsOf('AdvancedTaskRoutes').overviewData, runtime.overview)
  assert.equal(propsOf('AdvancedTaskRoutes').routesData, runtime.routes)
  runtime.overview = null
  runtime.routes = []
})

test('AI-27 运行时：viewer/editor/admin_override 只读差异与 Notice', () => {
  runtime.search = ''
  runtime.me = { role: 'viewer', workspace: { id: 'ws-1' } }
  let html = renderPage()
  assert.match(html, /你是观察者，只能查看模型配置/)
  assert.ok(!html.includes('手动添加'), 'viewer 不得看到供应商写入口')
  assert.equal(propsOf('RoleCards').readOnly, true)
  assert.equal(propsOf('AdvancedSettings').readOnly, true)
  assert.equal(propsOf('AdvancedTaskRoutes').readOnly, true)
  assert.equal(propsOf('ProviderList').isOwner, false)

  runtime.me = { role: 'editor', workspace: { id: 'ws-1' } }
  html = renderPage()
  assert.match(html, /你是编辑者，可查看模型配置/)
  assert.equal(propsOf('RoleCards').readOnly, true, 'editor 不可写角色路由')
  assert.equal(propsOf('AdvancedTaskRoutes').readOnly, true, 'editor 不可写任务路由')
  assert.equal(propsOf('ProviderList').isOwner, false, 'editor 不获得供应商写权限（卡片自检由 me.role 单独放行）')

  runtime.me = { role: 'owner', admin_override: true, workspace: { id: 'ws-1' } }
  html = renderPage()
  assert.match(html, /admin_override/)
  assert.equal(propsOf('RoleCards').readOnly, true)
  assert.equal(propsOf('AdvancedSettings').readOnly, true)
  assert.equal(propsOf('ProviderList').isOwner, false)

  runtime.me = { role: 'owner', workspace: { id: 'ws-1' } }
})

test('AI-27 运行时：?focus=advanced&task= 展开高级区并传 task；未知 focus 忽略', () => {
  runtime.me = { role: 'owner', workspace: { id: 'ws-1' } }
  runtime.search = '?focus=advanced&task=metric_screenshot'
  renderPage()
  assert.equal(propsOf('AdvancedSettings').focus, 'advanced')
  assert.equal(propsOf('AdvancedTaskRoutes').defaultOpen, true)
  assert.equal(propsOf('AdvancedTaskRoutes').focusTask, 'metric_screenshot')
  assert.equal(propsOf('AdvancedTaskRoutes').initialTask, 'metric_screenshot')

  runtime.search = '?focus=bogus'
  renderPage()
  assert.equal(propsOf('AdvancedSettings').focus, null)
  assert.equal(propsOf('AdvancedTaskRoutes').defaultOpen, false)
  assert.equal(propsOf('AdvancedTaskRoutes').focusTask, null)

  runtime.search = ''
})

test('AI-27 运行时：providers 首次加载中显示 PageLoading 且不渲染空状态（避免 F-19 误报）', () => {
  runtime.me = { role: 'owner', workspace: { id: 'ws-1' } }
  runtime.providersLoading = true
  const html = renderPage()
  assert.ok(html.includes('data-testid="stub-page-loading"'))
  assert.ok(!runtime.rendered.some((r) => r.name === 'ProviderList'), '加载中不得挂载 ProviderList 空状态')
  runtime.providersLoading = false
})

// ---------------------------------------------------------------------------
// 3) AI-22 planRoleApply 纯函数运行时：空槽位 save / 占用 confirm / 确认后 save
// ---------------------------------------------------------------------------

test('AI-27 契约运行时：planRoleApply 仅空槽位直接保存，占用必须确认，confirmed 后才保存', () => {
  const realLoader = makeLoader({
    'react-router-dom': { useNavigate: () => () => {} },
    '@tanstack/react-query': { useQuery: () => ({ data: undefined }) },
    'lucide-react': lucideStub,
    sonner: { toast: { success() {}, error() {} } },
    '@/components/ui': uiStub,
    '@/lib/api': { errorMessage: (e) => String(e), get: async () => [], put: async () => [] },
    '@/lib/session': { useInvalidate: () => async () => {} },
    '@/lib/desktop-settings': { useSettingsDraft: () => () => {} },
    '@/lib/ai-access': { getAiOverview: async () => ({}) },
  })
  const roleCards = realLoader('pages/settings/ai-access/RoleCards.tsx')
  const { planRoleApply } = roleCards

  const emptyPlan = planRoleApply({ roleKey: 'writing', provider_id: 'p2', model: 'm2', routes: [] })
  assert.equal(emptyPlan.action, 'save', '空槽位应可直接保存')
  assert.ok(emptyPlan.keys.includes('default'))

  const occupiedRoutes = [{ task_type: 'default', provider_id: 'p1', model: 'm1' }]
  const confirmPlan = planRoleApply({ roleKey: 'writing', provider_id: 'p2', model: 'm2', routes: occupiedRoutes })
  assert.equal(confirmPlan.action, 'confirm', '已有自定义路由时必须先确认')
  assert.ok(confirmPlan.occupiedKeys.includes('default'))

  const confirmedPlan = planRoleApply({
    roleKey: 'writing',
    provider_id: 'p2',
    model: 'm2',
    routes: occupiedRoutes,
    confirmed: true,
  })
  assert.equal(confirmedPlan.action, 'save', '用户明确确认后才允许覆盖保存')

  const skipPlan = planRoleApply({ roleKey: 'not-a-role', provider_id: 'p2', model: 'm2', routes: [] })
  assert.equal(skipPlan.action, 'skip', '未知角色键必须 skip，不写任何路由')
})
