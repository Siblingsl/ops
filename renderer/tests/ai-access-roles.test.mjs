// AI-22（docs/53 §4.16、docs/52 §4.9/§5.2 B03）：
// 用途角色卡（合并三槽位并扩展 7 角色 + 联网搜索只读卡）守卫。
// 覆盖：
// 1) source 断言：容器 testid、7 角色 key 映射、image_alt 跟随、embedding 仅服务器、
//    搜索卡跳 /settings/hot-sources 且不写搜索源、PUT /model-routes 最小变更、自检关键词、
//    roleReadOnlyHint、显式套用入口不自动调用、ThreeSlotCard 旧导出兼容；
// 2) 运行时纯函数：payload 只含绑定 key、fallback 保留、清空语义、能力门、权限矩阵、
//    toast 计数文案、plan/applyRoleFromSelfTest 仅空槽位或显式确认才写；
// 3) SSR：owner 可编辑、editor/viewer 禁用并展示 roleReadOnlyHint、aria-label、搜索链接。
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
// 轻量 TS/TSX 加载器（与 ai-access-capability.test.mjs 同模式）：
// 真实 react/react-dom，@/ 与第三方依赖用桩替换，相对 .ts/.tsx 经 TS 转 CJS 在 vm 执行。
// ---------------------------------------------------------------------------
const moduleCache = new Map()
const putCalls = []
const toastCalls = []
const navigateCalls = []
let invalidateCount = 0

function ButtonStub(props) {
  const { children, loading: _loading, variant: _v, size: _s, ...rest } = props
  return React.createElement('button', { type: 'button', ...rest }, children)
}
function CardStub(props) {
  const { children, ...rest } = props
  return React.createElement('div', rest, children)
}
function CardHeaderStub(props) {
  return React.createElement(
    'div',
    { 'data-testid': props['data-testid'] },
    React.createElement('h3', null, props.title),
    props.desc ? React.createElement('p', null, props.desc) : null,
    props.action,
  )
}
function SelectStub(props) {
  const { children, ...rest } = props
  return React.createElement('select', rest, children)
}
function NoticeStub(props) {
  const { children, tone: _tone, icon: _icon, ...rest } = props
  return React.createElement('div', { role: 'note', ...rest }, children)
}
function BadgeStub(props) {
  const { children, tone: _tone, ...rest } = props
  return React.createElement('span', rest, children)
}

const uiStub = {
  roleReadOnlyHint: {
    owner: '只有工作区所有者可以修改',
    writer: '观察者只能查看，需要编辑者或所有者修改',
  },
  Button: ButtonStub,
  Card: CardStub,
  CardHeader: CardHeaderStub,
  Select: SelectStub,
  Notice: NoticeStub,
  Badge: BadgeStub,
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
    if (name === '@tanstack/react-query') {
      return { useQuery: () => ({ data: undefined, refetch: async () => ({}) }) }
    }
    if (name === 'react-router-dom') {
      return { useNavigate: () => (target) => navigateCalls.push(target) }
    }
    if (name === 'sonner') {
      return {
        toast: {
          success: (message, options) => toastCalls.push({ kind: 'success', message, options }),
          error: (message) => toastCalls.push({ kind: 'error', message }),
        },
      }
    }
    if (name === '@/components/ui') return uiStub
    if (name === '@/lib/api') {
      return {
        get: async () => [],
        put: async (url, body) => {
          putCalls.push({ url, body })
          return body
        },
        errorMessage: (e) => (e instanceof Error ? e.message : String(e)),
      }
    }
    if (name === '@/lib/session') return { useInvalidate: () => () => { invalidateCount += 1 } }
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
  // 在主 realm 中以 CommonJS 包装函数执行，避免 vm 新上下文导致跨 realm 原型不一致。
  const factory = vm.runInThisContext(
    `(function (exports, require, module, __filename, __dirname) {\n${compiled}\n})`,
    { filename: full },
  )
  factory(mod.exports, localRequire, mod, full, path.dirname(full))
  return mod.exports
}

