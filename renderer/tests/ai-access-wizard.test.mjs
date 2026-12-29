import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

// AI-23（B04）：统一添加 AI 服务向导守卫。
// 三层覆盖：
// 1) VM 运行时：导出的纯函数（4 key/assign/发现合并/失效 queryKey）与 renderToStaticMarkup 初始结构；
// 2) source 契约：三步状态机、模板、只读发现、保存后自动连通测试 + invalidate、显式计费自检、
//    assign 仅 4 key 且只写空路由（kept）、非阻断引导、owner 限定、旧 QuickSetupDialog 兼容；
// 3) 相邻守卫：ProviderDialog 的 testid/clearDraft() 序列、ExecutionLocationBar 稳定 testid 不丢。
// 说明：仓库无 jsdom/testing-library，事件交互以源码契约 + 纯函数运行时锁定（与 ai-access-capability 测试同法）。

const here = path.dirname(fileURLToPath(import.meta.url))
const rendererRoot = path.resolve(here, '..')
const require = createRequire(import.meta.url)
const ts = require('typescript')
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')

const readRenderer = (relative) => fs.readFileSync(path.join(rendererRoot, relative), 'utf8')

// vm  realm 产生的数组/对象原型与外层不同，strict deepEqual 会误报；纯数据经 JSON 归一化后比较。
const plain = (value) => JSON.parse(JSON.stringify(value))
const wizardSource = readRenderer('pages/settings/ai-access/AddServiceWizard.tsx')
const quickSource = readRenderer('pages/settings/ai-access/QuickSetupDialog.tsx')
const providerDialogSource = readRenderer('pages/settings/ai-access/ProviderDialog.tsx')
const locationBarSource = readRenderer('pages/settings/ai-access/ExecutionLocationBar.tsx')
const pageSource = readRenderer('pages/settings/ai-access/AiAccessPage.tsx')

// ---------------------------------------------------------------------------
// 轻量 TS/TSX 加载器：真实 react/react-dom，@/ 与相对子组件用桩替换。
// ---------------------------------------------------------------------------
const moduleCache = new Map()
const sessionState = { role: 'owner', invalidateCalls: [] }
const apiCalls = []

const lucideStub = new Proxy({}, { get: (_t, key) => (key === '__esModule' ? true : () => null) })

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
    props.footer ? React.createElement('div', { 'data-testid': 'stub-dialog-footer' }, props.footer) : null,
  )
}
function ButtonStub(props) {
  const { children, loading, disabled, ...rest } = props
  return React.createElement('button', { type: 'button', ...rest, disabled: !!(disabled || loading) }, children)
}
function FieldStub(props) {
  const { label, hint, children, required } = props
  return React.createElement(
    'div',
    null,
    label ? React.createElement('div', null, label, required ? ' *' : null) : null,
    children,
    hint ? React.createElement('p', null, hint) : null,
  )
}
function InputStub(props) {
  return React.createElement('input', props)
}
function SelectStub(props) {
  return React.createElement('select', props, props.children)
}
function NoticeStub(props) {
  const { icon: _icon, children, ...rest } = props
  return React.createElement('div', { ...rest, role: 'note' }, children)
}
function ExecutionLocationSwitchStub(props) {
  return React.createElement('div', { 'data-testid': 'model-dialog-execution-switch' }, props.children)
}
function LoopbackBaseUrlNoticeStub(props) {
  return React.createElement('div', { 'data-testid': 'model-loopback-warning', 'data-base-url': props.baseUrl ?? '' }, props.children)
}
function SelfTestDialogStub(props) {
  return React.createElement('div', { 'data-testid': 'wizard-selftest-dialog', 'data-provider-id': props.providerId ?? '' }, props.result?.model ?? '')
}

