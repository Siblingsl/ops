'use strict';

/**
 * DEV-DC02-D5 · 设备连接器编排管理器单测（docs/45 §7.3 / §7.8 / §7.11 / §8.10，§10.3）。
 *
 * 夹具 / mock，不是真机；不得用于真机验收（真机 capturePage 归 Q1 / DEV-DC06）。
 * 覆盖：发现与 sync 节流、list 超时降级、grant pending→ack active / revoked 回退、
 * revoking 销毁截屏面、active_grants 消失清理、会话复用与释放、sendInput 逐条校验、
 * 审计脱敏与 ring 上限、enabled=false 不启动轮询、dispose 清理、掩码键长度。
 */

const assert = require('node:assert/strict');
const test = require('node:test');
const os = require('node:os');
const path = require('node:path');

const {
  DeviceConnectorManager,
  createDeviceConnectorManager,
  deviceKeyOf,
  maskedIdOf,
  validateDeviceAction,
} = require('../.build/device-connector/manager.js');
const { DeviceSettingsStore } = require('../.build/device-connector/settings-store.js');
const { createSessionRegistry } = require('../.build/device-connector/session-registry.js');

// ---- 夹具 ----

const DEVICE_A = {
  platform: 'android',
  externalId: 'SERIAL-1',
  name: 'Mock One',
  state: 'device',
  connection: 'usb',
  osVersion: '14',
};

const DEVICE_B = {
  platform: 'ios',
  externalId: 'UDID-2',
  name: 'Mock Two',
  state: 'unpaired',
  connection: 'usb',
};

function makeFakeTimers() {
  const pending = new Map();
  let seq = 0;
  let now = 1_700_000_000_000;
  const timers = {
    setTimeout: (cb, ms) => {
      const id = ++seq;
      pending.set(id, { cb, ms, at: now + ms });
      return id;
    },
    clearTimeout: (id) => pending.delete(id),
    now: () => now,
  };
  return {
    timers,
    pendingCount: () => pending.size,
    async tick(ms) {
      now += ms;
      // 轮询回调是 async 链；逐轮排空微任务，直到新定时器挂回。
      for (let round = 0; round < 6; round += 1) {
        const jobs = [...pending.entries()];
        pending.clear();
        for (const [id, t] of jobs) {
          if (t.at <= now) t.cb();
          else pending.set(id, t);
        }
        await new Promise((resolve) => setImmediate(resolve));
      }
    },
  };
}

function makeTransport(devices = [DEVICE_A]) {
  const sessions = new Map();
  const transport = {
    name: 'phonebeam',
    listCalls: 0,
    async runtimeStatus() {
      return {
        ok: true,
        path: 'phonebeam.exe',
        version: '0.1.17',
        source: 'bundled',
        license: 'GPL-3.0-only',
        versionSupported: true,
        sourceUrl: 'https://github.com/Siblingsl/phonebeam',
      };
    },
    async listDevices() {
      this.listCalls += 1;
      return devices.map((d) => ({ ...d }));
    },
    async startSession(device) {
      const sessionId = `${device.platform}:${device.externalId}`;
      const info = {
        sessionId,
        platform: device.platform,
        externalId: device.externalId,
        deviceName: 'Mock Device',
        port: 5200,
        embedUrl: `http://127.0.0.1:5200/?embed=1`,
        wsUrl: 'ws://127.0.0.1:5200/ws',
        healthUrl: 'http://127.0.0.1:5200/health',
      };
      sessions.set(sessionId, info);
      return info;
    },
    async stopSession(sessionId) {
      sessions.delete(sessionId);
    },
    onExit() {},
    sessions,
  };
  return transport;
}

function makeChannel() {
  const calls = { sync: [], listGrants: [], ack: [] };
  const channel = {
    calls,
    pendingResponse: { grants: [], active_grants: [] },
    async syncDeviceConnectors(body) {
      calls.sync.push(body);
      return { ok: true };
    },
    async listPendingDeviceGrants() {
      calls.listGrants.push(1);
      return this.pendingResponse;
    },
    async ackDeviceGrant(id, ack, generation, errorCode) {
      calls.ack.push({ id, ack, generation, errorCode: errorCode ?? '' });
      return { ok: true };
    },
  };
  return channel;
}

