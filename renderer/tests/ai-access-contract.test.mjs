// AI-15（docs/53 §4.13 / §2.4 冻结契约；docs/52 §4.8、§5.2 A02）：
// renderer/lib/ai-access.ts 前端契约守卫。
//
// 覆盖：
// 1) TS 接口字段名集合与 server/internal/app/ai_overview.go 的 JSON tag 双向一致
//    （供应商能力元素对齐 model_settings.go 的 Capability）；
// 2) 导出符号齐全（类型 / getAiOverview / action target 常量与收窄函数）；
// 3) getAiOverview 走 renderer/lib/api.ts 的 get helper 请求 GET /ai/overview，
//    模块为纯只读客户端：无 post/put/patch/del/fetch、无写操作与批量入口；
// 4) 无 any 兜底、不读取 api_key_enc / api_key 等密钥字段（providers 仅 key_mask）；
// 5) 不占用 §2.4 冻结 data-testid；task kind 值域与 ai_task_registry.go 常量一致；
// 6) issue.action_target 白名单与 Go aiOverviewTarget* 常量逐字一致，且不拼接外部 URL；
// 7) vm 运行时加载：spy 验证调用路径、init 透传与返回值。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const here = path.dirname(fileURLToPath(import.meta.url))
const rendererRoot = path.resolve(here, '..')
const repoRoot = path.resolve(rendererRoot, '..')
const require = createRequire(import.meta.url)
const ts = require('typescript')

const readRenderer = (relative) => fs.readFileSync(path.join(rendererRoot, relative), 'utf8')
const readRepo = (relative) => fs.readFileSync(path.join(repoRoot, relative), 'utf8')

const aiAccessSource = readRenderer('lib/ai-access.ts')
const overviewGo = readRepo('server/internal/app/ai_overview.go')
const modelSettingsGo = readRepo('server/internal/app/model_settings.go')
const registryGo = readRepo('server/internal/app/ai_task_registry.go')
const sharedApiSource = readRepo('shared/api.ts')

/** 提取 `headerRegex` 命中的第一个 `{...}` 平衡块内部文本（支持模板字符串中的花括号）。 */
function extractBalancedBlock(source, headerRegex) {
  const header = source.match(headerRegex)
  assert.ok(header, `未找到声明：${headerRegex}`)
  const open = source.indexOf('{', header.index)
  assert.ok(open >= 0, `声明缺少花括号：${headerRegex}`)
  let depth = 0
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}') {
      depth--
      if (depth === 0) return source.slice(open + 1, i)
    }
  }
  throw new Error(`花括号未闭合：${headerRegex}`)
}

/** 解析 Go 结构体的 json tag 名集合（忽略 omitempty 选项与 "-"）。 */
function goStructJsonFields(source, structName) {
  const body = extractBalancedBlock(source, new RegExp(`type ${structName}\\s+struct\\s*\\{`))
  const fields = []
  for (const rawLine of body.split('\n')) {
    const tag = rawLine.match(/`json:"([^"]+)"`/)
    if (!tag) continue
    const name = tag[1].split(',')[0]
    if (name && name !== '-') fields.push(name)
  }
  return fields.sort()
}

/** 解析 TS interface 的字段名集合（仅支持本模块的单行字段声明）。 */
function tsInterfaceFields(source, interfaceName) {
  const body = extractBalancedBlock(source, new RegExp(`export interface ${interfaceName}\\s*\\{`))
  const fields = []
  for (const rawLine of body.split('\n')) {
    const line = rawLine.replace(/\/\/.*$/, '')
    const match = line.match(/^\s*([A-Za-z_$][\w$]*)\??\s*:/)
    if (match) fields.push(match[1])
  }
  return fields.sort()
}

function tsTypeLiteralValues(source, typeName) {
  const match = source.match(new RegExp(`export type ${typeName}\\s*=\\s*([^\\n]+)`))
  assert.ok(match, `缺少类型别名 ${typeName}`)
  return [...match[1].matchAll(/'([^']+)'/g)].map((m) => m[1]).sort()
}

// Go AIOverview* 结构体 → TS interface 的唯一映射（字段名双向一致的比对表）。
const GO_TO_TS_INTERFACES = {
  AIOverviewResponse: 'AiOverview',
  AIOverviewReadiness: 'AiReadiness',
  AIOverviewIssue: 'AiIssue',
  AIOverviewCapability: 'AiCapability',
  AIOverviewRole: 'AiRoleCard',
  AIOverviewTask: 'AiTaskDirectoryItem',
  AIOverviewAlias: 'AiTaskAlias',
  AIOverviewExternalTask: 'AiExternalTask',
  AIOverviewProvider: 'AiProviderSummary',
  AIOverviewSettings: 'AiSettingsSummary',
  AIOverviewSearch: 'AiSearchSummary',
  AIOverviewDesktop: 'AiDesktopOverview',
}
// providers[].capabilities 元素复用 model_settings.go 的 Capability（独立 JSON tag 集合）。
const EXTRA_GO_TO_TS = { Capability: 'AiProviderCapability' }

