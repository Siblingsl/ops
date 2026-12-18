// DEV-DC05-R5（docs/45 §8.3.D / §8.3.E / §6.4 / 附录 C / §8.8）：
// 手机操作确认卡 + 设备选择弹窗的源码级守卫（仓库无 jsdom，组件渲染不进单测）。
// 守住：状态机与渲染分支、无批量入口、取消/确认接口契约、确认体不含 grant_id、
// approval_hash 不进 DOM、缩略图 blob 释放、弹窗知情勾选与 Esc 关闭。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const card = readFileSync(fileURLToPath(new URL('../pages/agent/DeviceActionCard.tsx', import.meta.url)), 'utf8')
const picker = readFileSync(fileURLToPath(new URL('../pages/agent/DevicePicker.tsx', import.meta.url)), 'utf8')
const cards = readFileSync(fileURLToPath(new URL('../pages/agent/ActionCards.tsx', import.meta.url)), 'utf8')

test('R5 确认卡：状态机覆盖待确认/执行中/已执行/失败/已取消/已过期/结果未知', () => {
  for (const state of ['pending', 'executing', 'succeeded', 'failed', 'cancelled', 'expired', 'unknown']) {
    assert.match(card, new RegExp(`data-state=\\{resolved\\}`, ''), '状态胶囊必须下发 data-state')
    assert.match(card, new RegExp(`'${state}'`), `状态机必须含 ${state}`)
  }
  for (const label of ['待确认', '执行中', '已执行', '失败', '已取消', '已过期', '结果未知']) {
    assert.match(card, new RegExp(label), `状态文案必须含 ${label}`)
  }
  // 命令在途状态归并到执行中。
  assert.match(card, /EXECUTING_STATES = new Set\(\['queued', 'dispatched', 'executing'\]\)/)
  // 服务端取消/人工接管把待确认卡落 agent_action.status='rejected'，刷新后仍须显示「已取消」。
  assert.match(card, /raw === 'cancelled' \|\| raw === 'rejected'/)
  // 终态分支：失败中文提示 + 结果未知人工核对文案。
  assert.match(card, /重新观察后让 AI 再试/)
  assert.match(card, /结果未知，请人工核对手机画面/)
})

test('R5 确认卡：testid 与既有契约一致（含后截图位）', () => {
  for (const testid of [
    'device-action-card',
    'device-action-card-state',
    'device-action-card-confirm',
    'device-action-card-cancel',
    'device-action-card-thumb',
    'device-action-card-post',
  ]) {
    assert.match(card, new RegExp(`data-testid="${testid}"`), `缺少 ${testid}`)
  }
})

