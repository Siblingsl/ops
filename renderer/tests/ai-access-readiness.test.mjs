// AI-43（C04，L2 锁链第 4 棒，W8）：执行位置条前置条件清单 + 桌面三页签共享状态条守卫。
//
// 覆盖 docs/53 §4.30 任务卡、§2.2/§2.4/§2.5/§2.6 与 docs/52 §4.3 流程 B 顶部模式条、
// §4.10 第 4/5 条、§5.2 C04、§5.4 E2E 行：
//   1. ExecutionLocationBar 五要素（全局开关/工作区策略/重新认证/通道/执行模式）与版本/草稿字段；
//   2. 入口按钮与旧路径 /settings/local/ai、/settings/desktop-ai、/settings/admin、/settings/models 保留；
//   3. 权限条件：系统管理入口仅 is_system_admin 且非 admin_override；代访只读提示且无操作入口；
//   4. 旧 testid model-execution-location-bar 全 renderer 仅一处，旧两个弹窗 testid 保留；
//   5. DesktopAiTabs 共享 slot 接入摘要，但不得复制 model-execution-location-bar testid，页签/路由逻辑不动；
//   6. 状态复用同一 react-query 键与可选 props，不新增轮询/错误码语义。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const here = path.dirname(fileURLToPath(import.meta.url))
const rendererRoot = path.resolve(here, '..')
const read = (relative) => fs.readFileSync(path.join(rendererRoot, relative), 'utf8')

const barSource = read('pages/settings/ai-access/ExecutionLocationBar.tsx')
const tabsSource = read('pages/settings/DesktopAiTabs.tsx')
const pageSource = read('pages/settings/ai-access/AiAccessPage.tsx')
const policySource = read('pages/settings/DesktopPolicy.tsx')

test('AI-43：位置条保留唯一 model-execution-location-bar 与旧弹窗 testid', () => {
  assert.equal(
    (barSource.match(/data-testid="model-execution-location-bar"/g) ?? []).length,
    1,
    'ExecutionLocationBar 内 testid 必须恰好出现一次',
  )
  assert.match(barSource, /data-testid="model-dialog-execution-switch"/, '旧执行位置切换 testid 必须保留')
  assert.match(barSource, /data-testid="model-loopback-warning"/, '旧回环警告 testid 必须保留')
  // 全 renderer 源码中该 testid 仍只由 ExecutionLocationBar 声明（DesktopAiTabs 壳层不得复制）。
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === 'node_modules' || entry.name === 'dist' ? [] : walk(full)
    return /\.(tsx|ts)$/.test(entry.name) ? [full] : []
  })
  const holders = walk(path.join(rendererRoot, 'pages'))
    .filter((file) => fs.readFileSync(file, 'utf8').includes('data-testid="model-execution-location-bar"'))
    .map((file) => path.relative(rendererRoot, file).replace(/\\/g, '/'))
  assert.deepEqual(holders, ['pages/settings/ai-access/ExecutionLocationBar.tsx'], `testid 持有者异常：${holders.join(', ')}`)
})

test('AI-43：位置条展示五要素与草稿/线上/授权版本字段', () => {
  for (const label of ['服务端全局开关', '工作区策略', '重新认证', '本机通道连接', '当前执行模式']) {
    assert.ok(barSource.includes(label), `缺少前置条件要素：${label}`)
  }
  for (const testid of [
    'execution-readiness-global',
    'execution-readiness-policy',
    'execution-readiness-reauth',
    'execution-readiness-channel',
    'execution-readiness-mode',
  ]) {
    // 状态行 testid 由 ReadinessRow 的 testid prop 透传到 data-testid。
    assert.match(barSource, new RegExp(`testid="${testid}"`), `缺少状态行 ${testid}`)
  }
  assert.match(barSource, /data-testid=\{testid\}/, 'ReadinessRow 必须把 testid 落到 data-testid')
  // 版本/草稿/授权/通道/重新认证字段均从既有 DTO 读取，不新造接口。
  for (const token of [
    'global_enabled',
    'policy_enabled',
    'authorization_revision',
    'reauthRequired',
    'channelState',
    'draft_pending',
    'route_revision',
    'draftRevision',
    'policyRevision',
  ]) {
    assert.ok(barSource.includes(token), `位置条缺少字段引用：${token}`)
  }
  // 5 分钟窗口口径保留。
  assert.match(barSource, /5 分钟/)
})

test('AI-43：入口按钮与四个旧路径全部可用（回调优先，缺省 navigate 兜底）', () => {
  // 旧三个跳转回调与路径在位置条中保留。
  for (const token of ['onGoLocalAI', 'onGoDesktopPolicy', 'onGoAdmin']) {
    assert.ok(barSource.includes(token), `缺少回调 prop：${token}`)
  }
  for (const route of ['/settings/local/ai', '/settings/desktop-ai', '/settings/admin', '/settings/models']) {
    assert.ok(barSource.includes(route), `位置条缺少兜底路径 ${route}`)
  }
  for (const testid of [
    'execution-entry-server',
    'execution-entry-local',
    'execution-entry-policy',
    'execution-entry-admin',
  ]) {
    assert.match(barSource, new RegExp(`data-testid="${testid}"`), `缺少入口按钮 ${testid}`)
  }
  // AiAccessPage 仍真实传入三个回调且旧路径 navigate 未被改动（只读装配核验）。
  assert.match(pageSource, /onGoLocalAI=\{goLocalAI\}/)
  assert.match(pageSource, /onGoDesktopPolicy=\{goDesktopPolicy\}/)
  assert.match(pageSource, /onGoAdmin=\{goAdmin\}/)
  for (const route of ['/settings/local/ai', '/settings/desktop-ai', '/settings/admin']) {
    assert.ok(pageSource.includes(`navigate('${route}')`), `AiAccessPage 旧导航丢失 ${route}`)
  }
})

