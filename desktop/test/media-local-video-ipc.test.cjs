const assert = require('node:assert/strict');
const test = require('node:test');

const {
  LOCAL_VIDEO_IMPORT_CHANNEL,
  registerMediaLocalVideoIpcHandlers,
} = require('../.build/ipc/media-local-video.js');

// D-01 / UD-01-4：本机视频导入 IPC 通道。
// 1) 只有业务窗口主框架能调；2) workId/角色/关键帧数量本机校验；3) 探测→哈希→关键帧→
// 云端登记→本机加密索引；4) 本机绝对路径只进索引，不进返回体；登记失败不写索引。

const APP_URL = 'https://ops.example/app';

function makeImporter() {
  const entries = new Map();
  return {
    entries,
    async inspect() {
      return {
        fileName: 'demo.mp4', fileBytes: 1024, sha256: null, container: 'mp4',
        videoCodec: 'h264', audioCodec: 'aac', durationMs: 120000, width: 1080, height: 1920,
        fps: 30, bitrateKbps: 2000, probeSource: 'ffprobe', degraded: false, warning: '',
      };
    },
    async hash() { return 'sha-abc-123'; },
    async extractKeyFrames(_file, count) {
      return Array.from({ length: count }, (_, i) => ({
        index: i + 1, dataUrl: `data:image/jpeg;base64,F${i}`, width: 1080, height: 1920,
      }));
    },
    buildRegisterPayload(meta, role, extra = {}) {
      return {
        role, storage_mode: 'desktop_local', local_path_hash: meta.sha256, file_name: meta.fileName,
        mime: meta.container ? `video/${meta.container}` : '', container: meta.container,
        video_codec: meta.videoCodec, audio_codec: meta.audioCodec, file_bytes: meta.fileBytes,
        sha256: meta.sha256, duration_ms: meta.durationMs, width: meta.width, height: meta.height,
        fps: meta.fps, bitrate_kbps: meta.bitrateKbps, ...extra,
      };
    },
    async recordAsset(assetId, entry) { entries.set(assetId, entry); },
    async lookup(id) { return entries.get(id) ?? null; },
    async findBySha256(sha) {
      for (const e of entries.values()) if (e.sha256 === sha) return e;
      return null;
    },
  };
}

function hostAndEvent({ destroyed = false, frameUrl = APP_URL, pageUrl = APP_URL, sameFrame = true, senderOverride } = {}) {
  const mainFrame = { url: frameUrl };
  const sender = { getURL: () => pageUrl, mainFrame };
  const host = { webContents: sender, isDestroyed: () => destroyed };
  return {
    host,
    event: { sender: senderOverride ?? sender, senderFrame: sameFrame ? sender.mainFrame : { url: frameUrl } },
  };
}

function registerHarness(deps) {
  const handlers = new Map();
  registerMediaLocalVideoIpcHandlers({ ipcHandle: (ch, h) => handlers.set(ch, h), ...deps });
  return handlers;
}

test('D-01: 非法入参本地拦截，不触发探测/云端登记', async () => {
  const importer = makeImporter();
  const gatewayCalls = [];
  const { host, event } = hostAndEvent();
  const handlers = registerHarness({
    businessWindow: () => host,
    isBusinessUrl: (url) => url === APP_URL,
    importer,
    registerAsset: async (w, p) => { gatewayCalls.push({ workId: w, payload: p }); return { asset: { id: 'asset-1' } }; },
    pickFile: async () => ({ canceled: false, filePath: 'C:/media/demo.mp4' }),
  });
  const handler = handlers.get(LOCAL_VIDEO_IMPORT_CHANNEL);
  for (const bad of [null, '', 'work/../x', { workId: '' }, { workId: 'x'.repeat(65) }, { workId: 'work_1', frameCount: 6 }]) {
    const result = await handler(event, bad);
    assert.equal(result.ok, false, `应拒绝 ${JSON.stringify(bad)?.slice(0, 60)}`);
    assert.equal(result.code, 'invalid_argument');
  }
  assert.equal(gatewayCalls.length, 0);
  assert.equal(importer.entries.size, 0);
});

test('D-01: 用户取消选择时不触发云端登记', async () => {
  const importer = makeImporter();
  const gatewayCalls = [];
  const { host, event } = hostAndEvent();
  const handlers = registerHarness({
    businessWindow: () => host,
    isBusinessUrl: (url) => url === APP_URL,
    importer,
    registerAsset: async (w, p) => { gatewayCalls.push({ workId: w, payload: p }); return { asset: { id: 'asset-1' } }; },
    pickFile: async () => ({ canceled: true, filePath: null }),
  });
  const result = await handlers.get(LOCAL_VIDEO_IMPORT_CHANNEL)(event, { workId: 'work_1' });
  assert.deepEqual(result, { ok: false, code: 'canceled', message: '已取消导入。' });
  assert.equal(gatewayCalls.length, 0);
});

