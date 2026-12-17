// DEV-DC05-R4（docs/45 §10.4 / §8.3.C / §8.5 / §8.10 / §8.1 / §7.11）：
// AI 对话设备坞接线契约测试。与既有 device-workspace/device-phase 测试同口径：
// 直接读取源码做契约断言（无 React 运行时、无 jsdom），覆盖坞开关、会话释放、
// 自动弹 picker 去重、无批量入口、Web 隐藏、输入走 deviceSendInput、轮询闸门与 URL 参数。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const read = (rel) => readFileSync(new URL(rel, import.meta.url), 'utf8')
const dockSrc = read('../pages/agent/DeviceDock.tsx')
const agentSrc = read('../pages/Agent.tsx')
const cssSrc = read('../styles/device-dock.css')
const useDeviceSrc = read('../lib/use-device.ts')
const deviceApiSrc = read('../lib/device-api.ts')

test('坞开关：工具条 agent-device-toggle 与坞内 device-dock-toggle 接线，关闭时不渲染坞', () => {
  assert.match(agentSrc, /data-testid="agent-device-toggle"/)
  assert.match(agentSrc, /setDeviceDockOpen\(\(value\) => !value\)/)
  assert.match(dockSrc, /data-testid="device-dock"/)
  assert.match(dockSrc, /data-testid="device-dock-toggle"/)
  assert.match(dockSrc, /if \(!open\) return null/)
})

