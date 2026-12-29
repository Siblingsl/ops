// AI-25（B05b，docs/53 §4.19、§6.3 Q7=A/D-279；docs/52 §4.9、§5.2 B05b、§5.4）：
// 高级 AI 设置区守卫。
// 覆盖：
// 1) 源码契约：LimitCard 按 Q7 只读（无 Input/Switch/put，仅摘要 + /settings/budget 跳转）；
//    SamplingCard 采样温度 GET/PUT /settings 与 ['settings'] queryKey 原样保留；
//    WeeklyDraftCard review_weekly_draft 与 PUT /settings 语义保留；
//    AdvancedSettings 默认折叠、首次展开才挂载、defaultOpen/focus=advanced 深链、聚合四区、
//    价格/币种/上下文窗口「按供应商计」+ 编辑供应商回调、/settings/prompts 链接、容器 testid、蓝色盘无 hex。
// 2) 运行时（react-dom/server SSR + 轻量 TSX vm 加载器；事件回调走 hook 桩直调）：
//    折叠不挂载重表单、展开聚合、深链、LimitCard 摘要/跳转、周报徽标、供应商回调、提示词链接、
//    owner/editor/viewer 只读差异与 roleReadOnlyHint、语义化 aria。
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

function readRenderer(relative) {
  return fs.readFileSync(path.join(rendererRoot, relative), 'utf8')
}

// ---------------------------------------------------------------------------
// 共享夹具与调用记录
// ---------------------------------------------------------------------------
const settingsFixture = {
  ai_sampling: { temperature: 0.7 },
  ai_limit: { enabled: true, daily_tokens: 120000 },
  review_weekly_draft: 'on',
}
const putCalls = []
const navigateCalls = []

test.beforeEach(() => {
  settingsFixture.ai_sampling = { temperature: 0.7 }
  settingsFixture.ai_limit = { enabled: true, daily_tokens: 120000 }
  settingsFixture.review_weekly_draft = 'on'
  putCalls.length = 0
  navigateCalls.length = 0
})

// ---------------------------------------------------------------------------
// 轻量 TS/TSX 加载器（与 ai-access-capability.test.mjs 同思路）：
// 真实 react/react-dom/server；@/components/ui、@tanstack/react-query、@/lib/api、
// @/lib/desktop-settings、react-router-dom、sonner、lucide 用桩替换。
// ssrLoader 用真实 React 做 renderToStaticMarkup；directLoader 用最小 hook 桩，
// 以便直接调用无 React hook 的卡片 / 检查 AdvancedSettings 传给子卡的 props 与事件回调。
// ---------------------------------------------------------------------------
const lucideStub = new Proxy({}, {
  get: (_t, key) => (key === '__esModule' ? true : () => null),
})

const queryStub = {
  useQuery: () => ({ data: settingsFixture, refetch: async () => {}, isLoading: false, isError: false }),
  useQueryClient: () => ({ invalidateQueries: async () => {} }),
}
const apiStub = {
  get: async () => settingsFixture,
  put: async (url, body) => { putCalls.push({ url, body }) },
  post: async () => ({}),
  patch: async () => ({}),
  del: async () => ({}),
  errorMessage: (e) => (e && e.message) || '请求失败',
}
const draftStub = { useSettingsDraft: () => {} }
const toastStub = { toast: { success() {}, error() {} } }
const routerStub = {
  useNavigate: () => (to) => { navigateCalls.push(to) },
  Link: function Link(props) {
    const { to, children, ...rest } = props
    return React.createElement('a', { href: to, ...rest }, children)
  },
}

