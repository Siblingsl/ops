import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

// E-01（docs/46 §6.5 UE-01-1）：作品列表（worksQ，retry:false）读取失败时，
// 图片库筛选下拉附近必须显式展示黄色 Notice 与重试按钮，不能把失败静默当成功；
// 深链 ?work= 兜底保留，但 UI 明示当前仅显示已加载的作品。
// 本文件为静态源断言；真实 500 → 提示 → 重试恢复链路由 E2E spec 覆盖。

const here = path.dirname(fileURLToPath(import.meta.url))
const rendererRoot = path.resolve(here, '..')

function read(relative) {
  // 工作区是 CRLF；断言跨行匹配前统一成 LF。
  return fs.readFileSync(path.join(rendererRoot, relative), 'utf8').replace(/\r\n/g, '\n')
}

const source = read('pages/Images.tsx')

test('E-01 Notice 组件从既有 ui 入口引入，未新增公共组件', () => {
  assert.match(source, /import \{[^}]*Notice[^}]*\} from '@\/components\/ui'/)
  assert.equal(/\bfetch\(|\beval\(/.test(source), false, '不得绕过既有 api 封装直接 fetch/eval')
})

test('E-01 错误分支以 worksQ.isError 为条件，渲染 gamboge 提示条', () => {
  assert.match(source, /\{worksQ\.isError && \(\s*\n\s*<Notice tone="gamboge" role="alert" data-testid="works-error-notice"/)
  assert.match(source, /作品列表读取失败，当前仅显示已加载的作品/)
  // 深链兜底保留，但 UI 明示 ?work= 直达作品也来自当前已加载图片。
  assert.match(source, /含链接直达的 \?work= 作品/)
})

test('E-01 重试按钮调用 worksQ.refetch()，加载态绑定 isFetching', () => {
  assert.match(source, /<Button size="sm" variant="outline" loading=\{worksQ\.isFetching\} onClick=\{\(\) => void worksQ\.refetch\(\)\}\>重试<\/Button>/)
})

test('E-01 既有图库兜底（含深链 ?work= 作品）保持不变，worksQ 仍 retry:false', () => {
  assert.match(source, /for \(const a of q\.data \?\? \[\]\) if \(!m\.has\(a\.work_id\)\) m\.set\(a\.work_id, a\.work_title \|\| '未命名'\)/)
  assert.match(source, /retry: false,/)
  // 1200 篇截断提示归 DV2-96，不在本任务范围；既有实现不得被删除。
  assert.match(source, /data-testid="work-options-truncated"/)
})