const stubs = {
  sonner: { toast: { success() {}, error() {}, info() {}, message() {} } },
  '@/components/dialog': { Dialog: DialogStub },
  '@/components/ui': { Button: ButtonStub, Field: FieldStub, Input: InputStub, Select: SelectStub, Notice: NoticeStub },
  '@/lib/api': {
    post: async (url, body) => { apiCalls.push({ method: 'POST', url, body }); return {} },
    get: async () => [],
    patch: async () => ({}),
    put: async () => [],
    del: async () => ({}),
  },
  '@/lib/session': {
    useMe: () => ({ data: { role: sessionState.role } }),
    useInvalidate: () => (...keys) => { sessionState.invalidateCalls.push(keys); return Promise.resolve() },
  },
  '@/lib/desktop-settings': { useSettingsDraft: () => () => {} },
  './ExecutionLocationBar': { ExecutionLocationSwitch: ExecutionLocationSwitchStub, LoopbackBaseUrlNotice: LoopbackBaseUrlNoticeStub },
  './SelfTestDialog': { SelfTestDialog: SelfTestDialogStub },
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
    if (Object.prototype.hasOwnProperty.call(stubs, name)) return stubs[name]
    if (name.startsWith('@/')) return {}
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
    Object, Array, JSON, Date, Math, Number, Boolean, String, Error, Map, Set, Promise, RegExp,
    parseInt, parseFloat, isNaN,
  }, { filename: full })
  return mod.exports
}

const wizard = loadTs('pages/settings/ai-access/AddServiceWizard.tsx')
const quick = loadTs('pages/settings/ai-access/QuickSetupDialog.tsx')
const {
  WIZARD_STEPS,
  WIZARD_ROLE_KEYS,
  WIZARD_ROLES,
  WIZARD_TEMPLATES,
  buildAssignPayload,
  mergeDiscoveredOptions,
  templateModels,
  wizardInvalidateKeys,
  AddServiceWizard,
} = wizard

function renderWizard(props = {}) {
  return renderToStaticMarkup(React.createElement(AddServiceWizard, {
    desktop: false,
    onGoLocalAI: () => {},
    onClose: () => {},
    ...props,
  }))
}

/** 提取某个 data-testid 所在的最外层开始标签文本（用于断言 disabled 等属性）。 */
function tagForTestId(html, testid) {
  const idx = html.indexOf(`data-testid="${testid}"`)
  assert.ok(idx >= 0, `渲染结果缺少 testid：${testid}`)
  const start = html.lastIndexOf('<', idx)
  const end = html.indexOf('>', idx)
  return html.slice(start, end + 1)
}

/** 去掉行注释与块注释，避免注释里的说明文字干扰契约 token 断言。 */
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
}

/** 提取 `const name = [async] (...) => { ... }` 函数体（平衡花括号）。 */
function extractArrowBody(source, name) {
  const header = source.match(new RegExp(`const\\s+${name}\\s*=\\s*(?:async\\s*)?\\([^)]*\\)\\s*=>\\s*\\{`))
  assert.ok(header, `未找到箭头函数 ${name}`)
  const open = source.indexOf('{', header.index)
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}') {
      depth--
      if (depth === 0) return source.slice(open + 1, i)
    }
  }
  throw new Error(`函数体未闭合：${name}`)
}

// ---------------------------------------------------------------------------
// 1. 纯函数运行时
// ---------------------------------------------------------------------------
test('AI-23 运行时：三步元数据与 4 个用途 key 固定（不含 image_gen/asr 等）', () => {
  assert.deepEqual(plain(WIZARD_STEPS.map((s) => s.title)), ['选择服务', '模型与测试', '用途分配'])
  assert.deepEqual(plain(WIZARD_ROLE_KEYS), ['default', 'tier_economy', 'tier_quality', 'metric_screenshot'])
  assert.deepEqual(plain(WIZARD_ROLES.map((r) => r.key)), ['default', 'tier_economy', 'tier_quality', 'metric_screenshot'])
  assert.equal(WIZARD_ROLES.find((r) => r.key === 'default').label, '主力模型')
})

