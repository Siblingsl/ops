import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
const ops = read('../pages/Ops.tsx')
const board = read('../components/publish-task-board.tsx')
const xhs = read('../components/xhs-manual-fallback.tsx')
const daily = read('../pages/ops/Daily.tsx')
const dailyStats = read('../pages/ops/DailyStats.tsx')
const hot = read('../pages/ops/Hot.tsx')
const css = read('../styles/desktop-creative.css')

test('P08-1 960 断点：1050px 起单列，aside 下沉且最大 480px', () => {
  const media = css.match(/@media \(max-width: 1050px\) \{([\s\S]*?)\n\}/)
  assert.ok(media, '缺少 1050px 媒体查询')
  assert.match(media[1], /\.desktop-ops-layout \{ grid-template-columns: minmax\(0, 1fr\); \}/)
  assert.match(media[1], /\.desktop-ops-aside \{[^}]*max-width: 480px/)
})

test('P08-2 对标链接前端硬上限 5 条，且输入时截断', () => {
  assert.match(ops, /export function normalizeBenchmarkLinks\(input: string\): string\[\]/)
  assert.match(ops, /\.slice\(0, 5\)/)
  assert.match(ops, /links: normalizeBenchmarkLinks\(e\.target\.value\)/)
  assert.match(ops, /benchmark-links-limit/)
})

test('P08-3 看板按 canWrite 隐藏重试/登记/立即提交，只保留状态与打开', () => {
  assert.match(board, /canWrite = true/)
  assert.match(board, /canWrite && row\.platform === 'xhs'/)
  assert.match(board, /canWrite && \(row\.state === 'failed' \|\| row\.state === 'not_logged_in'\)/)
  assert.match(board, /canWrite && \['ready', 'queued', 'failed'/)
  assert.match(ops, /<PublishTaskBoard account=\{account\} canWrite=\{canWrite\} \/>/)
})

test('P08-4 热点“去选题池”跨页入口保留', () => {
  assert.match(hot, /\/topics\?hot=1/)
})

test('P08-5 统计 total=0 仍保留表头并给零值提示', () => {
  assert.match(dailyStats, /<thead>/)
  assert.match(dailyStats, /!q\.data\.total/)
  assert.match(dailyStats, /还没有推荐记录/)
})

test('P08-6 E-05：版本历史按 next_cursor 分页，有更早版本时显示「加载更早版本」', () => {
  assert.match(ops, /加载更早版本/)
  assert.match(ops, /strategy-load-earlier/)
  assert.match(ops, /\/strategy\?cursor=/)
})

test('P08-7 小红书人工包复制后出现“去登记已发布”', () => {
  assert.match(xhs, /setCopied\(true\)/)
  assert.match(xhs, /xhs-fallback-register/)
  assert.match(xhs, /onRegister/)
  assert.match(board, /onRegister=\{\(\) => setAdoptOpenId\(row\.id\)\}/)
})

test('P08-8 已采用项“开始写”统一走 H-01，不再直接 start', () => {
  assert.match(daily, /x\.action==='adopted'&&edit&&<Button[^>]*onClick=\{\(\)=>\{setChosen\(\{idx,item:\{\.\.\.x\},start:true\}\)/)
  assert.doesNotMatch(daily, /x\.action==='adopted'&&edit&&<Button[^>]*onClick=\{\(\)=>action\(idx,'start'\)\}/)
})

test('P08-9 版本历史默认选中 v1', () => {
  assert.match(ops, /version\.version === 1/)
  assert.match(ops, /data-testid="strategy-version-summary"/)
})

test('P08-10 采用槽位角度可空，确认只要求标题', () => {
  assert.match(ops, /disabled=\{!!busy \|\| !title\.trim\(\)\}/)
  assert.doesNotMatch(ops, /disabled=\{!!busy \|\| !title\.trim\(\) \|\| !angle\.trim\(\)\}/)
})