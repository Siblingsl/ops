import assert from 'node:assert/strict'
import test from 'node:test'
import {
  annotateBilibiliBeat,
  validateBilibiliBeats,
  airdropChapters,
  formatAirdropStamp,
  BILIBILI_BEAT_MARKERS,
} from '../lib/bilibili-beats.ts'

function beat(overrides = {}) {
  return {
    id: 'beat-1',
    work_id: 'work-1',
    position: 1,
    beat_type: 'core_point',
    chapter_title: '实测结论',
    start_sec: 12,
    target_duration_sec: 30,
    spoken_script: '台词',
    visual_cue: '画面',
    on_screen_text: '字幕',
    interaction_cue: '互动',
    origin: 'human',
    ...overrides,
  }
}

test('C-06 标记：合法节拍与标记通过校验', () => {
  const issues = validateBilibiliBeats([
    beat({ bilibili_markers: ['danmaku_slot', 'triple_wake'] }),
    beat({ id: 'beat-2', position: 2, chapter_title: '适用场景', start_sec: 45, bilibili_markers: ['airdrop'] }),
  ])
  assert.deepEqual(issues, [])
})

test('C-06 标记：未知标记被拒绝', () => {
  const issues = validateBilibiliBeats([beat({ bilibili_markers: ['super_like'] })])
  assert.ok(issues.some((issue) => issue.message.includes('未知标记')))
})

test('C-06 标记：三连唤醒位不得放在开头 10 秒内', () => {
  const early = validateBilibiliBeats([beat({ start_sec: 5, bilibili_markers: ['triple_wake'] })])
  assert.ok(early.some((issue) => issue.message.includes('三连唤醒位')))
  const later = validateBilibiliBeats([beat({ start_sec: 12, bilibili_markers: ['triple_wake'] })])
  assert.deepEqual(later, [])
})

test('C-06 标记：annotate 去重并过滤非法标记', () => {
  const annotated = annotateBilibiliBeat(beat(), ['triple_wake', 'triple_wake', 'bogus'])
  assert.deepEqual(annotated.bilibili_markers, ['triple_wake'])
  assert.ok(BILIBILI_BEAT_MARKERS.includes('danmaku_slot'))
})

test('C-06 空降坐标：按时间升序汇总章节标题', () => {
  const chapters = airdropChapters([
    beat({ start_sec: 60, chapter_title: ' 收尾建议 ' }),
    beat({ id: 'beat-2', position: 2, start_sec: 15, chapter_title: '开场结论' }),
    beat({ id: 'beat-3', position: 3, start_sec: 30, chapter_title: '' }),
  ])
  assert.deepEqual(chapters, [
    { start_sec: 15, title: '开场结论' },
    { start_sec: 60, title: '收尾建议' },
  ])
})

test('C-06 空降坐标：时间码格式 mm:ss', () => {
  assert.equal(formatAirdropStamp(75), '01:15')
  assert.equal(formatAirdropStamp(0), '00:00')
})