test('会话生命周期：useDeviceSession 按 grant 设备建立会话，卸载/切设备释放；切会话清零 lastUserAction', () => {
  assert.match(dockSrc, /useDeviceSession\(deviceKey, embedMode\)/)
  // R0 hook：cleanup 释放 releaseRef.current 对应的 session（deviceReleaseSession）。
  assert.match(useDeviceSrc, /releaseTrackedDeviceSession\(releaseRef\.current\)/)
  assert.match(useDeviceSrc, /deviceReleaseSession\(/)
  // 切会话（conversationId 变化）清零本地接管/停止记录（§8.10）。
  assert.match(dockSrc, /useEffect\(\(\) => \{\s*setLastUserAction\(null\)/)
  assert.match(dockSrc, /\}, \[conversationId\]\)/)
})

test('自动弹 picker：pendingRequest 到达即打开 DevicePicker；sessionStorage 按 requestId 去重，不做重复轮询弹窗', () => {
  assert.match(agentSrc, /usePendingTargetRequests\(/)
  assert.match(agentSrc, /if \(pendingRequest\) \{\s*setDeviceDockOpen\(true\)\s*setDevicePickerOpen\(true\)/)
  // R0 去重键契约：ops.device.pickerSeen.<requestId>（§8.10）。
  assert.match(useDeviceSrc, /ops\.device\.pickerSeen\./)
  assert.match(useDeviceSrc, /isPickerSeen\(next\.request_id\)/)
  // 弹一次后标记，下一轮不再因同一 request_id 重复弹出。
  assert.match(useDeviceSrc, /markPickerSeen\(next\.request_id\)/)
})

test('无批量/全部执行入口：坞与壳不出现“全部”批量按钮或接口', () => {
  for (const src of [dockSrc, agentSrc]) {
    assert.doesNotMatch(src, /全部(执行|确认|入库|交给 AI|授权)/)
    assert.doesNotMatch(src, /batch.*(execute|approve|grant)/i)
    assert.doesNotMatch(src, /data-testid="device-(batch|all)-/)
  }
})

test('Web 端不显示：设备坞与 Picker 受桌面端 + device_connector 双闸门控制', () => {
  assert.match(agentSrc, /isElectronDesktop\(navigator\.userAgent\)/)
  assert.match(agentSrc, /bootstrapData\?\.features\.device_connector === true/)
  // DeviceDock / DevicePicker 仅在 deviceDockEnabled 下挂载。
  assert.match(agentSrc, /\{deviceDockEnabled && \(\s*<DeviceDock/)
  assert.match(agentSrc, /\{deviceDockEnabled && \(\s*<DevicePicker/)
})

test('输入/按键/刷新走 deviceSendInput（主进程 WS 兜底），不直连 phone-beam 元素方法', () => {
  assert.match(dockSrc, /deviceSendInput/)
  assert.match(dockSrc, /from '@\/lib\/device-bridge'/)
  // 键、文本、关键帧均通过 deviceSendInput 下发。
  assert.match(dockSrc, /deviceSendInput\(session\.sessionId, \{ type: 'key', name \}\)/)
  assert.match(dockSrc, /deviceSendInput\(session\.sessionId, \{ type: 'text', text \}\)/)
  assert.match(dockSrc, /deviceSendInput\(session\.sessionId, \{ type: 'keyframe' \}\)/)
  // 坞内不直接调用 <phone-beam> 元素方法（key/tap/swipe/text/keyframe 挂在 beam 元素上）。
  assert.doesNotMatch(dockSrc, /beam\.(tap|swipe|text|key|keyframe)\(/)
  assert.doesNotMatch(dockSrc, /querySelector\('phone-beam'\)/)
  // 文本浮层 onSend 回调接文本下发。
  assert.match(dockSrc, /<DeviceTextInput onSend=\{sendText\}/)
})

test('轮询：grants / target requests 1.5s，仅在坞打开且页面可见且会话存在时启用，卸载清理定时器', () => {
  assert.match(deviceApiSrc, /DEVICE_POLL_TARGET_REQUESTS_MS = 1500/)
  assert.match(deviceApiSrc, /DEVICE_POLL_GRANTS_MS = 1500/)
  // 坞内可见性闸门。
  assert.match(dockSrc, /const pollingEnabled = open && pageVisible && !!conversationId/)
  // R0 两个钩子都在 cleanup 里 clearInterval。
  assert.match(useDeviceSrc, /window\.clearInterval\(timer\)/)
  const grantPoll = useDeviceSrc.indexOf('useConversationGrants')
  const requestPoll = useDeviceSrc.indexOf('usePendingTargetRequests')
  assert.ok(grantPoll > -1 && requestPoll > -1)
  assert.match(useDeviceSrc.slice(requestPoll, grantPoll), /DEVICE_POLL_TARGET_REQUESTS_MS/)
  assert.match(useDeviceSrc.slice(grantPoll), /DEVICE_POLL_GRANTS_MS/)
})

test('URL 参数接线：?device=<short_id> 预选，&pick=1 自动打开 DevicePicker', () => {
  assert.match(agentSrc, /searchParams\.get\('device'\)/)
  assert.match(agentSrc, /searchParams\.get\('pick'\) === '1'/)
  assert.match(agentSrc, /preselectShortId=\{deviceParam\}/)
  assert.match(agentSrc, /setDevicePickerOpen\(true\)/)
})

test('关键 testid 与空态/断开/接管/停止入口齐全', () => {
  for (const testid of ['device-dock-screen', 'device-dock-empty', 'device-dock-pick', 'device-handoff', 'device-stop']) {
    assert.match(dockSrc, new RegExp(`data-testid="${testid}"`))
  }
  // 空态引导文案（§8.3.C）。
  assert.match(dockSrc, /还没有把手机交给 AI/)
  // 断开/缺失设备提示（§8.6）。
  assert.match(dockSrc, /这台手机未连接在当前电脑上/)
})

test('租约信息展示：设备名/平台/剩余倒计时；头部含重连与前往工作台入口', () => {
  assert.match(dockSrc, /device-dock-caption/)
  assert.match(dockSrc, /formatCountdown\(grant\.expires_at, now\)/)
  assert.match(dockSrc, /device-dock-header-action/)
  assert.match(dockSrc, /to="\/agent\/devices"/)
  assert.match(dockSrc, /session\.reload\(\)/)
})

test('样式：hex 字面量仅允许 #0B0F17 与 #3DDC84，其余消费 Studio v7 token', () => {
  const allowed = new Set(['#0B0F17', '#3DDC84'])
  const hexes = cssSrc.match(/#[0-9a-fA-F]{6}\b/g) ?? []
  for (const hex of hexes) {
    assert.ok(allowed.has(hex.toUpperCase()), `未登记颜色字面量：${hex}`)
  }
  // 令牌消费：宿主/文本/边框/遮罩走 var(--ops-*)。
  assert.match(cssSrc, /var\(--ops-surface\)/)
  assert.match(cssSrc, /var\(--ops-border\)/)
})
