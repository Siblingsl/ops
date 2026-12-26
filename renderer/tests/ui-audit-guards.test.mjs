// UI 设计审计回归守卫（docs/51 · P0/P2）：
// 1) 禁止再新增任意字号 text-[Npx]、任意圆角 rounded-*[Npx]、字距 tracking-[...]；
// 2) 样式表字号只允许 6 档：12 / 13 / 14 / 16 / 22 / 28，且全局下限 12px；
// 3) 样式表字重只允许 400 / 500 / 600 / 700；
// 4) 品牌主盘对齐用户指定的原桌面蓝色盘（accent #265CE8 / primary #182238 / confirm #C5791E），不再回落到黛青 #2F5D62；
// 5) 源码不再出现数值型任意字号（含缺 px 的 text-[11.5]）与任意字重 font-[N]；
// 6) 样式表不再使用衬线字族 var(--font-serif)，也不再保留对已删除 text-[Npx] 类名的 [class~='text-[' 死选择器。
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const SKIP_DIRS = new Set(['node_modules', 'dist', 'tests', 'e2e', 'scripts', '.tmp', '.tmp-audit', '.tmp-patch-repro', 'patches', 'walkthrough', 'test-results'])

function walk(dir, filter, out = []) {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue
    const full = join(dir, name)
    const st = statSync(full)
    if (st.isDirectory()) walk(full, filter, out)
    else if (filter(name)) out.push(full)
  }
  return out
}

const sourceFiles = ['pages', 'components', 'layout', 'lib']
  .flatMap((dir) => walk(join(root, dir), (name) => /\.(tsx|ts)$/.test(name)))
const cssFiles = [join(root, 'styles.css'), ...walk(join(root, 'styles'), (name) => name.endsWith('.css'))]

test('UI-AUDIT T3：源码不再出现任意字号 text-[Npx]、任意圆角 rounded-[Npx]、任意字距 tracking-[...]', () => {
  const bad = []
  for (const file of sourceFiles) {
    const rel = file.slice(root.length).replaceAll('\\', '/')
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(/(?<![\w-])text-\[\d+(?:\.\d+)?px\]/g)) bad.push(`${rel}: ${m[0]}`)
    for (const m of text.matchAll(/(?<![\w-])rounded(?:-[a-z]+)?-\[\d+(?:\.\d+)?px\]/g)) bad.push(`${rel}: ${m[0]}`)
    for (const m of text.matchAll(/(?<![\w-])tracking-\[[^\]]+\]/g)) bad.push(`${rel}: ${m[0]}`)
  }
  assert.deepEqual(bad.slice(0, 20), [], `仍有任意值类名：\n${bad.slice(0, 20).join('\n')}`)
})

test('UI-AUDIT T3/T4：样式表字号只允许 6 档（12/13/14/16/22/28）且不低于 12px', () => {
  const allowed = new Set([12, 13, 14, 16, 22, 28])
  const bad = []
  for (const file of cssFiles) {
    const rel = file.slice(root.length).replaceAll('\\', '/')
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(/font-size:\s*([0-9.]+)px/g)) {
      const size = Number(m[1])
      if (!allowed.has(size)) bad.push(`${rel}: ${m[0]}`)
    }
  }
  assert.deepEqual(bad, [], `字号超出 6 档基线：\n${bad.join('\n')}`)
})

test('UI-AUDIT T5：样式表字重收敛为 400/500/600/700，不含中间字重', () => {
  const allowed = new Set([400, 500, 600, 700])
  const bad = []
  for (const file of cssFiles) {
    const rel = file.slice(root.length).replaceAll('\\', '/')
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(/font-weight:\s*(\d+)/g)) {
      if (!allowed.has(Number(m[1]))) bad.push(`${rel}: ${m[0]}`)
    }
  }
  assert.deepEqual(bad, [], `字重超出 400/500/600/700：\n${bad.join('\n')}`)
})

