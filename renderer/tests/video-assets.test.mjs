import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  aspectRatioKey,
  coverSafeArea,
  validateBeats,
  parseSrt,
} from '../../shared/video-assets.ts'

test('aspectRatioKey 识别常见封面/视频比例', () => {
  assert.equal(aspectRatioKey(1080, 1920), '9:16')
  assert.equal(aspectRatioKey(1080, 1440), '3:4')
  assert.equal(aspectRatioKey(1280, 720), '16:9')
  assert.equal(aspectRatioKey(800, 600), '4:3')
  assert.equal(aspectRatioKey(500, 300), 'unknown')
  assert.equal(aspectRatioKey(null, null), 'unknown')
})

test('coverSafeArea 双封面安全区矩形与遮挡带落在归一化范围内', () => {
  for (const ratio of ['3:4', '16:9']) {
    const area = coverSafeArea(ratio)
    assert.equal(area.ratio, ratio)
    assert.ok(area.x >= 0 && area.y >= 0 && area.x + area.width <= 1.0001 && area.y + area.height <= 1.0001)
    assert.ok(area.occlusions.length >= 1)
    for (const o of area.occlusions) {
      assert.ok(o.x >= 0 && o.y >= 0 && o.x + o.width <= 1.0001 && o.y + o.height <= 1.0001)
      assert.ok(o.label.length > 0)
    }
  }
  const portrait = coverSafeArea('3:4')
  assert.ok(portrait.width > 0.7 && portrait.height > 0.7)
})

test('validateBeats：连续递增且类型合法时通过', () => {
  const beats = [
    { position: 1, beat_type: 'hook', start_sec: 0, target_duration_sec: 8 },
    { position: 2, beat_type: 'core_point', start_sec: 8, target_duration_sec: 20 },
  ]
  assert.deepEqual(validateBeats(beats), [])
})

test('validateBeats：位置缺口与时间码递减均报问题', () => {
  const gap = [
    { position: 1, beat_type: 'hook' },
    { position: 3, beat_type: 'cta' },
  ]
  const gapIssues = validateBeats(gap)
  assert.ok(gapIssues.some((i) => i.field.startsWith('position')))

  const backward = [
    { position: 1, beat_type: 'hook', start_sec: 10 },
    { position: 2, beat_type: 'cta', start_sec: 3 },
  ]
  assert.ok(validateBeats(backward).some((i) => i.field.startsWith('start_sec')))

  const badType = [{ position: 1, beat_type: 'dance' }]
  assert.ok(validateBeats(badType).some((i) => i.field.startsWith('beat_type')))
})

test('parseSrt：解析序号、时间码与台词', () => {
  const srt = '1\n00:00:01,000 --> 00:00:03,000\n第一句台词\n\n2\n00:00:03,500 --> 00:00:06,000\n第二句台词'
  const cues = parseSrt(srt)
  assert.equal(cues.length, 2)
  assert.equal(cues[0].startSec, 1)
  assert.equal(cues[0].endSec, 3)
  assert.equal(cues[0].text, '第一句台词')
  assert.equal(cues[1].startSec, 3.5)
  assert.deepEqual(parseSrt(''), [])
})
