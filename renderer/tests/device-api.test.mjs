import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'vite'
import { sharedNpmAliases } from '../../shared/vite-dep-alias.mjs'

/** DEV-DC02-R0（docs/45 §5.1 / §5.2 / §5.3 / §7.11）：渲染器设备连接器客户端契约。 */

async function withDeviceApi(run) {
  const previousFetch = globalThis.fetch
  const previousWindow = globalThis.window
  if (!globalThis.window) globalThis.window = globalThis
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
    const mod = await server.ssrLoadModule('/lib/device-api.ts')
    const apiMod = await server.ssrLoadModule('/lib/api.ts')
    await run(mod, apiMod)
  } finally {
    await server.close()
    globalThis.fetch = previousFetch
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const EXPECTED_CODES = [
  'agent_feature_unavailable',
  'device_not_found',
  'device_offline',
  'device_unauthorized',
  'device_grant_missing',
  'device_foreground_busy',
  'device_approval_conflict',
  'device_hard_forbidden',
  'device_scope_denied',
  'device_policy_denied',
  'device_model_no_vision',
  'device_invalid_args',
  'device_budget_exceeded',
  'device_timeout',
  'device_action_failed',
  'device_action_not_supported',
  'device_runtime_unavailable',
  'device_transport_error',
  'device_internal',
]

test('R0：错误码表恰好覆盖 §5.3 的 19 个码，且不含 unknown 兜底码', async () => {
  await withDeviceApi(async ({ DEVICE_ERROR_CODES }) => {
    assert.equal(DEVICE_ERROR_CODES.length, 19)
    assert.equal(new Set(DEVICE_ERROR_CODES).size, 19)
    assert.deepEqual([...DEVICE_ERROR_CODES], EXPECTED_CODES)
    assert.ok(DEVICE_ERROR_CODES.every((code) => code !== 'unknown' && code.startsWith('device_') || code === 'agent_feature_unavailable'))
  })
})

test('R0：19 个码各有独立中文提示，不存在共用兜底句', async () => {
  await withDeviceApi(async ({ DEVICE_ERROR_CODES, DEVICE_ERROR_HINTS }) => {
    assert.deepEqual(Object.keys(DEVICE_ERROR_HINTS).sort(), [...DEVICE_ERROR_CODES].sort())
    const hints = Object.values(DEVICE_ERROR_HINTS)
    assert.equal(hints.length, 19)
    for (const hint of hints) {
      assert.ok(hint.length > 6, '提示不能为空泛短语')
      assert.match(hint, /[\u4e00-\u9fa5]/, '提示必须是中文')
      assert.doesNotMatch(hint, /未知错误|unknown/)
    }
    // 独立文案：任意两条不得相同（共用兜底会掩盖真实原因）。
    assert.equal(new Set(hints).size, 19)
  })
})

test('R0：deviceErrorHint 已知码给中文提示，表外码原样透出服务端 message', async () => {
  await withDeviceApi(async ({ deviceErrorCode, deviceErrorHint, deviceHintForCode }, { ApiError }) => {
    const offline = new ApiError(409, 'device_offline', '手机已断开', undefined, 'req-000000000001')
    assert.equal(deviceErrorCode(offline), 'device_offline')
    assert.equal(deviceErrorHint(offline), '手机未连接或已断开；请检查数据线、解锁屏幕并保持 USB 调试授权后重试。')

    const busy = new ApiError(409, 'device_foreground_busy', '前台正被占用')
    assert.equal(deviceErrorHint(busy), '已有设备正在被操作，请先停止它，再选择新的手机。')
    assert.equal(deviceHintForCode('device_foreground_busy'), '已有设备正在被操作，请先停止它，再选择新的手机。')

    // 表外码不吞：返回服务端 message（含请求 ID 后缀），不能替换成通用文案。
    const tableMiss = new ApiError(502, 'gateway_side_error', '上游网关返回 502', undefined, 'req-abcdef123456')
    assert.equal(deviceErrorCode(tableMiss), '')
    assert.match(deviceErrorHint(tableMiss), /上游网关返回 502/)
    assert.match(deviceErrorHint(tableMiss), /abcdef123456/)
    assert.equal(deviceHintForCode('gateway_side_error'), '')

    assert.equal(deviceErrorHint(new Error('网络已断开')), '网络已断开')
    assert.equal(deviceErrorCode({ code: 'device_internal' }), '')
  })
})

test('R0：轮询间隔常量与 §7.11.A 对照表一致', async () => {
  await withDeviceApi(async ({
    DEVICE_POLL_TARGET_REQUESTS_MS,
    DEVICE_POLL_GRANTS_MS,
    DEVICE_POLL_COMMANDS_MS,
    DEVICE_DISCOVERY_ACTIVE_MS,
    DEVICE_DISCOVERY_IDLE_MS,
    DEVICE_GRANT_RECONCILE_MS,
    DEVICE_COMMAND_PENDING_MS,
    DEVICE_HEALTH_FRAME_MS,
  }) => {
    // 渲染器：目标请求 1.5s、租约 1.5s、命令状态 1s。
    assert.equal(DEVICE_POLL_TARGET_REQUESTS_MS, 1500)
    assert.equal(DEVICE_POLL_GRANTS_MS, 1500)
    assert.equal(DEVICE_POLL_COMMANDS_MS, 1000)
    // 主进程：发现活跃 2s / 空闲 10s、租约对账 1.5s、命令领取 1s、出帧判定 200ms。
    assert.equal(DEVICE_DISCOVERY_ACTIVE_MS, 2000)
    assert.equal(DEVICE_DISCOVERY_IDLE_MS, 10000)
    assert.equal(DEVICE_GRANT_RECONCILE_MS, 1500)
    assert.equal(DEVICE_COMMAND_PENDING_MS, 1000)
    assert.equal(DEVICE_HEALTH_FRAME_MS, 200)
  })
})

test('R0：服务端封装只用 §5.1 已登记路径，不调 /tools/device/*', async () => {
  await withDeviceApi(async ({ deviceApi }) => {
    const calls = []
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), method: init?.method ?? 'GET', body: init?.body })
      return jsonResponse(200, {})
    }
    await deviceApi.listDevices()
    await deviceApi.capabilities()
    await deviceApi.createGrant('conv-1', {
      device_id: 'dev-1', scope: 'act', run_id: 'run-1', request_id: 'req-1',
    })
    await deviceApi.listGrants('conv-1')
    await deviceApi.revokeGrant('grant-1')
    await deviceApi.handoffGrant('grant-1')
    await deviceApi.listPendingTargetRequests('conv-1')
    await deviceApi.dismissTargetRequest('tr-1')
    await deviceApi.confirmCommand({
      run_id: 'run-1', request_id: 'req-1', card_id: 'card-1', approval_hash: 'f'.repeat(64),
    })
    await deviceApi.cancelCommandCard('card-1')
    await deviceApi.listCommands('conv-1')
    assert.deepEqual(calls.map((c) => [c.method, c.url.replace(/^http:\/\/[^/]+/, '')]), [
      ['GET', '/api/v1/agent/devices'],
      ['GET', '/api/v1/agent/device/capabilities'],
      ['POST', '/api/v1/agent/conversations/conv-1/device-grants'],
      ['GET', '/api/v1/agent/conversations/conv-1/device-grants'],
      ['DELETE', '/api/v1/agent/device-grants/grant-1'],
      ['POST', '/api/v1/agent/device-grants/grant-1/handoff'],
      ['GET', '/api/v1/agent/conversations/conv-1/device-target-requests?state=pending'],
      ['POST', '/api/v1/agent/device-target-requests/tr-1/dismiss'],
      ['POST', '/api/v1/agent/device/commands'],
      ['POST', '/api/v1/agent/device/cards/card-1/cancel'],
      ['GET', '/api/v1/agent/device/commands?conversation_id=conv-1&limit=50'],
    ])
    // 确认请求体只带 run_id/request_id/card_id/approval_hash，不传 grant_id。
    const confirmBody = JSON.parse(calls[8].body)
    assert.deepEqual(Object.keys(confirmBody).sort(), ['approval_hash', 'card_id', 'request_id', 'run_id'])
    assert.equal(confirmBody.approval_hash, 'f'.repeat(64))
    // 渲染器不暴露任何 /tools/device 路径。
    for (const call of calls) assert.doesNotMatch(call.url, /\/tools\/device\//)
  })
})

