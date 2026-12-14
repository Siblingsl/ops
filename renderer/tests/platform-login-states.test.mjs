// DV2-74：S05 平台专用登录窗口五类状态（未登录/登录中/已登录/失败/超时）静态守卫。
// 只锁定原生登录 UI 里已经落地的文案、终止态与安全边界，不替代真实 Electron E2E。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')
const ui = read('../../desktop/public/settings/platform-login-ui.js')
const html = read('../../desktop/public/settings/index.html')

test('S05 平台登录五类状态的标题与主按钮文案齐备（未登录/登录中/已登录/失败/超时）', () => {
  const copy = {
    ready: ['选择专用登录浏览器', '打开专用登录窗口'],
    waiting: ['请在官方窗口完成登录', '我已完成登录，核对账号'],
    connected: ['平台连接已验证', '完成'],
    failed: ['未能打开本次登录', '关闭'],
    expired: ['本次等待已超时', '关闭'],
  }
  for (const [state, [title, action]] of Object.entries(copy)) {
    assert.match(ui, new RegExp(`${state}: \\['${title}'`), `缺少 ${state} 状态标题`)
    assert.ok(ui.includes(`'${action}'`), `缺少 ${state} 状态主按钮「${action}」`)
  }
  assert.match(ui, /const terminal = new Set\(\['connected', 'cancelled', 'expired', 'failed'\]\)/, '终止态必须包含 expired 与 failed')
  assert.match(ui, /const progress = \['opening', 'probing', 'saving'\]/, '登录中必须覆盖 opening/probing/saving')
})

test('S05 账号不符时禁止继续连接，并保留返回官方页的出口', () => {
  assert.match(ui, /state === 'mismatch'/, '主按钮必须因 mismatch 禁用')
  assert.match(ui, /'返回官方页切换账号'/, '必须提供返回官方页切换账号')
  assert.match(ui, /platform_identity_mismatch/, '必须给出身份不符的业务文案')
})

test('S05 失败态映射统一错误码，不显示未验证的「通过」', () => {
  for (const code of ['platform_browser_unsupported', 'platform_browser_mismatch', 'platform_network_unavailable', 'platform_cleanup_pending']) {
    assert.match(ui, new RegExp(`${code}:`), `缺少 ${code} 的错误文案映射`)
  }
  assert.match(ui, /failed: \['未能打开本次登录'/, '打开失败必须进入 failed，而不是 connected')
  assert.match(ui, /expired: \['本次等待已超时', '[^']*不会自动刷新二维码/, '超时文案必须说明不会自动重试')
})

test('S05 认证边界：设置页 DOM 不收集平台密码，二维码由官方页面提供', () => {
  const start = html.indexOf('id="platform-login-dialog"')
  assert.ok(start > 0, '未找到平台登录对话框')
  const dialog = html.slice(start, html.indexOf('</dialog>', start))
  assert.ok(dialog.length > 0, '未解析到登录对话框内容')
  assert.ok(!/type="password"/.test(dialog), '平台登录对话框不得包含密码输入框')
  assert.match(html, /二维码与安全验证由官方页面提供/, '必须声明二维码与验证由官方页面提供')
})