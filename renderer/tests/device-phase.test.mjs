import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'
import { sharedNpmAliases } from '../../shared/vite-dep-alias.mjs'

/** DEV-DC02-R0（docs/45 §8.10 / §7.11）：phase 派生八级短路、picker 去重与会话释放。 */

async function withDeviceHooks(run) {
  const previousFetch = globalThis.fetch
  const previousWindow = globalThis.window
  const previousBridge = globalThis.opsDesktopUI
  if (!globalThis.window) globalThis.window = globalThis
  delete globalThis.opsDesktopUI
  const server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, ws: false },
    appType: 'custom',
    define: { __OPS_API_BASE__: JSON.stringify('') },
    resolve: {
      alias: [
        { find: /^@\//, replacement: '/' },
        ...Object.entries(sharedNpmAliases(import.meta.url)).map(([find, replacement]) => ({ find, replacement })),
      ],
    },
  })
  try {
    const mod = await server.ssrLoadModule('/lib/use-device.ts')
    await run(mod)
  } finally {
    await server.close()
    globalThis.fetch = previousFetch
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
    if (previousBridge === undefined) delete globalThis.opsDesktopUI
    else globalThis.opsDesktopUI = previousBridge
  }
}

const activeGrant = {
  id: 'g-1', conversation_id: 'c-1', run_id: 'r-1', device_id: 'd-1',
  device_name: 'ONEPLUS A6000', platform: 'android', short_id: 'a1b2c3d4',
  scope: 'act', state: 'active', generation: 1, device_ack_pending: false,
  created_at: '2026-12-17T02:00:00Z', expires_at: '2026-12-17T02:30:00Z',
}
const revokingGrant = { ...activeGrant, state: 'revoking' }
const pendingGrant = { ...activeGrant, state: 'pending' }

const liveState = { ok: true, state: 'live' }
const disconnectedState = { ok: true, state: 'disconnected' }
const endedState = { ok: true, state: 'ended' }

const command = (state) => ({
  id: 'cmd-1', card_id: 'card-1', grant_id: 'g-1', action_kind: 'tap', state,
  summary: '', pre_snapshot_id: null, post_snapshot_id: null, error_code: null, error_message: null,
  created_at: '2026-12-17T02:00:00Z', updated_at: '2026-12-17T02:00:00Z',
})

const base = {
  grant: activeGrant, commands: [], cardPending: false, sessionState: liveState,
  modelVisionOk: true, lastUserAction: null, deviceMissing: false,
}

test('R0 ①：模型不能看图 → no_vision（最高优先级，覆盖 active 租约）', async () => {
  await withDeviceHooks(({ deriveDevicePhase }) => {
    const result = deriveDevicePhase({ ...base, modelVisionOk: false })
    assert.equal(result.phase, 'no_vision')
    assert.equal(result.label, '当前模型不能看图')
    assert.equal(result.colorToken, '--ops-confirm')
  })
})

test('R0 ②：租约设备在本机找不到 → disconnected', async () => {
  await withDeviceHooks(({ deriveDevicePhase }) => {
    const result = deriveDevicePhase({ ...base, deviceMissing: true })
    assert.equal(result.phase, 'disconnected')
    assert.equal(result.label, '连接已断开')
    assert.equal(result.colorToken, '--ops-danger')
  })
})

test('R0 ③：会话 disconnected/ended 且存在 pending/active 租约 → disconnected', async () => {
  await withDeviceHooks(({ deriveDevicePhase }) => {
    const byActive = deriveDevicePhase({ ...base, sessionState: disconnectedState })
    assert.equal(byActive.phase, 'disconnected')
    const byPending = deriveDevicePhase({ ...base, grant: pendingGrant, sessionState: endedState })
    assert.equal(byPending.phase, 'disconnected')
  })
})

test('R0 ④：租约 revoking：stop → stopping；人工接管 → human_owned', async () => {
  await withDeviceHooks(({ deriveDevicePhase }) => {
    const stopping = deriveDevicePhase({ ...base, grant: revokingGrant, lastUserAction: 'stop' })
    assert.equal(stopping.phase, 'stopping')
    assert.equal(stopping.label, '正在停止')
    assert.equal(stopping.colorToken, '--ops-muted')

    const handed = deriveDevicePhase({ ...base, grant: revokingGrant, lastUserAction: 'handoff' })
    assert.equal(handed.phase, 'human_owned')
    assert.equal(handed.label, '已由你接管')

    const nullAction = deriveDevicePhase({ ...base, grant: revokingGrant, lastUserAction: null })
    assert.equal(nullAction.phase, 'human_owned')
  })
})

test('R0 ⑤：无 pending/active 租约：handoff 且会话 live → human_owned；否则空态', async () => {
  await withDeviceHooks(({ deriveDevicePhase }) => {
    const handedLive = deriveDevicePhase({ ...base, grant: null, lastUserAction: 'handoff', sessionState: liveState })
    assert.equal(handedLive.phase, 'human_owned')

    const empty = deriveDevicePhase({ ...base, grant: null, lastUserAction: null, sessionState: liveState })
    assert.equal(empty.phase, null)
    assert.equal(empty.label, '')
    assert.equal(empty.detail, '')
    assert.equal(empty.colorToken, '')

    const handedDown = deriveDevicePhase({ ...base, grant: null, lastUserAction: 'handoff', sessionState: disconnectedState })
    assert.equal(handedDown.phase, null)
  })
})

