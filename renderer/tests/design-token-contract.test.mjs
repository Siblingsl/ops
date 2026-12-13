import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'

const cssUrl = new URL('../styles/desktop-creative.css', import.meta.url)
const css = readFileSync(cssUrl, 'utf8')
const pagesDir = new URL('../../docs/design/desktop-v2/pages/', import.meta.url)

const SELECTOR = {
  light: ":root[data-presentation='ops-creative-desktop']",
  dark: ":root[data-presentation='ops-creative-desktop'][data-theme='dark']",
  atelier: ":root[data-presentation='ops-creative-desktop'][data-theme='light'][data-palette='atelier']",
}

function block(selector) {
  const start = css.indexOf(`${selector} {`)
  assert.ok(start >= 0, `缺少主题块：${selector}`)
  const open = css.indexOf('{', start)
  const end = css.indexOf('\n}', open)
  assert.ok(end > open, `主题块未闭合：${selector}`)
  return css.slice(open + 1, end)
}

function defsIn(text) {
  const out = new Map()
  for (const m of text.matchAll(/(--ops-[a-z0-9-]+)\s*:\s*([^;]+);/g)) out.set(m[1], m[2].trim())
  return out
}

/** 45 页设计库引用、且属于生产共享层的 --ops-* 变量（页面私有变量见 PAGE_PRIVATE）。 */
const SHARED_TOKENS = [
  '--ops-accent',
  '--ops-accent-ink',
  '--ops-accent-soft',
  '--ops-border',
  '--ops-canvas',
  '--ops-confirm',
  '--ops-confirm-soft',
  '--ops-danger',
  '--ops-danger-soft',
  '--ops-gamboge',
  '--ops-gamboge-border',
  '--ops-gamboge-soft',
  '--ops-hero',
  '--ops-ink',
  '--ops-lavender',
  '--ops-line',
  '--ops-muted',
  '--ops-peach',
  '--ops-primary',
  '--ops-rail',
  '--ops-shadow-card',
  '--ops-shadow-pop',
  '--ops-shadow-window',
  '--ops-soft',
  '--ops-soft-text',
  '--ops-subtle',
  '--ops-success',
  '--ops-success-soft',
  '--ops-surface',
  '--ops-text',
  '--ops-warn',
  '--ops-warn-soft',
  '--ops-warn-text',
]

/** 仅在设计页内部声明、生产公共层不提供的页面私有变量。 */
const PAGE_PRIVATE = ['--ops-ballast-bg', '--ops-ballast-fg']

/** 设计还原度核查点名的缺口变量：必须三套主题都能解析到定义。 */
const AUDIT_NAMED = [
  '--ops-shadow-card',
  '--ops-shadow-pop',
  '--ops-shadow-shell',
  '--ops-soft-text',
  '--ops-primary-fg',
  '--ops-wechat-bg',
  '--ops-wechat-fg',
  '--ops-xhs-bg',
  '--ops-xhs-fg',
  '--ops-gamboge',
  '--ops-gamboge-soft',
  '--ops-gamboge-border',
  '--ops-border-strong',
  '--ops-radius-sm',
]

test('核查点名的共享 Token 在浅色/深色/暖陶三套主题均有定义', () => {
  for (const [theme, selector] of Object.entries(SELECTOR)) {
    const defs = defsIn(block(selector))
    for (const token of AUDIT_NAMED) {
      assert.ok(defs.has(token), `${theme} 缺少点名变量 ${token}`)
      assert.ok(defs.get(token).length > 0, `${theme} 的 ${token} 值为空`)
    }
  }
})

test('共享 --ops Token 在浅色/深色/暖陶三套主题均有定义', () => {
  for (const [theme, selector] of Object.entries(SELECTOR)) {
    const defs = defsIn(block(selector))
    for (const token of SHARED_TOKENS) {
      assert.ok(defs.has(token), `${theme} 缺少 ${token} 定义`)
      assert.ok(defs.get(token).length > 0, `${theme} 的 ${token} 值为空`)
    }
  }
})

test('设计库引用不超出共享清单与页面私有白名单', () => {
  if (!existsSync(pagesDir)) return
  const allowed = new Set([...SHARED_TOKENS, ...PAGE_PRIVATE])
  const files = readdirSync(pagesDir).filter((name) => name.endsWith('.md'))
  assert.ok(files.length >= 45, `设计页数量异常：${files.length}`)

  const missing = new Set()
  for (const name of files) {
    const text = readFileSync(new URL(name, pagesDir), 'utf8')
    for (const m of text.matchAll(/--ops-[a-z0-9-]+/g)) {
      const token = m[0]
      // 文档里被截断的示例（如 `--ops-shadow-`）不作为变量名。
      if (token.endsWith('-')) continue
      if (!allowed.has(token)) missing.add(token)
    }
  }
  assert.deepEqual([...missing].sort(), [], `设计库新增了未入清单的共享变量：${[...missing].join(', ')}`)
})

test('共享别名不覆盖既有 --shadow-card / --shadow-pop 原值', () => {
  const defs = defsIn(block(SELECTOR.light))
  assert.match(defs.get('--ops-shadow-card'), /^var\(--shadow-card\)$/)
  assert.match(defs.get('--ops-shadow-pop'), /^var\(--shadow-pop\)$/)
  assert.match(defs.get('--ops-soft-text'), /^var\(--ops-muted\)$/)
})
