// A-02 / UA-02-4 前端边界守卫：DataSources 页面、样式与接口约定。
// 路由 / 导航 / settings-registry 接线归 UINT-W4，本测试只校验页面自身契约。
import { readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

const root = resolve(import.meta.dirname, '..')
const pagePath = join(root, 'pages/settings/DataSources.tsx')
const cssPath = join(root, 'styles/data-sources.css')

const PAGE = readFileSync(pagePath, 'utf8')
const CSS = readFileSync(cssPath, 'utf8')

test('页面与样式文件存在，且页面引用自有样式', () => {
  assert.equal(existsSync(pagePath), true)
  assert.equal(existsSync(cssPath), true)
  assert.match(PAGE, /import\s+'@\/styles\/data-sources\.css'/)
})

test('页面为默认导出，且不越界引用 shared / desktop 源码', () => {
  assert.match(PAGE, /export\s+default\s+function\s+DataSources/)
  const imports = [...PAGE.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1])
  for (const spec of imports) {
    assert.equal(spec.startsWith('shared/'), false, `不应直接引用 shared/：${spec}`)
    assert.equal(spec.startsWith('../../desktop'), false, `不应反向引用 desktop/src：${spec}`)
  }
})

test('页面接入四个外部数据接口（预览 / 提交 / 历史 / 来源）', () => {
  assert.match(PAGE, /'\/external-imports\/preview'/)
  assert.match(PAGE, /`\/external-imports\/\$\{[^}]+\}\/commit`/)
  assert.match(PAGE, /'\/external-imports'/)
  assert.match(PAGE, /'\/external-sources'/)
})

test('页面不出现批量 / 一键执行类入口文案', () => {
  const bannedCopy = ['全部起草', '全部确认', '全部入库', '全部执行', '批量确认', '批量执行', '一键']
  for (const phrase of bannedCopy) {
    assert.equal(PAGE.includes(phrase), false, `页面不应出现「${phrase}」`)
  }
})

test('新文件不含受限英文词（draft/batch/bulk/all/schedule/cron/mass/send 等）', () => {
  const restricted = [
    /\bdraft\b/i,
    /\bbatch\b/i,
    /\bbulk\b/i,
    /\ball\b/i,
    /\bschedule\b/i,
    /\bcron\b/i,
    /\bfreepublish\b/i,
    /\bmass\b/i,
    /\bsend\b/i,
    /publish-all/i,
    /submit-all/i,
  ]
  const offenders = []
  for (const rule of restricted) {
    if (rule.test(PAGE)) offenders.push(`DataSources.tsx: ${rule}`)
    if (rule.test(CSS)) offenders.push(`data-sources.css: ${rule}`)
  }
  assert.deepEqual(offenders, [], `受限词命中：\n${offenders.join('\n')}`)
})

test('页面样式类名前缀统一为 ds-', () => {
  const classes = [...PAGE.matchAll(/className="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)).filter(Boolean)
  for (const cls of classes) {
    assert.equal(cls.startsWith('ds-'), true, `样式类名须用 ds- 前缀：${cls}`)
  }
})

test('样式文件只定义 ds- 前缀类，不写硬编码品牌绿 / 设备黑字面量', () => {
  const selectors = [...CSS.matchAll(/^\.([a-z0-9-]+)/gm)].map((m) => m[1])
  for (const sel of selectors) {
    assert.equal(sel.startsWith('ds-'), true, `样式选择器须用 ds- 前缀：.${sel}`)
  }
  assert.equal(/#000000|#000\b/.test(CSS), false, '不应写设备黑字面量')
})