function CardStub(props) { return React.createElement('div', props) }
function CardHeaderStub(props) {
  return React.createElement('div', { 'data-stub': 'card-header' },
    React.createElement('h3', null, props.title),
    props.desc ? React.createElement('p', null, props.desc) : null,
    props.action ? React.createElement('div', null, props.action) : null)
}
function ButtonStub(props) {
  const { variant, size, loading, icon, disabledHint, children, ...rest } = props
  return React.createElement('button', { type: 'button', ...rest, disabled: !!(props.disabled || loading) || undefined }, children)
}
function FieldStub(props) {
  return React.createElement('label', null, props.label, props.children)
}
function InputStub(props) {
  const { disabledHint, ...rest } = props
  return React.createElement('input', rest)
}
function SwitchStub(props) {
  return React.createElement('button', {
    type: 'button',
    role: 'switch',
    'aria-checked': !!props.checked,
    'aria-label': props.label,
    title: props.disabledHint,
    disabled: props.disabled || undefined,
    onClick: () => props.onChange && props.onChange(!props.checked),
  })
}
function BadgeStub(props) { return React.createElement('span', { 'data-tone': props.tone }, props.children) }
function NoticeStub(props) {
  const { icon, children, ...rest } = props
  return React.createElement('div', { role: 'note', ...rest }, children)
}
// 与 renderer/components/ui.tsx 的 roleReadOnlyHint 同值（源码守卫另锁真实文件未改）。
const roleReadOnlyHint = {
  owner: '只有工作区所有者可以修改',
  writer: '观察者只能查看，需要编辑者或所有者修改',
}
const uiStub = {
  Card: CardStub,
  CardHeader: CardHeaderStub,
  Button: ButtonStub,
  Field: FieldStub,
  Input: InputStub,
  Switch: SwitchStub,
  Badge: BadgeStub,
  Notice: NoticeStub,
  roleReadOnlyHint,
}

function createHookReact() {
  return {
    ...React,
    useState(initial) {
      let value = typeof initial === 'function' ? initial() : initial
      const setState = (next) => { value = typeof next === 'function' ? next(value) : next }
      return [value, setState]
    },
    useEffect() {},
    useLayoutEffect() {},
    useRef(initial) { return { current: initial } },
    useMemo(fn) { return fn() },
    useCallback(fn) { return fn },
  }
}

function createLoader(reactImpl) {
  const moduleCache = new Map()
  function resolveRelative(fromFull, name) {
    const base = path.resolve(path.dirname(fromFull), name)
    for (const candidate of [base + '.ts', base + '.tsx', path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate
    }
    return null
  }
  function load(relative) {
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
      if (name === 'react') return reactImpl
      if (name === 'react/jsx-runtime' || name === 'react-dom/server') return require(name)
      if (name === 'lucide-react') return lucideStub
      if (name === '@tanstack/react-query') return queryStub
      if (name === '@/lib/api') return apiStub
      if (name === '@/lib/desktop-settings') return draftStub
      if (name === 'sonner') return toastStub
      if (name === 'react-router-dom') return routerStub
      if (name === '@/components/ui') return uiStub
      if (name.startsWith('.')) {
        const candidate = resolveRelative(full, name)
        if (candidate) return load(path.relative(rendererRoot, candidate).split(path.sep).join('/'))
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
      parseInt, parseFloat, isNaN,
    }, { filename: full })
    return mod.exports
  }
  return load
}

const ssrLoad = createLoader(React)
const directLoad = createLoader(createHookReact())

const samplingMod = ssrLoad('pages/settings/ai-access/SamplingCard.tsx')
const limitMod = ssrLoad('pages/settings/ai-access/LimitCard.tsx')
const weeklyMod = ssrLoad('pages/settings/ai-access/WeeklyDraftCard.tsx')
const advancedMod = ssrLoad('pages/settings/ai-access/AdvancedSettings.tsx')

const SamplingCard = samplingMod.SamplingCard
const LimitCard = limitMod.LimitCard
const WeeklyDraftCard = weeklyMod.WeeklyDraftCard
const AdvancedSettings = advancedMod.AdvancedSettings

const SamplingCardDirect = directLoad('pages/settings/ai-access/SamplingCard.tsx').SamplingCard
const LimitCardDirect = directLoad('pages/settings/ai-access/LimitCard.tsx').LimitCard
const WeeklyDraftCardDirect = directLoad('pages/settings/ai-access/WeeklyDraftCard.tsx').WeeklyDraftCard
const AdvancedSettingsDirect = directLoad('pages/settings/ai-access/AdvancedSettings.tsx').AdvancedSettings

