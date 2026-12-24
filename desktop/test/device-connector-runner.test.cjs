'use strict';

/**
 * DEV-DC04-D4 · 命令执行器（WS 注入）+ 桌面通道 client/device.ts 单测。
 *
 * 夹具 / mock，不是真机；不得用于真机验收（真机 capturePage / 输入闭环归 Q1 / DEV-DC06）。
 * 覆盖：
 * - 桌面通道六函数 + 目标请求查询：operation / method / path / body 形状；
 * - §5.3 错误码映射（DeviceConnectorError / 前缀识别 / 未知兜底）；
 * - observe 成功回执（base64 / 宽高 / 旋转）、未同意回执 device_policy_denied；
 * - 写类 tap/swipe/scroll/text/key 的 WS 消息形状与稳定等待；
 * - 非法 payload 拒绝（坐标越界 / 时长 / 滚动方向 / 控制符 / 硬禁区 / iOS rotate / 未知键）；
 * - 非回环 WS 拒绝、WS 错误 device_transport_error、握手超时 device_timeout；
 * - 回执上传失败不重试、审计记录；feature 未启用 409 退避 30s。
 */

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  DeviceConnectorClient,
  DeviceConnectorError,
  classifyDeviceError,
} = require('../.build/client/device.js');

const {
  createDeviceCommandRunner,
} = require('../.build/device-connector/command-runner.js');

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

const SESSION = {
  sessionId: 'android:MOCK-A',
  platform: 'android',
  externalId: 'MOCK-A',
  deviceName: 'Mock Device',
  port: 52001,
  embedUrl: 'http://127.0.0.1:52001/?embed=1',
  wsUrl: 'ws://127.0.0.1:52001/ws',
  healthUrl: 'http://127.0.0.1:52001/health',
  rotation: 0,
};

/**
 * 假定时器：回调经 setImmediate 触发（测试不真实等待），
 * 同时记录计划 ms 用于断言稳定等待 / 退避时长。
 */
function makeFakeTimers() {
  const scheduled = new Map();
  let seq = 0;
  const timers = {
    setTimeout(cb, ms) {
      const id = ++seq;
      const immediate = setImmediate(cb);
      scheduled.set(id, { immediate, ms });
      return id;
    },
    clearTimeout(id) {
      const entry = scheduled.get(id);
      if (entry) {
        clearImmediate(entry.immediate);
        scheduled.delete(id);
      }
    },
    pendingMs() { return [...scheduled.values()].map((t) => t.ms); },
  };
  return timers;
}

function makeRegistry(session) {
  const calls = [];
  return {
    calls,
    async startSession(device) {
      calls.push(device);
      return session;
    },
  };
}

function makeCaptureFactory() {
  const captures = [];
  const factory = {
    create(session) {
      return {
        async capture(format) {
          const buffer = Buffer.from(`jpeg-bytes-${captures.length}`);
          captures.push({ session, format, width: 324, height: 720, buffer });
          return { buffer, width: 324, height: 720, format: format || 'jpeg' };
        },
        destroy() {},
      };
    },
    captures,
  };
  return factory;
}

function makeSocketFactory(behavior = {}) {
  const sockets = [];
  const factory = (url, options) => {
    const handlers = {};
    const socket = {
      url,
      options,
      readyState: 1,
      sent: [],
      on(ev, cb) { handlers[ev] = cb; },
      send(data) {
        const parsed = JSON.parse(data);
        this.sent.push(parsed);
        if (behavior.sendError) throw behavior.sendError;
        if (behavior.rejectControl && parsed.type !== 'takeover') {
          setImmediate(() => {
            if (handlers.message) {
              handlers.message(Buffer.from(JSON.stringify({
                type: 'control_rejected',
                code: 'not_controller',
                reason: 'not_controller',
                message: 'not the controller: another client holds the device lease',
              })));
            }
          });
        }
      },
      close() { if (handlers.close) handlers.close(); },
      terminate() { if (handlers.close) handlers.close(); },
    };
    sockets.push(socket);
    if (behavior.open === false) {
      setImmediate(() => { if (handlers.error) handlers.error(new Error('refused')); });
    } else if (behavior.open !== 'manual') {
      setImmediate(() => { if (handlers.open) handlers.open(); });
    }
    return socket;
  };
  return { factory, sockets };
}