test('D-01: 正常链路探测→哈希→关键帧→云端登记→本机索引，返回体不含本机路径', async () => {
  const importer = makeImporter();
  const gatewayCalls = [];
  const { host, event } = hostAndEvent();
  const handlers = registerHarness({
    businessWindow: () => host,
    isBusinessUrl: (url) => url === APP_URL,
    importer,
    registerAsset: async (workId, payload) => {
      gatewayCalls.push({ workId, payload });
      return { asset: { id: 'asset-1', role: 'primary_video' }, duplicate: false };
    },
    pickFile: async () => ({ canceled: false, filePath: 'C:/media/demo.mp4' }),
  });
  const result = await handlers.get(LOCAL_VIDEO_IMPORT_CHANNEL)(event, {
    workId: 'work_1', role: 'primary_video', languageCode: 'zh-CN', frameCount: 3,
  });

  assert.equal(result.ok, true);
  assert.equal(result.assetId, 'asset-1');
  assert.equal(result.fileName, 'demo.mp4');
  assert.equal(result.storageMode, 'desktop_local');
  assert.equal(result.sha256, 'sha-abc-123');
  assert.equal(result.durationMs, 120000);
  assert.equal(result.width, 1080);
  assert.equal(result.height, 1920);
  assert.equal(result.fps, 30);
  assert.equal(result.degraded, false);
  assert.equal(result.frames.length, 3);
  assert.equal(result.frames[0].dataUrl, 'data:image/jpeg;base64,F0');
  assert.equal(result.duplicate, false);
  assert.equal('localPath' in result, false, '返回体不得携带本机绝对路径');

  assert.equal(gatewayCalls.length, 1);
  assert.equal(gatewayCalls[0].workId, 'work_1');
  const payload = gatewayCalls[0].payload;
  assert.equal(payload.storage_mode, 'desktop_local');
  assert.equal(payload.sha256, 'sha-abc-123');
  assert.equal(payload.local_path_hash, 'sha-abc-123');
  assert.equal(payload.container, 'mp4');
  assert.equal(payload.video_codec, 'h264');
  assert.equal(payload.language_code, 'zh-CN');

  const entry = importer.entries.get('asset-1');
  assert.equal(entry.localPath, 'C:/media/demo.mp4');
  assert.equal(entry.sha256, 'sha-abc-123');
  assert.equal(entry.fileName, 'demo.mp4');
});

test('D-01: 云端登记失败时不写本机索引，失败码如实返回', async () => {
  const importer = makeImporter();
  const { host, event } = hostAndEvent();
  const handlers = registerHarness({
    businessWindow: () => host,
    isBusinessUrl: (url) => url === APP_URL,
    importer,
    registerAsset: async () => { throw new Error('HTTP 500 服务端错误'); },
    pickFile: async () => ({ canceled: false, filePath: 'C:/media/demo.mp4' }),
  });
  const result = await handlers.get(LOCAL_VIDEO_IMPORT_CHANNEL)(event, { workId: 'work_1' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'register_failed');
  assert.equal(importer.entries.size, 0, '登记失败不得写本机索引');
});

test('D-01: 非业务窗口一律拒调（宿主缺失/已销毁/不同 webContents/非主框架/非业务 URL）', async () => {
  const importer = makeImporter();
  const base = {
    importer,
    registerAsset: async () => ({ asset: { id: 'asset-1' } }),
    pickFile: async () => ({ canceled: false, filePath: 'C:/media/demo.mp4' }),
  };

  const missing = registerHarness({ ...base, businessWindow: () => null, isBusinessUrl: () => true });
  const missingResult = await missing.get(LOCAL_VIDEO_IMPORT_CHANNEL)(hostAndEvent().event, { workId: 'work_1' });
  assert.deepEqual(missingResult, { ok: false, code: 'not_business_window', message: '不允许此窗口导入本机视频。' });

  const cases = [
    { label: '宿主已销毁', make: () => hostAndEvent({ destroyed: true }) },
    { label: '不同 webContents', make: () => hostAndEvent({ senderOverride: { getURL: () => APP_URL, mainFrame: { url: APP_URL } } }) },
    { label: 'senderFrame 非主框架', make: () => hostAndEvent({ sameFrame: false }) },
    { label: 'senderFrame URL 非业务站', make: () => hostAndEvent({ frameUrl: 'https://evil.example/x' }) },
    { label: '页面 URL 非业务站', make: () => hostAndEvent({ pageUrl: 'https://evil.example/x' }) },
  ];
  for (const item of cases) {
    const { host, event } = item.make();
    const handlers = registerHarness({ ...base, businessWindow: () => host, isBusinessUrl: (url) => url === APP_URL });
    const result = await handlers.get(LOCAL_VIDEO_IMPORT_CHANNEL)(event, { workId: 'work_1' });
    assert.equal(result.ok, false, item.label);
    assert.equal(result.code, 'not_business_window', item.label);
  }
  assert.equal(importer.entries.size, 0);
});