test('UI-AUDIT C1：品牌主盘为原桌面蓝色盘（#265CE8 / #182238 / #C5791E），不再回落到黛青 #2F5D62', () => {
  const creative = readFileSync(join(root, 'styles/desktop-creative.css'), 'utf8')
  assert.doesNotMatch(creative, /--ops-accent:\s*#2F5D62;/i, 'desktop-creative.css 的 --ops-accent 不应再是黛青 #2F5D62')
  assert.doesNotMatch(creative, /--ops-primary:\s*#2F5D62;/i, 'desktop-creative.css 的 --ops-primary 不应再是黛青 #2F5D62')
  assert.match(creative, /--ops-accent:\s*#265CE8;/)
  assert.match(creative, /--ops-primary:\s*#182238;/)
  assert.match(creative, /--ops-confirm:\s*#C5791E;/)
  assert.match(creative, /--ops-canvas:\s*#F8FAFD;/)
  // 浏览器形态（无 data-presentation）也能解析基础品牌 Token。
  assert.match(creative, /^:root \{/m, ':root 缺少全形态共享的 --ops-* 基础 Token 块')
})

test('UI-AUDIT T3b：源码不再出现任何数值型任意字号（含缺 px 的 text-[11.5]）', () => {
  const bad = []
  for (const file of sourceFiles) {
    const rel = file.slice(root.length).replaceAll('\\', '/')
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(/(?<![\w-])text-\[\d[^\]]*\]/g)) bad.push(`${rel}: ${m[0]}`)
  }
  assert.deepEqual(bad.slice(0, 20), [], `仍有数值型任意字号：\n${bad.slice(0, 20).join('\n')}`)
})

test('UI-AUDIT T5b：源码不再出现任意字重 font-[N]', () => {
  const bad = []
  for (const file of sourceFiles) {
    const rel = file.slice(root.length).replaceAll('\\', '/')
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(/(?<![\w-])font-\[\d[^\]]*\]/g)) bad.push(`${rel}: ${m[0]}`)
  }
  assert.deepEqual(bad.slice(0, 20), [], `仍有任意字重：\n${bad.slice(0, 20).join('\n')}`)
})

test('UI-AUDIT T1b：样式表不再使用衬线字族 var(--font-serif)', () => {
  const bad = []
  for (const file of cssFiles) {
    const rel = file.slice(root.length).replaceAll('\\', '/')
    const text = readFileSync(file, 'utf8')
    for (const m of text.matchAll(/var\(--font-serif[^)]*\)/g)) bad.push(`${rel}: ${m[0]}`)
  }
  assert.deepEqual(bad.slice(0, 20), [], `仍有衬线字族引用：\n${bad.slice(0, 20).join('\n')}`)
})

test('UI-AUDIT A5b：样式表不再保留对已删除 text-[Npx] 类名的 [class~=\'text-[\' 死选择器', () => {
  const bad = []
  for (const file of cssFiles) {
    const rel = file.slice(root.length).replaceAll('\\', '/')
    const text = readFileSync(file, 'utf8')
    text.split('\n').forEach((line, i) => {
      if (line.includes("[class~='text-[")) bad.push(`${rel}:${i + 1}: ${line.trim()}`)
    })
  }
  assert.deepEqual(bad, [], `仍有死掉的 [class~='text-[' 选择器：\n${bad.join('\n')}`)
})

test('UI-AUDIT I4：样式表动效曲线只剩一条 --ease-standard 定义', () => {
  const bad = []
  for (const file of cssFiles) {
    const rel = file.slice(root.length).replaceAll('\\', '/')
    const text = readFileSync(file, 'utf8')
    text.split('\n').forEach((line, i) => {
      if (line.includes('cubic-bezier(') && !line.includes('--ease-standard')) bad.push(`${rel}:${i + 1}: ${line.trim()}`)
    })
  }
  assert.deepEqual(bad, [], `仍有未收敛的动效曲线：\n${bad.join('\n')}`)
})