const rolesMod = loadTs('pages/settings/ai-access/RoleCards.tsx')
const threeSlotMod = loadTs('pages/settings/ai-access/ThreeSlotCard.tsx')
const {
  ROLE_BINDING_DEFS,
  SEARCH_SOURCE_PATH,
  buildBindingPayload,
  buildRoleRoutePayload,
  evaluateRoleCapabilityGate,
  roleEditState,
  formatRoleSavedToast,
  roleSourceText,
  searchStatusText,
  planRoleApply,
  applyRoleFromSelfTest,
  resolveBindingKeys,
  resolveOverridesNavigation,
  applyMainToRolePicks,
  RoleCards,
} = rolesMod

const roleSource = readRenderer('pages/settings/ai-access/RoleCards.tsx')
const threeSlotSource = readRenderer('pages/settings/ai-access/ThreeSlotCard.tsx')

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

function route(partial) {
  return {
    label: partial.task_type,
    provider_id: null,
    model: '',
    fallback_provider_id: null,
    fallback_model: '',
    ...partial,
  }
}

const routesFixture = [
  route({ task_type: 'default', provider_id: 'p1', model: 'm-main', fallback_provider_id: 'p2', fallback_model: 'fb-main' }),
  route({ task_type: 'agent_chat', provider_id: 'p1', model: 'm-main' }),
  route({ task_type: 'tier_economy', provider_id: 'p1', model: 'm-econ' }),
  route({ task_type: 'tier_quality', provider_id: 'p1', model: 'm-quality' }),
  route({ task_type: 'metric_screenshot', provider_id: 'p3', model: 'm-vision', fallback_provider_id: 'p2', fallback_model: 'fb-vision' }),
  route({ task_type: 'image_gen', provider_id: 'p4', model: 'm-image' }),
  route({ task_type: 'asr', provider_id: 'p5', model: 'm-asr' }),
  route({ task_type: 'tts', provider_id: 'p5', model: 'm-tts' }),
  route({ task_type: 'realtime', provider_id: 'p5', model: 'm-rt' }),
  route({ task_type: 'embedding', provider_id: 'p6', model: 'm-emb' }),
  // 其它任务行：保存角色卡时必须原样保留、不得出现在 PUT body。
  route({ task_type: 'title', provider_id: 'p1', model: 'm-title', fallback_provider_id: 'p2', fallback_model: 'fb-title' }),
  route({ task_type: 'cx_comment_reply', provider_id: 'p1', model: 'm-cx' }),
]

const providersFixture = [
  {
    id: 'p1', name: '主供应商', status: 'active', models: ['m-main', 'm-econ', 'm-quality'],
    capabilities: [{ model: 'm-main', tools_ok: true, vision_ok: true, tested_at: '2026-12-28T00:00:00Z' }],
  },
  {
    id: 'p3', name: '视觉供应商', status: 'active', models: ['m-vision'],
    capabilities: [{ model: 'm-vision', tools_ok: null, vision_ok: true, tested_at: '2026-12-28T00:00:00Z' }],
  },
  { id: 'p4', name: '出图供应商', status: 'active', models: ['m-image'], capabilities: [] },
  { id: 'p5', name: '语音供应商', status: 'active', models: ['m-asr', 'm-tts', 'm-rt'], capabilities: [] },
  { id: 'p6', name: '向量供应商', status: 'active', models: ['m-emb'], capabilities: [] },
  { id: 'p2', name: '备用供应商', status: 'active', models: ['fb-main', 'fb-vision', 'fb-title'], capabilities: [] },
]