test('R0：客户端不暴露任何批量 / 全部执行入口（红线 1 的渲染器侧）', async () => {
  await withDeviceApi(async ({ deviceApi }) => {
    const names = Object.keys(deviceApi)
    for (const name of names) {
      assert.doesNotMatch(name, /batch|all|execute_all|bulk/i, name)
    }
    assert.deepEqual(names.sort(), [
      'ackDeviceGrant', 'cancelCommandCard', 'capabilities', 'confirmCommand', 'createGrant',
      'dismissTargetRequest', 'handoffGrant', 'listCommands', 'listDevices', 'listGrants',
      'listPendingGrants', 'listPendingTargetRequests', 'revokeGrant',
    ])
  })
})

test('R0：fetchDeviceSnapshot 带鉴权拉私有截图并返回 Blob，objectURL 由调用方释放', async () => {
  await withDeviceApi(async ({ fetchDeviceSnapshot }) => {
    const calls = []
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])
    globalThis.fetch = async (url, init) => {
      calls.push({ url: String(url), method: init?.method ?? 'GET', credentials: init?.credentials })
      return new Response(bytes, { status: 200, headers: { 'Content-Type': 'image/jpeg' } })
    }
    const blob = await fetchDeviceSnapshot('snap-1')
    assert.equal(blob.type, 'image/jpeg')
    assert.equal(blob.size, bytes.length)
    assert.deepEqual(calls, [
      { url: '/api/v1/agent/device/snapshots/snap-1', method: 'GET', credentials: 'include' },
    ])
  })
})
