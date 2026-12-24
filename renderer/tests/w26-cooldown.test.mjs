// W26：C-09 冷却提示与 E-07 stale 快照本地守卫。
// 纯函数走真实行为断言；UI 绑定走源码契约断言，不改平台冷却规则与 429 断言。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const rendererRoot = path.resolve(here, '..')
function read(relative) {
  return fs.readFileSync(path.join(rendererRoot, relative), 'utf8').replace(/\r\n/g, '\n')
}

test('platform_target_cooldown：保留 15 分钟口径并安全展示剩余时间', async () => {
  const { isPlatformTargetCooldown, cooldownDeadline, formatPlatformCooldown, platformCooldownMessage, PLATFORM_COOLDOWN_FALLBACK } = await import('../lib/platform-cooldown.ts')
  const now = Date.parse('2026-12-24T05:08:00.000Z')
  const error = { code: 'platform_target_cooldown', nextAllowedAt: '2026-12-24T05:20:00.000Z' }
  assert.equal(isPlatformTargetCooldown(error), true)
  assert.equal(isPlatformTargetCooldown(new Error('x')), false)
  assert.equal(cooldownDeadline(error), Date.parse('2026-12-24T05:20:00.000Z'))
  assert.equal(cooldownDeadline({ code: 'platform_target_cooldown', nextAllowedAt: 'not-a-date' }), null)
  const message = platformCooldownMessage(error, now)
  assert.match(message, /15 分钟/)
  assert.match(message, /约 12 分钟/)
  assert.match(message, /\d{2}:\d{2}/)
  assert.match(formatPlatformCooldown(Date.parse('2026-12-24T05:00:00.000Z'), now), /冷却已结束/)
  assert.equal(formatPlatformCooldown(null, now), PLATFORM_COOLDOWN_FALLBACK)
  assert.match(PLATFORM_COOLDOWN_FALLBACK, /15 分钟/)
})

test('C-09 逐项刷新按钮：冷却态只禁用该作品按钮并展示提示，不提供批量刷新', () => {
  const works = read('pages/platform-works.tsx')
  assert.match(works, /import \{ cooldownDeadline, formatPlatformCooldown, isPlatformTargetCooldown, platformCooldownMessage \} from '@\/lib\/platform-cooldown'/)
  assert.match(works, /const \[metricCooldowns, setMetricCooldowns\] = useState<Record<string, number>>\(\{\}\)/)
  assert.match(works, /if \(isPlatformTargetCooldown\(error\)\) \{[\s\S]{0,500}setMetricCooldowns\(\(previous\) => \(\{ \.\.\.previous, \[mirrorID\]: deadline \}\)\)/)
  assert.match(works, /metricCooldownUntil=\{metricCooldowns\[selectedID\] \?\? 0\}/)
  assert.match(works, /const cooldownActive = metricCooldownUntil > now/)
  assert.match(works, /data-cooldown=\{cooldownActive \? 'true' : 'false'\}/)
  assert.match(works, /disabled=\{!!metricRefreshReason \|\| !!metricOperationID \|\| !mirror \|\| cooldownActive\}/)
  assert.match(works, /data-testid="mirror-metrics-cooldown"/)
  assert.match(works, /formatPlatformCooldown\(metricCooldownUntil, now\)/)
  // 冷却状态按 mirrorID 记录，不影响其他作品按钮；红线：无批量刷新入口。
  assert.equal(/批量刷新|全部刷新|refreshAll/.test(works), false)
  const connection = read('components/platform-connection.tsx')
  assert.match(connection, /import \{ isPlatformTargetCooldown, platformCooldownMessage \} from '@\/lib\/platform-cooldown'/)
  assert.match(connection, /toast\.error\(isPlatformTargetCooldown\(error\) \? platformCooldownMessage\(error\) : errorMessage\(error\)\)/)
})

test('E-07 失效态：profile 保留最后已知资料并显式标注 stale，不伪装成当前登录态', () => {
  const connection = read('components/platform-connection.tsx')
  assert.match(connection, /\{connection\.availability !== 'ready' && <p role="status" data-testid="platform-profile-stale-note"/)
  assert.match(connection, /当前连接为“\{availability\.text\}”，以下为上次成功核对的最后已知资料，不代表当前登录态。/)
  // stale 提示只挂在已有 snapshot 分支内，空快照不渲染假资料。
  const snapshotStart = connection.indexOf('{snapshotQuery.data?.snapshot ? <div className="space-y-1.5">')
  const staleAt = connection.indexOf('data-testid="platform-profile-stale-note"')
  assert.ok(snapshotStart > 0 && staleAt > snapshotStart)
  assert.match(connection, /snapshotQuery\.data\?\.snapshot \? <div[\s\S]{0,500}当前连接为/)
})

test('C-09 桌面 IPC：只透传稳定错误码与冷却截止时间，不透传原始错误体', () => {
  const apiError = read('../desktop/src/api-error.ts')
  const ipc = read('../desktop/src/platform-ipc.ts')
  const preload = read('../desktop/src/business-ui-preload.ts')
  const intents = read('../desktop/src/main/business-intents.ts')
  assert.match(apiError, /candidate|rawCode === COOLDOWN_CODE/)
  assert.match(apiError, /normalizeNextAllowedAt\(detail\?\.next_allowed_at\)/)
  assert.match(ipc, /candidate\.userSafe === true && candidate\.code === 'platform_target_cooldown'/)
  assert.match(ipc, /nextAllowedAt\?: string/)
  assert.match(preload, /typeof value\.errorCode !== 'string' \|\| !\/\^\(platform_\|ipc_\)\[a-z_\]\+\$\//)
  assert.match(preload, /Number\.isFinite\(Date\.parse\(value\.nextAllowedAt\)\)/)
  assert.match(intents, /sendResult\('failed', response\.error\.message, undefined, response\.error\.code, response\.error\.nextAllowedAt\)/)
})