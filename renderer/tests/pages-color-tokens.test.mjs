import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../pages/', import.meta.url))

function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) {
      walk(full, out)
    } else if (/\.(tsx|ts)$/.test(name)) {
      out.push(full)
    }
  }
  return out
}

// 允许保留十六进制的文件及原因；其余页面里的颜色必须落在 CSS 自定义属性定义行（Token）。
const ALLOW = new Map([
  ['Calendar.tsx', '账号识别色板 ACCOUNT_COLORS：色相约束由 p05-calendar-palette.test.mjs 固化'],
  ['benchmark-tab.tsx', 'P09 图表色（网格/折线/空心点），按任务口径图表色不动'],
  ['profile-palette.ts', '账号视觉 DNA 默认内容色：写入作品内容数据，非 UI Token'],
])

// 平台品牌色只允许出现在样式 Token 定义处（desktop-creative.css），页面必须走 var()。
const BRAND_HEX = ['#07C160', '#FF2442', '#C9161D']

test('页面硬编码色必须收敛到 Token 定义行', () => {
  const violations = []
  for (const file of walk(root)) {
    const rel = file.slice(root.length).replaceAll('\\', '/')
    const base = rel.split('/').pop()
    if (rel === 'work/cx-visual-cards-render.ts') continue
    if (ALLOW.has(base)) continue
    const lines = readFileSync(file, 'utf8').split('\n')
    lines.forEach((line, i) => {
      const hexes = line.match(/#[0-9a-fA-F]{3,8}(?![0-9a-zA-Z_-])/g)
      if (!hexes) return
      // 定义行形如 `--x: #hex` 或 `--x: linear-gradient(... #hex ...)`。
      if (/--[a-z0-9-]+\s*:\s*[^;]*#[0-9a-fA-F]{3,8}/.test(line)) return
      violations.push(`${rel}:${i + 1}: ${line.trim().slice(0, 120)}`)
    })
  }
  assert.deepEqual(violations, [], `以下页面仍在使用裸十六进制色：\n${violations.join('\n')}`)
})

test('页面私有 Token 不得自引用（--x: var(--x) 会整条失效）', () => {
  const bad = []
  for (const file of walk(root)) {
    const rel = file.slice(root.length).replaceAll('\\', '/')
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      const m = line.match(/^\s*--([a-z0-9-]+)\s*:\s*var\(--([a-z0-9-]+)\)\s*;/)
      if (m && m[1] === m[2]) bad.push(`${rel}:${i + 1}: ${line.trim()}`)
    })
  }
  assert.deepEqual(bad, [], `以下自定义属性定义成了自引用：\n${bad.join('\n')}`)
})

test('平台品牌色不在页面内硬编码', () => {
  const hits = []
  for (const file of walk(root)) {
    const rel = file.slice(root.length).replaceAll('\\', '/')
    const text = readFileSync(file, 'utf8')
    for (const hex of BRAND_HEX) {
      if (text.toUpperCase().includes(hex)) hits.push(`${rel}: ${hex}`)
    }
  }
  assert.deepEqual(hits, [], `品牌色应走全局 --ops-wechat/xhs/toutiao Token：\n${hits.join('\n')}`)
})
