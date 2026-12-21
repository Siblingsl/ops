const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const {
  DESKTOP_UI_SERVER_LATENCY_CHANNEL,
  DESKTOP_UI_LOCAL_CACHE_STATS_CHANNEL,
  DESKTOP_UI_LOCAL_CACHE_CLEAR_CHANNEL,
  registerClientStatusIpcHandlers,
} = require('../.build/ipc/client-status.js');

// E-06 / UE-06-1（docs/46 E-06）：客户端状态卡三通道主进程守卫。
// 1) 只有业务窗口主框架能调，非业务来源一律 not_business_window 且不触达依赖；
// 2) 缓存统计递归求和字节/文件数；清理只清空固定目录内容并保留目录本身；
// 3) 延迟探测不可达收敛为 latency_failed，不抛栈、不回传本机路径。

const APP_URL = 'https://ops.example/app';

function hostAndEvent({ destroyed = false, frameUrl = APP_URL, pageUrl = APP_URL, sameFrame = true, senderOverride } = {}) {
  const mainFrame = { url: frameUrl };
  const sender = { getURL: () => pageUrl, mainFrame };
  const host = { webContents: sender, isDestroyed: () => destroyed };
  return { host, event: { sender: senderOverride ?? sender, senderFrame: sameFrame ? sender.mainFrame : { url: frameUrl } } };
}

function registerHarness(overrides = {}) {
  const handlers = new Map();
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-e06-cache-'));
  const { host, event } = hostAndEvent();
  registerClientStatusIpcHandlers({
    ipcHandle: (channel, handler) => handlers.set(channel, handler),
    businessWindow: () => host,
    isBusinessUrl: (url) => url === APP_URL,
    getApiOrigin: () => 'http://127.0.0.1:1',
    clientCacheDir: () => cacheDir,
    ...overrides,
  });
  return { handlers, cacheDir, event };
}

test('E-06: 非业务来源一律拒调，三通道都不触达依赖', async () => {
  const { handlers } = registerHarness({ businessWindow: () => null });
  const { event } = hostAndEvent();
  for (const channel of [DESKTOP_UI_SERVER_LATENCY_CHANNEL, DESKTOP_UI_LOCAL_CACHE_STATS_CHANNEL, DESKTOP_UI_LOCAL_CACHE_CLEAR_CHANNEL]) {
    const result = await handlers.get(channel)(event);
    assert.equal(result.ok, false, channel);
    assert.equal(result.code, 'not_business_window', channel);
  }
});

test('E-06: 缓存目录缺失时统计为 0/0，清理后仍为 0/0', async (t) => {
  const { handlers, cacheDir, event } = registerHarness();
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  fs.rmSync(cacheDir, { recursive: true, force: true });
  const stats = await handlers.get(DESKTOP_UI_LOCAL_CACHE_STATS_CHANNEL)(event);
  assert.deepEqual(stats, { ok: true, cacheBytes: 0, fileCount: 0 });
  const cleared = await handlers.get(DESKTOP_UI_LOCAL_CACHE_CLEAR_CHANNEL)(event);
  assert.deepEqual(cleared, { ok: true, cacheBytes: 0, fileCount: 0 });
});

test('E-06: 统计递归求和字节与文件数；清理只清目录内容并保留目录', async (t) => {
  const { handlers, cacheDir, event } = registerHarness();
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(cacheDir, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(cacheDir, 'a.bin'), Buffer.alloc(100));
  fs.writeFileSync(path.join(cacheDir, 'sub', 'b.bin'), Buffer.alloc(150));

  const stats = await handlers.get(DESKTOP_UI_LOCAL_CACHE_STATS_CHANNEL)(event);
  assert.deepEqual(stats, { ok: true, cacheBytes: 250, fileCount: 2 });

  const cleared = await handlers.get(DESKTOP_UI_LOCAL_CACHE_CLEAR_CHANNEL)(event);
  assert.deepEqual(cleared, { ok: true, cacheBytes: 0, fileCount: 0 });
  assert.ok(fs.existsSync(cacheDir), '缓存目录本身必须保留');
});

test('E-06: 延迟探测不可达收敛为 latency_failed，不抛栈', async () => {
  const { handlers, event } = registerHarness();
  const result = await handlers.get(DESKTOP_UI_SERVER_LATENCY_CHANNEL)(event);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'latency_failed');
});
