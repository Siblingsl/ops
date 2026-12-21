import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  completionBarPercent,
  formatAvgViewSec,
  formatCompletionBP,
  formatWatchSec,
  hasVideoBuckets,
  isVideoBucket,
} from '../../shared/video-review.ts'

test('formatCompletionBP：基点转百分比，空值返回「暂无」，越界收敛', () => {
  assert.equal(formatCompletionBP(null), '暂无')
  assert.equal(formatCompletionBP(undefined), '暂无')
  assert.equal(formatCompletionBP(4235), '42.35%')
  assert.equal(formatCompletionBP(10000), '100.00%')
  assert.equal(formatCompletionBP(0), '0.00%')
  assert.equal(formatCompletionBP(-50), '0.00%')
  assert.equal(formatCompletionBP(12000), '100.00%')
})

test('formatAvgViewSec：秒数转时长文案，空值返回「暂无」', () => {
  assert.equal(formatAvgViewSec(null), '暂无')
  assert.equal(formatAvgViewSec(undefined), '暂无')
  assert.equal(formatAvgViewSec(36), '36 秒')
  assert.equal(formatAvgViewSec(90), '1 分 30 秒')
  assert.equal(formatAvgViewSec(120), '2 分钟')
})

test('formatWatchSec：观看总时长按千分位展示', () => {
  assert.equal(formatWatchSec(32345), '32,345 秒')
  assert.equal(formatWatchSec(0), '0 秒')
})

test('completionBarPercent：漏斗条宽度 0..100，空值为 0', () => {
  assert.equal(completionBarPercent(null), 0)
  assert.equal(completionBarPercent(undefined), 0)
  assert.equal(completionBarPercent(4235), 42.35)
  assert.equal(completionBarPercent(10000), 100)
  assert.equal(completionBarPercent(-100), 0)
})

test('isVideoBucket / hasVideoBuckets：仅视频族进入复盘面板', () => {
  const video = { format_family: 'video', content_format: 'short_video' }
  const note = { format_family: 'note', content_format: 'image_note' }
  assert.equal(isVideoBucket(video), true)
  assert.equal(isVideoBucket(note), false)
  assert.equal(hasVideoBuckets([note]), false)
  assert.equal(hasVideoBuckets([note, video]), true)
})