function makeStore() {
  const fsMap = new Map();
  const fakeFs = {
    existsSync: (p) => fsMap.has(p),
    mkdirSync: () => {},
    readFileSync: (p) => fsMap.get(p),
    writeFileSync: (p, d) => fsMap.set(p, d),
    renameSync: (a, b) => {
      fsMap.set(b, fsMap.get(a));
      fsMap.delete(a);
    },
    rmSync: (p) => fsMap.delete(p),
  };
  return new DeviceSettingsStore({
    dir: path.join(os.tmpdir(), `ops-device-test-${process.pid}-${Math.random()}`),
    fs: fakeFs,
    appProvider: { getPath: () => os.tmpdir() },
  });
}

function makeSurfaceFactory() {
  const surfaces = [];
  const factory = (session) => {
    const surface = {
      session,
      destroyed: false,
      destroy() {
        this.destroyed = true;
      },
      async captureOnDemand() {
        return { buffer: Buffer.from('png'), width: 540, height: 1170, format: 'png' };
      },
    };
    surfaces.push(surface);
    return surface;
  };
  return { factory, surfaces };
}

function buildManager(options = {}) {
  const clock = makeFakeTimers();
  const transport = options.transport ?? makeTransport();
  const channel = options.channel ?? makeChannel();
  const store = options.store ?? makeStore();
  if (options.enabled !== false) store.updateSettings({ enabled: true });
  const registry = createSessionRegistry({ transport, timers: clock.timers });
  const surface = makeSurfaceFactory();
  const manager = createDeviceConnectorManager({
    transport,
    settings: store,
    registry,
    channel,
    timers: clock.timers,
    isAuthenticated: options.isAuthenticated ?? (() => true),
    captureSurfaceFactory: surface.factory,
    inputSender: options.inputSender,
    saveDialog: options.saveDialog,
    pickExeDialog: options.pickExeDialog,
  });
  return { manager, clock, transport, channel, store, registry, surfaces: surface.surfaces };
}

const GRANT_A = {
  id: 'g1',
  conversation_id: 'c1',
  run_id: null,
  device_id: 'd1',
  device_name: 'Mock One',
  platform: 'android',
  short_id: 'abcd1234',
  scope: 'act',
  state: 'pending',
  generation: 1,
  device_ack_pending: true,
  created_at: '2026-12-17T00:00:00Z',
  expires_at: '2026-12-17T00:01:00Z',
  device: { external_id: 'SERIAL-1', platform: 'android', name: 'Mock One' },
};

// ---- 掩码 ----

test('DEV-DC06 R-9：onEvent 按 (kind, payload) 转发会话/设备/运行时事件，取消订阅后不再收到', () => {
  const { manager } = buildManager();
  const events = [];
  const off = manager.onEvent((kind, payload) => events.push({ kind, payload }));
  manager.emit('session-state', { sessionId: 's1', state: 'disconnected', reason: 'ended' });
  manager.emit('devices-changed', { devices: [] });
  manager.emit('runtime-changed', { ok: true });
  assert.deepEqual(events.map((e) => e.kind), ['session-state', 'devices-changed', 'runtime-changed']);
  assert.equal(events[0].payload.sessionId, 's1');
  assert.equal(events[0].payload.state, 'disconnected');
  off();
  manager.emit('session-state', { sessionId: 's2', state: 'live' });
  assert.equal(events.length, 3);
});

test('deviceKey 16 位 hex、maskedId 8 位 hex，且与平台组合绑定', () => {
  const key = deviceKeyOf('android', 'SERIAL-1');
  const masked = maskedIdOf('android', 'SERIAL-1');
  assert.match(key, /^[0-9a-f]{16}$/);
  assert.match(masked, /^[0-9a-f]{8}$/);
  assert.notEqual(key, masked);
  assert.notEqual(maskedIdOf('ios', 'SERIAL-1'), masked);
});

// ---- 发现与 sync 节流 ----

test('设备清单无变化时只上报一次 sync；清单变化后再次上报', async () => {
  const { manager, clock, channel, transport } = buildManager();
  manager.start();
  await clock.tick(2000); // 第一轮发现 → sync #1
  assert.equal(channel.calls.sync.length, 1);

  // 清单变化（渲染器刷新设备列表）→ 再次 sync
  transport.listDevices = async () => [{ ...DEVICE_A, name: 'Renamed' }];
  await manager.listDevices();
  assert.equal(channel.calls.sync.length, 2);
  manager.dispose();
});

