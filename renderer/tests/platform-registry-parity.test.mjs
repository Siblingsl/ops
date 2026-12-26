import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  PLATFORM_REGISTRY,
  availablePlatforms,
  platformDescriptor,
  platformFormats,
  formatDef,
  formatLabelOf,
  formatFamilyOf,
  deriveTargets,
  defaultFormat,
} from '../../shared/platform-registry.ts'

// D-232：shared/platform-registry.ts 是 Go 注册表黄金文件的生成物，禁止手抄漂移。
const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..', '..')
const goldenPath = path.join(repoRoot, 'server', 'internal', 'platformfmt', 'testdata', 'registry.golden.json')
const generatedPath = path.join(repoRoot, 'shared', 'platform-registry.ts')
const golden = JSON.parse(fs.readFileSync(goldenPath, 'utf8'))

test('shared/platform-registry.ts 与黄金 JSON 逐字段一致', () => {
  assert.deepEqual(PLATFORM_REGISTRY, golden)
  const source = fs.readFileSync(generatedPath, 'utf8')
  assert.match(source, /^\/\/ AUTO-GENERATED FROM server\/internal\/platformfmt\/registry\.go — DO NOT EDIT\./)
  assert.equal(PLATFORM_REGISTRY.length, 6)
  assert.equal(PLATFORM_REGISTRY.reduce((sum, p) => sum + p.formats.length, 0), 23)
})

test('平台与形态数量、状态分布符合规格', () => {
  const available = availablePlatforms()
  // D-261：B站/视频号开放后 available 平台 3 -> 5，可用形态 13 -> 17。
  assert.equal(available.length, 5)
  const availableFormatCounts = Object.fromEntries(available.map((p) => [p.key, platformFormats(p.key).length]))
  assert.deepEqual(availableFormatCounts, { wechat_mp: 6, xhs: 5, toutiao: 2, wechat_channels: 2, bilibili: 2 })
  assert.equal(available.reduce((sum, p) => sum + platformFormats(p.key).length, 0), 17)
  const planned = PLATFORM_REGISTRY.filter((p) => p.status === 'planned')
  assert.equal(planned.length, 1)
  assert.equal(planned.reduce((sum, p) => sum + p.formats.length, 0), 3)
  assert.equal(platformFormats('wechat_channels').length, 2)
  assert.equal(platformFormats('wechat_channels', true).length, 3)
})

test('注册表查询函数行为符合共享层契约', () => {
  assert.equal(platformDescriptor('toutiao')?.label, '今日头条')
  assert.equal(platformDescriptor('unknown'), undefined)
  assert.equal(formatDef('toutiao', 'long_article')?.label, '文章')
  assert.equal(formatDef('toutiao', 'bogus'), undefined)
  assert.equal(formatLabelOf('toutiao', 'long_article'), '文章')
  assert.equal(formatLabelOf('toutiao', 'bogus'), 'bogus')
  assert.equal(formatFamilyOf('xhs', 'image_note'), 'note')
  assert.equal(formatFamilyOf('xhs', 'bogus'), '')
  // D-05：原派生目标必须仍在（不删弱原语义）；允许注册表追加跨平台/视频派生目标（含 planned 只读建议）。
  const mpTargets = deriveTargets('wechat_mp', 'long_article')
  for (const want of [
    { platform: 'xhs', format: 'image_note', label: '图文笔记' },
    { platform: 'toutiao', format: 'long_article', label: '文章' },
    { platform: 'toutiao', format: 'micro_post', label: '微头条' },
  ]) {
    assert.ok(mpTargets.some((t) => t.platform === want.platform && t.format === want.format && t.label === want.label))
  }
  assert.deepEqual(deriveTargets('wechat_mp', 'qa_article'), [])
  assert.equal(defaultFormat('xhs'), 'image_note')
  // D-261：B站 available 后有默认形态 long_video；仍为 planned 的 youtube 无默认形态。
  assert.equal(defaultFormat('bilibili'), 'long_video')
  assert.equal(defaultFormat('wechat_channels'), 'short_video')
  assert.equal(defaultFormat('youtube'), '')
})