test('AI-23 运行时：三个模板齐全（阿里云百炼/火山方舟/其他 OpenAI 兼容）且百炼预置建议模型', () => {
  assert.deepEqual(plain(WIZARD_TEMPLATES.map((t) => t.id)), ['bailian', 'ark', 'custom'])
  assert.ok(WIZARD_TEMPLATES.some((t) => t.name === '阿里云百炼'))
  assert.ok(WIZARD_TEMPLATES.some((t) => t.name === '火山方舟'))
  assert.ok(WIZARD_TEMPLATES.some((t) => t.name === '其他 OpenAI 兼容接口'))
  const bailian = WIZARD_TEMPLATES.find((t) => t.id === 'bailian')
  assert.match(bailian.base, /^https:\/\/dashscope\.aliyuncs\.com\/compatible-mode\/v1$/)
  assert.equal(bailian.models.default, 'qwen-plus')
  assert.equal(bailian.models.metric_screenshot, 'qwen-vl-plus')
  const ark = WIZARD_TEMPLATES.find((t) => t.id === 'ark')
  assert.match(ark.base, /ark\.cn-beijing\.volces\.com\/api\/v3/)
  assert.deepEqual(plain(templateModels(bailian)), ['qwen-plus', 'qwen-turbo', 'qwen-max', 'qwen-vl-plus'])
  assert.deepEqual(plain(templateModels(ark)), [])
})

test('AI-23 运行时：buildAssignPayload 仅收 4 key 非空值并 trim，空值省略', () => {
  const assign = buildAssignPayload({
    default: ' qwen-plus ',
    tier_economy: '',
    tier_quality: 'qwen-max',
    metric_screenshot: '  ',
  })
  assert.deepEqual(plain(assign), { default: 'qwen-plus', tier_quality: 'qwen-max' })
  // 未知 key 不可能进入：函数只遍历 WIZARD_ROLE_KEYS。
  assert.deepEqual(plain(Object.keys(buildAssignPayload({}))), [])
})

test('AI-23 运行时：mergeDiscoveredOptions 保序去重、新模型追加，不重排已有顺序', () => {
  const merged = mergeDiscoveredOptions(['a', 'b'], ['c', 'a', 'd'])
  assert.deepEqual(plain(merged), ['a', 'b', 'c', 'd'])
  assert.deepEqual(plain(mergeDiscoveredOptions([], ['x', 'x', ' y '])), ['x', 'y'])
})

test('AI-23 运行时：invalidate keys 覆盖 providers/routes/ai-overview 且每次返回新数组', () => {
  const keys = wizardInvalidateKeys()
  assert.ok(keys.some((k) => k[0] === 'providers'))
  assert.ok(keys.some((k) => k[0] === 'routes'))
  assert.ok(keys.some((k) => k[0] === 'ai-overview'))
  assert.notEqual(wizardInvalidateKeys(), keys)
})

// ---------------------------------------------------------------------------
// 2. 初始渲染（owner / 只读角色）
// ---------------------------------------------------------------------------
test('AI-23 渲染：owner 初始为第 1 步，含向导根 testid、三步指示、模板与合规提示，密钥缺失时下一步禁用', () => {
  const html = renderWizard()
  assert.match(html, /data-testid="ai-access-wizard"/)
  for (const i of [1, 2, 3]) assert.match(html, new RegExp(`data-testid="ai-access-wizard-step-${i}"`))
  assert.match(html, /阿里云百炼/)
  assert.match(html, /火山方舟/)
  assert.match(html, /其他 OpenAI 兼容接口/)
  assert.match(html, /API 数据不用于训练/)
  assert.match(html, /data-testid="ai-access-wizard-panel-service"/)
  assert.doesNotMatch(html, /ai-access-wizard-panel-models/)
  assert.doesNotMatch(html, /ai-access-wizard-panel-usage/)
  assert.doesNotMatch(html, /ai-access-wizard-goto-selftest/)
  assert.doesNotMatch(html, /wizard-selftest-dialog/)
  const nextTag = tagForTestId(html, 'ai-access-wizard-next')
  assert.match(nextTag, /disabled/, '未填密钥时下一步必须禁用')
})

test('AI-23 渲染：editor/viewer 只读——原因文案展示且写控件/下一步禁用', () => {
  for (const role of ['editor', 'viewer']) {
    const html = renderWizard({ role })
    assert.match(html, /data-testid="ai-access-wizard-readonly"/)
    if (role === 'viewer') assert.match(html, /观察者/)
    if (role === 'editor') assert.match(html, /编辑者/)
    assert.match(tagForTestId(html, 'ai-access-wizard-next'), /disabled/)
    assert.match(html, /data-testid="ai-access-wizard-template-bailian"[^>]*disabled/)
  }
})