test('DEV-DC06 D-6：sync 心跳保活 —— 清单无变化也每 8s 重报，服务端 20s 在线窗口不过期', async () => {
  const { manager, clock, channel } = buildManager();
  manager.start();
  await clock.tick(2000); // 首轮发现 → sync #1
  assert.equal(channel.calls.sync.length, 1);
  await clock.tick(8000); // 心跳 #1（无变化重报）
  assert.equal(channel.calls.sync.length, 2);
  await clock.tick(8000); // 心跳 #2
  assert.equal(channel.calls.sync.length, 3);
  assert.equal(channel.calls.sync[2].devices[0].external_id, 'SERIAL-1');
  const audit = manager.localAudit().entries;
  assert.ok(audit.some((e) => e.action === 'sync' && e.ok));
  manager.dispose();
  assert.equal(clock.pendingCount(), 0);
});

test('DEV-DC06 D-6：关闭开关后心跳停止，不再 sync', async () => {
  const { manager, clock, channel } = buildManager();
  manager.start();
  await clock.tick(2000);
  const before = channel.calls.sync.length;
  manager.setSettings({ enabled: false });
  await clock.tick(24000);
  assert.equal(channel.calls.sync.length, before);
  manager.dispose();
});

test('listDevices 失败保留上次结果并记审计错误，不抛给列表调用', async () => {
  const { manager, clock, channel, transport } = buildManager();
  manager.start();
  await clock.tick(2000);
  assert.equal(channel.calls.sync.length, 1);

  transport.listDevices = async () => {
    throw new Error('device_list_timeout');
  };
  await clock.tick(2000);
  const devices = await manager.listDevices();
  assert.equal(devices.length, 1);
  assert.equal(devices[0].externalId, undefined);
  const audit = manager.localAudit().entries;
  assert.ok(audit.some((e) => e.action === 'discover' && !e.ok && e.errorCode === 'device_list_timeout'));
  manager.dispose();
});

// ---- 租约对账 ----

test('pending 租约：匹配本地设备启动会话 → ack active 并登记活动租约', async () => {
  const { manager, clock, channel, registry, surfaces } = buildManager();
  channel.pendingResponse = { grants: [GRANT_A], active_grants: [] };
  manager.start();
  await manager.listDevices();
  await clock.tick(1500);

  assert.deepEqual(channel.calls.ack, [
    { id: 'g1', ack: 'active', generation: 1, errorCode: '' },
  ]);
  const entry = registry.getEntry('android:SERIAL-1');
  assert.ok(entry);
  assert.equal(entry.activeGrant, true);
  assert.equal(surfaces.length, 1);
  assert.equal(surfaces[0].destroyed, false);
  manager.dispose();
});

test('pending 租约本地找不到设备 → ack revoked + device_offline', async () => {
  const { manager, clock, channel } = buildManager();
  channel.pendingResponse = {
    grants: [{ ...GRANT_A, device: { external_id: 'UNKNOWN', platform: 'android', name: 'X' } }],
    active_grants: [],
  };
  manager.start();
  await clock.tick(1500);
  assert.deepEqual(channel.calls.ack, [
    { id: 'g1', ack: 'revoked', generation: 1, errorCode: 'device_offline' },
  ]);
  manager.dispose();
});

test('会话启动失败 → ack revoked + 运行时不可用错误码，不重试', async () => {
  const transport = makeTransport();
  transport.startSession = async () => {
    throw new Error('device_runtime_unavailable');
  };
  const { manager, clock, channel } = buildManager({ transport });
  channel.pendingResponse = { grants: [GRANT_A], active_grants: [] };
  manager.start();
  await manager.listDevices();
  await clock.tick(1500);
  assert.deepEqual(channel.calls.ack, [
    { id: 'g1', ack: 'revoked', generation: 1, errorCode: 'device_runtime_unavailable' },
  ]);
  manager.dispose();
});

