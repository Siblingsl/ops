// DEV-DC02-R2（docs/45 §8.3.B / §8.4 / §8.5 / §8.7 / §8.8 / §8.10 / §10.4）：
// 设备工作台路由注册、源码契约与样式守卫（仓库无 jsdom，组件渲染不进单测）。
// 守住：/agent/devices 路由注册、iframe 默认兜底、会话释放归 useDeviceSession、
// URL 只用 short_id、无批量入口、桥调用记录、色值字面量白名单、不依赖 `<phone-beam>` 方法。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const read = (relative) => readFileSync(path.join(here, relative), 'utf8')

const app = read('../App.tsx')
const devices = read('../pages/agent/Devices.tsx')
const controlBar = read('../pages/agent/DeviceControlBar.tsx')
const controlBridge = read('../pages/agent/devices/control-bridge.ts')
const workspaceCss = read('../styles/device-workspace.css')

test('R2：App.tsx 注册 /agent/devices 路由（复用 /agent 族 fullBleed 壳，不改 Shell）', () => {
  assert.match(app, /const Devices = lazy\(\(\) => import\('\.\/pages\/agent\/Devices'\)\)/)
  assert.match(app, /<Route path="agent\/devices" element=\{<S><Devices \/><\/S>\} \/>/)
  // 不引入 Shell 导航改动。
  assert.doesNotMatch(app, /import .*Shell/)
})

test('R2：工作台 testid 契约齐全（列表/舞台/会话信息/空态/关闭投屏/请 AI 操作）', () => {
  for (const testid of [
    'devices-page',
    'devices-list',
    'device-row-',
    'device-stage',
    'device-session-info',
    'device-ask-ai',
    'devices-empty',
    'device-stop-mirror',
    'device-refresh',
  ]) {
    assert.match(devices, new RegExp(testid), `缺少 ${testid}`)
  }
  // 画面宿主 testid 由 R1 DeviceScreen/DeviceEmbed 提供，工作台透传 props 不重写。
  assert.match(devices, /<DeviceScreen/)
})

test('R2：默认 embedMode=iframe（P0 实测兜底）；component 仅作可配置保留项', () => {
  assert.match(devices, /useState<DeviceEmbedMode>\('iframe'\)/)
  assert.match(devices, /embedMode=\{embedMode\}/)
})

test('R2：会话建立/释放归 useDeviceSession（卸载/切设备由 hook 调 deviceReleaseSession）', () => {
  assert.match(devices, /useDeviceSession\(selectedRow\?\.local && !flagOff \? selectedRow\.key : '', embedMode\)/)
  assert.match(devices, /from '@\/lib\/use-device'/)
  // 工作台不直接持有 release/stop 之外的会话句柄，不自行杀进程。
  assert.doesNotMatch(devices, /deviceReleaseSession\(/)
})

test('R2：跳转 AI 对话 URL 只用 short_id，不暴露本机 deviceKey', () => {
  assert.match(devices, /`\/agent\?device=\$\{encodeURIComponent\(selectedRow\.shortId\)\}&pick=1`/)
  assert.match(devices, /`\/agent\?device=\$\{encodeURIComponent\(selectedRow\.shortId\)\}`/)
  assert.doesNotMatch(devices, /navigate\(`\/agent\?device=\$\{[^}]*deviceKey/)
  // 不读取/不下发 external_id。
  assert.doesNotMatch(devices, /external_id/)
})

test('R2：无「全部/批量」入口（D-117 红线）', () => {
  for (const src of [devices, controlBar, controlBridge]) {
    assert.doesNotMatch(src, /全部确认|批量确认|全部执行|批量执行|自动确认|全部接管|批量操作/)
  }
})

test('DEV-DC06 R-9：live 事件后重新获取会话信息，断线自愈换端口后刷新 embedUrl/wsUrl/healthUrl', () => {
  const useDevice = read('../lib/use-device.ts')
  assert.match(useDevice, /refreshAfterRestart/)
  assert.match(useDevice, /state\.state === 'live'/)
  assert.match(useDevice, /embedUrl: res\.embedUrl/)
  assert.match(useDevice, /healthUrl: res\.healthUrl/)
})

test('R2：控制条/文本/刷新优先走主进程 deviceSendInput（WS 兜底）；截图走 deviceSaveScreenshot；关闭投屏走 deviceStopSession', () => {
  assert.match(devices, /deviceSendInput\(session\.sessionId, \{ type: 'key', name \}\)/)
  assert.match(devices, /deviceSendInput\(session\.sessionId, \{ type: 'text', text \}\)/)
  assert.match(devices, /deviceSendInput\(session\.sessionId, \{ type: 'keyframe' \}\)/)
  assert.match(devices, /deviceSaveScreenshot\(session\.sessionId\)/)
  assert.match(devices, /deviceStopSession\(session\.sessionId\)/)
  // 后备动作类型在 R1 白名单内（tap/swipe/scroll/text/key/keyframe）。
  assert.match(controlBridge, /DEVICE_INPUT_ACTION_TYPES|type: 'key'/)
})

test('R2：工作台样式色值字面量仅允许 #0B0F17 与 #3DDC84（Studio v7 token 其余走 var()）', () => {
  const allowed = new Set(['#0B0F17', '#3DDC84'])
  const literals = [...workspaceCss.matchAll(/#[0-9a-fA-F]{6}\b/g)].map((match) => match[0].toUpperCase())
  for (const literal of literals) {
    assert.ok(allowed.has(literal), `未登记色值 ${literal}`)
  }
})

test('R2：渲染器源码不引入 phonebeam npm 包、不拷贝 embed.js 源码', () => {
  for (const src of [devices, controlBar, controlBridge]) {
    assert.doesNotMatch(src, /require\('phonebeam'\)|from 'phonebeam'/)
    assert.doesNotMatch(src, /embed\.js/)
  }
})

test('R2：工作台不依赖 `<phone-beam>` 元素方法才可用；不引用 Agent 页面壳/Shell', () => {
  assert.doesNotMatch(devices, /document\.createElement\('phone-beam'\)/)
  assert.doesNotMatch(devices, /from '\.\/Agent'|from '@\/pages\/Agent'/)
  assert.doesNotMatch(devices, /Shell\.tsx/)
})
