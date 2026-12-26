'use strict';
// TP-P04：发布循环按注册表判断是否打开真实发布页。
// 通过 Module._load 注入 electron / publish-page / executor 等依赖，
// 验证三平台命中真实开页分支、未注册平台仍回执 executor_not_registered、锁丢失不开页。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const test = require('node:test');

const LOOP_BUILD = path.resolve(__dirname, '..', '.build', 'main', 'publish-loop.js');
const LOOP_SRC = path.resolve(__dirname, '..', 'src', 'main', 'publish-loop.ts');
const registryModule = require('../.build/publish/registry.js');
const realExecutor = require('../.build/publish/executor.js');

function makeClaim(platform) {
  return {
    taskId: 'task-tp-p04',
    workspaceId: 'ws-1',
    accountId: 'acc-1',
    workId: 'work-1',
    platform,
    manifest: { title: '三平台测试' },
    mode: 'desktop',
    accountName: 'OPS测试号',
    stateVersion: 1,
    leaseExpiresAt: null,
    manifestRevision: 1,
    manifestContentHash: 'hash-1',
    externalAccountKey: 'external-key-1',
    intent: 'fill',
    assets: [{
      assetId: 'asset-1',
      role: 'cover',
      mime: 'image/png',
      width: 1,
      height: 1,
      sha256: 'abc',
      data: Buffer.from('x')
    }]
  };
}

function makeSession() {
  const session = {
    port: { currentAccountName: async () => 'OPS测试号', hasAnchor: async () => true },
    closes: 0,
    kills: 0,
    browser: {
      child: {
        exitCode: null,
        kill() {
          this.exitCode = 0;
          session.kills += 1;
        }
      }
    },
    async close() {
      session.closes += 1;
      session.browser.child.exitCode = 0;
    }
  };
  return session;
}

