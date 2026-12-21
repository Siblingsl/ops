import assert from 'node:assert/strict'
import test from 'node:test'
import {
  copyTemplateName,
  formatPassRate,
  normalizeTags,
  recommendScore,
  tagHitCount,
} from '../lib/template-library.ts'

test('normalizeTags 去空白、去重、丢弃空标签', () => {
  assert.deepEqual(normalizeTags([' 卡片 ', '卡片', '', '清单', ' 清单']), ['卡片', '清单'])
  assert.deepEqual(normalizeTags(undefined), [])
  assert.deepEqual(normalizeTags([]), [])
})

test('tagHitCount 忽略大小写与空白统计命中', () => {
  assert.equal(tagHitCount(['卡片', '清单'], ['卡片', '职场']), 1)
  assert.equal(tagHitCount(['卡片', '清单'], ['卡片', '清单']), 2)
  assert.equal(tagHitCount(['卡片'], ['其他']), 0)
})

test('recommendScore 按标签 ×3、平台 ×2、形态 ×2 打分并给理由', () => {
  const match = recommendScore(
    { tags: ['卡片', '清单'], platform: 'wechat_mp', content_format: 'long_article' },
    ['卡片', '职场'],
    'wechat_mp',
    'long_article',
  )
  assert.equal(match.tagOverlap, 1)
  assert.equal(match.platformMatch, true)
  assert.equal(match.formatMatch, true)
  assert.equal(match.score, 1 * 3 + 2 + 2)
  assert.match(match.reasons.join('、'), /标签命中：卡片/)
  assert.ok(match.reasons.includes('平台匹配'))
  assert.ok(match.reasons.includes('形态匹配'))

  const noMatch = recommendScore(
    { tags: ['美食'], platform: 'xhs', content_format: 'image_note' },
    ['卡片', '职场'],
    'wechat_mp',
    'long_article',
  )
  assert.equal(noMatch.score, 0)
  assert.deepEqual(noMatch.reasons, [])
})

test('copyTemplateName 追加副本并截断到 20 字', () => {
  assert.equal(copyTemplateName('观点文'), '观点文 副本')
  const long = '一'.repeat(25)
  assert.equal(Array.from(copyTemplateName(long)).length, 20)
})

test('formatPassRate 无检查项返回占位，否则按百分比展示', () => {
  assert.equal(formatPassRate(0, 0), '—')
  assert.equal(formatPassRate(1, 2), '50%')
  assert.equal(formatPassRate(3, 3), '100%')
})
