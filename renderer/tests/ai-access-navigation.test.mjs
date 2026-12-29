// AI-28（B06 / Q1=A，docs/53 §2.4 冻结契约、§4.22）：导航 / registry / 旧关键词 / 桌面三页签宿主映射守卫。
// 覆盖：
// 1) /settings/models 新主标签「AI 接入（模型配置）」+ 旧名/旧词关键词，旧桌面别名 desktopLabel 保留（E2E 选择器）；
// 2) 六个旧路径条目保留且安全/展示语义不变，commonSettingsPaths 不丢路径，settingsEntries 不新增（保持 33 项冻结）；
// 3) 三页签描述符与 旧路径→页签 映射（服务器 / 此电脑 / 工作区策略）；
// 4) DesktopSettingsContent 六条旧路由仍挂载，三页签壳层包裹正确元素，local/ai 宿主 fallback 保留；
// 5) DesktopAiTabs 共享页头 + ai-access-shared-status 稳定 slot，不重复渲染 model-execution-location-bar、不新增 h1；
// 6) 主窗口 App.tsx 旧路由、桌面宿主 IPC/离开守卫接线、LocalDevices 手机设备页与 local/devices 路由未被改造；
// 7) F-54：桌面静态设置窗三面板（本机模型/能力自检/任务映射）、reportLocalState 未保存守卫、5 分钟重新认证与错误展示只读锁定；
// 8) 桌面设置窗搜索拼接字段与命令面板 label 均可命中新/旧词。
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

function read(relative) {
  return fs.readFileSync(path.join(rendererRoot, relative), 'utf8')
}

function readRepo(relative) {
  return fs.readFileSync(path.join(repoRoot, relative), 'utf8')
}

/** 与 opt-u04 同法：把 settings-registry.ts 转 CommonJS 在 vm 执行，lucide-react 用 Proxy 占位。 */
function loadSettingsRegistry() {
  const source = read('lib/settings-registry.ts')
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  const exports = {}
  const lucideStub = new Proxy({}, { get: (_, key) => (key === '__esModule' ? true : () => null) })
  const module = { exports }
  vm.runInNewContext(compiled, {
    exports,
    module,
    require: (name) => (name === 'lucide-react' ? lucideStub : require(name)),
  })
  return exports
}

const registry = loadSettingsRegistry()
const contentSource = read('layout/DesktopSettingsContent.tsx')
const tabsSource = read('pages/settings/DesktopAiTabs.tsx')
const tabsCssExists = fs.existsSync(path.join(rendererRoot, 'pages/settings/DesktopAiTabs.css'))
const hostSource = read('layout/DesktopSettingsHost.tsx')
const appSource = read('App.tsx')
const localDevicesSource = read('pages/settings/LocalDevices.tsx')
const executionBarSource = read('pages/settings/ai-access/ExecutionLocationBar.tsx')
const desktopIndexHtml = readRepo('desktop/public/settings/index.html')
const desktopSettingsJs = readRepo('desktop/public/settings/settings.js')

const entryByPath = (p) => registry.settingsEntries.find((entry) => entry.path === p)

test('AI-28：/settings/models 主标签升级为「AI 接入（模型配置）」，旧名与旧词全部保留为关键词', () => {
  const models = entryByPath('/settings/models')
  assert.ok(models, '缺少 /settings/models 条目')
  assert.match(models.label, /AI 接入/, '主标签必须包含「AI 接入」')
  assert.match(models.label, /模型配置/, '主标签必须保留旧名「模型配置」')
  // 桌面设置窗 h1/侧栏与 g8/d126 E2E 仍按「服务器模型」选择，desktopLabel 不得在本任务改动。
  assert.equal(models.desktopLabel, '服务器模型')
  for (const keyword of ['模型配置', '供应商', '服务器模型', '本机 AI', '桌面 AI', 'AI 接入']) {
    assert.ok(models.keywords.includes(keyword), `/settings/models 关键词缺少「${keyword}」`)
  }
})

