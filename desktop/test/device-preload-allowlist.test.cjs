const assert = require('node:assert/strict');
const Module = require('node:module');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

// DEV-DC04-D6（docs/45 §7.8 / §7.11）：设备连接器 preload 白名单守卫。
// 断言：
//  1. 只暴露 §7.8 契约方法（13 个 invoke + 1 个订阅），不含通配/任意 channel 透传；
//  2. 渲染器调用名与固定 IPC 通道一一对应；
//  3. 无批量入口；
//  4. 参数本机校验，非法参数不发起 IPC；
//  5. 订阅退订生效，事件载荷只透传白名单字段。

const DEVICE_METHOD_CHANNELS = {
  deviceGetSettings: 'device:get-settings',
  deviceSetSettings: 'device:set-settings',
  deviceRuntimeStatus: 'device:runtime-status',
  deviceList: 'device:list',
  deviceStartSession: 'device:start-session',
  deviceReleaseSession: 'device:release-session',
  deviceStopSession: 'device:stop-session',
  deviceSessionState: 'device:session-state',
  deviceSendInput: 'device:send-input',
  deviceOnSessionEvent: 'device:on-session-event',
  deviceSaveScreenshot: 'device:save-screenshot',
  devicePickRuntimeExe: 'device:pick-runtime-exe',
  deviceLocalAudit: 'device:local-audit',
  deviceGetLicense: 'device:get-license',
};

const INVOKE_METHODS = Object.keys(DEVICE_METHOD_CHANNELS).filter(
  (name) => name !== 'deviceOnSessionEvent',
);

function loadDevicePreload() {
  const exposed = {};
  const handlers = new Map();
  const invokes = [];
  const ipcRenderer = {
    on(channel, handler) {
      const listeners = handlers.get(channel) ?? new Set();
      listeners.add(handler);
      handlers.set(channel, listeners);
    },
    removeListener(channel, handler) {
      handlers.get(channel)?.delete(handler);
    },
    invoke(channel, ...args) {
      invokes.push({ channel, args });
      return Promise.resolve({ ok: true });
    },
  };
  const preloadPath = require.resolve('../.build/business-ui-preload.js');
  const originalLoad = Module._load;
  try {
    Module._load = function (request, parent, isMain) {
      if (request === 'electron') return { contextBridge: { exposeInMainWorld(n, v) { exposed[n] = v; } }, ipcRenderer };
      return originalLoad.call(this, request, parent, isMain);
    };
    delete require.cache[preloadPath];
    require(preloadPath);
  } finally {
    Module._load = originalLoad;
  }
  return { exposed, handlers, invokes };
}

test('device: 白名单仅含 §7.8 契约方法，无通配 channel 透传或批量入口', () => {
  const { exposed } = loadDevicePreload();
  const ui = exposed.opsDesktopUI;
  assert.ok(ui, 'opsDesktopUI 必须暴露');

  // 14 个设备方法全部存在；没有任何额外 device* 方法（批量入口以 all/bulk/batch 命名排除）。
  const deviceMethods = Object.keys(ui).filter((key) => key.startsWith('device'));
  assert.deepEqual([...deviceMethods].sort(), [...Object.keys(DEVICE_METHOD_CHANNELS)].sort());

  // 不允许把 ipcRenderer / 任意 invoke 句柄暴露给渲染器。
  assert.equal(ui.ipcRenderer, undefined);
  assert.equal(ui.invoke, undefined);
  assert.equal(ui.send, undefined);

  for (const name of deviceMethods) {
    assert.equal(typeof ui[name], 'function', `${name} 必须是函数`);
    assert.ok(!/all|bulk|batch|listAll/i.test(name), `${name} 不得是批量入口`);
  }

  // 源码层：设备通道必须以字面量出现在 preload，不得拼接变量 channel。
  const source = fs.readFileSync(path.join(__dirname, '../src/business-ui-preload.ts'), 'utf8');
  for (const channel of Object.values(DEVICE_METHOD_CHANNELS)) {
    assert.ok(source.includes(`'${channel}'`), `缺少固定通道 ${channel}`);
  }
  // 禁止出现把 ipcRenderer 作为对象字段整体暴露的写法。
  assert.ok(!/exposeInMainWorld\([^,]*,\s*ipcRenderer\s*\)/.test(source));
});