const REQUIRED_INTERFACES = [
  'AiOverview',
  'AiReadiness',
  'AiIssue',
  'AiCapability',
  'AiRoleCard',
  'AiTaskDirectoryItem',
  'AiTaskAlias',
  'AiExternalTask',
  'AiProviderSummary',
  'AiSettingsSummary',
  'AiSearchSummary',
  'AiDesktopOverview',
  'AiProviderCapability',
]
const REQUIRED_TYPE_ALIASES = [
  'AiTimestamp',
  'AiIssueSeverity',
  'AiIssueActionTarget',
  'AiRoleSource',
  'AiTaskKind',
  'AiTaskInferredSource',
  'AiSearchStatus',
]
const REQUIRED_RUNTIME_EXPORTS = ['getAiOverview', 'AI_ACCESS_ISSUE_TARGETS', 'isAiIssueActionTarget']

// docs/53 §2.4 冻结 testid（旧 5 个 + 新增 7 个）；契约模块是纯类型/客户端，不得声明或占用。
const FROZEN_TESTIDS = [
  'model-execution-location-bar',
  'model-dialog-execution-switch',
  'model-loopback-warning',
  'model-usable-row',
  'model-usable',
  'ai-access-status-panel',
  'ai-access-role-cards',
  'ai-access-providers',
  'ai-access-advanced',
  'ai-access-task-routes',
  'ai-access-settings',
  'ai-access-wizard',
]

test('AI-15：每个 AIOverview* Go 结构体都有映射，且 TS interface 字段与 JSON tag 双向一致', () => {
  const goStructNames = [...overviewGo.matchAll(/type (AIOverview\w+)\s+struct/g)].map((m) => m[1]).sort()
  assert.deepEqual(
    goStructNames,
    Object.keys(GO_TO_TS_INTERFACES).sort(),
    'ai_overview.go 的 AIOverview* 结构体集合与映射表不一致（新增结构体必须同步前端类型）',
  )

  for (const [goName, tsName] of Object.entries(GO_TO_TS_INTERFACES)) {
    const goFields = goStructJsonFields(overviewGo, goName)
    const tsFields = tsInterfaceFields(aiAccessSource, tsName)
    assert.ok(goFields.length > 0, `${goName} 未解析到 JSON tag`)
    assert.deepEqual(tsFields, goFields, `${tsName} 字段集合必须与 ${goName} JSON tag 完全一致（双向）`)
  }

  for (const [goName, tsName] of Object.entries(EXTRA_GO_TO_TS)) {
    const goFields = goStructJsonFields(modelSettingsGo, goName)
    const tsFields = tsInterfaceFields(aiAccessSource, tsName)
    assert.deepEqual(tsFields, goFields, `${tsName} 字段集合必须与 ${goName} JSON tag 完全一致（双向）`)
  }

  // 反向：TS 模块导出的全部 interface 都必须在映射表内，防止私自发明第二套字段。
  const exportedInterfaces = [...aiAccessSource.matchAll(/export interface (\w+)/g)].map((m) => m[1]).sort()
  assert.deepEqual(exportedInterfaces, [...REQUIRED_INTERFACES].sort())
})