// ---------------------------------------------------------------------------
// 树遍历
// ---------------------------------------------------------------------------
function walk(node, visit) {
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  if (!node || typeof node !== 'object' || !node.props) return
  visit(node)
  // CardHeader 把开关放在 action、标题/描述放在 title/desc，均需下钻。
  for (const key of ['children', 'action', 'title', 'desc', 'icon']) {
    const value = node.props[key]
    if (value !== undefined && value !== null) walk(value, visit)
  }
}
function findByTestId(tree, id) {
  let found = null
  walk(tree, (node) => {
    if (!found && node.props && node.props['data-testid'] === id) found = node
  })
  return found
}
function findAllByType(tree, type) {
  const acc = []
  walk(tree, (node) => { if (node.type === type) acc.push(node) })
  return acc
}
function render(element) {
  return renderToStaticMarkup(element)
}
// vm 执行的组件返回对象带 vm realm 原型，deepEqual 前 JSON 往返摊平到测试 realm。
function plain(value) {
  return JSON.parse(JSON.stringify(value))
}
function renderAdvanced(props) {
  return render(React.createElement(AdvancedSettings, props))
}

const FILES = {
  sampling: 'pages/settings/ai-access/SamplingCard.tsx',
  limit: 'pages/settings/ai-access/LimitCard.tsx',
  weekly: 'pages/settings/ai-access/WeeklyDraftCard.tsx',
  advanced: 'pages/settings/ai-access/AdvancedSettings.tsx',
}
const src = Object.fromEntries(Object.entries(FILES).map(([k, f]) => [k, readRenderer(f)]))