async function waitFor(predicate, label, timeoutMs = 3000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`等待超时: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function runScenario(scenario) {
  const calls = { open: [], registry: [], executor: [], result: [], heartbeat: [], getAuth: [] };
  const sessions = [];
  const claimed = scenario.claim ?? makeClaim(scenario.platform);

  class MockPublishTaskClient {
    constructor(capability, sign) {
      this.capability = capability;
      this.sign = sign;
      this.current = null;
    }
    async claim() { return claimed; }
    adopt(task) { this.current = task; }
    claimed() { return this.current; }
    async heartbeat() { calls.heartbeat.push(1); }
    async result(payload) { calls.result.push(payload); this.current = null; }
    async checkBrowserPolicy() { return { ok: true }; }
  }

  const mocks = {
    electron: { app: { getPath: () => 'C:/mock/user-data' } },
    stdioGuard: { safeConsoleError: () => {} },
    platformCollect: { describeError: (error) => (error instanceof Error ? error.message : String(error)) },
    taskClient: { PublishTaskClient: MockPublishTaskClient },
    publishPage: {
      openDesktopPublishPage: async (input) => {
        calls.open.push(input);
        const session = makeSession();
        sessions.push(session);
        return session;
      }
    },
    registry: {
      createDefaultDesktopPublishAdapterRegistry: (page, policy) => {
        calls.registry.push({ page, policy });
        return registryModule.createDefaultDesktopPublishAdapterRegistry(page, policy);
      }
    },
    executor: {
      runDesktopPublishTask: async (deps) => {
        calls.executor.push(deps);
        const task = await deps.claim();
        if (!deps.registry.get(task.platform)) {
          return realExecutor.runDesktopPublishTask(deps);
        }
        return { state: 'awaiting_user', errorCode: null, errorMessage: null, evidence: {}, readback: null };
      }
    }
  };

  let loop = null;
  const desktopClient = {
    getPlatformCollectionCapability: async () => ({ enabled: true }),
    getAuthContext: async () => {
      calls.getAuth.push(1);
      if (scenario.releaseLockInAuth) loop.publishLock.forceRelease();
      return { userId: 'user-1', workspaceId: 'ws-1', deviceId: 'device-1' };
    },
    platformSignedCall: async () => ({}),
    recordWorkSubmitted: async () => {}
  };

  const originalLoad = Module._load;
  const realSetInterval = global.setInterval;
  let tickFn = null;
  Module._load = function (request, parent, isMain) {
    if (request === 'electron') return mocks.electron;
    if (parent && parent.filename && path.resolve(parent.filename) === LOOP_BUILD) {
      const table = {
        '../stdio-guard': mocks.stdioGuard,
        '../publish-task-client': mocks.taskClient,
        '../publish/executor': mocks.executor,
        '../publish/registry': mocks.registry,
        '../publish-page': mocks.publishPage,
        './platform-collect': mocks.platformCollect
      };
      if (Object.prototype.hasOwnProperty.call(table, request)) return table[request];
    }
    return originalLoad.apply(this, arguments);
  };
  global.setInterval = (fn) => {
    tickFn = fn;
    return { unref() {} };
  };

  try {
    delete require.cache[LOOP_BUILD];
    loop = require(LOOP_BUILD);
    loop.configurePublishLoop({
      getDesktopClient: () => desktopClient,
      getServiceNamespace: () => 'https://ops.example.test',
      isPlatformLoginActive: () => false,
      isCollectInFlight: () => false
    });
    loop.startPlatformPublishLoop();
    assert.equal(typeof tickFn, 'function', '应注册发布 tick');
    tickFn();
    await waitFor(() => scenario.until(calls, sessions, loop), scenario.label);
    if (scenario.afterWait) await scenario.afterWait();
  } finally {
    global.setInterval = realSetInterval;
    Module._load = originalLoad;
    delete require.cache[LOOP_BUILD];
  }
  return { calls, sessions };
}

test('TP-P04 bilibili/wechat_channels 命中真实开页分支并用 pageSession.port 建 registry', async () => {
  for (const platform of ['bilibili', 'wechat_channels']) {
    const { calls, sessions } = await runScenario({
      platform,
      label: `${platform} 开页完成`,
      until: (c, s, loop) => c.executor.length === 1 && s.length === 1
        && s[0].closes === 1 && !loop.publishLock.isHeld()
    });

    assert.equal(calls.getAuth.length, 1, `${platform} 应读取登录上下文`);
    assert.equal(calls.open.length, 1, `${platform} 应打开真实发布页`);
    const input = calls.open[0];
    assert.equal(input.platform, platform);
    assert.equal(input.userDataDir, 'C:/mock/user-data');
    assert.deepEqual(input.scope, {
      origin: 'https://ops.example.test',
      userId: 'user-1',
      workspaceId: 'ws-1',
      deviceId: 'device-1',
      accountId: 'acc-1',
      platform
    });
    assert.equal(input.accountName, 'OPS测试号');
    assert.equal(input.externalAccountKey, 'external-key-1');
    assert.equal(input.taskId, 'task-tp-p04');
    assert.equal(input.assets.length, 1);
    assert.equal(input.assets[0].assetId, 'asset-1');

    // 第一次是探测注册表，第二次必须使用真实 pageSession.port。
    assert.equal(calls.registry.length, 2, `${platform} 应探测一次再用真实端口创建`);
    assert.equal(calls.registry[0].page.hasAnchor !== undefined, true);
    assert.equal(calls.registry[0].page.port, undefined);
    assert.equal(calls.registry[1].page, sessions[0].port);
    assert.equal(typeof calls.registry[1].policy.check, 'function');
    assert.ok(calls.executor[0].registry.get(platform), `${platform} 适配器应已注册`);
  }
});

test('TP-P04 未注册平台不开页并如实回执 executor_not_registered', async () => {
  const { calls, sessions } = await runScenario({
    platform: 'douyin',
    label: '未注册平台回执',
    until: (c, _s, loop) => c.result.length === 1 && !loop.publishLock.isHeld()
  });

  assert.equal(calls.open.length, 0, '未注册平台不得打开真实发布页');
  assert.equal(sessions.length, 0);
  assert.equal(calls.registry.length, 1, '只创建探测注册表');
  assert.equal(calls.result.length, 1);
  assert.equal(calls.result[0].state, 'failed');
  assert.equal(calls.result[0].errorCode, 'executor_not_registered');
});

test('TP-P04 锁丢失时不开真实发布页', async () => {
  const { calls } = await runScenario({
    platform: 'bilibili',
    releaseLockInAuth: true,
    label: '锁丢失拦截',
    until: (c) => c.getAuth.length === 1,
    afterWait: () => new Promise((resolve) => setTimeout(resolve, 20))
  });

  assert.equal(calls.getAuth.length, 1);
  assert.equal(calls.open.length, 0, '锁不再属于当前 token 时不得开页');
  assert.equal(calls.executor.length, 0, '锁丢失后不得继续执行发布任务');
});

test('TP-P04 源码守卫：按注册表探测而非硬编码平台，保留锁二次检查与 submit 里程碑段', () => {
  const source = fs.readFileSync(LOOP_SRC, 'utf8');
  assert.match(source, /probeRegistry\.get\(claimed\.platform\)/);
  assert.doesNotMatch(source, /claimed\.platform === 'xhs' \|\| claimed\.platform === 'toutiao'/);
  assert.match(source, /publishLock\.owns\(token\)/);
  assert.match(source, /claimed\.intent === 'submit' && payload\.state === 'submitted'/);
});
