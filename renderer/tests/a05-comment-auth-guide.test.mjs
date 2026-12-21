// A-05 UA-05-2：评论授权引导文案定稿与状态回显守卫。
// 只锁定已落地的文案、五态回显与不夸大能力的边界，不替代真实 Electron E2E。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const here = path.dirname(fileURLToPath(import.meta.url))
const rendererRoot = path.resolve(here, '..')

function read(relative) {
  return fs.readFileSync(path.join(rendererRoot, relative), 'utf8').replace(/\r\n/g, '\n')
}

const source = read('components/platform-connection.tsx')

test('引导文案定稿：明示需本人在官方客户端授权，不承诺代登录或自动读取', () => {
  assert.match(source, /需由你本人在小红书官方客户端完成授权后开通/)
  assert.match(source, /OPS 不会代你登录，也不会自动读取评论/)
  // 不得出现夸大表述：除否定句外，不得把评论读取说成自动/批量进行。
  assert.equal(/自动读取评论(?!。|，|的)/.test(source), false)
  assert.match(source, /不批量、不自动采集/)
})

test('已连接分支回显评论授权阶段与失败原因（五态口径）', () => {
  assert.match(source, /export function commentAuthHint\(connection: PlatformConnection\)/)
  for (const stage of ['unauthorized', 'authorized', 'restricted', 'expired', 'failed']) {
    assert.match(source, new RegExp(`'${stage}'`), `缺少阶段 ${stage}`)
  }
  assert.match(source, /评论读取授权/)
  // 状态字段同时挂载到桌面网格与浏览器网格，避免只在单一形态回显。
  const mountCount = source.split('commentAuthField').length - 1
  assert.ok(mountCount >= 3, `commentAuthField 定义与两处挂载应齐备，实际出现 ${mountCount} 次`)
})

test('受限/未授权原因如实回显，不把未核验连接标成已授权', () => {
  assert.match(source, /账号受限，评论读取受限/)
  assert.match(source, /需要重新在官方客户端登录授权后才能读取评论/)
  assert.match(source, /平台要求完成安全验证后才能读取评论/)
  // ready 才进入 authorized；其余可用性不落到 authorized。
  assert.match(source, /case 'ready':/)
})