const overviewFixture = {
  readiness: { ready: true, server_ready: true, desktop_applied: false, issues: [] },
  issues: [],
  roles: [
    { key: 'writing', title: '写作与对话', task_types: ['default', 'agent_chat'], provider_id: 'p1', model: 'm-main', fallback_provider_id: 'p2', fallback_model: 'fb-main', source: 'custom', affected_count: 52, override_count: 4, capability: { tested: true, tools_ok: true, vision_ok: true } },
    { key: 'economy', title: '轻量辅助', task_types: ['tier_economy'], provider_id: 'p1', model: 'm-econ', fallback_provider_id: null, fallback_model: '', source: 'custom', affected_count: 3, override_count: 0 },
    { key: 'quality', title: '质量档', task_types: ['tier_quality'], provider_id: 'p1', model: 'm-quality', fallback_provider_id: null, fallback_model: '', source: 'custom', affected_count: 2, override_count: 1 },
    { key: 'vision', title: '视觉识图', task_types: ['metric_screenshot'], provider_id: 'p3', model: 'm-vision', fallback_provider_id: 'p2', fallback_model: 'fb-vision', source: 'custom', affected_count: 0, override_count: 1 },
    { key: 'image_gen', title: 'AI 出图', task_types: ['image_gen'], provider_id: 'p4', model: 'm-image', fallback_provider_id: null, fallback_model: '', source: 'custom', affected_count: 0, override_count: 1 },
    { key: 'voice', title: '语音', task_types: ['asr', 'tts', 'realtime'], provider_id: 'p5', model: 'm-asr', fallback_provider_id: null, fallback_model: '', source: 'custom', affected_count: 0, override_count: 3 },
    { key: 'embedding', title: '向量检索', task_types: ['embedding'], provider_id: 'p6', model: 'm-emb', fallback_provider_id: null, fallback_model: '', source: 'custom', affected_count: 0, override_count: 1 },
    { key: 'search', title: '联网搜索', task_types: ['hot_search'], provider_id: null, model: '', fallback_provider_id: null, fallback_model: '', source: 'external_configured', affected_count: 0, override_count: 0 },
  ],
  tasks: [],
  task_aliases: [{ task_type: 'image_alt', label: '配图替代文本', alias_of: 'metric_screenshot' }],
  external_tasks: [{ task_type: 'hot_search', label: '联网搜索', external_config: 'search_source' }],
  providers: [],
  settings: { ai_limit_enabled: false, ai_limit_daily_tokens: 0, ai_sampling_configured: false, review_weekly_draft_enabled: false },
  search: { configured: true, provider_kind: 'native', status: 'enabled' },
  desktop: null,
}

function renderRoleCards(role, extraProps = {}) {
  return renderToStaticMarkup(React.createElement(RoleCards, {
    providers: providersFixture,
    routes: routesFixture,
    overview: overviewFixture,
    role,
    ...extraProps,
  }))
}

// ---------------------------------------------------------------------------
// 1. source 契约断言
// ---------------------------------------------------------------------------

test('AI-22 source：容器 testid 与 7 张用途角色卡 + 联网搜索只读卡齐全', () => {
  assert.match(roleSource, /data-testid=\{ROLE_CARDS_TESTID\}/)
  assert.match(roleSource, /ROLE_CARDS_TESTID = 'ai-access-role-cards'/)
  // 7 张绑定卡 testid 由 `role-card-${def.key}` 统一生成，搜索卡为字面量。
  assert.match(roleSource, /data-testid=\{`role-card-\$\{def\.key\}`\}/)
  assert.ok(roleSource.includes("SEARCH_CARD_TESTID = 'role-card-search'"))
  for (const key of ['writing', 'economy', 'quality', 'vision', 'image_gen', 'voice', 'embedding']) {
    assert.match(roleSource, new RegExp(`key: '${key}'`), `缺少角色定义 key：${key}`)
  }
  // 7 角色绑定 key 映射（含写作双 key 与语音三子项）。
  for (const key of [
    "'default'", "'agent_chat'", "'tier_economy'", "'tier_quality'",
    "'metric_screenshot'", "'image_gen'", "'asr'", "'tts'", "'realtime'", "'embedding'",
  ]) {
    assert.ok(roleSource.includes(key), `角色映射缺少路由 key：${key}`)
  }
  // image_alt 跟随视觉识图；embedding 仅服务器。
  assert.match(roleSource, /image_alt[\s\S]*跟随视觉识图/)
  assert.match(roleSource, /仅服务器/)
  // 联网搜索只读卡：跳转旧路径，且源码不出现搜索源写表标识。
  assert.match(roleSource, /SEARCH_SOURCE_PATH = '\/settings\/hot-sources'/)
  assert.match(roleSource, /href=\{SEARCH_SOURCE_PATH\}/)
  assert.ok(!roleSource.includes('crawl_source'), '角色卡不得直接读写 crawl_source')
})