test('device: 调用名与固定通道一一对应，合法参数逐条转发', async () => {
  const { exposed, invokes } = loadDevicePreload();
  const ui = exposed.opsDesktopUI;

  await ui.deviceGetSettings();
  assert.deepEqual(invokes.at(-1), { channel: DEVICE_METHOD_CHANNELS.deviceGetSettings, args: [] });

  await ui.deviceSetSettings({ enabled: true });
  assert.deepEqual(invokes.at(-1), { channel: DEVICE_METHOD_CHANNELS.deviceSetSettings, args: [{ enabled: true }] });

  await ui.deviceRuntimeStatus(true);
  assert.deepEqual(invokes.at(-1), { channel: DEVICE_METHOD_CHANNELS.deviceRuntimeStatus, args: [{ force: true }] });

  await ui.deviceList();
  assert.deepEqual(invokes.at(-1), { channel: DEVICE_METHOD_CHANNELS.deviceList, args: [] });

  await ui.deviceStartSession('abc1234567890abcd');
  assert.deepEqual(invokes.at(-1), { channel: DEVICE_METHOD_CHANNELS.deviceStartSession, args: ['abc1234567890abcd', undefined] });

  await ui.deviceReleaseSession('sess-1');
  assert.deepEqual(invokes.at(-1), { channel: DEVICE_METHOD_CHANNELS.deviceReleaseSession, args: ['sess-1'] });

  await ui.deviceStopSession('sess-1');
  assert.deepEqual(invokes.at(-1), { channel: DEVICE_METHOD_CHANNELS.deviceStopSession, args: ['sess-1'] });

  await ui.deviceSessionState('sess-1');
  assert.deepEqual(invokes.at(-1), { channel: DEVICE_METHOD_CHANNELS.deviceSessionState, args: ['sess-1'] });

  await ui.deviceSendInput('sess-1', { type: 'tap', x: 1, y: 2 });
  assert.deepEqual(invokes.at(-1), { channel: DEVICE_METHOD_CHANNELS.deviceSendInput, args: ['sess-1', { type: 'tap', x: 1, y: 2 }] });

  await ui.deviceSaveScreenshot('sess-1');
  assert.deepEqual(invokes.at(-1), { channel: DEVICE_METHOD_CHANNELS.deviceSaveScreenshot, args: ['sess-1'] });

  await ui.devicePickRuntimeExe();
  assert.deepEqual(invokes.at(-1), { channel: DEVICE_METHOD_CHANNELS.devicePickRuntimeExe, args: [] });

  await ui.deviceLocalAudit();
  assert.deepEqual(invokes.at(-1), { channel: DEVICE_METHOD_CHANNELS.deviceLocalAudit, args: [] });

  await ui.deviceGetLicense();
  assert.deepEqual(invokes.at(-1), { channel: DEVICE_METHOD_CHANNELS.deviceGetLicense, args: [] });

  // 13 条 invoke，通道互不重复。
  const invokeChannels = invokes.map((item) => item.channel);
  assert.equal(invokeChannels.length, INVOKE_METHODS.length);
  assert.equal(new Set(invokeChannels).size, INVOKE_METHODS.length);
});

test('device: 非法参数本机拦截，不发起 IPC', async () => {
  const { exposed, invokes } = loadDevicePreload();
  const ui = exposed.opsDesktopUI;

  const invalidSessionIds = [undefined, '', 'x'.repeat(129), 'bad id', 123, null, {}];
  for (const bad of invalidSessionIds) {
    await ui.deviceReleaseSession(bad);
    await ui.deviceStopSession(bad);
    await ui.deviceSessionState(bad);
    await ui.deviceSaveScreenshot(bad);
  }

  const invalidKeys = [undefined, '', 'BADKEY', 'x'.repeat(65), 1, null, {}];
  for (const bad of invalidKeys) {
    await ui.deviceStartSession(bad);
  }

  const invalidPatches = [null, 'enabled', 1, [], undefined];
  for (const bad of invalidPatches) {
    await ui.deviceSetSettings(bad);
  }

  const invalidActions = [null, 'tap', 1, {}, { type: 'scroll' }, { type: 'swipe' }, { type: 'unknown' }];
  for (const bad of invalidActions) {
    await ui.deviceSendInput('sess-1', bad);
  }

  // 非法画质预设也不得转发。
  await ui.deviceStartSession('abc1234567890abcd', { quality: '4k' });

  assert.deepEqual(invokes, [], '参数无效一律不得发起 IPC');
});

test('device: 订阅注册 / 退订生效，事件只透传白名单字段', () => {
  const { exposed, handlers } = loadDevicePreload();
  const ui = exposed.opsDesktopUI;

  const seen = [];
  const unsubscribe = ui.deviceOnSessionEvent((event) => seen.push(event));

  for (const raw of [
    { kind: 'session-state', sessionId: 'sess-1', state: { ok: true, state: 'live' } },
    { kind: 'devices-changed' },
    { kind: 'runtime-changed', sessionId: 'leak' },
    { kind: 'unknown' },
    null,
  ]) {
    for (const listener of handlers.get(DEVICE_METHOD_CHANNELS.deviceOnSessionEvent) ?? []) listener({}, raw);
  }

  assert.deepEqual(seen, [
    { kind: 'session-state', sessionId: 'sess-1', state: { ok: true, state: 'live' } },
    { kind: 'devices-changed' },
    { kind: 'runtime-changed', sessionId: 'leak' },
    { kind: 'unknown' },
  ]);

  unsubscribe();
  for (const listener of handlers.get(DEVICE_METHOD_CHANNELS.deviceOnSessionEvent) ?? []) {
    listener({}, { kind: 'session-state', sessionId: 'sess-2' });
  }
  assert.equal(seen.length, 4, '退订后不再收到事件');
});

test('device: invoke 抛错收敛为 device_unavailable，不透出异常原文', async () => {
  const exposed = {};
  const ipcRenderer = {
    on() {},
    removeListener() {},
    invoke() { throw new Error('No handler registered for device:list'); },
  };
  const preloadPath = require.resolve('../.build/business-ui-preload.js');
  const originalLoad = Module._load;
  try {
    Module._load = function (request, parent, isMain) {
      if (request === 'electron') return { contextBridge: { exposeInMainWorld(n, v) { exposed[n] = v; } }, ipcRenderer };
      return originalLoad.call(this, request, parent, isMain);
    };
    delete require.cache[preloadPath];
    require(preloadPath);
  } finally {
    Module._load = originalLoad;
  }
  const result = await exposed.opsDesktopUI.deviceList();
  assert.deepEqual(result, { ok: false, code: 'device_unavailable', message: '设备连接器暂不可用，请重试。' });
});
