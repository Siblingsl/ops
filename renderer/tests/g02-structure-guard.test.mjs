import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  BASELINE_COMMIT,
  DEFAULT_MANIFEST,
  buildSnapshot,
  collectDeltas,
  evaluateGuard,
  loadManifest,
  runGuard,
} from '../../scripts/g02-structure-guard.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const DECISIONS = fs.readFileSync(path.join(ROOT, 'docs', '90-决策与变更记录.md'), 'utf8')
const MANIFEST = loadManifest()
const BASE = buildSnapshot({ ref: BASELINE_COMMIT })
const CURRENT = buildSnapshot({ source: 'worktree' })

test('G-02：基线 manifest 可由基线 commit 复算，最终工作树全部差异回链 docs/90', () => {
  const result = runGuard()
  assert.equal(result.ok, true)
  assert.equal(result.baselineRoutes, 111)
  // D-232：T12 新增两条 AI 建议路由（server.go，非 /agent 前缀）已由最小扩展采集器追踪并登记，121 -> 123、50 -> 52。
  // D-233（docs/45）：设备连接器新增 17 条 /agent 路由与迁移 00144、flag device_connector，123 -> 140、143 -> 144、52 -> 71。
  // D-245（UINT-W2/W3）：W2/W3 接线新增迁移 00145–00150 与 flag conversation_share，144 -> 150、71 -> 78（路由 140 不变）。
  // D-246（UINT-W4）：W4 接线新增迁移 00151–00156 与 flag content_conversion / agent_routines / external_provider_sync，150 -> 156、78 -> 87（路由 140 不变）。
  // D-247（UINT-W6）：D-05 接线新增迁移 00157（视频切片清单），156 -> 157、87 -> 88（路由 140 不变；D-05 的 7 条非 /agent 路由不进快照）。
  // D-250（UINT-W17 / B-11）：新增迁移 00158（批量授权台账 + 逐项审计）与 flag agent_batch_grant，157 -> 158、88 -> 90（路由 140 不变；授权路由登记在 agent_grants.go，与 B-10 同构）。
  // D-254（W21 / E-17）：新增迁移 00159（workspace_invite.role CHECK 收紧为 editor/viewer，NOT VALID），158 -> 159、90 -> 91（路由 140 不变）。
  // D-255（W22 / B-11）：新增迁移 00160（agent_batch_grant.action_type CHECK 扩展为 readonly/summary），159 -> 160、91 -> 92（路由 140 不变；D-255 占位待 docs/90 回写）。
  // D-261（W-TP 三平台打通）：新增迁移 00161（放开视频号/B站平台与形态），160 -> 161、92 -> 93（路由 140 不变；flag 不变）。
  // D-263/D-264/D-270（BW-71 重开-B5，2026-12-27，经 OrganizerAgent 裁决 A 授权的期望值同步）：补登记 00162–00167 六迁移与五默认关 flag，161 -> 167、93 -> 104（路由 140 不变；exceptions 仍 2）。
  assert.equal(result.checkpointRoutes, 140)
  assert.equal(result.baselineMigrations, 111)
  assert.equal(result.checkpointMigrations, 167)
  assert.equal(result.deltas, 104)
  assert.equal(result.exceptions, 2)

  const computed = collectDeltas(BASE, CURRENT)
  assert.equal(computed.length, MANIFEST.deltas.length)
  for (const delta of computed) {
    const key = `${delta.category}:${delta.id}:${delta.change}`
    const entry = MANIFEST.deltas.find((item) => `${item.category}:${item.id}:${item.change}` === key)
    assert.ok(entry, `manifest 缺少实际差异 ${key}`)
    if (entry.exception) {
      const exception = MANIFEST.exceptions.find((item) => item.category === delta.category && item.id === delta.id)
      assert.ok(exception, `外部例外未登记 ${key}`)
      assert.ok(exception.owner && exception.reason, `外部例外缺少 owner/reason ${key}`)
    } else {
      assert.ok(entry.decision, `结构增量未回链决策 ${key}`)
      assert.match(DECISIONS, new RegExp(`^## ${entry.decision}`, 'm'), `docs/90 无决策 ${entry.decision}`)
    }
  }
})

test('G-02：外部例外只允许 00112/00115 两个显式 WIP，不得静默忽略', () => {
  assert.equal(MANIFEST.exceptions.length, 2)
  assert.deepEqual(
    MANIFEST.exceptions.map((item) => `${item.category}:${item.id}`).sort(),
    ['migration:00112_publish_engine.sql', 'migration:00115_topic_score_rule_range.sql'],
  )
  for (const id of ['00112_publish_engine.sql', '00115_topic_score_rule_range.sql']) {
    const exception = MANIFEST.exceptions.find((item) => item.id === id)
    assert.ok(exception, `${id} 必须显式登记`)
    assert.equal(exception.category, 'migration')
    assert.ok(exception.owner && exception.reason, `${id} 缺少 owner/reason`)
    const delta = MANIFEST.deltas.find((item) => item.id === id)
    assert.ok(delta?.exception, `${id} 必须以显式 exception 登记`)
    assert.equal(delta.decision, null)
  }
})

