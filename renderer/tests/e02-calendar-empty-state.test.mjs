import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// E-02（docs/46 §6 E-02 UE-02-1）：P05 日历无账号空态。
// 守卫：
// 1) 复用既有 Empty 组件（@/components/ui），不新增公共组件、不直连 fetch；
// 2) 仅在账号列表已加载、非错误态、工作区信息就绪且账号为空时渲染空态；
// 3) 文案与「去添加账号」入口走 SPA 路由跳转 /settings/accounts；
// 4) 空态分支不挂载月网格交互；加载中 / 错误态保持既有行为。
// 本文件为静态源断言；真实空态 → 跳转链路由 p05-calendar.spec.ts E2E 覆盖。

const here = path.dirname(fileURLToPath(import.meta.url))
const rendererRoot = path.resolve(here, '..')

function read(relative) {
  return fs.readFileSync(path.join(rendererRoot, relative), 'utf8').replace(/\r\n/g, '\n')
}

const source = read('pages/Calendar.tsx')

test('E-02 Empty 组件从既有 ui 入口引入，未新增公共组件', () => {
  assert.match(source, /import \{[^}]*\bEmpty\b[^}]*\} from '@\/components\/ui'/)
  assert.equal(/\bfetch\(|\beval\(/.test(source), false, '不得绕过既有 api 封装直接 fetch/eval')
})

test('E-02 空态条件：账号为空且非加载、非错误、me 就绪', () => {
  assert.match(source, /const showEmptyAccounts = \(accounts \?\? \[\]\)\.length === 0 && !accountsQ\.isLoading && !accountsQ\.isError && Boolean\(me\)/)
})

test('E-02 空态文案与去添加账号入口走 SPA 路由', () => {
  assert.match(source, /还没有可用账号，添加账号后即可安排内容日历/)
  assert.match(source, /<Link to="\/settings\/accounts"><Button size="sm">去添加账号<\/Button><\/Link>/)
})

test('E-02 空态分支不挂载月网格交互，加载/错误既有分支保留', () => {
  const emptyBlock = source.match(/if \(showEmptyAccounts\) return \([\s\S]*?\n    \)/)
  assert.ok(emptyBlock, '缺少 showEmptyAccounts 空态返回分支')
  assert.equal(emptyBlock[0].includes('desktop-calendar-month-grid'), false, '空态分支不得渲染月网格')
  assert.equal(emptyBlock[0].includes('desktop-calendar-toolbar'), false, '空态分支不得渲染日历工具栏')

  // 既有错误态 PageState / 重试与主分支网格 testid 不得被删除。
  assert.match(source, /data-testid="desktop-calendar-month-grid"/)
  assert.match(source, /data-testid="desktop-calendar-toolbar"/)
  assert.match(source, /<PageState loading=\{false\}/)
  assert.match(source, /return <PageLoading \/>/)
})
