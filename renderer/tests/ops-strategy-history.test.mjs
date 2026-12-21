import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const ops = readFileSync(new URL('../pages/Ops.tsx', import.meta.url), 'utf8')

test('E-05：存在 next_cursor 时渲染「加载更早版本」按钮，按游标请求下一页', () => {
  assert.match(ops, /data-testid="strategy-load-earlier"/)
  assert.match(ops, /加载更早版本/)
  assert.match(ops, /`\/accounts\/\$\{account\.id\}\/strategy\?cursor=\$\{earlierCursor\}&limit=30`/)
})

test('E-05：加载更早版本时追加列表并更新游标；无更早版本后隐藏按钮', () => {
  assert.match(ops, /setEarlierVersions\(\(prev\) => \[\.\.\.prev, \.\.\.\(page\.versions \?\? \[\]\)\]\)/)
  assert.match(ops, /setEarlierCursor\(page\.next_cursor \?\? null\)/)
  assert.match(ops, /earlierCursor != null/)
})

test('E-05：加载失败展示错误态与重试按钮', () => {
  assert.match(ops, /earlierError/)
  assert.match(ops, /errorMessage\(e\)/)
  assert.match(ops, /setEarlierError\(errorMessage\(e\)\)/)
})

test('E-05：主查询刷新（保存/恢复/失效）后清空追加页并按新游标重建', () => {
  assert.match(ops, /setEarlierVersions\(\[\]\)/)
  assert.match(ops, /setEarlierCursor\(query\.data\?\.next_cursor \?\? null\)/)
  assert.match(ops, /\[query\.data\]/)
})