test('AI-28：六个旧路径条目全部保留，webHidden/localPanel 等安全与展示语义不变', () => {
  const expected = {
    '/settings/models': {},
    '/settings/desktop-ai': { webHidden: true, keywords: ['工作区策略', '桌面 AI 策略', 'AI 接入'] },
    '/settings/local/ai': { webHidden: true, localPanel: 'ai', keywords: ['此电脑', '本机模型', '能力自检', '任务映射', 'AI 接入'] },
    '/settings/budget': { webHidden: true, keywords: ['AI 接入', '每日 token 上限'] },
    '/settings/hot-sources': { keywords: ['AI 接入', '热点来源', '联网搜索'] },
    '/settings/agent': { keywords: ['AI 接入', '智能体设置'] },
  }
  for (const [p, spec] of Object.entries(expected)) {
    const entry = entryByPath(p)
    assert.ok(entry, `旧路径条目缺失：${p}`)
    if (spec.webHidden !== undefined) assert.equal(entry.webHidden, spec.webHidden, `${p} webHidden 语义被改变`)
    if (spec.localPanel !== undefined) assert.equal(entry.localPanel, spec.localPanel, `${p} localPanel 映射被改变`)
    for (const keyword of spec.keywords ?? []) {
      assert.ok(entry.keywords.includes(keyword), `${p} 关键词缺少「${keyword}」`)
    }
  }
  // 不新增 settingsEntries（opt-u04 冻结 33 项），合并组只通过页签描述符与关键词表达。
  assert.equal(registry.settingsEntries.length, 33, 'settingsEntries 必须保持 33 项，新增导航请走 aiAccessTabs 描述符')
  // commonSettingsPaths 旧四项语义不丢。
  assert.deepEqual(
    Array.from(registry.commonSettingsPaths).sort(),
    ['/settings/accounts', '/settings/members', '/settings/models', '/settings/preferences'].sort(),
  )
})

test('AI-28：三页签描述符与 旧路径→页签 映射明确且可测', () => {
  // vm 上下文数组原型与测试 realm 不同，JSON 往返摊平后再 deepEqual（同 opt-u04 处理口径）。
  const actualTabs = JSON.parse(JSON.stringify(
    registry.aiAccessTabs.map((tab) => [tab.key, tab.label, tab.path, tab.testid]),
  ))
  assert.deepEqual(actualTabs, [
    ['server', '服务器', '/settings/models', 'ai-access-tab-server'],
    ['local', '此电脑', '/settings/local/ai', 'ai-access-tab-local'],
    ['policy', '工作区策略', '/settings/desktop-ai', 'ai-access-tab-policy'],
  ])
  // helper 只接收 pathname（react-router 的 useLocation().pathname 不含 query/hash）；query 深链由 AI-27 处理。
  const cases = [
    ['/settings/models', 'server'],
    ['/settings/models/', 'server'],
    ['/settings/local/ai', 'local'],
    ['/settings/local/ai/', 'local'],
    ['/settings/desktop-ai', 'policy'],
    ['/settings/desktop-ai/', 'policy'],
    ['/settings/budget', undefined],
    ['/settings/local/ai-x', undefined],
  ]
  for (const [pathname, expectedKey] of cases) {
    const actual = registry.aiAccessTabForPath(pathname)?.key
    assert.equal(actual, expectedKey, `路径 ${pathname} 的页签映射不正确`)
  }
})