test('AI-15：导出符号齐全（接口 / 类型别名 / 客户端函数 / 常量与收窄函数）', () => {
  for (const name of REQUIRED_INTERFACES) {
    assert.match(aiAccessSource, new RegExp(`export interface ${name}\\s*\\{`), `缺少导出接口 ${name}`)
  }
  for (const name of REQUIRED_TYPE_ALIASES) {
    assert.match(aiAccessSource, new RegExp(`export type ${name}\\s*=`), `缺少导出类型别名 ${name}`)
  }
  for (const name of REQUIRED_RUNTIME_EXPORTS) {
    assert.match(aiAccessSource, new RegExp(`export (?:async function|function|const) ${name}\\b`), `缺少导出符号 ${name}`)
  }
  assert.match(aiAccessSource, /export function getAiOverview\s*\(/)
  assert.match(aiAccessSource, /Promise<AiOverview>/)
})

test('AI-15：getAiOverview 只通过既有 get helper 请求 GET /ai/overview，模块无写操作', () => {
  // 唯一运行时依赖是 ./api 的 get（renderer/lib/api.ts 再导出 shared/api）。
  assert.match(aiAccessSource, /import\s*\{\s*get\s*\}\s*from\s*'\.\/api'/)
  assert.equal((aiAccessSource.match(/from '\.\/api'/g) ?? []).length, 1, '只允许从 ./api 导入 get')
  // 调用形态精确：get<AiOverview>('/ai/overview', ...)。
  assert.match(
    aiAccessSource,
    /get\s*<\s*AiOverview\s*>\s*\(\s*'\/ai\/overview'/,
    "必须调用 get<AiOverview>('/ai/overview')",
  )
  // 不允许任何写动词 / 裸 fetch（错误处理、CSRF、重试必须走 shared/api 封装）。
  assert.doesNotMatch(aiAccessSource, /\b(?:post|put|patch|del)\s*[<(]/, '只读客户端不得出现写方法调用')
  assert.doesNotMatch(aiAccessSource, /\bfetch\s*\(/, '不得绕过 api.ts 直接 fetch')
  // shared/api.ts 的 get 确实固定为 GET。
  assert.match(sharedApiSource, /export const get\s*=\s*<T>\(p: string, init\?: RequestInit\)\s*=>\s*api<T>\('GET'/)
})

test('AI-15：无 any 兜底、不读取 api_key_enc / api_key 等密钥字段', () => {
  assert.doesNotMatch(aiAccessSource, /\bany\b/, '契约类型不得使用 any 兜底（未知 JSON 用 unknown）')
  assert.doesNotMatch(aiAccessSource, /api_key_enc/i, '不得读取或暴露 api_key_enc')
  assert.doesNotMatch(aiAccessSource, /api[_-]?key/i, '不得读取 api_key / apiKey 等明文密钥字段')
  // providers 摘要只允许 key_mask（字段集合双向比对已保证，这里再锁存在性）。
  assert.match(aiAccessSource, /key_mask:\s*string/)
  // 不得出现明文密钥 / token 读取类命名（authorization_revision 等版本号字段不受影响）。
  assert.doesNotMatch(aiAccessSource, /\b(?:plaintext|secret)\b/i)
})

test('AI-15：不占用 §2.4 冻结 data-testid，task kind 值域与 Go 注册表一致', () => {
  assert.doesNotMatch(aiAccessSource, /data-testid/, '纯类型/客户端模块不得声明 data-testid')
  for (const testid of FROZEN_TESTIDS) {
    assert.ok(!aiAccessSource.includes(testid), `契约模块不得声明或占用冻结 testid：${testid}`)
  }

  // AiTaskKind 联合类型必须与 ai_task_registry.go 的 aiTaskKind* 常量集合一致。
  const goKinds = [...registryGo.matchAll(/aiTaskKind\w+\s*=\s*"([^"]+)"/g)].map((m) => m[1]).sort()
  const tsKinds = tsTypeLiteralValues(aiAccessSource, 'AiTaskKind')
  assert.deepEqual(tsKinds, goKinds, 'AiTaskKind 必须与注册表 kind 常量一致')
})

test('AI-15：action_target 白名单与 Go aiOverviewTarget* 常量逐字一致，且路径字符串全部为内部路由', () => {
  const goTargets = [...overviewGo.matchAll(/aiOverviewTarget\w+\s*=\s*"([^"]+)"/g)].map((m) => m[1]).sort()
  assert.ok(goTargets.length === 7, `Go 端应有 7 个内部 target 常量，实际 ${goTargets.length}`)

  // 源码中所有引号包裹的以 / 开头字符串，只允许是 /ai/overview 或后端 target 白名单。
  const quotedPaths = [...aiAccessSource.matchAll(/['"`](\/[^'"`\s]*)['"`]/g)].map((m) => m[1])
  const allowed = new Set(['/ai/overview', ...goTargets])
  for (const p of quotedPaths) {
    assert.ok(allowed.has(p), `出现未登记的路径字面量（禁止拼接外部 URL）：${p}`)
  }
  // 明确禁止外部协议拼接。
  assert.doesNotMatch(aiAccessSource, /https?:\/\//, '契约模块不得出现外部 URL 字面量')
})

test('AI-15：18 类 issue code 由后端字符串承接，severity 值域被前端联合覆盖', () => {
  // 后端 buildAIOverviewIssues ①～⑱ 共 18 个分支 code（含 desktop_device_offline 双分支同 code）。
  const codePairs = [...overviewGo.matchAll(
    /addAIOverviewIssue\(&issues,\s*"([a-z0-9_]+)",\s*"(error|warning|info)"/g,
  )].map((m) => ({ code: m[1], severity: m[2] }))
  const codes = [...new Set(codePairs.map((p) => p.code))].sort()
  assert.equal(codes.length, 18, `应覆盖 18 类 issue code，实际 ${codes.length}：${codes.join(',')}`)

  // AiIssue.code 刻意保持 string（Go 同为 string），不发明第二套枚举，后端新增 code 不被类型拒绝。
  const issueBlock = extractBalancedBlock(aiAccessSource, /export interface AiIssue\s*\{/)
  assert.match(issueBlock, /code:\s*string\b/)
  assert.match(issueBlock, /action_label:\s*string\b/)
  assert.match(issueBlock, /action_target:\s*AiIssueActionTarget\b/)

  // 后端实际产出的 severity 必须全部落在前端 AiIssueSeverity 联合内（info 为契约预留）。
  const tsSeverities = tsTypeLiteralValues(aiAccessSource, 'AiIssueSeverity')
  for (const severity of new Set(codePairs.map((p) => p.severity))) {
    assert.ok(tsSeverities.includes(severity), `AiIssueSeverity 缺少后端实际值：${severity}`)
  }
})

/** 以 vm 加载 transpile 后的 ai-access.ts，./api 用 spy 替换。 */
function loadAiAccessModule() {
  const compiled = ts.transpileModule(aiAccessSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText

  const calls = []
  const accessed = []
  const fixture = {
    readiness: { ready: false, server_ready: false, desktop_applied: false, issues: [] },
    issues: [],
    roles: [],
    tasks: [],
    task_aliases: [],
    external_tasks: [],
    providers: [],
    settings: {
      ai_limit_enabled: false,
      ai_limit_daily_tokens: 0,
      ai_sampling_configured: false,
      review_weekly_draft_enabled: false,
    },
    search: { configured: false, provider_kind: '', status: 'unconfigured' },
    desktop: null,
  }
  const apiStub = new Proxy(
    {},
    {
      get(_target, prop) {
        accessed.push(prop)
        if (prop === 'get') {
          return async (path, init) => {
            calls.push({ path, init })
            return fixture
          }
        }
        return undefined
      },
    },
  )
  const moduleObj = { exports: {} }
  const requireStub = (name) => {
    if (name === './api') return apiStub
    return require(name)
  }
  vm.runInNewContext(compiled, {
    exports: moduleObj.exports,
    module: moduleObj,
    require: requireStub,
    console,
    AbortController,
    AbortSignal,
  })
  return { mod: moduleObj.exports, calls, accessed, fixture }
}

test('AI-15：vm 运行时 getAiOverview 以 GET 路径调用 get helper 并透传 signal', async () => {
  const { mod, calls, accessed, fixture } = loadAiAccessModule()

  assert.equal(typeof mod.getAiOverview, 'function')
  const pending = mod.getAiOverview()
  assert.ok(pending instanceof Promise, 'getAiOverview 必须返回 Promise')
  const result = await pending
  assert.equal(result, fixture, 'getAiOverview 应原样返回 get helper 的响应')

  assert.equal(calls.length, 1)
  assert.equal(calls[0].path, '/ai/overview')
  assert.equal(calls[0].init, undefined, '未传 signal 时不应构造额外 init')
  assert.deepEqual(accessed, ['get'], '只能访问 ./api 的 get 导出')

  const controller = new AbortController()
  await mod.getAiOverview(controller.signal)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].path, '/ai/overview')
  // init 对象由 vm realm 创建，不能跨 realm deepStrictEqual，逐字段断言。
  assert.ok(calls[1].init && typeof calls[1].init === 'object')
  assert.equal(Object.keys(calls[1].init).length, 1)
  assert.equal(calls[1].init.signal, controller.signal)
})

test('AI-15：isAiIssueActionTarget 只放行内部白名单，拒绝外部 URL 与未知路径', () => {
  const { mod } = loadAiAccessModule()
  assert.equal(typeof mod.isAiIssueActionTarget, 'function')
  assert.deepEqual(
    [...mod.AI_ACCESS_ISSUE_TARGETS].sort(),
    [
      '/settings/models?focus=advanced',
      '/settings/models?focus=providers',
      '/settings/models?focus=roles',
      '/settings/budget',
      '/settings/desktop-ai',
      '/settings/hot-sources',
      '/settings/local/ai',
    ].sort(),
  )
  for (const target of mod.AI_ACCESS_ISSUE_TARGETS) {
    assert.equal(mod.isAiIssueActionTarget(target), true, `白名单 target 应放行：${target}`)
  }
  for (const bad of [
    'https://evil.example.test/x',
    'http://127.0.0.1:8080/api/v1/ai/overview',
    '/settings/unknown',
    '/settings/models?focus=roles&task=default',
    '',
  ]) {
    assert.equal(mod.isAiIssueActionTarget(bad), false, `非法 target 必须拒绝：${bad}`)
  }
})