// ===========================================================================
// 1. 源码契约
// ===========================================================================
test('AI-25/Q7：LimitCard 只读——保留 settings queryKey/GET ai_limit 与 /settings/budget 跳转，无 Input/Switch/put', () => {
  assert.match(src.limit, /queryKey:\s*\[\s*'settings'\s*\]/)
  assert.ok(src.limit.includes("get<{ ai_limit: AILimit }>('/settings')"), '必须保留 GET /settings 的 ai_limit 读取')
  assert.ok(src.limit.includes('/settings/budget'), '必须跳转 /settings/budget')
  assert.ok(src.limit.includes('去 AI 用量与成本设置'))
  assert.ok(src.limit.includes('每日 token 上限'), '保留原卡片标题便于旧测试/文案映射')
  assert.ok(!/<Input\b/.test(src.limit), 'Q7：AI 接入区不得再出现可编辑 Input')
  assert.ok(!/<Switch\b/.test(src.limit), 'Q7：AI 接入区不得再出现可编辑 Switch')
  assert.ok(!/\bput\s*\(/.test(src.limit), 'Q7：LimitCard 不得再直接 PUT /settings')
  assert.match(src.limit, /import\s*\{\s*get\s*\}\s*from\s*'@\/lib\/api'/, '只允许导入 get，不得导入 put')
})

test('AI-25/F-24：SamplingCard 采样温度编辑、queryKey 与 PUT /settings 字段原样保留', () => {
  assert.match(src.sampling, /queryKey:\s*\[\s*'settings'\s*\]/)
  assert.ok(src.sampling.includes("get<{ ai_sampling: { temperature: number | null } }>('/settings')"))
  assert.ok(src.sampling.includes("put('/settings', { ai_sampling: { temperature: fixed ? Number(value) : null } })"),
    'PUT payload 必须仍是 { ai_sampling: { temperature } }')
  assert.ok(src.sampling.includes('保存采样温度'))
  assert.ok(src.sampling.includes('统一温度'))
  assert.ok(src.sampling.includes('temperature'), '字段名 temperature 不得更改')
})

test('AI-25/F-26：WeeklyDraftCard review_weekly_draft 开关与 PUT /settings 语义保留', () => {
  assert.match(src.weekly, /queryKey:\s*\[\s*'settings'\s*\]/)
  assert.ok(src.weekly.includes("get<{ review_weekly_draft?: 'on' | 'off' }>('/settings')"))
  assert.ok(src.weekly.includes("put('/settings', { review_weekly_draft: v ? 'on' : 'off' })"),
    'PUT payload 必须仍是 { review_weekly_draft: on|off }')
  assert.ok(src.weekly.includes('每周复盘草稿'))
  assert.ok(src.weekly.includes('已开启'))
  assert.ok(src.weekly.includes('默认关闭'))
})

test('AI-25：AdvancedSettings 折叠容器/testid/深链/懒挂载/四区/价格上下文/提示词链接/回调契约齐全', () => {
  assert.ok(src.advanced.includes('data-testid="ai-access-settings"'), '容器 testid 必须为 ai-access-settings')
  assert.ok(src.advanced.includes('data-testid="ai-access-advanced"'), '折叠区稳定 testid ai-access-advanced')
  assert.ok(src.advanced.includes('data-testid="ai-access-advanced-toggle"'))
  assert.ok(src.advanced.includes('aria-expanded={open}'))
  assert.ok(src.advanced.includes('defaultOpen === true || focus === \'advanced\''), '默认折叠且支持 focus=advanced 初始化展开')
  assert.ok(src.advanced.includes("focus === 'advanced'"), '必须监听 focus=advanced 深链')
  assert.ok(src.advanced.includes('{open && ('), '未展开时不得挂载子卡（懒挂载）')
  for (const child of ['SamplingCard', 'LimitCard', 'WeeklyDraftCard']) {
    assert.ok(src.advanced.includes(`<${child}`), `必须聚合 ${child}`)
  }
  assert.ok(src.advanced.includes('按供应商计'), '价格/币种/上下文窗口必须标注“按供应商计”')
  assert.ok(src.advanced.includes('单价 / 币种 / 上下文窗口'))
  assert.ok(src.advanced.includes('onEditProvider'), '必须提供编辑供应商回调入口')
  assert.ok(src.advanced.includes('/settings/prompts'), '必须提供 /settings/prompts 链接')
  assert.ok(src.advanced.includes('roleReadOnlyHint'), '必须沿用 roleReadOnlyHint')
  // 不复制供应商表单、不新增供应商写接口。
  assert.ok(!/ProviderDialog/.test(src.advanced), '不得在高级区复制 ProviderDialog 表单')
  assert.ok(!/model-providers/.test(src.advanced), '不得在高级区直接调用供应商写接口')
})

test('AI-25 颜色盘：四个写集源文件不内联 hex，沿用 ink/mist 蓝色 token', () => {
  for (const [key, file] of Object.entries(FILES)) {
    assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(src[key]), `${file} 不得内联 hex 颜色（沿用桌面蓝色盘 token）`)
  }
})

// ===========================================================================
// 2. 运行时：折叠 / 深链 / 聚合
// ===========================================================================
test('AI-25 运行时：AdvancedSettings 默认折叠，容器与开关渲染但不挂载重表单四区', () => {
  const html = renderAdvanced({})
  assert.ok(html.includes('data-testid="ai-access-settings"'))
  assert.ok(html.includes('data-testid="ai-access-advanced"'))
  assert.ok(html.includes('data-testid="ai-access-advanced-toggle"'))
  assert.match(html, /aria-expanded="false"/)
  assert.ok(html.includes('aria-controls="ai-access-advanced-panel"'))
  for (const id of [
    'data-testid="ai-access-advanced-panel"',
    'data-testid="ai-access-sampling-card"',
    'data-testid="ai-access-limit-card"',
    'data-testid="ai-access-weekly-card"',
    'data-testid="ai-access-provider-pricing"',
    'data-testid="ai-access-prompts-card"',
  ]) {
    assert.ok(!html.includes(id), `默认折叠时不应挂载 ${id}`)
  }
  assert.ok(!html.includes('按供应商计'))
  assert.ok(!html.includes('打开提示词模板'))
})