function pendingCommand(overrides = {}) {
  return {
    id: 'cmd-1',
    grant_id: 'grant-1',
    run_id: 'run-1',
    action_kind: 'tap',
    payload: { x: 0.52, y: 0.38 },
    deadline_at: '2026-12-17T02:00:00Z',
    generation: 1,
    device: { external_id: 'MOCK-A', platform: 'android', name: 'Mock Device' },
    ...overrides,
  };
}

function makeRunner(opts = {}) {
  const gatewayCalls = [];
  const gateway = async (operation, method, path, body, extraHeaders) => {
    gatewayCalls.push({ operation, method, path, body, extraHeaders });
    if (opts.gatewayError) throw opts.gatewayError;
    return opts.gatewayPayload ?? { claimed: true };
  };
  const client = new DeviceConnectorClient(gateway);
  const registry = opts.registry ?? makeRegistry(SESSION);
  const captureFactory = opts.captureFactory ?? makeCaptureFactory();
  const timers = opts.timers ?? makeFakeTimers();
  const ws = opts.ws ?? makeSocketFactory();
  const runner = createDeviceCommandRunner({
    client,
    registry,
    captureFactory,
    timers,
    wsFactory: ws.factory,
    getSettings: opts.getSettings ?? (() => ({ enabled: true, aiConsent: true })),
    pollingIntervalMs: opts.pollingIntervalMs ?? 1000,
    featureUnavailableBackoffMs: opts.featureBackoffMs ?? 30000,
    wsTimeoutMs: opts.wsTimeoutMs ?? 30,
  });
  return { runner, gatewayCalls, registry, captureFactory, ws, timers, client };
}

function receiptCall(gatewayCalls) {
  return gatewayCalls.find((c) => /\/receipt$/.test(c.path));
}

// ---------------------------------------------------------------------------
// 通道：六函数 + 目标请求查询的路径 / 方法 / body 形状
// ---------------------------------------------------------------------------

test('syncDeviceConnectors：POST /desktop/device-connectors/sync，body 透传', async () => {
  const { client, gatewayCalls } = makeRunner();
  const body = {
    runtime: { name: 'phonebeam', version: '0.1.17', available: true, source: 'bundled', ai_consent: true },
    devices: [{ platform: 'android', external_id: 'MOCK-A', name: 'ONEPLUS', state: 'device', connection: 'usb', os_version: '' }],
  };
  await client.syncDeviceConnectors(body);
  assert.equal(gatewayCalls.length, 1);
  assert.deepEqual(gatewayCalls[0], {
    operation: 'device.connector.sync',
    method: 'POST',
    path: '/desktop/device-connectors/sync',
    body,
    extraHeaders: undefined,
  });
});

test('listPendingDeviceGrants：GET /agent/device-grants/pending，映射两段数组', async () => {
  const { client, gatewayCalls } = makeRunner({
    gatewayPayload: {
      grants: [{ id: 'g1', state: 'pending' }],
      active_grants: [{ id: 'g2', state: 'active' }],
    },
  });
  const result = await client.listPendingDeviceGrants();
  assert.equal(gatewayCalls[0].method, 'GET');
  assert.equal(gatewayCalls[0].path, '/agent/device-grants/pending');
  assert.deepEqual(result.grants, [{ id: 'g1', state: 'pending' }]);
  assert.deepEqual(result.active_grants, [{ id: 'g2', state: 'active' }]);
});

test('ackDeviceGrant：POST …/device-ack，body 含 ack/generation/error_code', async () => {
  const { client, gatewayCalls } = makeRunner();
  await client.ackDeviceGrant('grant-1', 'active', 3, '');
  assert.deepEqual(gatewayCalls[0], {
    operation: 'device.grants.ack',
    method: 'POST',
    path: '/agent/device-grants/grant-1/device-ack',
    body: { ack: 'active', generation: 3, error_code: '' },
    extraHeaders: undefined,
  });
});