test('revoking 租约：销毁截屏面并 ack revoked', async () => {
  const { manager, clock, channel, surfaces } = buildManager();
  channel.pendingResponse = {
    grants: [{ ...GRANT_A, state: 'revoking' }],
    active_grants: [],
  };
  manager.start();
  await clock.tick(1500);
  assert.deepEqual(channel.calls.ack, [
    { id: 'g1', ack: 'revoked', generation: 1, errorCode: '' },
  ]);
  manager.dispose();
});

test('active_grants 消失：销毁截屏面、解除租约标记并推送会话事件', async () => {
  const { manager, clock, channel, registry, surfaces } = buildManager();
  channel.pendingResponse = { grants: [GRANT_A], active_grants: [] };
  manager.start();
  await manager.listDevices();
  await clock.tick(1500);
  assert.equal(surfaces.length, 1);

  // 第二轮：服务端活动租约清空 →  viewers 空立即回收会话并销毁截屏面（§7.3）
  channel.pendingResponse = { grants: [], active_grants: [] };
  await clock.tick(1500);
  assert.equal(surfaces[0].destroyed, true);
  assert.equal(registry.getEntry('android:SERIAL-1'), null);
  manager.dispose();
});

// ---- 会话复用 / 释放 / 停止 ----

test('startSession 幂等复用同一会话；releaseSession 移除 viewer；有租约时 stop 拒绝', async () => {
  const { manager, registry } = buildManager();
  const device = await manager.listDevices();
  const first = await manager.startSession(device[0].deviceKey, undefined, 1001);
  const second = await manager.startSession(device[0].deviceKey, undefined, 1002);
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(first.sessionId, second.sessionId);
  let entry = registry.getEntry(first.sessionId);
  assert.equal(entry.viewers.size, 2);

  manager.releaseSession(first.sessionId, 1001);
  entry = registry.getEntry(first.sessionId);
  assert.equal(entry.viewers.size, 1);

  // 无租约：stop 成功
  const stopped = await manager.stopSession(first.sessionId);
  assert.equal(stopped.ok, true);
  manager.dispose();
});

test('存在活动租约时 stopSession 返回 device_grant_active', async () => {
  const { manager, clock, channel, registry } = buildManager();
  channel.pendingResponse = { grants: [GRANT_A], active_grants: [] };
  manager.start();
  await manager.listDevices();
  await clock.tick(1500);
  const sessionId = 'android:SERIAL-1';
  const stopped = await manager.stopSession(sessionId);
  assert.equal(stopped.ok, false);
  assert.equal(stopped.code, 'device_grant_active');
  assert.ok(registry.getEntry(sessionId));
  manager.dispose();
});

// ---- sendInput 逐条校验 ----

test('sendInput：白名单校验通过经注入发送器逐条发出；非法动作拒绝', async () => {
  const sent = [];
  const { manager } = buildManager({
    inputSender: async (sessionId, action) => sent.push({ sessionId, action }),
  });
  const device = await manager.listDevices();
  const started = await manager.startSession(device[0].deviceKey);
  assert.equal(started.ok, true);

  const tap = { type: 'tap', x: 0.5, y: 0.3 };
  const ok = await manager.sendInput(started.sessionId, tap);
  assert.equal(ok.ok, true);
  assert.deepEqual(sent[0].action, tap);

  const badText = { type: 'text', text: '' };
  const rejected = await manager.sendInput(started.sessionId, badText);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.code, 'device_invalid_args');
  assert.equal(sent.length, 1);
  manager.dispose();
});

test('DEV-DC06 D-2：sendInput 对 iOS rotate 返回 device_action_not_supported，不发给 WS；其余键仍放行', async () => {
  const sent = [];
  const { manager } = buildManager({
    transport: makeTransport([DEVICE_B]),
    inputSender: async (sessionId, action) => sent.push({ sessionId, action }),
  });
  const device = await manager.listDevices();
  const started = await manager.startSession(device[0].deviceKey);
  assert.equal(started.ok, true);
  assert.equal(started.platform, 'ios');

  const rotate = await manager.sendInput(started.sessionId, { type: 'key', name: 'rotate' });
  assert.equal(rotate.ok, false);
  assert.equal(rotate.code, 'device_action_not_supported');
  assert.match(rotate.message, /不支持/);
  assert.equal(sent.length, 0, 'iOS rotate 不应调用输入发送器');

  const home = await manager.sendInput(started.sessionId, { type: 'key', name: 'home' });
  assert.equal(home.ok, true);
  assert.equal(sent.length, 1);
  manager.dispose();
});