test('AI-22 source：保存复用 PUT /model-routes 且只构造绑定 key 最小行', () => {
  assert.match(roleSource, /put<ModelRoute\[\]>\('\/model-routes'/)
  assert.match(roleSource, /buildBindingPayload/)
  assert.match(roleSource, /provider_id:\s*null,\s*model:\s*''/)
  // 保留 fallback 的代码路径存在。
  assert.match(roleSource, /fallback_provider_id:\s*existing\?\.fallback_provider_id \?\? null/)
  assert.match(roleSource, /fallback_model:\s*existing\?\.fallback_model \?\? ''/)
  // 不得使用全量数组覆盖：不存在把 routes 整体 map 后 PUT 的旧三槽位写法。
  assert.ok(!/put<ModelRoute\[\]>[\s\S]{0,120}routes\.map\(/.test(roleSource), '角色卡不得全量 map routes 提交')
  // 成功 toast 提供「查看覆盖任务」入口与冻结深链。
  assert.match(roleSource, /查看覆盖任务/)
  assert.match(roleSource, /focus=advanced&task=/)
})

test('AI-22 source：能力门 toast 保留“自检”关键词、权限沿用 roleReadOnlyHint、aria 语义化', () => {
  assert.match(roleSource, /主写作模型必须先通过「对话 \+ 工具调用」自检/)
  assert.match(roleSource, /视觉识图模型必须先通过「看图」自检/)
  assert.match(roleSource, /import \{[^}]*roleReadOnlyHint[^}]*\} from '@\/components\/ui'/)
  assert.match(roleSource, /roleReadOnlyHint\.owner/)
  assert.match(roleSource, /roleReadOnlyHint\.writer/)
  assert.match(roleSource, /aria-label=\{`\$\{ariaLabel\} 供应商`\}/)
  assert.match(roleSource, /aria-label=\{`\$\{ariaLabel\} 模型`\}/)
  assert.match(roleSource, /aria-label="用途角色与模型"/)
  // 蓝色盘：本文件不引入新 hex 色值。
  assert.ok(!/#[0-9a-fA-F]{6}/.test(roleSource), 'RoleCards 不应新增 hex 品牌色')
})

test('AI-22 source：显式套用入口导出且不会被组件自动调用；ThreeSlotCard 旧导出兼容', () => {
  assert.match(roleSource, /export async function applyRoleFromSelfTest/)
  assert.match(roleSource, /export function planRoleApply/)
  // 仅定义处出现调用名，组件 effect/渲染中不得自动触发。
  const callOccurrences = roleSource.match(/applyRoleFromSelfTest\(/g) ?? []
  assert.equal(callOccurrences.length, 1, 'applyRoleFromSelfTest 只能在定义处出现，禁止自动调用')
  // 旧三槽位组件与旧保存行为保留。
  assert.match(threeSlotSource, /export function ThreeSlotCard\(/)
  assert.match(threeSlotSource, /保存三槽位/)
  assert.match(threeSlotSource, /export \{ RoleCards \} from '\.\/RoleCards'/)
  assert.match(threeSlotSource, /export type \{ RoleCardsProps \} from '\.\/RoleCards'/)
})

// ---------------------------------------------------------------------------
// 2. 运行时纯函数：映射 / payload / 清空 / fallback / 能力门 / 权限 / toast
// ---------------------------------------------------------------------------

test('AI-22 runtime：7 张角色卡 key 与绑定路由映射正确', () => {
  assert.deepEqual(
    ROLE_BINDING_DEFS.map((d) => d.key),
    ['writing', 'economy', 'quality', 'vision', 'image_gen', 'voice', 'embedding'],
  )
  assert.deepEqual(ROLE_BINDING_DEFS[0].bindingKeys, ['default', 'agent_chat'])
  assert.deepEqual(ROLE_BINDING_DEFS[1].bindingKeys, ['tier_economy'])
  assert.deepEqual(ROLE_BINDING_DEFS[2].bindingKeys, ['tier_quality'])
  assert.deepEqual(ROLE_BINDING_DEFS[3].bindingKeys, ['metric_screenshot'])
  assert.deepEqual(ROLE_BINDING_DEFS[4].bindingKeys, ['image_gen'])
  assert.deepEqual(ROLE_BINDING_DEFS[5].bindingKeys, ['asr', 'tts', 'realtime'])
  assert.deepEqual(ROLE_BINDING_DEFS[6].bindingKeys, ['embedding'])
  assert.equal(ROLE_BINDING_DEFS[3].aliasNote.includes('image_alt'), true)
  assert.equal(ROLE_BINDING_DEFS[6].serverOnly, true)
  // AI-26 角色标识兼容解析。
  assert.deepEqual(resolveBindingKeys('agent_chat'), ['default', 'agent_chat'])
  assert.deepEqual(resolveBindingKeys('metric_screenshot'), ['metric_screenshot'])
  assert.deepEqual(resolveBindingKeys('voice'), ['asr', 'tts', 'realtime'])
  assert.deepEqual(resolveBindingKeys('asr'), ['asr'])
  assert.deepEqual(resolveBindingKeys('unknown_task'), [])
  assert.equal(SEARCH_SOURCE_PATH, '/settings/hot-sources')
})

test('AI-22 runtime：写作卡 payload 只含 default+agent_chat 且保留 default 原 fallback', () => {
  const payload = buildRoleRoutePayload(routesFixture, ['default', 'agent_chat'], {
    provider_id: 'p1', model: 'm-new-main',
  })
  assert.equal(payload.length, 2)
  assert.deepEqual(payload.map((r) => r.task_type), ['default', 'agent_chat'])
  const d = payload.find((r) => r.task_type === 'default')
  assert.equal(d.provider_id, 'p1')
  assert.equal(d.model, 'm-new-main')
  assert.equal(d.fallback_provider_id, 'p2', '必须带回 default 原有备用供应商')
  assert.equal(d.fallback_model, 'fb-main', '必须带回 default 原有备用模型')
  const a = payload.find((r) => r.task_type === 'agent_chat')
  assert.equal(a.fallback_provider_id, null)
  // 其它任务行（title/cx_comment_reply/vision 等）不得进入请求体。
  for (const row of payload) {
    assert.ok(['default', 'agent_chat'].includes(row.task_type))
  }
})

test('AI-22 runtime：语音三子项与视觉卡 payload 最小变更并保留各自 fallback', () => {
  const voicePayload = buildBindingPayload(routesFixture, [
    { task_type: 'asr', pick: { provider_id: 'p5', model: 'm-asr-new' } },
    { task_type: 'tts', pick: { provider_id: 'p5', model: 'm-tts-new' } },
    { task_type: 'realtime', pick: { provider_id: 'p5', model: 'm-rt-new' } },
  ])
  assert.deepEqual(voicePayload.map((r) => r.task_type), ['asr', 'tts', 'realtime'])
  assert.ok(voicePayload.every((r) => r.provider_id === 'p5'))

  const visionPayload = buildRoleRoutePayload(routesFixture, ['metric_screenshot'], {
    provider_id: 'p3', model: 'm-vision-new',
  })
  assert.equal(visionPayload.length, 1)
  assert.equal(visionPayload[0].fallback_provider_id, 'p2')
  assert.equal(visionPayload[0].fallback_model, 'fb-vision')
})

test('AI-22 runtime：清空/跟随默认发送 provider_id:null + model:""（后端删行）', () => {
  const payload = buildRoleRoutePayload(routesFixture, ['tier_economy'], { provider_id: '', model: '' })
  assert.deepEqual(payload, [{
    task_type: 'tier_economy',
    provider_id: null,
    model: '',
    fallback_provider_id: null,
    fallback_model: '',
  }])
  // 只选供应商未选模型同样视为清空，避免写入半行。
  const half = buildRoleRoutePayload(routesFixture, ['embedding'], { provider_id: 'p6', model: '' })
  assert.equal(half[0].provider_id, null)
  assert.equal(half[0].model, '')
})

test('AI-22 runtime：能力门 tools/vision 失败文案含“自检”，通过放行', () => {
  const toolsFail = evaluateRoleCapabilityGate('writing', { tools_ok: false, vision_ok: true })
  assert.ok(toolsFail && toolsFail.includes('自检'))
  assert.match(toolsFail, /工具调用/)
  assert.equal(evaluateRoleCapabilityGate('writing', { tools_ok: true, vision_ok: true }), null)
  assert.equal(evaluateRoleCapabilityGate('writing', null)?.includes('自检'), true)

  const visionFail = evaluateRoleCapabilityGate('vision', { tools_ok: true, vision_ok: false })
  assert.ok(visionFail && visionFail.includes('自检'))
  assert.match(visionFail, /看图/)
  assert.equal(evaluateRoleCapabilityGate('metric_screenshot', { vision_ok: true }), null)
  // 非门控角色（如 image_gen）不被 tools/vision 拦截。
  assert.equal(evaluateRoleCapabilityGate('image_gen', { tools_ok: false, vision_ok: false }), null)
})

test('AI-22 runtime：owner/editor/viewer 权限矩阵与 roleReadOnlyHint', () => {
  const owner = roleEditState('owner')
  assert.equal(owner.canEdit, true)
  assert.equal(owner.controlHint, null)
  assert.equal(owner.notice, null)

  const editor = roleEditState('editor')
  assert.equal(editor.canEdit, false)
  assert.equal(editor.controlHint, uiStub.roleReadOnlyHint.owner)
  assert.match(editor.notice, /编辑者/)

  const viewer = roleEditState('viewer')
  assert.equal(viewer.canEdit, false)
  assert.equal(viewer.controlHint, uiStub.roleReadOnlyHint.writer)
  assert.match(viewer.notice, /观察者/)

  // 缺省/未知角色按只读处理（fail-closed UI）。
  assert.equal(roleEditState(undefined).canEdit, false)
  assert.equal(roleEditState(null).canEdit, false)
})

test('AI-22 runtime：保存 toast 含 key、继承生效数、自定义覆盖数', () => {
  const msg = formatRoleSavedToast({ keys: ['default', 'agent_chat'], affectedCount: 52, overrideCount: 4 })
  assert.match(msg, /已更新：default、agent_chat/)
  assert.match(msg, /52 个继承任务生效/)
  assert.match(msg, /4 个任务有自定义覆盖不受影响/)
  const zero = formatRoleSavedToast({ keys: ['image_gen'] })
  assert.match(zero, /0 个继承任务生效；0 个任务有自定义覆盖不受影响/)
})

test('AI-22 runtime：旧数据缺 fallback 字段时 payload 安全补 null/空串', () => {
  const legacyRoutes = [
    { task_type: 'tier_economy', provider_id: 'p1', model: 'm-econ' }, // 无 fallback_* 字段
  ]
  const payload = buildRoleRoutePayload(legacyRoutes, ['tier_economy'], {
    provider_id: 'p1', model: 'm-econ2',
  })
  assert.equal(payload[0].fallback_provider_id, null)
  assert.equal(payload[0].fallback_model, '')
})

test('AI-22 runtime：查看覆盖任务优先回调，未接线回退冻结深链', () => {
  const calls = []
  const viaCallback = resolveOverridesNavigation({
    roleKey: 'writing',
    bindingKeys: ['default', 'agent_chat'],
    onViewOverrides: (roleKey, keys) => calls.push({ roleKey, keys }),
    navigate: (to) => calls.push({ to }),
  })
  assert.equal(viaCallback, 'callback')
  assert.deepEqual(calls, [{ roleKey: 'writing', keys: ['default', 'agent_chat'] }])

  const navCalls = []
  const viaLink = resolveOverridesNavigation({
    roleKey: 'voice',
    bindingKeys: ['asr', 'tts', 'realtime'],
    navigate: (to) => navCalls.push(to),
  })
  assert.equal(viaLink, 'deep-link')
  assert.deepEqual(navCalls, ['/settings/models?focus=advanced&task=asr'])
})

test('AI-22 runtime：套用主模型只复制本地表单选择，不修改入参、不发请求', () => {
  const prev = {
    default: { provider_id: 'p1', model: 'm-main' },
    tier_economy: { provider_id: '', model: '' },
    tier_quality: { provider_id: '', model: '' },
    metric_screenshot: { provider_id: 'p3', model: 'm-old-vision' },
    image_gen: { provider_id: 'p4', model: 'm-img' },
  }
  const next = applyMainToRolePicks(prev, { provider_id: 'p1', model: 'm-main' })
  assert.deepEqual(next.tier_economy, { provider_id: 'p1', model: 'm-main' })
  assert.deepEqual(next.tier_quality, { provider_id: 'p1', model: 'm-main' })
  assert.deepEqual(next.metric_screenshot, { provider_id: 'p1', model: 'm-main' })
  // 其它角色不受影响；入参不被突变。
  assert.deepEqual(next.image_gen, { provider_id: 'p4', model: 'm-img' })
  assert.deepEqual(prev.tier_economy, { provider_id: '', model: '' })
  assert.deepEqual(prev.metric_screenshot, { provider_id: 'p3', model: 'm-old-vision' })
})

test('AI-22 runtime：来源与搜索状态文案', () => {
  assert.equal(roleSourceText('custom'), '自定义路由')
  assert.equal(roleSourceText('inherit_default'), '继承默认模型')
  assert.equal(roleSourceText('inherit_tier_economy'), '继承轻量辅助档位')
  assert.equal(roleSourceText('unconfigured'), '未配置（使用时会提示）')
  assert.equal(searchStatusText({ configured: true, provider_kind: 'native', status: 'enabled' }), '联网搜索已启用（native）')
  assert.match(searchStatusText({ configured: false, provider_kind: '', status: 'unconfigured' }), /尚未配置/)
  assert.match(searchStatusText({ configured: true, provider_kind: '', status: 'disabled' }), /已停用/)
})

// ---------------------------------------------------------------------------
// 3. 显式套用入口：仅空槽位或显式确认写入，绝不自动覆盖
// ---------------------------------------------------------------------------

test('AI-22 runtime：planRoleApply 空槽位可保存、已有路由需确认、空选择 skip', () => {
  const empty = planRoleApply({
    roleKey: 'writing', provider_id: 'p1', model: 'm-new', routes: [],
  })
  assert.equal(empty.action, 'save')
  assert.deepEqual(empty.keys, ['default', 'agent_chat'])
  assert.equal(empty.payload.length, 2)

  const occupied = planRoleApply({
    roleKey: 'writing', provider_id: 'p1', model: 'm-new', routes: routesFixture,
  })
  assert.equal(occupied.action, 'confirm')
  assert.deepEqual(occupied.occupiedKeys.sort(), ['agent_chat', 'default'])
  assert.match(occupied.reason, /已有自定义路由/)

  const confirmed = planRoleApply({
    roleKey: 'writing', provider_id: 'p1', model: 'm-new', routes: routesFixture, confirmed: true,
  })
  assert.equal(confirmed.action, 'save')

  const noPick = planRoleApply({ roleKey: 'vision', provider_id: null, model: '', routes: routesFixture })
  assert.equal(noPick.action, 'skip')
})

test('AI-22 runtime：applyRoleFromSelfTest 不自动写；确认前不调 PUT；确认后最小写入', async () => {
  putCalls.length = 0
  toastCalls.length = 0
  // 模块加载阶段没有任何 PUT。
  assert.equal(putCalls.length, 0)

  const putImpl = async (payload) => {
    putCalls.push({ url: '/model-routes', body: payload })
    return payload
  }
  const toastImpl = {
    success: (message, options) => toastCalls.push({ kind: 'success', message, options }),
    error: (message) => toastCalls.push({ kind: 'error', message }),
  }

  // 已有路由且未确认 → needs-confirm，不写。
  const needConfirm = await applyRoleFromSelfTest(
    { roleKey: 'agent_chat', provider_id: 'p1', model: 'm-main' },
    { routes: routesFixture, putImpl, toastImpl },
  )
  assert.equal(needConfirm.status, 'needs-confirm')
  assert.equal(putCalls.length, 0)

  // 显式确认后 → 只写绑定 key（自检能力通过，能力门放行）。
  const saved = await applyRoleFromSelfTest(
    { roleKey: 'agent_chat', provider_id: 'p1', model: 'm-main', confirmed: true },
    {
      routes: routesFixture, putImpl, toastImpl, affectedCount: 52, overrideCount: 4,
      cap: { tools_ok: true, vision_ok: true },
    },
  )
  assert.equal(saved.status, 'saved')
  assert.equal(putCalls.length, 1)
  assert.deepEqual(putCalls[0].body.map((r) => r.task_type), ['default', 'agent_chat'])
  assert.equal(toastCalls.some((t) => t.kind === 'success' && t.message.includes('52 个继承任务生效')), true)

  // 空槽位 → 直接保存（无需确认；视觉能力门通过）。
  const emptySaved = await applyRoleFromSelfTest(
    { roleKey: 'metric_screenshot', provider_id: 'p3', model: 'm-vision' },
    { routes: [], putImpl, toastImpl, cap: { tools_ok: true, vision_ok: true } },
  )
  assert.equal(emptySaved.status, 'saved')
  assert.deepEqual(putCalls[1].body.map((r) => r.task_type), ['metric_screenshot'])

  // 能力门失败 → 不写且 toast 含“自检”。
  const gated = await applyRoleFromSelfTest(
    { roleKey: 'writing', provider_id: 'p1', model: 'm-bad', confirmed: true },
    { routes: [], putImpl, toastImpl, cap: { tools_ok: false, vision_ok: true } },
  )
  assert.equal(gated.status, 'skipped')
  assert.equal(putCalls.length, 2)
  assert.equal(toastCalls.some((t) => t.kind === 'error' && t.message.includes('自检')), true)
})

// ---------------------------------------------------------------------------
// 4. SSR：权限差异、aria、搜索链接、旧组件兼容导出
// ---------------------------------------------------------------------------

test('AI-22 SSR：owner 渲染 8 张卡且控件可编辑、含 aria 与搜索链接', () => {
  const html = renderRoleCards('owner')
  assert.match(html, /data-testid="ai-access-role-cards"/)
  for (const testid of [
    'role-card-writing', 'role-card-economy', 'role-card-quality', 'role-card-vision',
    'role-card-image_gen', 'role-card-voice', 'role-card-embedding', 'role-card-search',
  ]) {
    assert.ok(html.includes(`data-testid="${testid}"`), `缺少卡片：${testid}`)
  }
  // 夹具中所有绑定槽位均有值，owner 下不应有 disabled 的 select。
  assert.ok(!/<select[^>]*\bdisabled/.test(html), 'owner 的选择器不应被禁用')
  assert.match(html, /aria-label="写作与对话 供应商"/)
  assert.match(html, /aria-label="视觉识图 模型"/)
  assert.match(html, /aria-label="语音转写（ASR） 供应商"/)
  assert.match(html, /href="\/settings\/hot-sources"[^>]*data-testid="role-search-link"/)
  assert.match(html, /data-testid="role-search-status"[^>]*>联网搜索已启用（native）</)
  // 夹具中 default 与 agent_chat 同值，不显示不一致提示。
  assert.ok(!html.includes('data-testid="role-writing-mixed"'))
})

test('AI-22 SSR：default 与 agent_chat 指向不同模型时显示不一致提示', () => {
  const mixedRoutes = routesFixture.map((r) => (
    r.task_type === 'agent_chat' ? { ...r, provider_id: 'p3', model: 'm-vision' } : r
  ))
  const html = renderRoleCards('owner', { routes: mixedRoutes })
  assert.match(html, /data-testid="role-writing-mixed"/)
  assert.match(html, /默认模型.*智能体对话/)
})

test('AI-22 SSR：editor/viewer 禁用控件并展示 roleReadOnlyHint 原因', () => {
  const editorHtml = renderRoleCards('editor')
  assert.match(editorHtml, /只有工作区所有者可以修改/)
  assert.match(editorHtml, /你是编辑者，可查看模型配置/)
  assert.match(editorHtml, /<select[^>]*\bdisabled/)
  assert.ok(!editorHtml.includes('data-testid="role-save-writing"'), 'editor 不应看到保存按钮')
  assert.match(editorHtml, /data-testid="role-readonly-notice"/)

  const viewerHtml = renderRoleCards('viewer')
  assert.match(viewerHtml, /观察者只能查看，需要编辑者或所有者修改/)
  assert.match(viewerHtml, /你是观察者，只能查看模型配置/)
  assert.match(viewerHtml, /<select[^>]*\bdisabled/)
  assert.ok(!viewerHtml.includes('data-testid="role-save-embedding"'))
})

test('AI-22 SSR：只读 prop 强制禁用（admin_override 场景）', () => {
  const html = renderRoleCards('owner', { readOnly: true })
  assert.match(html, /只有工作区所有者可以修改/)
  assert.match(html, /<select[^>]*\bdisabled/)
})

test('AI-22 兼容：ThreeSlotCard 仍导出旧组件并再导出 RoleCards', () => {
  assert.equal(typeof threeSlotMod.ThreeSlotCard, 'function')
  assert.equal(threeSlotMod.RoleCards, RoleCards)
  assert.equal(typeof threeSlotMod.default, 'undefined') // 旧文件本就只有命名导出
})