test('AI-25 运行时：defaultOpen=true 展开后聚合采样/上限摘要/周报/价格上下文/提示词四区', () => {
  const html = renderAdvanced({ defaultOpen: true })
  assert.match(html, /aria-expanded="true"/)
  for (const id of [
    'data-testid="ai-access-advanced-panel"',
    'data-testid="ai-access-sampling-card"',
    'data-testid="ai-access-limit-card"',
    'data-testid="ai-access-weekly-card"',
    'data-testid="ai-access-provider-pricing"',
    'data-testid="ai-access-prompts-card"',
  ]) {
    assert.ok(html.includes(id), `展开后应挂载 ${id}`)
  }
  for (const text of ['采样温度', '每日 token 上限', '每周复盘草稿', '单价 / 币种 / 上下文窗口', '按供应商计', '计价币种', '上下文窗口', '/settings/prompts', '打开提示词模板']) {
    assert.ok(html.includes(text), `展开后缺少文案：${text}`)
  }
})

test('AI-25 运行时：focus=advanced 深链展开；其他 focus 值保持折叠', () => {
  assert.ok(renderAdvanced({ focus: 'advanced' }).includes('data-testid="ai-access-advanced-panel"'))
  assert.ok(!renderAdvanced({ focus: 'providers' }).includes('data-testid="ai-access-advanced-panel"'))
  assert.ok(!renderAdvanced({ focus: null }).includes('data-testid="ai-access-advanced-panel"'))
})

// ===========================================================================
// 3. LimitCard 只读摘要 + 跳转
// ===========================================================================
test('AI-25 运行时：LimitCard 启用态展示状态与每日 token 摘要，无 input/switch，点击跳 /settings/budget', () => {
  const tree = LimitCardDirect({})
  const html = render(tree)
  assert.ok(html.includes('data-testid="ai-access-limit-card"'))
  assert.ok(html.includes('已启用'))
  assert.ok(html.includes('120000'))
  assert.ok(html.includes('token / 天'))
  assert.ok(html.includes('data-testid="ai-access-limit-goto-budget"'))
  assert.ok(!/<input\b/.test(html), '只读卡不得渲染 input')
  assert.ok(!/role="switch"/.test(html), '只读卡不得渲染 switch')

  const button = findByTestId(tree, 'ai-access-limit-goto-budget')
  assert.ok(button, '缺少跳转按钮')
  button.props.onClick()
  assert.deepEqual(navigateCalls, ['/settings/budget'])
})

test('AI-25 运行时：LimitCard 未启用态展示未启用摘要，跳转按钮仍可用；onGoBudget 优先于路由', () => {
  settingsFixture.ai_limit = { enabled: false, daily_tokens: 0 }
  const html = render(LimitCardDirect({}))
  assert.ok(html.includes('未启用'))
  assert.ok(html.includes('当前未启用每日上限'))
  assert.ok(html.includes('ai-access-limit-goto-budget'))

  const calls = []
  const tree = LimitCardDirect({ onGoBudget: () => calls.push('budget') })
  findByTestId(tree, 'ai-access-limit-goto-budget').props.onClick()
  assert.deepEqual(calls, ['budget'])
  assert.deepEqual(navigateCalls, [], '注入 onGoBudget 时不应再走 navigate')
})

// ===========================================================================
// 4. Sampling / Weekly 运行时保留
// ===========================================================================
test('AI-25 运行时：SamplingCard 保留统一温度开关、温度输入与保存按钮（默认 owner 可编辑）', () => {
  const html = render(React.createElement(SamplingCard))
  assert.ok(html.includes('采样温度'))
  assert.ok(html.includes('统一温度'))
  assert.ok(html.includes('aria-label="统一温度"'))
  assert.ok(html.includes('保存采样温度'))
  assert.ok(html.includes('ai-access-sampling-save'))
  assert.ok(!/disabled=""/.test(html), '默认（owner）不应有禁用控件')
})

test('AI-25 运行时：WeeklyDraftCard 开启态徽标与 switch aria-checked=true；关闭态反之', () => {
  const onHtml = render(React.createElement(WeeklyDraftCard))
  assert.ok(onHtml.includes('已开启'))
  assert.match(onHtml, /aria-checked="true"/)
  assert.ok(onHtml.includes('aria-label="每周复盘草稿"'))

  settingsFixture.review_weekly_draft = 'off'
  const offHtml = render(React.createElement(WeeklyDraftCard))
  assert.ok(offHtml.includes('默认关闭'))
  assert.match(offHtml, /aria-checked="false"/)
})