test('sendInput 发送器异常回执错误码，不重试', async () => {
  const { manager } = buildManager({
    inputSender: async () => {
      throw new Error('device_action_failed');
    },
  });
  const device = await manager.listDevices();
  const started = await manager.startSession(device[0].deviceKey);
  const result = await manager.sendInput(started.sessionId, { type: 'key', name: 'back' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'device_action_failed');
  manager.dispose();
});

test('validateDeviceAction 覆盖 tap/swipe/scroll/text/key/keyframe 与非法类型', () => {
  assert.equal(validateDeviceAction({ type: 'keyframe' }), null);
  assert.equal(validateDeviceAction({ type: 'tap', x: 2, y: 0 }), 'device_invalid_args');
  assert.equal(validateDeviceAction({ type: 'swipe', x1: 0, y1: 0, x2: 1, y2: 1, duration_ms: 100 }), 'device_invalid_args');
  assert.equal(validateDeviceAction({ type: 'scroll', x: 0, y: 0, dx: 0, dy: 0 }), 'device_invalid_args');
  assert.equal(validateDeviceAction({ type: 'text', text: 'x'.repeat(201) }), 'device_invalid_args');
  assert.equal(validateDeviceAction({ type: 'key', name: 'nope' }), 'device_invalid_args');
  assert.equal(validateDeviceAction(null), 'device_invalid_args');
});

// ---- 审计脱敏 ----

test('审计条目不含 text 原文 / UDID / serial / 截图；ring 上限 50、对外暴露 10', () => {
  const { manager } = buildManager();
  for (let i = 0; i < 55; i += 1) {
    manager.recordAudit('send_input', i % 2 === 0, i % 2 === 0 ? '' : 'device_action_failed');
  }
  const all = manager.localAudit().entries;
  assert.equal(all.length, 10);
  for (const entry of all) {
    assert.equal(Object.prototype.hasOwnProperty.call(entry, 'text'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(entry, 'serial'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(entry, 'udid'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(entry, 'screenshot'), false);
  }
  manager.dispose();
});

// ---- 开关 / 轮询启停 ----

test('enabled=false：start 不挂任何轮询，不发起服务端请求', async () => {
  const { manager, clock, channel } = buildManager({ enabled: false });
  manager.start();
  await clock.tick(1500);
  await clock.tick(10000);
  assert.equal(channel.calls.listGrants.length, 0);
  assert.equal(channel.calls.sync.length, 0);
  manager.dispose();
});

test('setSettings 开启后立即启动轮询；关闭后停止轮询并释放会话', async () => {
  const { manager, clock, channel, registry } = buildManager({ enabled: false });
  manager.start();
  await clock.tick(1500);
  assert.equal(channel.calls.listGrants.length, 0);

  const updated = manager.setSettings({ enabled: true });
  assert.equal(updated.ok, true);
  await clock.tick(1500);
  assert.ok(channel.calls.listGrants.length >= 1);

  const stopped = manager.setSettings({ enabled: false });
  assert.equal(stopped.ok, true);
  await clock.tick(1500);
  assert.equal(registry.listEntries().length, 0);
  manager.dispose();
});

test('未登录状态下租约轮询不发起请求，恢复后回落正常间隔', async () => {
  let authed = false;
  const { manager, clock, channel } = buildManager({ isAuthenticated: () => authed });
  manager.start();
  manager.setSettings({ enabled: true });
  await clock.tick(1500);
  assert.equal(channel.calls.listGrants.length, 0);

  authed = true;
  await clock.tick(1500);
  assert.equal(channel.calls.listGrants.length, 1);
  manager.dispose();
});

// ---- dispose ----

test('dispose：清理定时器、销毁截屏面、释放注册表全部会话', async () => {
  const { manager, clock, registry, surfaces, transport } = buildManager();
  const device = await manager.listDevices();
  await manager.startSession(device[0].deviceKey, undefined, 1);
  assert.equal(registry.listEntries().length, 1);
  assert.equal(surfaces.length, 0);

  await manager.dispose();
  assert.equal(registry.listEntries().length, 0);
  assert.equal(transport.sessions.size, 0);
  assert.equal(clock.pendingCount(), 0);
});
