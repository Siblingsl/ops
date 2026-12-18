'use strict';

/**
 * DEV-DC02-D3 · 会话注册表（viewers 引用计数）+ 截屏面（capturePage）单测。
 *
 * 夹具 / mock，不是真机；不得用于真机验收（真机 capturePage 归 Q1 / DEV-DC06，§10.6）。
 * 覆盖：viewer 增减与幂等复用、并发 start 去重、空闲回收、租约拒绝、租约结束立即回收、
 * 退避重启上限、会话预算、参数与启动失败透传；截屏面加载 embedUrl、health 出帧判定、
 * JPEG 取图与尺寸校验、导航拒绝、超时 / 加载失败分类、临时窗口销毁。
 */

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  createSessionRegistry,
  RegistryError,
  QUALITY_PRESETS,
} = require('../.build/device-connector/session-registry.js');

const {
  CaptureSurface,
  createCaptureSurface,
  CaptureSurfaceError,
  surfaceSize,
} = require('../.build/device-connector/capture-surface.js');

// ---- mock transport ----

function makeMockTransport() {
  let seq = 0;
  const sessions = new Map();
  const transport = {
    name: 'phonebeam',
    startCalls: 0,
    async startSession(device, opts = {}) {
      this.startCalls += 1;
      const port = 52000 + seq;
      seq += 1;
      const sessionId = `${device.platform}:${device.externalId}`;
      const info = {
        sessionId,
        platform: device.platform,
        externalId: device.externalId,
        deviceName: 'Mock Device',
        port,
        embedUrl: `http://127.0.0.1:${port}/?embed=1`,
        wsUrl: `ws://127.0.0.1:${port}/ws`,
        healthUrl: `http://127.0.0.1:${port}/health`,
        ...opts,
      };
      const handle = { info, endedCbs: [], stopped: false };
      sessions.set(sessionId, handle);
      return info;
    },
    async stopSession(sessionId) {
      const handle = sessions.get(sessionId);
      if (!handle) return;
      handle.stopped = true;
      sessions.delete(sessionId);
      for (const cb of handle.endedCbs) cb('stopped');
    },
    onExit(sessionId, cb) {
      const handle = sessions.get(sessionId);
      if (handle) handle.endedCbs.push(cb);
    },
    emitExit(sessionId, reason = 'child-exit') {
      const handle = sessions.get(sessionId);
      if (handle) for (const cb of handle.endedCbs) cb(reason);
    },
    sessions,
  };
  return transport;
}

