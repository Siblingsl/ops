// DV2-50：设置窗收口的页面状态与竞态守卫。
// 这些断言只锁定源码里已经落地的用户可见状态/禁用条件，不替代 Electron E2E。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

test('S00 六组导航渲染每组条目数徽标，且徽标不进入可访问名称', () => {
  const host = read('../layout/DesktopSettingsHost.tsx')
  assert.match(host, /desktop-settings-group-count-\$\{group\}/)
  assert.match(host, /aria-hidden="true"[\s\S]{0,120}desktop-settings-group-count/)
  const css = read('../styles/desktop-settings.css')
  assert.match(css, /\.desktop-settings-group-count\s*\{/)
})

test('S04T02 最近调用与提示词回归都有加载/错误/空态', () => {
  const src = read('../pages/settings/Quality.tsx')
  for (const id of ['quality-calls-error', 'quality-drill-empty', 'prompt-eval-cases-error', 'prompt-eval-runs-error']) {
    assert.ok(src.includes(id), `Quality.tsx 缺少 ${id}`)
  }
  assert.match(src, /quality-drill-empty">没有调用记录/)
  assert.match(src, /role="button" tabIndex=\{0\}/)
  assert.match(src, /event\.key !== 'Enter' && event\.key !== ' '/)
  assert.match(src, /calls\.isPending/)
  assert.match(src, /cases\.isPending/)
  assert.match(src, /runs\.isPending/)
})

test('S04T05 日志加载更多失败有可重试错误条', () => {
  const src = read('../pages/settings/Logs.tsx')
  assert.match(src, /logs-load-more-error/)
  assert.match(src, /isFetchNextPageError/)
  assert.match(src, /disabled=\{q\.isLoading \|\| q\.isFetchingNextPage\}/)
  assert.match(src, /正在读取操作日志，暂不能切换筛选/)
  assert.match(src, /重试加载/)
})

test('S04T07 管理页核心查询失败进入 PageState 而非永久 PageLoading', () => {
  const src = read('../pages/settings/Admin.tsx')
  assert.match(src, /const coreError = users\.error \?\? workspaces\.error \?\? settings\.error \?\? usage\.error/)
  assert.match(src, /if \(coreError\) return <PageState/)
})

test('S04T06 回收站恢复/彻底删除在请求中禁用，避免双击重复提交', () => {
  const src = read('../pages/settings/Trash.tsx')
  assert.match(src, /busyKey/)
  assert.match(src, /disabled=\{!!busyKey\}/)
  assert.match(src, /setBusyKey\(''\)/)
})

test('S04F01 OAuth 桥不可用时显示“无法读取”并可重试', () => {
  const src = read('../pages/settings/Plugins.tsx')
  assert.match(src, /plugin-oauth-error/)
  assert.match(src, /无法读取 OAuth 状态/)
  assert.match(src, /plugin-list-loading/)
})

test('S04T01 智能体成本日期在客户端拦截非法区间', () => {
  const src = read('../pages/settings/Usage.tsx')
  assert.match(src, /开始日期不能晚于结束日期/)
  assert.match(src, /结束日期不能早于开始日期/)
  assert.match(src, /changeFrom\(e\.target\.value\)/)
  assert.match(src, /changeTo\(e\.target\.value\)/)
})

test('S04T08 来源保存失败在行内保留错误，且全站关闭时禁用开启', () => {
  const src = read('../pages/settings/Crawl.tsx')
  assert.match(src, /disabled=\{disabled && !source\.enabled\}/)
  assert.match(src, /source\.enabled \? '关闭来源' : '开启来源'/)
  assert.match(src, /crawl-source-error-\$\{source\.key\}/)
})

test('S04T03 导出页账号读取失败有行内错误与重试入口', () => {
  const src = read('../pages/settings/Export.tsx')
  assert.match(src, /export-accounts-error/)
  assert.match(src, /refetchAccounts/)
})

test('S04D01 飞书页机器人/绑定查询失败统一走 PageState 并保留空态', () => {
  const src = read('../pages/settings/Feishu.tsx')
  assert.match(src, /bots\.isPending \|\| bots\.error/)
  assert.match(src, /bindings\.isPending \|\| bindings\.error/)
  assert.match(src, /还没有飞书机器人/)
  assert.match(src, /还没有绑定会话/)
})

test('S04D02 系统任务查询失败统一走 PageState 并保留空态', () => {
  const src = read('../pages/settings/JobRuns.tsx')
  assert.match(src, /runs\.isPending \|\| runs\.error/)
  assert.match(src, /还没有任务执行记录/)
  assert.match(src, /还没有告警事件/)
})

test('S04D03 采集诊断查询失败统一走 PageState 并保留空态', () => {
  const src = read('../pages/settings/ParserDiagnostics.tsx')
  assert.match(src, /diag\.isPending \|\| diag\.error/)
  assert.match(src, /近 7 天没有失败样本/)
  assert.match(src, /还没有配方建议/)
})

test('S04T04 模板页错误/空态可恢复，保存用例有 in-flight 锁', () => {
  const prompts = read('../pages/settings/Prompts.tsx')
  assert.match(prompts, /if \(error\) return <PageState loading=\{false\} error=\{error\}/)
  assert.match(prompts, /还没有可编辑的提示词模板/)
  const quality = read('../pages/settings/Quality.tsx')
  assert.match(quality, /const \[adding, setAdding\] = useState\(false\)/)
  assert.match(quality, /data-testid="prompt-add-case" loading=\{adding\} disabled=\{adding\}/)
  assert.match(quality, /prompt-eval-cases-loading/)
  assert.match(quality, /prompt-eval-cases-empty/)
})