// ---------------------------------------------------------------------------
// 3. source 契约：三步、发现、保存/测试/invalidate、自检闸门
// ---------------------------------------------------------------------------
test('AI-23 源码：三步面板与稳定 testid 齐全，步骤状态机为 0/1/2 + done', () => {
  // 步骤指示器与模板按钮 testid 为动态拼接（运行时渲染已断言 step-1/2/3 与三个模板按钮存在）。
  assert.match(wizardSource, /data-testid=\{`ai-access-wizard-step-\$\{s\.index\}`\}/)
  assert.match(wizardSource, /data-testid=\{`ai-access-wizard-template-\$\{tpl\.id\}`\}/)
  for (const id of [
    'ai-access-wizard',
    'ai-access-wizard-panel-service', 'ai-access-wizard-panel-models', 'ai-access-wizard-panel-usage',
    'ai-access-wizard-model-options', 'ai-access-wizard-advanced',
    'ai-access-wizard-selftest-billing', 'ai-access-wizard-goto-selftest', 'ai-access-wizard-goto-roles',
    'ai-access-wizard-retest', 'ai-access-wizard-assign-result', 'ai-access-wizard-kept-text',
    'ai-access-wizard-default-kept', 'ai-access-wizard-test-result',
  ]) {
    assert.ok(wizardSource.includes(`data-testid="${id}"`), `缺少 testid：${id}`)
  }
  assert.match(wizardSource, /useState\(0\)/)
  assert.match(wizardSource, /setStep\(\(s\) => s \+ 1\)/)
  assert.match(wizardSource, /setDone\(true\)/)
})

test('AI-23 源码：模板、回环防呆、本机入口、执行位置开关与合规提示保留', () => {
  assert.match(wizardSource, /WIZARD_TEMPLATES/)
  assert.match(wizardSource, /<LoopbackBaseUrlNotice/)
  assert.match(wizardSource, /<ExecutionLocationSwitch/)
  assert.match(wizardSource, /onSwitchToLocal=\{switchToLocal\}/)
  // 回环识别与「改用本机」文案由共享 ExecutionLocationBar 承载（相邻守卫锁定），向导只负责接线。
  assert.match(locationBarSource, /127\.0\.0\.1/)
  assert.match(locationBarSource, /本机 AI 配置/)
  const switchBody = extractArrowBody(wizardSource, 'switchToLocal')
  assert.match(switchBody, /clearDraft\(\)\s+onClose\(\)\s+onGoLocalAI\(\)/)
})

