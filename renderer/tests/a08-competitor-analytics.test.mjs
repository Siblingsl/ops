// A-08 / UA-08-5 前端边界守卫：竞品分析页面、样式与接口约定。
// 路由 / 导航 / settings-registry 接线归 UINT-W5，本测试只校验页面自身契约。
import { readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import test from 'node:test'
import assert from 'node:assert/strict'

const root = resolve(import.meta.dirname, '..')
const pageFiles = [
  'pages/CompetitorPage.tsx',
  'pages/CompetitorAccountsPanel.tsx',
  'pages/CompetitorInsightsPanel.tsx',
  'pages/CompetitorTrendChart.tsx',
  'pages/CompetitorTypes.ts',
]
const cssPath = join(root, 'styles/competitor-analytics.css')

const PAGES = Object.fromEntries(pageFiles.map((file) => [file, readFileSync(join(root, file), 'utf8')]))
const CSS = readFileSync(cssPath, 'utf8')
const ALL = Object.values(PAGES).join('\n')

test('页面与样式文件存在，且入口页面引用自有样式', () => {
  for (const file of pageFiles) {
    assert.equal(existsSync(join(root, file)), true, `缺少 ${file}`)
  }
  assert.equal(existsSync(cssPath), true)
  assert.match(PAGES['pages/CompetitorPage.tsx'], /import\s+'@\/styles\/competitor-analytics\.css'/)
})

test('入口页面为默认导出，且不越界引用 shared / desktop 源码', () => {
  assert.match(PAGES['pages/CompetitorPage.tsx'], /export\s+default\s+function\s+CompetitorPage/)
  for (const [file, source] of Object.entries(PAGES)) {
    const imports = [...source.matchAll(/from\s+'([^']+)'/g)].map((m) => m[1])
    for (const spec of imports) {
      assert.equal(spec.startsWith('shared/'), false, `${file} 不应直接引用 shared/：${spec}`)
      assert.equal(spec.startsWith('../../desktop'), false, `${file} 不应反向引用 desktop/src：${spec}`)
    }
  }
})

test('页面接入竞品分析接口（账号 / 订阅 / 快照 / 榜单 / 对比 / 趋势 / 机会 / 导出）', () => {
  assert.match(ALL, /['"`]\/competitors\/accounts/)
  assert.match(ALL, /['"`]\/competitors\/watches/)
  assert.match(ALL, /['"`]\/competitors\/snapshots\/refresh/)
  assert.match(ALL, /['"`]\/competitors\/ranking/)
  assert.match(ALL, /['"`]\/competitors\/compare/)
  assert.match(ALL, /`\/competitors\/\$\{[^}]+\}\/trends/)
  assert.match(ALL, /['"`]\/competitors\/opportunities/)
  assert.match(ALL, /['"`]\/competitors\/export\.csv/)
})

test('页面不出现批量 / 一键执行类入口文案', () => {
  const bannedCopy = ['全部起草', '全部确认', '全部入库', '全部执行', '批量确认', '批量执行', '一键']
  for (const phrase of bannedCopy) {
    assert.equal(ALL.includes(phrase), false, `页面不应出现「${phrase}」`)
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
  for (const [file, source] of Object.entries(PAGES)) {
    for (const rule of restricted) {
      if (rule.test(source)) offenders.push(`${file}: ${rule}`)
    }
  }
  for (const rule of restricted) {
    if (rule.test(CSS)) offenders.push(`competitor-analytics.css: ${rule}`)
  }
  assert.deepEqual(offenders, [], `受限词命中：\n${offenders.join('\n')}`)
})

test('页面样式类名前缀统一为 cmp-', () => {
  for (const [file, source] of Object.entries(PAGES)) {
    const classes = [...source.matchAll(/className="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)).filter(Boolean)
    for (const cls of classes) {
      assert.equal(cls.startsWith('cmp-'), true, `${file} 样式类须用 cmp- 前缀：${cls}`)
    }
  }
})

test('样式文件只定义 cmp- 前缀类，不写硬编码品牌绿 / 设备黑字面量', () => {
  const selectors = [...CSS.matchAll(/^\.([a-z0-9-]+)/gm)].map((m) => m[1])
  for (const sel of selectors) {
    assert.equal(sel.startsWith('cmp-'), true, `样式选择器须用 cmp- 前缀：.${sel}`)
  }
  assert.equal(/#000000|#000\b/.test(CSS), false, '不应写设备黑字面量')
})

test('页面标注「仅基于已导入数据」合规口径，且选题机会为只读建议', () => {
  assert.match(ALL, /已导入\/已授权来源|已导入报表|已导入事实/)
  assert.match(ALL, /只读建议|不直接入库|不批量执行/)
})