// ===========================================================================
// 5. 价格/上下文供应商入口 + 提示词链接
// ===========================================================================
test('AI-25 运行时：SamplingCard 默认自动取样保存仍 PUT /settings {ai_sampling:{temperature:null}}（queryKey/API 不变）', async () => {
  const tree = SamplingCardDirect({})
  const save = findByTestId(tree, 'ai-access-sampling-save')
  assert.ok(save, '应渲染保存采样温度按钮')
  await save.props.onClick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(putCalls.length, 1)
  assert.equal(putCalls[0].url, '/settings')
  assert.deepEqual(plain(putCalls[0].body), { ai_sampling: { temperature: null } })
})

test('AI-25 运行时：WeeklyDraftCard 开关保存仍 PUT /settings {review_weekly_draft: on|off}', async () => {
  const onTree = WeeklyDraftCardDirect({})
  const onSwitch = findAllByType(onTree, uiStub.Switch).find((n) => n.props.label === '每周复盘草稿')
  assert.ok(onSwitch, '应渲染每周复盘草稿开关')
  await onSwitch.props.onChange(true)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(putCalls.at(-1).url, '/settings')
  assert.deepEqual(plain(putCalls.at(-1).body), { review_weekly_draft: 'on' })

  const offTree = WeeklyDraftCardDirect({})
  const offSwitch = findAllByType(offTree, uiStub.Switch).find((n) => n.props.label === '每周复盘草稿')
  await offSwitch.props.onChange(false)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(putCalls.at(-1).url, '/settings')
  assert.deepEqual(plain(putCalls.at(-1).body), { review_weekly_draft: 'off' })
  assert.equal(putCalls.length, 2)
})

test('AI-25 运行时：价格/币种/上下文窗口标注按供应商计，编辑按钮触发 onEditProvider，缺省跳 providers 深链', () => {
  const calls = []
  const tree = AdvancedSettingsDirect({ defaultOpen: true, onEditProvider: (id) => calls.push(id) })
  const button = findByTestId(tree, 'ai-access-provider-edit')
  assert.ok(button, '缺少编辑供应商按钮')
  assert.equal(button.props.disabled, false)
  button.props.onClick()
  assert.deepEqual(calls, [undefined])

  navigateCalls.length = 0
  const fallbackTree = AdvancedSettingsDirect({ defaultOpen: true })
  findByTestId(fallbackTree, 'ai-access-provider-edit').props.onClick()
  assert.deepEqual(navigateCalls, ['/settings/models?focus=providers'])
})

test('AI-25 运行时：提示词模板为指向 /settings/prompts 的真实链接；onGoPrompts 可注入回调', () => {
  const html = renderAdvanced({ defaultOpen: true })
  assert.match(html, /href="\/settings\/prompts"/)
  assert.ok(html.includes('data-testid="ai-access-prompts-link"'))

  const calls = []
  const tree = AdvancedSettingsDirect({ defaultOpen: true, onGoPrompts: () => calls.push('prompts') })
  findByTestId(tree, 'ai-access-prompts-link').props.onClick()
  assert.deepEqual(calls, ['prompts'])
})