test('listPendingDeviceCommands / dispatchDeviceCommand / postDeviceCommandReceipt 路径与 body', async () => {
  const { client, gatewayCalls } = makeRunner();
  await client.listPendingDeviceCommands();
  assert.equal(gatewayCalls[0].method, 'GET');
  assert.equal(gatewayCalls[0].path, '/agent/device/commands/pending');

  await client.dispatchDeviceCommand('cmd-1', 2);
  assert.deepEqual(gatewayCalls[1], {
    operation: 'device.commands.dispatch',
    method: 'POST',
    path: '/agent/device/commands/cmd-1/dispatch',
    body: { generation: 2 },
    extraHeaders: undefined,
  });

  const receipt = { ok: true, result: { duration_ms: 412 }, error_code: '', error_message: '' };
  await client.postDeviceCommandReceipt('cmd-1', receipt);
  assert.deepEqual(gatewayCalls[2], {
    operation: 'device.commands.receipt',
    method: 'POST',
    path: '/agent/device/commands/cmd-1/receipt',
    body: receipt,
    extraHeaders: undefined,
  });
});

test('listConversationTargetRequests：GET 会话目标请求（默认 state=pending）', async () => {
  const { client, gatewayCalls } = makeRunner({
    gatewayPayload: { requests: [{ id: 't1', request_id: 'r1', run_id: '', expires_at: '' }] },
  });
  const result = await client.listConversationTargetRequests('conv-1');
  assert.equal(gatewayCalls[0].method, 'GET');
  assert.equal(gatewayCalls[0].path, '/agent/conversations/conv-1/device-target-requests?state=pending');
  assert.equal(result.requests.length, 1);
});

// ---------------------------------------------------------------------------
// §5.3 错误码映射
// ---------------------------------------------------------------------------

test('DeviceConnectorError 保留 code 与 HTTP 状态', () => {
  const err = new DeviceConnectorError('device_timeout', '操作超时', 409);
  const mapped = classifyDeviceError(err);
  assert.equal(mapped.code, 'device_timeout');
  assert.equal(mapped.httpStatus, 409);
});

test('普通错误按 `code: message` 前缀识别；无法识别落 device_internal', () => {
  assert.equal(classifyDeviceError(new Error('device_offline: 手机未连接')).code, 'device_offline');
  assert.equal(classifyDeviceError(new Error('network down')).code, 'device_internal');
  assert.equal(classifyDeviceError('boom').code, 'device_internal');
});

// ---------------------------------------------------------------------------
// observe：成功回执 / 未同意拒绝
// ---------------------------------------------------------------------------

test('observe 成功：回执带 screenshot_base64、宽高、旋转，不开 WS', async () => {
  const { runner, gatewayCalls, ws, captureFactory } = makeRunner();
  await runner.executeOnce(pendingCommand({ action_kind: 'observe', payload: { note: '看入口' } }));

  const receipt = receiptCall(gatewayCalls);
  assert.ok(receipt, '应已回写回执');
  assert.equal(receipt.body.ok, true);
  assert.equal(receipt.body.width, 324);
  assert.equal(receipt.body.height, 720);
  assert.equal(receipt.body.result.width, 324);
  assert.equal(receipt.body.result.height, 720);
  assert.equal(receipt.body.result.rotation, 0);
  const expected = captureFactory.captures[0].buffer.toString('base64');
  assert.equal(receipt.body.screenshot_base64, expected);
  assert.equal(ws.sockets.length, 0, 'observe 不打开主进程 WS');
});

test('observe 未开启 AI 知情同意：回执 device_policy_denied，不取截图', async () => {
  const { runner, gatewayCalls, captureFactory, ws } = makeRunner({
    getSettings: () => ({ enabled: true, aiConsent: false }),
  });
  await runner.executeOnce(pendingCommand({ action_kind: 'observe', payload: {} }));
  const receipt = receiptCall(gatewayCalls);
  assert.equal(receipt.body.ok, false);
  assert.equal(receipt.body.error_code, 'device_policy_denied');
  assert.equal(captureFactory.captures.length, 0);
  assert.equal(ws.sockets.length, 0);
});

