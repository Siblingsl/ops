// 设计库 45 页 827 处引用 --ops-accent-ink；生产必须先提供语义 alias，
// 防止开发落地时 Token 未定义、强调文字掉色。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

const root = process.cwd()
const css = readFileSync(join(root, 'styles/desktop-creative.css'), 'utf8')

test('desktop-creative.css：浅色与深色 :root 都提供 --ops-accent-ink 语义 alias', () => {
  const hits = css.match(/--ops-accent-ink:\s*var\(--ops-accent\);/g) ?? []
  assert.equal(hits.length, 2)
})

test('--ops-accent-ink 不得写成固定色值或与 --ops-accent 脱钩', () => {
  assert.doesNotMatch(css, /--ops-accent-ink:\s*(?:#|rgb|hsl)/)
})