test('AI-28：DesktopSettingsContent 六条旧路由仍挂载，三页签壳层包裹正确页面且不丢 fallback', () => {
  for (const route of ['models', 'desktop-ai', 'local/ai', 'budget', 'hot-sources', 'agent']) {
    assert.match(contentSource, new RegExp(`path="${route.replace('/', '\\/')}"`), `DesktopSettingsContent 缺少路由 ${route}`)
  }
  assert.match(contentSource, /<DesktopAiTabs location=\{location\}><Models \/><\/DesktopAiTabs>/, '/settings/models 必须由服务器页签壳层包裹 Models')
  assert.match(contentSource, /<DesktopAiTabs location=\{location\}><DesktopPolicy \/><\/DesktopAiTabs>/, '/settings/desktop-ai 必须由工作区策略页签壳层包裹 DesktopPolicy')
  assert.match(contentSource, /<DesktopAiTabs location=\{location\}><LocalSettingsFallback panel="ai" \/><\/DesktopAiTabs>/, '/settings/local/ai 必须由此电脑页签壳层包裹既有 fallback')
  // 旧页面元素与其它路由保持原样（精确 JSX 字符串，避免正则转义自闭合斜杠）。
  assert.ok(contentSource.includes('<Route path="budget" element={<BudgetSettings />} />'), 'budget 路由必须保留 BudgetSettings')
  assert.ok(contentSource.includes('<Route path="hot-sources" element={<HotSources />} />'), 'hot-sources 路由必须保留 HotSources')
  assert.ok(contentSource.includes('<Route path="agent" element={<Agent />} />'), 'agent 路由必须保留 Agent')
  assert.match(contentSource, /<LocalSettingsFallback panel="ai" \/>/)
})

