import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import {
  CONTENT_CONVERSION_MATRIX,
  CONTENT_CONVERSION_MATRIX_VERSION,
  CONTENT_CONVERSION_PROMPT_VERSION,
  conversionTargetsFor,
  conversionSourceSupported,
  conversionRuleFor,
} from '../../shared/content-conversion.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const rendererRoot = path.resolve(here, '..')

async function readSource(relative) {
  return fs.readFile(path.join(rendererRoot, relative), 'utf8').then((text) => text.replace(/\r\n/g, '\n'))
}

// B-14 / D-242：转换矩阵镜像与前端守卫。

test('矩阵版本与正向口径固定', () => {
  assert.equal(CONTENT_CONVERSION_MATRIX_VERSION, 'matrix-v1')
  assert.equal(CONTENT_CONVERSION_PROMPT_VERSION, 'prompt-v1')
  const by = (status) => CONTENT_CONVERSION_MATRIX.filter((r) => r.status === status)
  assert.equal(by('allowed').length, 10)
  assert.equal(by('delegated').length, 3)
  assert.equal(by('planned').length, 4)
})

test('planned 反向组合全部标 pending_owner_decision，不开放入口', () => {
  for (const rule of CONTENT_CONVERSION_MATRIX.filter((r) => r.status === 'planned')) {
    assert.equal(rule.reason, 'pending_owner_decision')
    assert.deepEqual(rule.retain, [])
    assert.deepEqual(rule.rewrite, [])
    assert.deepEqual(rule.forbid, [])
  }
})

test('delegated 组合不重复造，标注既有流程归属', () => {
  const delegated = CONTENT_CONVERSION_MATRIX.filter((r) => r.status === 'delegated')
  assert.ok(delegated.every((r) => r.reason.startsWith('delegated:')))
  const c01 = delegated.filter((r) => r.target_platform === 'toutiao')
  assert.equal(c01.length, 2)
  const d05 = delegated.filter((r) => r.target_platform === 'wechat_channels')
  assert.equal(d05.length, 1)
})

test('来源形态：仅 long_article 与 script 进入首期矩阵', () => {
  assert.equal(conversionSourceSupported('long_article'), true)
  assert.equal(conversionSourceSupported('script'), true)
  assert.equal(conversionSourceSupported('qa_article'), false)
  assert.equal(conversionSourceSupported('briefing'), false)
  assert.equal(conversionSourceSupported('list_note'), false)
  assert.equal(conversionSourceSupported('image_note'), false)
})

test('conversionTargetsFor 仅返回同源规则；conversionRuleFor 命中 allowed 规则', () => {
  const targets = conversionTargetsFor('long_article')
  assert.ok(targets.length >= 7)
  assert.ok(targets.every((r) => r.source_format === 'long_article'))
  const rule = conversionRuleFor('script', 'xhs', 'list_note')
  assert.ok(rule)
  assert.equal(rule.status, 'allowed')
  assert.ok(rule.retain.includes('事实与关键数字'))
  assert.ok(rule.forbid.includes('新增数据、百分比或金额'))
})

test('面板：逐篇选择、单次确认、无批量/全部入口，flag 关闭时自隐藏', async () => {
  const panel = await readSource('pages/work/ContentConversionPanel.tsx')
  assert.match(panel, /data-testid="content-conversion-panel"/)
  assert.match(panel, /agent_feature_unavailable/)
  assert.match(panel, /disabled=\{busy !== null/)
  assert.match(panel, /确认生成新作品/)
  assert.match(panel, /preview_id/)
  // 不允许批量/全部执行入口。
  assert.doesNotMatch(panel, /全部转换|全部确认|全部执行|批量转换|批量确认|一键转换/)
  // 接口路径不含 draft/batch/bulk/all/schedule/cron 禁词。
  assert.doesNotMatch(panel, /conversions\/(?:draft|batch|bulk|all|schedule|cron)/)
})

test('共享契约未侵入 types/api：面板直接引用 shared/content-conversion', async () => {
  const panel = await readSource('pages/work/ContentConversionPanel.tsx')
  assert.match(panel, /shared\/content-conversion/)
})