function assertUnregistered(mutate) {
  const checkpoint = structuredClone(CURRENT)
  const manifest = structuredClone(MANIFEST)
  mutate(checkpoint, manifest)
  assert.throws(
    () => evaluateGuard({ baseline: BASE, checkpoint, manifest, decisionsText: DECISIONS }),
    (error) => error?.code === 'UNREGISTERED_STRUCTURE',
  )
}

test('G-02：新增未登记 Agent 路由会失败', () => {
  assertUnregistered((checkpoint, manifest) => {
    checkpoint.routes.push({ method: 'GET', path: '/agent/unregistered' })
    checkpoint.routes.sort((a, b) => (a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path)))
    manifest.checkpoint.routes = structuredClone(checkpoint.routes)
  })
})

test('G-02：新增未登记数据库迁移会失败', () => {
  assertUnregistered((checkpoint, manifest) => {
    checkpoint.migrations.push('00115_unregistered.sql')
    checkpoint.migrations.sort()
    manifest.checkpoint.migrations = structuredClone(checkpoint.migrations)
  })
})

test('G-02：新增未登记 feature flag 会失败', () => {
  assertUnregistered((checkpoint, manifest) => {
    checkpoint.flags.names.push('unregistered_flag')
    checkpoint.flags.names.sort()
    manifest.checkpoint.flags.names = structuredClone(checkpoint.flags.names)
  })
})

test('G-02：Shell 一级导航/分组变化会失败', () => {
  assertUnregistered((checkpoint, manifest) => {
    checkpoint.shell.nav[0] = { ...checkpoint.shell.nav[0], label: '未登记改名' }
    manifest.checkpoint.shell.nav = structuredClone(checkpoint.shell.nav)
  })
})

test('G-02：delta 回链不存在的 docs/90 决策会失败', () => {
  const manifest = structuredClone(MANIFEST)
  const entry = manifest.deltas.find((item) => item.decision === 'D-190')
  entry.decision = 'D-999'
  assert.throws(
    () => evaluateGuard({ baseline: BASE, checkpoint: CURRENT, manifest, decisionsText: DECISIONS }),
    (error) => error?.code === 'DECISION_NOT_FOUND',
  )
})

test('G-02：守卫 CLI 可在基线 commit 上运行', () => {
  const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'g02-structure-guard.mjs'), '--ref', '3e8be0c1'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /BASELINE PASS 3e8be0c1a6f9/)
})

// D-232（§7.4 / §1.4-6）：T12 的 format-suggest / profile-suggest 注册在 server.go（非 /agent 前缀），
// 采集器做最小范围精确追踪后必须真实纳入 CURRENT.routes，并和 /agent 路由一样受未登记守卫约束。
test('G-02：D-232 两条 AI 建议路由（server.go）被最小采集器追踪并受未登记守卫约束', () => {
  const tracked = [
    { method: 'POST', path: '/accounts/{accountId}/format-suggest' },
    { method: 'POST', path: '/accounts/{accountId}/profile-suggest' },
  ]
  for (const route of tracked) {
    assert.ok(
      CURRENT.routes.some((item) => item.method === route.method && item.path === route.path),
      `CURRENT.routes 应包含 D-232 路由 ${route.method} ${route.path}`,
    )
    assert.ok(
      !BASE.routes.some((item) => item.method === route.method && item.path === route.path),
      `基线 3e8be0c1 不应包含 ${route.method} ${route.path}`,
    )
    const delta = MANIFEST.deltas.find((item) => item.category === 'route'
      && item.id === `${route.method} ${route.path.replace(/\{[^{}]+\}/g, '{id}')}` && item.change === 'added')
    assert.ok(delta, `manifest 应登记 ${route.method} ${route.path} 的 route:added`)
    assert.equal(delta.decision, 'D-232')
  }

  // 同前缀的新增未登记 AI 建议路由仍会被判 UNREGISTERED_STRUCTURE。
  assertUnregistered((checkpoint, manifest) => {
    checkpoint.routes.push({ method: 'POST', path: '/accounts/{accountId}/unregistered-suggest' })
    checkpoint.routes.sort((a, b) => (a.path === b.path ? a.method.localeCompare(b.method) : a.path.localeCompare(b.path)))
    manifest.checkpoint.routes = structuredClone(checkpoint.routes)
  })

  // 若采集器漏掉其中一条（checkpoint 少一条），manifest 的 route:added 会变陈旧并报错——证明登记与采集真实绑定。
  const checkpoint = structuredClone(CURRENT)
  checkpoint.routes = checkpoint.routes.filter((item) => !(item.method === 'POST' && item.path === '/accounts/{accountId}/format-suggest'))
  const manifest = structuredClone(MANIFEST)
  manifest.checkpoint.routes = structuredClone(checkpoint.routes)
  assert.throws(
    () => evaluateGuard({ baseline: BASE, checkpoint, manifest, decisionsText: DECISIONS }),
    (error) => error?.code === 'DELTA_STALE',
  )
})
