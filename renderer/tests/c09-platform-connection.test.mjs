import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// C-09 UC-09-3：平台登录入口可见性与原因文案契约守卫。
// 与既有 platform-ui / platform-login-states 测试同口径：静态核对源码，不挂 React 渲染。
// 锁定：
// 1) 未连接 / 已连接两条分支的登录入口只在桌面形态、角色、账号状态、策略允许时开放；
// 2) 每一类被拦截原因都有对应用户文案，不静默隐藏入口；
// 3) 重登入口文案随可用性切换；不出现批量/全部执行入口（红线）。

const here = path.dirname(fileURLToPath(import.meta.url))
const rendererRoot = path.resolve(here, '..')

function read(relative) {
  return fs.readFileSync(path.join(rendererRoot, relative), 'utf8').replace(/\r\n/g, '\n')
}

const source = read('components/platform-connection.tsx')

test('C-09 未连接分支：登录入口按桌面形态 / 角色 / 账号状态 / 策略门禁开放', () => {
  // 非头条：owner 或被允许的 editor 且策略就绪才开放；viewer / 停用 / 策略关闭均不开放。
  assert.match(source, /const canStartConnection = !adminOverride && accountStatus === 'active' && policyReady/)
  assert.match(source, /role === 'owner' \|\| \(role === 'editor' && policyQuery\.data\?\.policy\.allow_member_connections\)/)
  // 头条入口不依赖连接策略，但仍受桌面形态 / 角色 / 账号状态约束。
  assert.match(source, /const canOpenToutiao = !adminOverride && accountStatus === 'active' && role !== 'viewer'/)
  // 未连接登录按钮只在 desktopPresentation 下渲染。
  assert.match(source, /const loginAction = desktopPresentation && \(isToutiao \? canOpenToutiao : canStartConnection\)/)
})

test('C-09 未连接分支：各类拦截原因都有可见文案，不静默隐藏', () => {
  for (const copy of [
    '请在 OPS 桌面客户端登录平台账号。',
    '当前角色为只读，平台登录与修改操作需由工作区所有者或授权成员完成。',
    '工作区尚未允许成员建立本人持有的平台连接，请联系所有者。',
    '此账号已停用，不能启动平台登录或新的采集。',
    '工作区平台数据连接未启用；你仍可使用人工数据回填。',
    '正在核实工作区平台连接权限…',
    '无法核实工作区平台连接策略，请重试后再登录。',
  ]) {
    assert.ok(source.includes(copy), `缺少未连接原因文案：${copy}`)
  }
})

test('C-09 已连接分支：同步/刷新原因分层覆盖，非保管人 / 暂停 / 未就绪 / 离线 / 未验收均有说明', () => {
  for (const copy of [
    '请由平台连接保管人在保存登录态的主设备上发起。',
    '平台连接已暂停或撤销，请先恢复连接。',
    '保存该平台登录态的本机客户端当前离线。',
    '服务端或工作区尚未启用平台数据读取。',
    '该平台的账号同步能力尚未通过验收并启用。',
    '该平台的作品指标刷新能力尚未通过验收并启用。',
    '平台作品列表读取能力尚未核验，暂不能同步账号。',
    '平台作品指标读取能力尚未核验，暂不能刷新指标。',
  ]) {
    assert.ok(source.includes(copy), `缺少已连接原因文案：${copy}`)
  }
})

test('C-09 重登入口：文案随可用性切换，ready 打开后台 / 否则重新登录', () => {
  assert.match(source, /const canOpenPlatform = desktopPresentation && !adminOverride && role !== 'viewer' && accountStatus === 'active' && connection\.is_holder/)
  assert.match(source, /aria-label={connection\.availability === 'ready' \? '打开平台后台或重新登录' : '重新登录平台账号'}/)
  assert.match(source, /connection\.availability === 'ready' \? '打开平台后台 \/ 重新登录' : '重新登录平台账号'/)
})

test('C-09 红线：不出现批量/全部执行入口，登录与同步只走既有桥接', () => {
  assert.doesNotMatch(source, /全部(起草|确认|入库|执行|同步|刷新)/)
  assert.doesNotMatch(source, /批量(执行|同步|刷新|登录)/)
  // 平台登录只走 openPlatformLogin 桥接助手，不自行直连原生桥或外部平台地址。
  assert.match(source, /import \{ hasDesktopBridgeMethod, openDesktopPlatformLogin \} from '@\/lib\/platform-bridge'/)
  assert.doesNotMatch(source, /window\.opsDesktopUI\?\.(?!onPlatformIntentResult)/)
})