// ---------------------------------------------------------------------------
// 写类：WS 消息形状
// ---------------------------------------------------------------------------

test('tap：先 CAS 派发，WS 发送 {type:tap,x,y}，成功回执含 duration_ms 与后快照摘要', async () => {
  const { runner, gatewayCalls, ws } = makeRunner();
  await runner.executeOnce(pendingCommand({ payload: { x: 0.52, y: 0.38 } }));

  const dispatch = gatewayCalls.find((c) => /\/dispatch$/.test(c.path));
  assert.deepEqual(dispatch, {
    operation: 'device.commands.dispatch',
    method: 'POST',
    path: '/agent/device/commands/cmd-1/dispatch',
    body: { generation: 1 },
    extraHeaders: undefined,
  });
  const socket = ws.sockets[0];
  assert.deepEqual(socket.sent, [{ type: 'takeover' }, { type: 'tap', x: 0.52, y: 0.38 }]);
  const receipt = receiptCall(gatewayCalls);
  assert.equal(receipt.body.ok, true);
  assert.equal(typeof receipt.body.result.duration_ms, 'number');
  assert.match(receipt.body.result.post_snapshot_sha256, /^[0-9a-f]{64}$/);
});

test('0.1.17 租约：控制被 control_rejected 时回执 device_action_failed，不假成功', async () => {
  const { runner, gatewayCalls, ws } = makeRunner({ ws: makeSocketFactory({ rejectControl: true }) });
  await runner.executeOnce(pendingCommand());
  const socket = ws.sockets[0];
  assert.deepEqual(socket.sent, [{ type: 'takeover' }, { type: 'tap', x: 0.52, y: 0.38 }]);
  const receipt = receiptCall(gatewayCalls);
  assert.equal(receipt.body.ok, false);
  assert.equal(receipt.body.error_code, 'device_action_failed');
  assert.match(receipt.body.error_message, /设备控制权未获取/);
});

test('swipe：WS 发送 {type:swipe,x1,y1,x2,y2,duration_ms}，稳定等待 duration+300ms', async () => {
  const { runner, gatewayCalls, ws, timers } = makeRunner();
  await runner.executeOnce(pendingCommand({
    action_kind: 'swipe',
    payload: { x1: 0.2, y1: 0.8, x2: 0.7, y2: 0.3, duration_ms: 300 },
  }));
  assert.deepEqual(ws.sockets[0].sent, [{ type: 'takeover' }, { type: 'swipe', x1: 0.2, y1: 0.8, x2: 0.7, y2: 0.3, duration_ms: 300 }]);
  assert.ok(timers.pendingMs().includes(600), 'swipe 等待 300+300=600ms');
  assert.equal(receiptCall(gatewayCalls).body.ok, true);
});

test('scroll：WS 发送 {type:scroll,x,y,dx,dy}', async () => {
  const { runner, gatewayCalls, ws } = makeRunner();
  await runner.executeOnce(pendingCommand({
    action_kind: 'scroll',
    payload: { x: 0.5, y: 0.5, dx: 0, dy: -1 },
  }));
  assert.deepEqual(ws.sockets[0].sent, [{ type: 'takeover' }, { type: 'scroll', x: 0.5, y: 0.5, dx: 0, dy: -1 }]);
  assert.equal(receiptCall(gatewayCalls).body.ok, true);
});

test('text：WS 发送 {type:text,text}', async () => {
  const { runner, gatewayCalls, ws } = makeRunner();
  await runner.executeOnce(pendingCommand({
    action_kind: 'text',
    payload: { text: '你好 phonebeam' },
  }));
  assert.deepEqual(ws.sockets[0].sent, [{ type: 'takeover' }, { type: 'text', text: '你好 phonebeam' }]);
  assert.equal(receiptCall(gatewayCalls).body.ok, true);
});