const SESSION = {
  sessionId: 'android:MOCK-A',
  platform: 'android',
  externalId: 'MOCK-A',
  deviceName: 'Mock Device',
  port: 52100,
  embedUrl: 'http://127.0.0.1:52100/?embed=1',
  wsUrl: 'ws://127.0.0.1:52100/ws',
  healthUrl: 'http://127.0.0.1:52100/health',
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// ---- 注册表：幂等复用与 viewers 计数 ----

test('startSession 幂等复用同一会话，viewers 累计去重；同设备只起一次进程', async () => {
  const transport = makeMockTransport();
  const registry = createSessionRegistry({ transport, idleGraceMs: 30 });

  const first = await registry.startSession({ platform: 'android', externalId: 'MOCK-A' }, {}, 101);
  const second = await registry.startSession({ platform: 'android', externalId: 'MOCK-A' }, {}, 102);

  assert.equal(first.sessionId, second.sessionId);
  assert.equal(transport.startCalls, 1);

  const entry = registry.getEntry(first.sessionId);
  assert.deepEqual([...entry.viewers].sort(), [101, 102]);
  assert.equal(entry.state, 'live');
  assert.match(entry.info.embedUrl, /^http:\/\/127\.0\.0\.1:\d+\/\?embed=1$/);
});

test('removeViewer 递减计数；releaseWebContents 跨会话清除；viewers 空后按空闲宽限回收', async () => {
  const transport = makeMockTransport();
  const registry = createSessionRegistry({ transport, idleGraceMs: 25 });

  const a = await registry.startSession({ platform: 'android', externalId: 'A1' }, {}, 201);
  const b = await registry.startSession({ platform: 'ios', externalId: 'I1' }, {}, 201);

  registry.removeViewer(a.sessionId, 201);
  assert.equal(registry.getEntry(a.sessionId).viewers.size, 0);

  // 同一 webContents 在两个会话中都被清除。
  registry.releaseWebContents(201);
  assert.equal(registry.getEntry(b.sessionId).viewers.size, 0);

  await sleep(60);
  assert.equal(registry.getEntry(a.sessionId), null);
  assert.equal(registry.getEntry(b.sessionId), null);
});

test('并发 startSession 同设备共享同一 Promise，不重复起进程', async () => {
  const transport = makeMockTransport();
  const registry = createSessionRegistry({ transport, idleGraceMs: 30 });

  const [p1, p2] = await Promise.all([
    registry.startSession({ platform: 'ios', externalId: 'I2' }, {}, 301),
    registry.startSession({ platform: 'ios', externalId: 'I2' }, {}, 302),
  ]);

  assert.equal(p1.sessionId, p2.sessionId);
  assert.equal(transport.startCalls, 1);
  assert.deepEqual([...registry.getEntry(p1.sessionId).viewers].sort(), [301, 302]);
});

// ---- 租约闸门 ----

test('存在活动租约时 stopSession 拒绝 device_grant_active；租约持有期间不空闲回收', async () => {
  const transport = makeMockTransport();
  const registry = createSessionRegistry({ transport, idleGraceMs: 20 });

  const session = await registry.startSession({ platform: 'android', externalId: 'A3' }, {}, 401);
  registry.setGrantActive(session.sessionId, true);
  registry.removeViewer(session.sessionId, 401);

  const res = await registry.stopSession(session.sessionId);
  assert.equal(res.ok, false);
  assert.equal(res.code, 'device_grant_active');
  assert.match(res.message, /AI 正在使用这台手机/);

  await sleep(50);
  assert.ok(registry.getEntry(session.sessionId));
});

test('租约结束且 viewers 空 → 立即回收，不等空闲宽限', async () => {
  const transport = makeMockTransport();
  const registry = createSessionRegistry({ transport, idleGraceMs: 60_000 });

  const session = await registry.startSession({ platform: 'android', externalId: 'A4' }, {}, 501);
  registry.setGrantActive(session.sessionId, true);
  registry.removeViewer(session.sessionId, 501);

  await registry.setGrantActive(session.sessionId, false);
  assert.equal(registry.getEntry(session.sessionId), null);
});

// ---- 断线监督 ----

test('ended/child exit 退避重启最多 2 次，仍失败置 ended；主动 stop 不重启', async () => {
  const transport = makeMockTransport();
  const registry = createSessionRegistry({
    transport,
    idleGraceMs: 30,
    restartBackoffsMs: [20, 20],
  });

  const session = await registry.startSession({ platform: 'android', externalId: 'A5' }, {}, 601);
  const sessionId = session.sessionId;

  // 第 1 次退出 → 第 1 次重启
  transport.emitExit(sessionId, 'child-exit');
  await sleep(50);
  assert.equal(transport.startCalls, 2);

  // 第 2 次退出 → 第 2 次重启
  transport.emitExit(sessionId, 'child-exit');
  await sleep(50);
  assert.equal(transport.startCalls, 3);

  // 第 3 次退出 → 达到上限，置 ended
  transport.emitExit(sessionId, 'child-exit');
  await sleep(50);
  const entry = registry.getEntry(sessionId);
  assert.equal(entry.state, 'ended');
  assert.equal(entry.restarts, 2);
});

test('DEV-DC06 R-9：同一会话重复退出只重启一次，重启前停止旧句柄并刷新端口', async () => {
  const transport = makeMockTransport();
  const registry = createSessionRegistry({
    transport,
    idleGraceMs: 30,
    restartBackoffsMs: [20, 20],
  });
  const session = await registry.startSession({ platform: 'android', externalId: 'A-R9' }, {}, 650);
  const oldInfo = session;
  transport.emitExit(session.sessionId, 'ended');
  transport.emitExit(session.sessionId, 'child-exit');
  await sleep(50);
  // 两次退出事件只允许触发一次重启，避免并发拉起多个 phonebeam。
  assert.equal(transport.startCalls, 2);
  const entry = registry.getEntry(session.sessionId);
  assert.equal(entry.state, 'live');
  assert.equal(entry.restarts, 1);
  assert.notEqual(entry.info.embedUrl, oldInfo.embedUrl);
  assert.match(entry.info.embedUrl, /^http:\/\/127\.0\.0\.1:\d+\/\?embed=1$/);
});

test('DEV-DC06 R-9：首次重启失败按下一档退避继续重试，第二次成功仍回 live', async () => {
  const transport = makeMockTransport();
  const origStart = transport.startSession.bind(transport);
  let failOnce = 0;
  transport.startSession = async (device, opts) => {
    if (failOnce > 0) {
      failOnce -= 1;
      transport.startCalls += 1;
      const err = new Error('adb: the scrcpy server exited before connecting');
      err.code = 'device_offline';
      throw err;
    }
    return origStart(device, opts);
  };
  const registry = createSessionRegistry({
    transport,
    idleGraceMs: 30,
    restartBackoffsMs: [15, 25],
  });
  const events = [];
  registry.on('session-state', (ev) => events.push(ev));
  const session = await registry.startSession({ platform: 'android', externalId: 'A-R9-BACKOFF' }, {}, 651);
  failOnce = 1; // 仅让首次重启尝试失败，第二次重试成功
  transport.emitExit(session.sessionId, 'ended');
  await sleep(90);
  const entry = registry.getEntry(session.sessionId);
  assert.equal(entry.state, 'live');
  assert.equal(entry.restarts, 2);
  assert.equal(transport.startCalls, 3); // 初始 + 首次失败重试 + 第二次成功
  assert.equal(events.some((e) => e.state === 'ended'), false);
  assert.equal(events.filter((e) => e.state === 'live' && e.reason === 'restarted').length, 1);
});

test('主动 stopSession 后 child exit 不触发重启；重复 stop 幂等', async () => {
  const transport = makeMockTransport();
  const registry = createSessionRegistry({ transport, idleGraceMs: 30 });

  const session = await registry.startSession({ platform: 'ios', externalId: 'I6' }, {}, 701);
  const res = await registry.stopSession(session.sessionId, { force: true });
  assert.equal(res.ok, true);

  // 进程随后退出：不应把已删除条目重新拉起。
  transport.emitExit(session.sessionId, 'child-exit');
  await sleep(20);
  assert.equal(registry.listEntries().length, 0);

  const again = await registry.stopSession(session.sessionId, { force: true });
  assert.equal(again.ok, true);
});

// ---- 预算与错误透传 ----

test('超过最大并发会话数拒绝 device_budget_exceeded', async () => {
  const transport = makeMockTransport();
  const registry = createSessionRegistry({ transport, maxSessions: 1, idleGraceMs: 30 });

  await registry.startSession({ platform: 'android', externalId: 'A7' }, {}, 801);
  await assert.rejects(
    () => registry.startSession({ platform: 'ios', externalId: 'I7' }, {}, 802),
    (err) => err instanceof RegistryError && err.code === 'device_budget_exceeded',
  );
});

test('非法设备参数拒绝 device_invalid_args；transport 启动失败透传且不留条目', async () => {
  const transport = makeMockTransport();
  const registry = createSessionRegistry({ transport });

  await assert.rejects(
    () => registry.startSession({ platform: '', externalId: '' }),
    (err) => err instanceof RegistryError && err.code === 'device_invalid_args',
  );

  transport.startSession = async () => {
    throw new RegistryError('device_start_failed', 'stderr tail: adb: no such file');
  };
  await assert.rejects(
    () => registry.startSession({ platform: 'android', externalId: 'A8' }),
    (err) => err.code === 'device_start_failed',
  );
  assert.equal(registry.listEntries().length, 0);
});

test('QUALITY_PRESETS 三参对齐 §7.4.6', () => {
  assert.deepEqual(QUALITY_PRESETS.smooth, { maxSize: 960, fps: 30, bitRate: 4_000_000 });
  assert.deepEqual(QUALITY_PRESETS.balanced, { maxSize: 1280, fps: 60, bitRate: 8_000_000 });
  assert.deepEqual(QUALITY_PRESETS.sharp, { maxSize: 1600, fps: 60, bitRate: 12_000_000 });
});

// ---- 截屏面 ----

function makeFakeImage(width, height, pngBytes) {
  return {
    toJPEG: (quality) => Buffer.from(`jpeg:q${quality}:${width}x${height}`),
    toPNG: () => Buffer.from(pngBytes),
    size: () => ({ width, height }),
  };
}

function makeFakeWindowFactory(options = {}) {
  const { loadFail = false, captureFail = false, width = 360, height = 780 } = options;
  const calls = { loads: [], openHandler: null, navigated: false, destroyed: false };
  const factory = () => {
    const webContents = {
      capturePage: async () => {
        if (captureFail) throw new Error('capture boom');
        return makeFakeImage(width, height, 'png-frame');
      },
      on: (event) => {
        if (event === 'will-navigate') calls.navigated = true;
      },
      setWindowOpenHandler: (handler) => {
        calls.openHandler = handler;
      },
      destroy: () => {
        calls.destroyed = true;
      },
      isDestroyed: () => calls.destroyed,
    };
    return {
      webContents,
      loadURL: async (url) => {
        calls.loads.push(url);
        if (loadFail) throw new Error('load boom');
      },
      destroy: () => {
        calls.destroyed = true;
      },
      isDestroyed: () => calls.destroyed,
    };
  };
  return { factory, calls };
}

function makeHealthFetcher(sequence) {
  let index = 0;
  return async () => sequence[Math.min(index++, sequence.length - 1)];
}

test('截屏面加载 session.embed，health 计数增加 ≥2 后取 JPEG；外部导航 / 开窗被拒绝', async () => {
  const hw = makeFakeWindowFactory({ width: 360, height: 780 });
  const health = makeHealthFetcher([
    { width: 360, height: 780, frames: 0 },
    { frames: 1 },
    { frames: 3 },
  ]);
  const surface = createCaptureSurface(SESSION, {
    windowFactory: hw.factory,
    fetchHealth: health,
    healthPollMs: 5,
    stableDelayMs: 1,
  });

  const result = await surface.capture('jpeg');
  assert.equal(result.format, 'jpeg');
  assert.equal(result.width, 360);
  assert.equal(result.height, 780);
  assert.ok(result.buffer.length > 0);
  assert.equal(hw.calls.loads[0], SESSION.embedUrl);

  assert.equal(hw.calls.openHandler({ url: 'https://evil.example' }).action, 'deny');
  assert.equal(hw.calls.navigated, true);
  surface.destroy();
});

test('health 无计数时退化为两次截图字节比对出帧', async () => {
  let first = true;
  const hw = makeFakeWindowFactory({ width: 360, height: 780 });
  // 首次与次帧 PNG 字节不同，模拟出帧。
  const firstImage = makeFakeImage(360, 780, 'png-first');
  const secondImage = makeFakeImage(360, 780, 'png-second');
  const webContents = {
    capturePage: async () => {
      const image = first ? firstImage : secondImage;
      first = false;
      return image;
    },
    on: () => {},
    setWindowOpenHandler: (h) => {
      hw.calls.openHandler = h;
    },
    destroy: () => {
      hw.calls.destroyed = true;
    },
    isDestroyed: () => hw.calls.destroyed,
  };
  const factory = () => ({
    webContents,
    loadURL: async () => {},
    destroy: () => {
      hw.calls.destroyed = true;
    },
    isDestroyed: () => hw.calls.destroyed,
  });

  const health = makeHealthFetcher([{}]);
  const surface = createCaptureSurface(SESSION, {
    windowFactory: factory,
    fetchHealth: health,
    healthPollMs: 5,
    stableDelayMs: 1,
  });
  const result = await surface.capture('jpeg');
  assert.equal(result.width, 360);
  surface.destroy();
});

test('health 持续无计数且字节无变化 → 超时 capture_timeout', async () => {
  const hw = makeFakeWindowFactory({});
  const health = makeHealthFetcher([{ frames: 0 }]);
  const surface = createCaptureSurface(SESSION, {
    windowFactory: hw.factory,
    fetchHealth: health,
    healthPollMs: 5,
    healthTimeoutMs: 30,
    stableDelayMs: 1,
  });
  await assert.rejects(
    () => surface.capture('jpeg'),
    (err) => err instanceof CaptureSurfaceError && err.code === 'capture_timeout',
  );
});

test('embed 页加载失败分类 capture_load_failed；窗口工厂异常分类 capture_window_failed', async () => {
  const hw = makeFakeWindowFactory({ loadFail: true });
  const health = makeHealthFetcher([{ frames: 0 }]);
  const surface = createCaptureSurface(SESSION, {
    windowFactory: hw.factory,
    fetchHealth: health,
    healthPollMs: 5,
    stableDelayMs: 1,
  });
  await assert.rejects(
    () => surface.capture('jpeg'),
    (err) => err.code === 'capture_load_failed',
  );

  const brokenFactory = () => {
    throw new Error('window boom');
  };
  const surface2 = createCaptureSurface(SESSION, {
    windowFactory: brokenFactory,
    fetchHealth: health,
    healthPollMs: 5,
    stableDelayMs: 1,
  });
  await assert.rejects(
    () => surface2.capture('jpeg'),
    (err) => err.code === 'capture_window_failed',
  );
});

test('截图尺寸越界分类 capture_size_invalid；captureOnDemand 取 PNG 后销毁临时窗口', async () => {
  const hw = makeFakeWindowFactory({ width: 50, height: 50 });
  const health = makeHealthFetcher([{ frames: 0 }, { frames: 1 }, { frames: 3 }]);
  const surface = createCaptureSurface(SESSION, {
    windowFactory: hw.factory,
    fetchHealth: health,
    healthPollMs: 5,
    healthTimeoutMs: 30,
    stableDelayMs: 1,
  });
  await assert.rejects(
    () => surface.capture('jpeg'),
    (err) => err.code === 'capture_size_invalid',
  );

  const hw2 = makeFakeWindowFactory({ width: 360, height: 780 });
  const health2 = makeHealthFetcher([{ frames: 0 }, { frames: 1 }, { frames: 3 }]);
  const surface2 = createCaptureSurface(SESSION, {
    windowFactory: hw2.factory,
    fetchHealth: health2,
    healthPollMs: 5,
    stableDelayMs: 1,
  });
  const png = await surface2.captureOnDemand();
  assert.equal(png.format, 'png');
  assert.equal(hw2.calls.destroyed, true);
});

test('surfaceSize 按 health 宽高等比缩到最长边 720，旋转 90/270 交换宽高', () => {
  assert.deepEqual(surfaceSize({ width: 720, height: 1600 }, 720), { width: 324, height: 720 });
  assert.deepEqual(surfaceSize({ width: 1600, height: 720, rotation: 90 }, 720), {
    width: 324,
    height: 720,
  });
  // 短边小于目标下限且长边未超过目标时保持原尺寸。
  assert.deepEqual(surfaceSize({ width: 100, height: 200 }, 10), { width: 100, height: 200 });
});
