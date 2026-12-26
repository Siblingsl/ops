// TP-F04：发布任务看板按 PLATFORM_REGISTRY 的 direct_submit_policy 控制提交入口。
// xhs/toutiao/bilibili/wechat_channels 均为 forbidden：一律不渲染「立即提交」按钮，
// 只保留人工交接/草稿指引与打开平台后台入口；不新增批量发布，不新增含 draft 的 URL。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const here = dirname(fileURLToPath(import.meta.url))
const rendererRoot = join(here, '..')
const repoRoot = join(rendererRoot, '..')
const read = (path) => readFileSync(join(repoRoot, path), 'utf8')
const board = read('renderer/components/publish-task-board.tsx')
const registrySource = read('shared/platform-registry.ts')

function loadRegistry() {
  const start = registrySource.indexOf('PLATFORM_REGISTRY')
  const open = registrySource.indexOf('= [', start) + 2
  const close = registrySource.indexOf('\n]\n', open)
  assert.ok(start >= 0 && open >= 0 && close > open, '无法定位 PLATFORM_REGISTRY 数组')
  return JSON.parse(registrySource.slice(open, close + 2))
}

const registry = loadRegistry()
const forbiddenPlatforms = ['xhs', 'toutiao', 'bilibili', 'wechat_channels']

test('TP-F04：4 个 forbidden 平台在注册表中 direct_submit_policy 均为 forbidden', () => {
  for (const key of forbiddenPlatforms) {
    const desc = registry.find((item) => item.key === key)
    assert.ok(desc, `注册表缺少平台 ${key}`)
    assert.equal(desc.direct_submit_policy, 'forbidden', `${key} 必须为 forbidden`)
  }
})

test('TP-F04：看板 platformName 补齐哔哩哔哩与微信视频号', () => {
  assert.match(board, /bilibili:\s*'哔哩哔哩'/)
  assert.match(board, /wechat_channels:\s*'微信视频号'/)
})

test('TP-F04：提交入口按 direct_submit_policy 判断，而非只写 !== xhs', () => {
  // 必须从注册表读取真实字段。
  assert.match(board, /platformDescriptor\(platform\)\?\.direct_submit_policy/)
  assert.match(board, /direct_submit_policy\s*===\s*'forbidden'/)

  // 立即提交按钮唯一入口由 !directSubmitForbidden(row.platform) 守卫。
  const submitOccurrences = board.split('publish-task-submit-now').length - 1
  assert.equal(submitOccurrences, 1, '只允许既有的一个立即提交入口')
  assert.match(board, /row\.state === 'filled' && row\.mode === 'desktop' && !directSubmitForbidden\(row\.platform\)/)
  assert.equal(
    board.includes("row.state === 'filled' && row.mode === 'desktop' && row.platform !== 'xhs'"),
    false,
    '立即提交判断不能只写 platform !== xhs',
  )

  // 重试入口同样改为 policy 判断。
  assert.match(board, /\{!directSubmitForbidden\(row\.platform\) && \(\s*<Button[\s\S]{0,220}>重试<\/Button>/)
  assert.equal(
    /\{row\.platform !== 'xhs' && \(\s*<Button[\s\S]{0,220}>重试<\/Button>/.test(board),
    false,
    '重试入口判断不能只写 platform !== xhs',
  )

  // 按注册表策略模拟：4 个 forbidden 平台都不允许直发；只有非 forbidden 才显示提交按钮。
  const allowsDirectSubmit = (platform) => {
    const desc = registry.find((item) => item.key === platform)
    return desc?.direct_submit_policy !== 'forbidden'
  }
  for (const key of forbiddenPlatforms) {
    assert.equal(allowsDirectSubmit(key), false, `${key} 不应允许立即提交`)
  }
  assert.equal(allowsDirectSubmit('wechat_mp'), true, 'wechat_mp explicit_once 保留原提交入口')
})

test('TP-F04：forbidden 平台显示人工交接/草稿指引与打开平台后台入口，保留小红书兜底栏', () => {
  // 草稿/人工交接指引 + 打开后台入口均按 forbidden 平台渲染。
  assert.match(board, /directSubmitForbidden\(row\.platform\) && \['filled', 'awaiting_user'\]\.includes\(row\.state\)/)
  assert.match(board, /publish-task-manual-handoff-/)
  assert.match(board, /publish-task-open-backend-/)
  assert.match(board, /platformBackendUrl/)
  assert.match(board, /打开\{platformLabelOf\(row\.platform\)\}后台手动发布/)
  // 失败/掉线的新 forbidden 平台给通用人工指引。
  assert.match(board, /directSubmitForbidden\(row\.platform\) && row\.platform !== 'xhs' && \(row\.state === 'failed' \|\| row\.state === 'not_logged_in'\)/)

  // 小红书原有 XhsManualFallbackBar 行为不变。
  assert.match(board, /canWrite && row\.platform === 'xhs' && \(row\.state === 'failed' \|\| row\.state === 'not_logged_in'\)/)
  assert.match(board, /<XhsManualFallbackBar workId=\{row\.work_id\}/)
  assert.match(board, /publish-task-xhs-draft-/)
  assert.match(board, /小红书任务不会由 OPS 点发布；请到小红书草稿箱确认并人工发布。/)
})

test('TP-F04：红线守卫——无批量发布按钮、无含 draft 的 URL、不删人工处理入口', () => {
  assert.doesNotMatch(board, /<Button[^>]*>\s*(批量发布|全部执行|全部确认|一键发布|批量执行|全部入库)/m)
  assert.doesNotMatch(board, /https?:\/\/[^\s'"]*draft/i, '不得新增含 draft 的外部路由')
  // 人工处理入口保留：改为手动/跳过/登记已发布。
  for (const label of ['改为手动', '跳过', '登记已发布']) {
    assert.ok(board.includes(label), `缺少人工处理入口：${label}`)
  }
  // 平台后台入口 URL 不含 draft。
  const urls = [...board.matchAll(/'(https?:\/\/[^']+)'/g)].map((match) => match[1])
  assert.ok(urls.length >= 4, '应包含 4 个 forbidden 平台的创作后台入口')
  for (const url of urls) {
    assert.equal(/draft/i.test(url), false, `后台 URL 含 draft：${url}`)
  }
})