test('AI-28：DesktopAiTabs 提供共享页头与稳定 status slot，不重复执行位置条、不新增 h1', () => {
  assert.ok(tabsCssExists, '必须存在 pages/settings/DesktopAiTabs.css（局部样式）')
  assert.match(tabsSource, /data-testid="ai-access-shared-header"/, '缺少共享页头容器')
  assert.match(tabsSource, /data-testid="ai-access-shared-status"/, '缺少 ai-access-shared-status 稳定 slot')
  assert.match(tabsSource, /data-status-slot="ai-access-shared-status"/, 'status slot 缺少稳定标识')
  assert.match(tabsSource, /aiAccessTabs\.map/, '页签必须由 registry.aiAccessTabs 派生')
  assert.match(tabsSource, /aria-current/, '当前页签必须有 aria-current 高亮语义')
  assert.match(tabsSource, /role="tablist"|aria-label="AI 接入页签"/, '页签导航必须有可访问名称')
  // 壳层不得渲染执行位置条 testid（AiAccessPage 内 ExecutionLocationBar 已渲染一条）。
  assert.doesNotMatch(tabsSource, /data-testid="model-execution-location-bar"/, '壳层不得重复渲染 model-execution-location-bar')
  // 壳层不新增标题元素，避免与桌面宿主 h1 / 页面内标题形成多个 h1。
  assert.doesNotMatch(tabsSource, /<h1[\s>]/, 'DesktopAiTabs 不得渲染 h1（避免重复 h1）')
  assert.match(read('pages/settings/DesktopAiTabs.css'), /#265[cC][eE]8/, '壳层样式必须沿用桌面蓝 #265CE8')
  // 执行位置条仍只由 AI-20 所有的 ExecutionLocationBar 承载（全 renderer 仅一处真实 testid 属性）。
  assert.equal((executionBarSource.match(/data-testid="model-execution-location-bar"/g) ?? []).length, 1)
  assert.doesNotMatch(contentSource, /data-testid="model-execution-location-bar"/)
})

test('AI-28：主窗口 App.tsx 旧路由与桌面宿主 IPC/离开守卫接线保留', () => {
  for (const route of ['models', 'desktop-ai', 'hot-sources', 'agent']) {
    assert.match(appSource, new RegExp(`path="${route}"`), `App.tsx 主窗口路由丢失 ${route}`)
  }
  assert.match(appSource, /path="settings\/local\/:panel"/, '本机设置深链路由 settings/local/:panel 必须保留')
  // DesktopSettingsHost 的本机面板 IPC 与未保存状态订阅是 F-54 守卫链路，本任务不得改断。
  for (const token of [
    "function syncLocalSettingsPanel(",
    "setDesktopLocalSettingsPanel(action)",
    'subscribeDesktopLocalSettingsState',
    'DESKTOP_LEAVE_GUARD_REQUEST',
    'askBeforeLeaving',
  ]) {
    assert.ok(hostSource.includes(token), `DesktopSettingsHost 缺少既有接线：${token}`)
  }
})

test('AI-28：LocalDevices 手机设备页与其 local/devices 路由未被壳层改造', () => {
  assert.match(localDevicesSource, /export default function LocalDevices\(\)/)
  assert.match(localDevicesSource, /data-testid="local-devices-page"/)
  assert.ok(contentSource.includes('<Route path="local/devices" element={<LocalDevices />} />'), 'local/devices 路由必须保留 LocalDevices')
  // 手机设备页不应被误包进 AI 三页签壳层。
  assert.doesNotMatch(contentSource, /<DesktopAiTabs[^>]*><LocalDevices\s*\/>/)
})

test('AI-28/F-54：桌面静态设置窗三面板、reportLocalState 守卫与重新认证/错误展示只读保留', () => {
  // 三个面板的 tab 与 panel 锚点（desktop/public/settings/index.html）。
  for (const [tab, label, panel] of [
    ['models', '本机模型', 'models'],
    ['selftest', '能力自检', 'selftest'],
    ['routes', '任务映射', 'routes'],
  ]) {
    assert.match(desktopIndexHtml, new RegExp(`data-settings-tab="${tab}"[^>]*>[^<]*${label}`), `缺少页签 ${tab}（${label}）`)
    assert.match(desktopIndexHtml, new RegExp(`data-settings-panel="${panel}"`), `缺少面板 ${panel}`)
  }
  // 未保存状态上报守卫（dirty/busy 透传给桌面宿主）。
  assert.match(desktopSettingsJs, /settingsApi\.reportLocalState\(\{\s*dirty,\s*busy: activeOperations > 0 \|\| externalBusy\s*\}\)/)
  // 重新认证 5 分钟窗口提示与任务映射错误展示不得退化。
  assert.match(desktopSettingsJs, /重新认证已过期（有效期 5 分钟）/)
  assert.match(desktopSettingsJs, /无法读取任务映射/)
  assert.match(desktopSettingsJs, /userFacingError/)
  // 桌面静态窗仍通过固定 IPC 桥接，不把密钥搬到业务渲染器。
  assert.match(desktopSettingsJs, /settingsApi\./)
})

test('AI-28：桌面设置窗搜索与命令面板均可命中新/旧关键词', () => {
  // 模拟 DesktopSettingsHost SettingsWindow 的拼接搜索串：label(桌面别名)+group+scope+keywords。
  const hostSearchable = (entry) =>
    `${registry.desktopSettingsLabel(entry)} ${entry.group} ${entry.scope} ${entry.tool ? '独立工具' : ''} ${entry.keywords ?? ''}`.toLowerCase()
  const models = entryByPath('/settings/models')
  const modelsHaystack = hostSearchable(models)
  for (const query of ['模型配置', 'ai 接入', '服务器模型', '本机 ai', '桌面 ai', '供应商']) {
    assert.ok(modelsHaystack.includes(query), `桌面设置窗搜索「${query}」应命中 /settings/models`)
  }
  const localAi = entryByPath('/settings/local/ai')
  for (const query of ['本机 ai 配置', '此电脑', '本机模型', '任务映射']) {
    assert.ok(hostSearchable(localAi).includes(query), `桌面设置窗搜索「${query}」应命中 /settings/local/ai`)
  }
  const policy = entryByPath('/settings/desktop-ai')
  assert.ok(hostSearchable(policy).includes('工作区策略'), '桌面设置窗搜索「工作区策略」应命中 /settings/desktop-ai')

  // 命令面板只取 label（commandPaletteSettings 不带 keywords），新 label 必须自身含旧名。
  const palette = registry.commandPaletteSettings()
  const paletteModels = palette.find((item) => item.to === '/settings/models')
  assert.ok(paletteModels, '命令面板必须保留 /settings/models')
  assert.match(paletteModels.label, /AI 接入/)
  assert.match(paletteModels.label, /模型配置/)
})
