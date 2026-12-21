// C-04 UC-04-1：渲染器侧硬编码防回流守卫。
// 与 server/internal/platformfmt/hardcode_allowlist_test.go 共用同一份白名单 JSON；
// 本用例只覆盖 renderer/ 源码目录，平台 ID（toutiao/wechat_mp/xhs）引用必须已归类登记。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.join(here, '..', '..')
const allowlistPath = path.join(root, 'server', 'internal', 'platformfmt', 'testdata', 'hardcode-allowlist.json')
const allowlist = JSON.parse(fs.readFileSync(allowlistPath, 'utf8'))

const scanDirs = [
  'renderer/components',
  'renderer/layout',
  'renderer/lib',
  'renderer/pages',
]
const platformRe = /toutiao|wechat_mp|xhs/
const sourceExt = new Set(['.ts', '.tsx'])
const listed = new Map(allowlist.entries.map((entry) => [entry.file, entry.category]))

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name)
    const stat = fs.statSync(full)
    if (stat.isDirectory()) walk(full, out)
    else if (sourceExt.has(path.extname(name)) && !name.endsWith('.test.mjs') && !name.endsWith('.test.cjs')) {
      out.push(full)
    }
  }
  return out
}

test('渲染器源码中的平台 ID 引用全部已登记白名单（无新增平台特判回流）', () => {
  const hits = new Set()
  for (const dir of scanDirs) {
    for (const file of walk(path.join(root, dir))) {
      const body = fs.readFileSync(file, 'utf8')
      if (platformRe.test(body)) {
        const rel = path.relative(root, file).split(path.sep).join('/')
        hits.add(rel)
      }
    }
  }

  for (const file of hits) {
    assert.ok(
      listed.has(file),
      `未登记的平台引用文件 ${file}（须归入 registry/compat/deferred 白名单，禁止新增平台特判）`
    )
  }

  for (const [file, category] of listed) {
    if (!file.startsWith('renderer/')) continue
    assert.ok(['registry', 'compat', 'deferred'].includes(category), `白名单条目 ${file} 类别非法`)
    assert.ok(fs.existsSync(path.join(root, file)), `白名单条目 ${file} 不存在，须移除`)
  }
})