test('AI-43：系统管理入口仅 is_system_admin 且非 admin_override；代访只读提示且无操作入口', () => {
  // 系统管理按钮条件：isSystemAdmin = me?.is_system_admin，且整个入口组在 adminOverride 时不渲染。
  assert.match(barSource, /const isSystemAdmin = Boolean\(me\?\.is_system_admin\)/)
  assert.match(barSource, /\{isSystemAdmin && \(/, '系统管理入口必须由 isSystemAdmin 条件渲染')
  assert.match(barSource, /const adminOverride = Boolean\(me\?\.admin_override\)/)
  assert.match(barSource, /\{adminOverride \? \([\s\S]*?execution-admin-override-notice[\s\S]*?\) : \(/,
    'admin_override 时必须渲染只读 Notice 而非入口按钮组')
  assert.match(barSource, /data-testid="execution-admin-override-notice"/)
  assert.match(barSource, /系统管理员代访工作区时不能使用桌面 AI/)
  // 行内动作同样排除代访。
  assert.match(barSource, /!adminOverride && globalEnabled === false && isSystemAdmin/)
  assert.match(barSource, /!adminOverride && policyEnabled === false/)
  assert.match(barSource, /!adminOverride && reauthRequired === true/)
  assert.match(barSource, /!adminOverride && \(channelState === 'disconnected' \|\| channelState === 'error'\)/)
})

test('AI-43：状态复用同一查询源与可选 props，不新增轮询或错误码语义', () => {
  // 与 AiAccessPage 同一 react-query 键，缓存去重；不自带 refetchInterval 轮询。
  assert.match(barSource, /queryKey: \['ai-overview'\]/)
  assert.match(barSource, /getAiOverview\(\)/)
  assert.doesNotMatch(barSource, /refetchInterval/, '位置条不得新增轮询（沿用页面查询/轮询）')
  // 可选 props 保持向后兼容。
  assert.match(barSource, /desktopOverview\?: AiDesktopOverview \| null/)
  assert.match(barSource, /routeSummary\?:/)
  // 不直接发 HTTP、不改变 F-47/F-54 错误码：本组件无 fetch/axios 调用。
  assert.doesNotMatch(barSource, /\bfetch\s*\(/)
  assert.doesNotMatch(barSource, /XMLHttpRequest/)
})

test('AI-43：DesktopAiTabs 共享 slot 接入摘要但不复制位置条 testid，页签/路由逻辑不变', () => {
  assert.match(tabsSource, /data-testid="ai-access-shared-status"/)
  assert.match(tabsSource, /data-status-slot="ai-access-shared-status"/)
  assert.match(tabsSource, /data-testid="ai-access-shared-readiness"/)
  // 关键红线：壳层不得出现位置条 testid 字面量。
  assert.doesNotMatch(tabsSource, /data-testid="model-execution-location-bar"/)
  // AI-28 页签壳层契约保留。
  assert.match(tabsSource, /aiAccessTabs\.map/)
  assert.match(tabsSource, /aria-current/)
  assert.match(tabsSource, /aria-label="AI 接入页签"/)
  assert.match(tabsSource, /data-testid="ai-access-shared-header"/)
  assert.doesNotMatch(tabsSource, /<h1[\s>]/, '壳层不得新增 h1')
  // 共享条复用同一状态源。
  assert.match(tabsSource, /queryKey: \['ai-overview'\]/)
  assert.match(tabsSource, /queryKey: \['desktop-policy', workspaceId\]/)
  assert.match(tabsSource, /getDesktopClientDiagnostics\(\)/)
  // 系统管理条件入口与代访只读提示。
  assert.match(tabsSource, /me\?\.is_system_admin/)
  assert.match(tabsSource, /me\?\.admin_override/)
  assert.match(tabsSource, /data-testid="ai-access-shared-admin"/)
  assert.match(tabsSource, /系统管理员代访工作区：桌面 AI 状态只读/)
  // 仍由 registry 派生页签，不改路由映射。
  assert.match(tabsSource, /aiAccessTabForPath\(location\.pathname\)/)
})

test('AI-43：AiAccessPage 装配与 DesktopPolicy 权限/导航保持只读未改', () => {
  // 页面仍装配位置条且传入既有 props（AI-43 不改 AiAccessPage）。
  assert.match(pageSource, /<ExecutionLocationBar/)
  assert.match(pageSource, /clientDiagnostics=\{clientDiagnostics\}/)
  assert.match(pageSource, /desktopPolicy=\{desktopPolicy\}/)
  assert.match(pageSource, /desktopReady=\{desktopReady\}/)
  // DesktopPolicy 仍是 owner 保存 + admin_override 只读 + 系统管理入口（本任务只读核验）。
  assert.match(policySource, /admin_override/)
  assert.match(policySource, /is_system_admin/)
  assert.match(policySource, /\/settings\/admin/)
  assert.match(policySource, /\/settings\/local\/ai/)
})