test('AI-23 源码：模型发现只读（/model-providers/models），保存前不创建供应商，且不重排已选模型', () => {
  const discoverBody = extractArrowBody(wizardSource, 'discover')
  assert.match(discoverBody, /post<\{ models: string\[\]; count: number \}>?\('\/model-providers\/models'/)
  assert.doesNotMatch(discoverBody, /post<[^>]*>\('\/model-providers'/, '发现函数不得调用创建接口')
  assert.match(wizardSource, /mergeDiscoveredOptions\(prev, r\.models\)/)
  // 已选模型顺序只由 moveModel/toggleModel 改变；发现合并不排序。
  assert.doesNotMatch(wizardSource, /setOptions\([\s\S]{0,120}\.sort\(\)/)
  assert.match(wizardSource, /手动添加模型名/)
})

test('AI-23 源码：保存走 POST /model-providers（含 assign/价格字段），随后自动 /test 并 invalidate 既有 queryKey', () => {
  const saveBody = extractArrowBody(wizardSource, 'save')
  const createIdx = saveBody.indexOf("post<CreateProviderResponse>('/model-providers'")
  const testIdx = saveBody.indexOf('/test')
  assert.ok(createIdx >= 0, '保存必须 POST /model-providers')
  assert.ok(testIdx > createIdx, '创建成功后必须自动调用连通测试 /test')
  assert.match(saveBody, /assign,/)
  assert.match(saveBody, /input_price_micros_per_1k/)
  assert.match(saveBody, /output_price_micros_per_1k/)
  assert.match(saveBody, /price_currency/)
  assert.match(saveBody, /context_window_tokens/)
  assert.match(saveBody, /wizardInvalidateKeys\(\)/)
  assert.match(wizardSource, /\['providers'\]/)
  assert.match(wizardSource, /\['routes'\]/)
  assert.match(wizardSource, /\['ai-overview'\]/)
  // 自动测试只调 /test，不调 selftest。
  assert.doesNotMatch(saveBody, /selftest/)
})

test('AI-23 源码：能力自检仅显式点击 + 计费提示；无 useEffect 自动跑探针，不内建 7 探针', () => {
  assert.doesNotMatch(wizardSource, /useEffect/, '向导不得用 effect 自动触发任何请求（含自检）')
  const selfTestBody = extractArrowBody(wizardSource, 'runSelfTest')
  assert.match(selfTestBody, /\/model-providers\/\$\{saved\.provider\.id\}\/selftest/)
  assert.match(selfTestBody, /setSelfTest\(result\)/)
  // 唯一调用入口是「去完成自检」按钮的 onClick。
  const buttonMatch = wizardSource.match(/data-testid="ai-access-wizard-goto-selftest"[\s\S]{0,260}?onClick=\{\(\) => \{ void runSelfTest\(\) \}\}/)
  assert.ok(buttonMatch, '自检必须绑定在显式按钮 onClick 上')
  assert.match(wizardSource, /可能计费/)
  assert.match(wizardSource, /不会自动运行/)
  assert.doesNotMatch(wizardSource, /SERVER_PROBE_DEFS|PROBE_DEFS|chat.*tools.*vision.*probes/)
  // 自检结果复用现有 SelfTestDialog。
  assert.match(wizardSource, /<SelfTestDialog/)
})

test('AI-23 源码：assign 仅 4 key、只写空路由并展示 assigned/kept 与 default kept 文案', () => {
  const clean = stripComments(wizardSource)
  for (const forbidden of ['image_gen', 'asr', 'tts', 'realtime', 'embedding', 'hot_search']) {
    assert.ok(!new RegExp(`['"]${forbidden}['"]`).test(clean), `向导不得把 ${forbidden} 作为 assign/用途 key`)
  }
  assert.match(wizardSource, /已设置：/)
  assert.match(wizardSource, /保留原有：/)
  assert.match(wizardSource, /saved\.kept\.includes\('default'\)/)
  assert.match(wizardSource, /已保留原主力模型/)
  assert.match(wizardSource, /只写入当前为空的路由/)
  // 后端 ON CONFLICT DO NOTHING 语义由服务端保证；前端只提交 4 key 的 assign 对象。
  assert.match(wizardSource, /buildAssignPayload\(roles\)/)
})

test('AI-23 源码：保存后非阻断引导「去完成自检」「去角色卡」，可直接关闭', () => {
  assert.match(wizardSource, /去完成自检/)
  assert.match(wizardSource, /去角色卡/)
  assert.match(wizardSource, /data-testid="ai-access-wizard-goto-roles"[\s\S]{0,200}?onClick=\{goRoles\}/)
  assert.match(wizardSource, /非阻断/)
  assert.match(wizardSource, /ai-access-wizard-done-close/)
})

test('AI-23 源码：owner 限定（role==="owner"，editor/viewer 禁用）', () => {
  assert.match(wizardSource, /const canManage = role === undefined \|\| role === 'owner'/)
  assert.match(wizardSource, /!canManage/)
  // 保存处理函数自身也有守卫，避免仅靠控件禁用。
  const saveBody = extractArrowBody(wizardSource, 'save')
  assert.match(saveBody, /if \(!canManage \|\| busy\) return/)
})

// ---------------------------------------------------------------------------
// 4. 旧入口兼容 + 相邻守卫保留
// ---------------------------------------------------------------------------
test('AI-23 兼容：QuickSetupDialog 保留命名导出与旧 props，内部包装同一向导并按 owner 传 role', () => {
  assert.match(quickSource, /export function QuickSetupDialog\s*\(/)
  assert.match(quickSource, /desktop:\s*boolean/)
  assert.match(quickSource, /onGoLocalAI:\s*\(\)\s*=>\s*void/)
  assert.match(quickSource, /onClose:\s*\(\)\s*=>\s*void/)
  assert.match(quickSource, /<AddServiceWizard/)
  assert.match(quickSource, /useMe\(\)/)
  assert.match(quickSource, /role=\{me\?\.role\}/)
  // 运行时：旧 props 可直接渲染出向导。
  sessionState.role = 'owner'
  const html = renderToStaticMarkup(React.createElement(quick.QuickSetupDialog, {
    desktop: true, onGoLocalAI: () => {}, onClose: () => {},
  }))
  assert.match(html, /data-testid="ai-access-wizard"/)
  sessionState.role = 'viewer'
  const readOnlyHtml = renderToStaticMarkup(React.createElement(quick.QuickSetupDialog, {
    desktop: true, onGoLocalAI: () => {}, onClose: () => {},
  }))
  assert.match(readOnlyHtml, /data-testid="ai-access-wizard-readonly"/)
  sessionState.role = 'owner'
})

test('AI-23 守卫：ProviderDialog 原字段/重新认证提示/回环防呆/clearDraft 序列与 testid 保留', () => {
  assert.match(providerDialogSource, /const clearDraft = useSettingsDraft\(/)
  assert.match(
    providerDialogSource,
    /clearDraft\(\)\s*[\r\n]+\s*onClose\(\)\s*[\r\n]+\s*onGoLocalAI\(\)/,
    'switchToLocal 必须保持 clearDraft() → onClose() → onGoLocalAI() 序列',
  )
  assert.match(providerDialogSource, /<LoopbackBaseUrlNotice/)
  assert.match(providerDialogSource, /<ExecutionLocationSwitch/)
  assert.match(providerDialogSource, /留空则不修改/)
  assert.match(providerDialogSource, /key_mask/)
  assert.match(providerDialogSource, /修改接口地址或密钥需要再次输入登录密码/)
  assert.match(providerDialogSource, /\/model-providers\/models/)
  assert.match(providerDialogSource, /\/test/)
  assert.match(providerDialogSource, /input_price_micros_per_1k/)
  assert.match(providerDialogSource, /output_price_micros_per_1k/)
  assert.match(providerDialogSource, /price_currency/)
  assert.match(providerDialogSource, /context_window_tokens/)
  assert.match(providerDialogSource, /手动添加模型名/)
  // 编辑弹窗仍走 PATCH（不被向导替换）。
  assert.match(providerDialogSource, /patch\(`\/model-providers\/\$\{editing\.id\}`/)
})

test('AI-23/AI-27 守卫：ExecutionLocationBar 稳定 testid 仍在；AiAccessPage 装配 ProviderDialog 与统一向导兼容入口 QuickSetupDialog（内部为 AddServiceWizard）', () => {
  // 主窗口 2026-12-28 裁决 A：AI-27 最终装配保留 <QuickSetupDialog> 兼容包装（其内部渲染
  // AddServiceWizard，testid ai-access-wizard 仍由向导本体提供），故下列精确 import/标签断言不变。
  assert.match(locationBarSource, /data-testid="model-dialog-execution-switch"/)
  assert.match(locationBarSource, /data-testid="model-loopback-warning"/)
  assert.match(pageSource, /<ProviderDialog/)
  assert.match(pageSource, /<QuickSetupDialog/)
  assert.match(pageSource, /import \{ QuickSetupDialog \} from '\.\/QuickSetupDialog'/)
  assert.match(pageSource, /import \{ ProviderDialog \} from '\.\/ProviderDialog'/)
})

test('AI-23 运行时：向导保存载荷构造的纯函数口径（assign 仅 4 key、空值不写）', () => {
  // 与 save() 内同一 buildAssignPayload；确保空路由不会被前端塞入 assign。
  const payload = buildAssignPayload({ default: 'm1', tier_economy: '', tier_quality: '', metric_screenshot: '' })
  assert.deepEqual(plain(payload), { default: 'm1' })
  assert.ok(!Object.prototype.hasOwnProperty.call(payload, 'tier_economy'))
})