test('R5 确认卡：无「全部/批量」入口，确认按钮唯一', () => {
  assert.doesNotMatch(card, /全部确认|批量确认|全部执行|批量执行|自动确认/)
  // 卡片内部不得遍历动作数组生成多条命令（forEach 仅用于 blob 清理释放）。
  assert.doesNotMatch(card, /\.map\(/)
  const confirmButtons = card.split('device-action-card-confirm').length - 1
  assert.equal(confirmButtons, 1, '确认按钮只能有一个')
})

test('R5 确认卡：取消调卡片取消接口，确认走设备命令入口', () => {
  assert.match(card, /deviceApi\.cancelCommandCard\(view\.card_id\)/)
  assert.match(card, /deviceApi\.confirmCommand\(\{/)
  assert.match(card, /run_id: runId/)
  assert.match(card, /card_id: view\.card_id/)
  // request_id v4 生成一次，重试复用（ref 缓存）。
  assert.match(card, /requestIdRef\.current = crypto\.randomUUID\(\)/)
})

test('R5 确认卡：确认体不含 grant_id；approval_hash 不进 DOM', () => {
  assert.doesNotMatch(card, /grant_id/, '渲染器确认体不传 grant_id')
  // approval_hash 只能出现在类型声明与确认请求体字段，不得插值进任何可见文本/属性。
  const hashLines = card.split('\n').filter((line) => line.includes('approval_hash') && !/^\s*(\/\/|\/\*|\*)/.test(line))
  assert.equal(hashLines.length, 2, 'approval_hash 只允许类型声明 + 请求体两处')
  assert.match(hashLines[0], /approval_hash: string/)
  assert.match(hashLines[1], /approval_hash: view\.approval_hash/)
  // 源码不得把哈希写进日志/快照/标题。
  assert.doesNotMatch(card, /console\.(log|info|debug)[^\n]*approval_hash/)
})

test('R5 确认卡：缩略图 blob 拉取并在替换/卸载时释放', () => {
  assert.match(card, /fetchDeviceSnapshot\(snapshotId\)/)
  assert.match(card, /URL\.createObjectURL\(blob\)/)
  assert.match(card, /URL\.revokeObjectURL\(previous\)/)
  assert.match(card, /objectUrls\.current\.forEach\(\(url\) => URL\.revokeObjectURL\(url\)\)/)
  assert.match(card, /objectUrls\.current\.clear\(\)/)
})

test('R5 确认卡：命令状态由 useDeviceCommands 按 card_id 匹配，不依赖父级传 props', () => {
  assert.match(card, /useDeviceCommands\(conversationId \?\? '', active\)/)
  assert.match(card, /byCardId\[view\.card_id\]/)
  assert.match(card, /useParams<\{ conversationId\?: string \}>/)
})

test('R5 选择弹窗：设备来自本机 deviceList + 服务端列表，按 platform/short_id 匹配，只列在线', () => {
  assert.match(picker, /deviceList\(\)/)
  assert.match(picker, /deviceApi\.listDevices\(\)/)
  assert.match(picker, /d\.platform === item\.platform && d\.maskedId === item\.short_id/)
  assert.match(picker, /item\.online && item\.desktop_online/)
})

test('R5 选择弹窗：授权体只含 device_id/scope/run_id/request_id，不含 grant_id', () => {
  assert.doesNotMatch(picker, /grant_id/)
  assert.match(picker, /device_id: target\.deviceId/)
  assert.match(picker, /scope,/)
  assert.match(picker, /request_id: requestIdRef\.current/)
  assert.match(picker, /deviceApi\.createGrant\(conversationId, \{/)
})

test('R5 选择弹窗：首次知情勾选才可授权，勾选后写本地 aiConsent=true', () => {
  assert.match(picker, /deviceSetSettings\(\{ aiConsent: true \}\)/)
  assert.match(picker, /canSubmit = !!target && !!target\.deviceId && consentChecked/)
  assert.match(picker, /consentChecked/)
  assert.match(picker, /data-testid="device-picker-consent"/)
})

test('R5 选择弹窗：Esc 关闭；仅 target_request 触发才 dismiss，手动打开不调 dismiss', () => {
  assert.match(picker, /event\.key === 'Escape'/)
  assert.match(picker, /deviceApi\.dismissTargetRequest\(requestId\)/)
  assert.match(picker, /if \(requestId\) \{/, '无 requestId 的手动打开不得 dismiss')
})

test('R5 选择弹窗：testid 与 §8.3.E 契约一致', () => {
  for (const testid of [
    'device-picker',
    'device-picker-scope-observe',
    'device-picker-scope-act',
    'device-picker-consent',
    'device-picker-submit',
    'device-picker-cancel',
  ]) {
    assert.match(picker, new RegExp(`data-testid="${testid}"`), `缺少 ${testid}`)
  }
  assert.match(picker, /data-testid=\{`device-picker-row-\$\{item\.shortId\}`\}/)
})

test('R5 ActionCards：device_command 分支渲染确认卡，既有卡片分支不被破坏', () => {
  assert.match(cards, /if \(action\.tool_name === 'device_command'\)/)
  assert.match(cards, /<DeviceActionCard/)
  // 既有电脑命令分支保持原样。
  assert.match(cards, /if \(action\.computer_execution && request\)/)
  assert.match(cards, /\/agent\/computer\/commands/)
  // 分支内不出现批量入口。
  assert.doesNotMatch(cards, /全部确认|批量确认|全部执行|批量执行/)
})