test('key：WS 发送 {type:key,name}；iOS rotate 拒绝 device_action_not_supported', async () => {
  const { runner, gatewayCalls, ws } = makeRunner();
  await runner.executeOnce(pendingCommand({ action_kind: 'key', payload: { name: 'back' } }));
  assert.deepEqual(ws.sockets[0].sent, [{ type: 'takeover' }, { type: 'key', name: 'back' }]);
  assert.equal(receiptCall(gatewayCalls).body.ok, true);

  const second = makeRunner();
  await second.runner.executeOnce(pendingCommand({
    action_kind: 'key',
    payload: { name: 'rotate' },
    device: { external_id: 'IOS-1', platform: 'ios', name: 'iPhone' },
  }));
  const receipt = receiptCall(second.gatewayCalls);
  assert.equal(receipt.body.ok, false);
  assert.equal(receipt.body.error_code, 'device_action_not_supported');
  assert.equal(second.ws.sockets.length, 0, 'iOS rotate 不连 WS');
});

// ---------------------------------------------------------------------------
// 非法 payload 拒绝（不连 WS、不发送）
// ---------------------------------------------------------------------------

const invalidCases = [
  ['tap 坐标越界', { action_kind: 'tap', payload: { x: 1.5, y: 0.3 } }, 'device_invalid_args'],
  ['swipe 时长越界', { action_kind: 'swipe', payload: { x1: 0.2, y1: 0.8, x2: 0.7, y2: 0.3, duration_ms: 50 } }, 'device_invalid_args'],
  ['swipe 起点终点过近', { action_kind: 'swipe', payload: { x1: 0.5, y1: 0.5, x2: 0.505, y2: 0.5, duration_ms: 300 } }, 'device_invalid_args'],
  ['scroll 方向非法', { action_kind: 'scroll', payload: { x: 0.5, y: 0.5, dx: 2, dy: 0 } }, 'device_invalid_args'],
  ['scroll 方向双零', { action_kind: 'scroll', payload: { x: 0.5, y: 0.5, dx: 0, dy: 0 } }, 'device_invalid_args'],
  ['text 含控制符', { action_kind: 'text', payload: { text: 'abc\u0001def' } }, 'device_invalid_args'],
  ['text 硬禁区', { action_kind: 'text', payload: { text: '支付密码 123456' } }, 'device_hard_forbidden'],
  ['key 未知键名', { action_kind: 'key', payload: { name: 'reboot' } }, 'device_invalid_args'],
];

for (const [label, overrides, code] of invalidCases) {
  test(`拒绝非法 payload：${label} → ${code}`, async () => {
    const { runner, gatewayCalls, ws } = makeRunner();
    await runner.executeOnce(pendingCommand(overrides));
    const receipt = receiptCall(gatewayCalls);
    assert.equal(receipt.body.ok, false);
    assert.equal(receipt.body.error_code, code);
    assert.equal(ws.sockets.length, 0, '非法 payload 不连 WS');
  });
}

test('tap 含未知字段拒绝 device_invalid_args', async () => {
  const { runner, gatewayCalls, ws } = makeRunner();
  await runner.executeOnce(pendingCommand({ payload: { x: 0.5, y: 0.5, extra: 1 } }));
  const receipt = receiptCall(gatewayCalls);
  assert.equal(receipt.body.error_code, 'device_invalid_args');
  assert.equal(ws.sockets.length, 0);
});

// ---------------------------------------------------------------------------
// 连接安全：非回环拒绝 / WS 错误 / 握手超时
// ---------------------------------------------------------------------------

test('拒绝连接非回环 WS 地址（device_transport_error，不调 WS 工厂）', async () => {
  const externalRegistry = makeRegistry({ ...SESSION, wsUrl: 'ws://192.168.1.10/ws' });
  const { runner, gatewayCalls, ws } = makeRunner({ registry: externalRegistry });
  await runner.executeOnce(pendingCommand());
  const receipt = receiptCall(gatewayCalls);
  assert.equal(receipt.body.ok, false);
  assert.equal(receipt.body.error_code, 'device_transport_error');
  assert.equal(ws.sockets.length, 0, '非回环地址不建立 WS');
});

