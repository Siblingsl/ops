import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// E-06 / UE-06-1（docs/46 E-06）：客户端状态卡——连接可达性 / 延迟 / 当前模式、
// 本地缓存占用与二次确认清理、脱敏诊断导出。
// 守卫：
// 1) 卡片只经 @/lib/platform-bridge 既有固定意图，不直连 opsDesktopUI / opsDesktopSettings，
//    不自行 fetch 或 window.open；
// 2) 能力缺失时如实降级（延迟未测量、缓存未知、诊断错误态），不伪造在线/健康/占用；
// 3) 缓存清理必须先二次确认；导出取消静默返回；错误态如实提示；
// 4) 优先走固定 IPC（getServerLatency / getLocalCacheStats / clearLocalCache），
//    旧宿主缺方法时回退既有内置浏览通道；Preferences 桌面分支挂载该卡片，既有诊断行不被删改。

const here = path.dirname(fileURLToPath(import.meta.url))
const rendererRoot = path.resolve(here, '..')

function read(relative) {
  return fs.readFileSync(path.join(rendererRoot, relative), 'utf8').replace(/\r\n/g, '\n')
}

test('E-06 卡片：只走平台桥，testid 完整，不直连原生桥', () => {
  const source = read('pages/settings/ClientStatusCard.tsx')

  for (const testid of [
    'client-status-card',
    'client-status-clear-cache-btn',
    'client-status-refresh-btn',
    'client-status-export-btn',
    'client-status-diagnostics-error',
  ]) {
    assert.match(source, new RegExp(`data-testid="${testid}"`), `缺少 testid：${testid}`)
  }

  // 唯一桥接入口是 platform-bridge；页面不得直连全局桥或原生设置分区。
  assert.match(source, /from '@\/lib\/platform-bridge'/)
  assert.equal(/opsDesktopUI/.test(source), false, '卡片不得直连 window.opsDesktopUI')
  assert.equal(/opsDesktopSettings/.test(source), false, '卡片不得直连 opsDesktopSettings 原生分区')
  assert.equal(/\bfetch\(|window\.open\(/.test(source), false, '卡片不得自行请求或打开外部窗口')

  // 可达性四态与通道标签齐全；读不到时落到 unknown，不冒充在线。
  assert.match(source, /const reachabilityLabels = \{ online: '已连接', offline: '离线', unknown: '状态未知', error: '连接异常' \} as const/)
  assert.match(source, /const reachability: Reachability = health\?\.presence\.status \?\? diagnostics\?\.connectionState \?\? 'unknown'/)

  // 延迟通道：固定意图可选探测，缺失时显示降级文案，不伪造毫秒数。
  assert.match(source, /当前客户端未提供延迟测量，升级客户端后显示。/)
  assert.match(source, /latencyMs === null \? '未测量' : `\$\{latencyMs\} ms`/)
  assert.match(source, /getServerLatency\?/)
})

test('E-06 缓存：优先固定 IPC，先二次确认，失败如实提示，不冒充已清理', () => {
  const source = read('pages/settings/ClientStatusCard.tsx')

  // 固定意图：统计与清理都经桥侧可选方法；旧宿主回退既有内置浏览通道。
  assert.match(source, /getLocalCacheStats\?/)
  assert.match(source, /clearLocalCache\?/)
  assert.match(source, /invokeDesktopInBrowse\('inbrowse:data-stats'\)/)
  assert.match(source, /invokeDesktopInBrowse\('inbrowse:clear-data', 'cache'\)/)

  // 确认框在清理调用之前出现。
  const confirmIndex = source.indexOf('await confirm({')
  const clearIndex = source.indexOf('const clearCache = async () => {')
  assert.ok(clearIndex >= 0 && confirmIndex > clearIndex, '确认必须在清理调用之前')

  assert.match(source, /title: '清理本机缓存？'/)
  assert.match(source, /desc: '只会清理客户端自有缓存目录，不影响登录状态与内置浏览页签。'/)
  assert.match(source, /confirmText: '清理缓存'/)
  assert.match(source, /danger: true/)

  // 取消不执行；失败 toast 如实带回主进程消息；成功后刷新占用。
  assert.match(source, /if \(!confirmed\) return/)
  assert.match(source, /if \(!result\.ok\) \{\s*toast\.error\(result\.message\)/)
  assert.match(source, /toast\.success\('已清理本机缓存'/)
  assert.match(source, /await refreshCache\(\)/)

  // 占用读不到保持未知，不显示成 0。
  assert.match(source, /typeof result\.cacheBytes === 'number'/)
})

test('E-06 诊断导出：取消静默，错误态可见，刷新带防重入', () => {
  const source = read('pages/settings/ClientStatusCard.tsx')

  assert.match(source, /if \(!hasDesktopBridgeMethod\('exportClientDiagnostics'\)\) \{\s*toast\.info\('当前环境不支持导出脱敏诊断信息'\)/)
  assert.match(source, /const result = await exportDesktopClientDiagnostics\(\)/)
  assert.match(source, /if \(!result\.ok\) \{\s*toast\.error\(result\.message\)/)
  // 用户取消保存静默返回，不计成功也不报错。
  const cancelIndex = source.indexOf('if (result.canceled) return')
  const successIndex = source.indexOf("toast.success('已导出脱敏诊断信息'")
  assert.ok(cancelIndex > 0 && successIndex > cancelIndex, '取消分支必须在成功提示之前')

  // 诊断读取失败写入 Notice，不伪造在线或健康。
  assert.match(source, /setDiagnosticsError\(result\.message\)/)
  assert.match(source, /<Notice tone="gamboge" data-testid="client-status-diagnostics-error">/)
  assert.match(source, /loading=\{refreshing\}/)
  assert.match(source, /loading=\{exporting\}/)
})

test('E-06 Preferences：桌面分支挂载状态卡，既有诊断行保留', () => {
  const prefs = read('pages/settings/Preferences.tsx')

  assert.match(prefs, /import ClientStatusCard from '@\/pages\/settings\/ClientStatusCard'/)
  assert.match(prefs, /\{desktop && <ClientStatusCard \/>\}/)

  // 既有 POLISH-02 / OPT-E02 行与入口不得被本次挂载删改。
  for (const testid of [
    'desktop-client-diagnostics-row',
    'desktop-refresh-diagnostics-btn',
    'desktop-export-diagnostics-btn',
    'desktop-local-settings-shortcuts',
  ]) {
    assert.match(prefs, new RegExp(`data-testid="${testid}"`), `既有诊断行丢失：${testid}`)
  }
})
