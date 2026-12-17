'use strict';

/**
 * 夹具，不是真机；不得用于真机验收。
 *
 * 可被 Node `require` 的 mock 运行时，契约对齐 phonebeam npm 包装：
 *  - `listDevices(options)`            ≈ `listPhoneDevices({exe})`
 *  - `startSession(platform, options)` ≈ `startPhoneBeam(platform, options)`
 *
 * 会话对象字段对齐 §2.2 / §7.3 / 附录 F：
 * `{ platform, id, device, port, embed, ws, health, url, embedUrl, wsUrl, healthUrl, child, stop(), onEnded(cb), getInputLog() }`
 *
 * 供 D1/D3/D4/D5 单测注入或替换 npm API；不代表真机行为。
 */

const { createMockServer } = require('./mock-server.cjs');

/** 列表模式（环境变量驱动，供单测切状态）：default | none | android-offline | ios-unpaired。 */
function listDevices() {
  const mode = process.env.PB_MOCK_DEVICE_MODE || 'default';
  const androidState = mode === 'android-offline'
    ? 'offline'
    : (process.env.PB_MOCK_ANDROID_STATE || 'device');
  const iosState = mode === 'ios-unpaired'
    ? 'unpaired'
    : (process.env.PB_MOCK_IOS_STATE || 'unauthorized');

  const devices = [];
  if (mode !== 'none') {
    devices.push({
      platform: 'android',
      id: 'MOCK-ANDROID-001',
      name: 'Mock Android Device',
      state: androidState,
      connection: 'usb',
    });
    devices.push({
      platform: 'ios',
      id: 'MOCK-IOS-001',
      name: 'Mock iPhone',
      state: iosState,
      connection: 'usb',
    });
  }
  return { devices };
}

function makeFakeChild() {
  const listeners = new Map();
  const child = {
    exitCode: null,
    killed: false,
    once(event, cb) {
      attach(event, cb);
      return child;
    },
    on(event, cb) {
      attach(event, cb);
      return child;
    },
    off(event, cb) {
      const set = listeners.get(event);
      if (set) set.delete(cb);
      return child;
    },
    kill() {
      child.killed = true;
      child.emitExit(0);
    },
    emitExit(code) {
      child.exitCode = code;
      const set = listeners.get('exit');
      if (set) for (const cb of set) cb(code, null);
    },
  };
  function attach(event, cb) {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(cb);
  }
  return child;
}

/**
 * 启动一个 mock 会话。
 * @param {'android'|'ios'} platform
 * @param {object} options { serial, device, hooks:{embed404,wsDrop,fps,readyDelayMs} }
 */
async function startSession(platform, options = {}) {
  const hooks = { ...(options.hooks || {}) };
  const server = createMockServer({
    platform: platform === 'ios' ? 'ios' : 'android',
    serial: options.serial,
    device: options.device,
    hooks,
    stopRequest: options.stopRequest,
  });

  if (Number(hooks.readyDelayMs) > 0) {
    await new Promise((resolve) => setTimeout(resolve, Number(hooks.readyDelayMs)));
  }

  await server.start();
  const urls = server.urls();
  const endedCbs = [];
  const child = makeFakeChild();
  let stopped = false;

  const session = {
    platform: server.state.platform,
    id: server.state.serial,
    device: server.state.device,
    port: Number(urls.port),
    embed: urls.embed,
    ws: urls.ws,
    health: urls.health,
    url: urls.url,
    // 别名，对齐主进程会话字段（§7.3 / 附录 F）
    embedUrl: urls.embed,
    wsUrl: urls.ws,
    healthUrl: urls.health,
    child,
    onEnded(cb) {
      endedCbs.push(cb);
    },
    stop() {
      finish('stopped');
    },
    getInputLog() {
      return server.getInputLog();
    },
    resetInputLog() {
      server.resetInputLog();
    },
    server,
  };

  function finish(reason) {
    if (stopped) return;
    stopped = true;
    server.stop();
    for (const cb of endedCbs) cb(reason);
    child.emitExit(0);
  }

  return session;
}

module.exports = { listDevices, startSession };