// ===========================================================================
// 6. 权限只读差异与 roleReadOnlyHint
// ===========================================================================
test('AI-25 权限：viewer 展开高级区时采样/周报只读、显示 roleReadOnlyHint，供应商编辑禁用，预算跳转与提示词链接保留', () => {
  const tree = AdvancedSettingsDirect({ defaultOpen: true, role: 'viewer' })
  const sampling = findAllByType(tree, SamplingCardDirect)[0]
  const weekly = findAllByType(tree, WeeklyDraftCardDirect)[0]
  assert.ok(sampling && weekly, '应聚合采样与周报卡')
  assert.equal(sampling.props.readOnly, true)
  assert.match(sampling.props.readOnlyHint, /观察者/)
  assert.equal(weekly.props.readOnly, true)
  assert.match(weekly.props.readOnlyHint, /观察者/)

  const pricing = findByTestId(tree, 'ai-access-provider-edit')
  assert.equal(pricing.props.disabled, true, 'viewer 不可编辑供应商价格')

  const html = renderAdvanced({ defaultOpen: true, role: 'viewer' })
  assert.ok(html.includes(roleReadOnlyHint.writer), '应渲染统一只读原因 roleReadOnlyHint.writer')
  // LimitCard 对所有角色都是摘要 + 跳转（无写控件），viewer 仍可跳转预算页查看。
  assert.ok(html.includes('ai-access-limit-goto-budget'))
  assert.match(html, /href="\/settings\/prompts"/)
})

test('AI-25 权限：editor 只读（沿用 owner 只读原因）；owner 可写且不显示只读提示', () => {
  const editorTree = AdvancedSettingsDirect({ defaultOpen: true, role: 'editor' })
  assert.equal(findAllByType(editorTree, SamplingCardDirect)[0].props.readOnly, true)
  assert.equal(findAllByType(editorTree, WeeklyDraftCardDirect)[0].props.readOnly, true)
  assert.equal(findByTestId(editorTree, 'ai-access-provider-edit').props.disabled, true)
  const editorHtml = renderAdvanced({ defaultOpen: true, role: 'editor' })
  assert.ok(editorHtml.includes(roleReadOnlyHint.owner))

  const ownerTree = AdvancedSettingsDirect({ defaultOpen: true, role: 'owner' })
  assert.equal(findAllByType(ownerTree, SamplingCardDirect)[0].props.readOnly, false)
  assert.equal(findAllByType(ownerTree, WeeklyDraftCardDirect)[0].props.readOnly, false)
  assert.equal(findByTestId(ownerTree, 'ai-access-provider-edit').props.disabled, false)
  const ownerHtml = renderAdvanced({ defaultOpen: true, role: 'owner' })
  assert.ok(!ownerHtml.includes('ai-access-advanced-readonly-hint'))
})

test('AI-25 权限：显式 readOnly 无 role 时也锁定并给 owner 口径提示；Sampling/Weekly 禁用控件渲染', () => {
  const tree = AdvancedSettingsDirect({ defaultOpen: true, readOnly: true })
  assert.equal(findAllByType(tree, SamplingCardDirect)[0].props.readOnly, true)
  assert.equal(findAllByType(tree, WeeklyDraftCardDirect)[0].props.readOnly, true)

  const samplingHtml = render(React.createElement(SamplingCard, { readOnly: true, readOnlyHint: '仅所有者可修改' }))
  assert.match(samplingHtml, /aria-label="统一温度"[\s\S]*?disabled/, '只读时统一温度开关应禁用')
  assert.match(samplingHtml, /data-testid="ai-access-sampling-save"[\s\S]*?disabled/, '只读时保存按钮应禁用')
  assert.ok(samplingHtml.includes('仅所有者可修改'))

  const weeklyHtml = render(React.createElement(WeeklyDraftCard, { readOnly: true, readOnlyHint: '仅所有者可修改' }))
  assert.match(weeklyHtml, /aria-label="每周复盘草稿"[\s\S]*?disabled/, '只读时周报开关应禁用')
  assert.ok(weeklyHtml.includes('仅所有者可修改'))
})

// ===========================================================================
// 7. 语义化 aria
// ===========================================================================
test('AI-25 可访问性：容器 section 有 aria-label，折叠开关 aria-expanded/controls，开关均有 aria-label', () => {
  const html = renderAdvanced({ defaultOpen: true })
  assert.match(html, /<section[^>]*aria-label="高级 AI 设置"/)
  assert.match(html, /aria-expanded="true"/)
  assert.match(html, /aria-controls="ai-access-advanced-panel"/)
  assert.ok(html.includes('aria-label="统一温度"'))
  assert.ok(html.includes('aria-label="每周复盘草稿"'))
})