test('WS 连接错误 → 回执 device_transport_error，且不重试（回执仅一次）', async () => {
  const { runner, gatewayCalls, ws } = makeRunner({ ws: makeSocketFactory({ open: false }) });
  await runner.executeOnce(pendingCommand());
  const receipts = gatewayCalls.filter((c) => /\/receipt$/.test(c.path));
  assert.equal(receipts.length, 1, '失败不自动重试，回执只发一次');
  assert.equal(receipts[0].body.ok, false);
  assert.equal(receipts[0].body.error_code, 'device_transport_error');
  assert.equal(ws.sockets.length, 1);
});

test('WS 握手超时 → 回执 device_timeout', async () => {
  const { runner, gatewayCalls } = makeRunner({ ws: makeSocketFactory({ open: 'manual' }) });
  await runner.executeOnce(pendingCommand());
  const receipt = receiptCall(gatewayCalls);
  assert.equal(receipt.body.ok, false);
  assert.equal(receipt.body.error_code, 'device_timeout');
});

// ---------------------------------------------------------------------------
// 会话启动失败 / 回执上传失败 / 退避 / 审计上限
// ---------------------------------------------------------------------------

test('会话启动失败 → 回执 device_runtime_unavailable', async () => {
  const failingRegistry = {
    calls: [],
    async startSession() { throw new Error('exe 被拦截'); },
  };
  const { runner, gatewayCalls } = makeRunner({ registry: failingRegistry });
  await runner.executeOnce(pendingCommand());
  const receipt = receiptCall(gatewayCalls);
  assert.equal(receipt.body.ok, false);
  assert.equal(receipt.body.error_code, 'device_runtime_unavailable');
});

test('回执上传失败：执行器不抛错、不重试，审计记录 receipt 失败', async () => {
  const { runner, gatewayCalls } = makeRunner({ gatewayError: new Error('network down') });
  await assert.doesNotReject(async () => {
    await runner.executeOnce(pendingCommand());
  });
  const receipts = gatewayCalls.filter((c) => /\/receipt$/.test(c.path));
  assert.equal(receipts.length, 1, '回执失败不重试');
  const audit = runner.getAudit();
  const receiptAudit = audit.find((a) => a.action === 'receipt');
  assert.ok(receiptAudit, '审计应记录回执失败');
  assert.equal(receiptAudit.ok, false);
  assert.ok(receiptAudit.errorCode, '审计应带错误码');
});

test('CAS 派发冲突（claimed:false）→ 回执 device_approval_conflict，不连 WS', async () => {
  const { runner, gatewayCalls, ws } = makeRunner({
    gatewayPayload: { claimed: false },
  });
  await runner.executeOnce(pendingCommand());
  const receipt = receiptCall(gatewayCalls);
  assert.equal(receipt.body.ok, false);
  assert.equal(receipt.body.error_code, 'device_approval_conflict');
  assert.equal(ws.sockets.length, 0);
});

test('feature 未启用（409 agent_feature_unavailable）→ 退避 30s', async () => {
  const { runner, timers } = makeRunner({
    gatewayError: new DeviceConnectorError('agent_feature_unavailable', '设备连接器尚未启用', 409),
  });
  await runner.runOnce();
  assert.ok(timers.pendingMs().includes(30000), '应安排 30s 退避');
  const audit = runner.getAudit();
  assert.equal(audit[0].action, 'poll');
  assert.equal(audit[0].ok, false);
  assert.equal(audit[0].errorCode, 'agent_feature_unavailable');
  await runner.stop();
});

test('审计 ring buffer 上限 50 条，不含文本内容', async () => {
  const { runner } = makeRunner();
  for (let i = 0; i < 55; i += 1) {
    await runner.executeOnce(pendingCommand({ id: `cmd-${i}`, payload: { x: 0.1, y: 0.1 } }));
  }
  const audit = runner.getAudit();
  assert.ok(audit.length <= 50, `审计上限 50，实际 ${audit.length}`);
  for (const entry of audit) {
    assert.equal(entry.text, undefined);
  }
});