test('R0 ⑥：存在待确认卡 → waiting_confirmation', async () => {
  await withDeviceHooks(({ deriveDevicePhase }) => {
    const result = deriveDevicePhase({ ...base, cardPending: true })
    assert.equal(result.phase, 'waiting_confirmation')
    assert.equal(result.label, '等待你确认')
    assert.equal(result.detail, '对话里有一张手机操作确认卡等待你逐张确认。')
    assert.equal(result.colorToken, '--ops-confirm')
  })
})

test('R0 ⑦：queued/dispatched/executing 命令 → acting；终态命令不挡 observing', async () => {
  await withDeviceHooks(({ deriveDevicePhase }) => {
    for (const state of ['queued', 'dispatched', 'executing']) {
      const result = deriveDevicePhase({ ...base, commands: [command(state)] })
      assert.equal(result.phase, 'acting', state)
      assert.equal(result.label, '正在操作')
      assert.equal(result.colorToken, '--ops-accent')
    }
    const settled = deriveDevicePhase({ ...base, commands: [command('succeeded')] })
    assert.equal(settled.phase, 'observing')
  })
})

test('R0 ⑧：租约 active 且无卡片/在途命令 → observing', async () => {
  await withDeviceHooks(({ deriveDevicePhase }) => {
    const result = deriveDevicePhase({ ...base })
    assert.equal(result.phase, 'observing')
    assert.equal(result.label, '观察中')
    assert.equal(result.detail, 'AI 正在查看手机画面，不会点击。')
    assert.equal(result.colorToken, '--ops-accent')
  })
})

test('R0：七个 phase 的 label/detail/颜色 token 与 §8.3.C 表一致', async () => {
  await withDeviceHooks(({ deriveDevicePhase }) => {
    const cases = [
      { input: { ...base }, expected: ['observing', '观察中', 'AI 正在查看手机画面，不会点击。', '--ops-accent'] },
      { input: { ...base, commands: [command('queued')] }, expected: ['acting', '正在操作', 'AI 正在执行一条已确认的动作。', '--ops-accent'] },
      { input: { ...base, cardPending: true }, expected: ['waiting_confirmation', '等待你确认', '对话里有一张手机操作确认卡等待你逐张确认。', '--ops-confirm'] },
      { input: { ...base, grant: revokingGrant, lastUserAction: 'handoff' }, expected: ['human_owned', '已由你接管', 'AI 已停止操作，你可以直接操作手机画面。', '--ops-muted'] },
      { input: { ...base, grant: revokingGrant, lastUserAction: 'stop' }, expected: ['stopping', '正在停止', '正在撤销授权并停止 AI 操作。', '--ops-muted'] },
      { input: { ...base, deviceMissing: true }, expected: ['disconnected', '连接已断开', '手机已断开，请重新连接数据线后刷新。', '--ops-danger'] },
      { input: { ...base, modelVisionOk: false }, expected: ['no_vision', '当前模型不能看图', '请切换支持看图的模型后再让 AI 操作手机。', '--ops-confirm'] },
    ]
    for (const { input, expected: [phase, label, detail, colorToken] } of cases) {
      const result = deriveDevicePhase(input)
      assert.deepEqual([result.phase, result.label, result.detail, result.colorToken], [phase, label, detail, colorToken])
    }
  })
})

test('R0：picker 去重键格式正确，同一 request_id 只记录一次', async () => {
  await withDeviceHooks(({ pickerSeenKey, isPickerSeen, markPickerSeen }) => {
    assert.equal(pickerSeenKey('req-1'), 'ops.device.pickerSeen.req-1')
    const store = new Map()
    const storage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, v),
    }
    assert.equal(isPickerSeen('req-1', storage), false)
    markPickerSeen('req-1', storage)
    assert.equal(isPickerSeen('req-1', storage), true)
    assert.equal(isPickerSeen('req-2', storage), false)
    // 重复标记幂等，不抛错。
    markPickerSeen('req-1', storage)
    assert.equal(isPickerSeen('req-1', storage), true)
  })
})

test('R0：卸载释放会话——空 sessionId 不调用桥；有 sessionId 调一次 deviceReleaseSession', async () => {
  await withDeviceHooks(async ({ releaseTrackedDeviceSession }) => {
    const calls = []
    globalThis.opsDesktopUI = {
      deviceReleaseSession: async (sessionId) => { calls.push(sessionId); return { ok: true } },
    }
    await releaseTrackedDeviceSession(null)
    assert.deepEqual(calls, [])

    await releaseTrackedDeviceSession('g-9')
    assert.deepEqual(calls, ['g-9'])
  })
})
