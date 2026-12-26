'use strict';

// TP-P05：publish-page.ts 上篇（规格接入、frame 锚点、导航与本地视频上传）定向单测。
// 不启动 Electron/浏览器：通过导出纯函数与 mock CDP 验证关键契约。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');

const {
  shouldSkipGenericImageUpload,
  evaluateAccountAnchor,
  evaluateAnchorVisibility,
  resolveAnchorSelectors,
  CHANNELS_CREATE_ENTRY_TEXTS,
  FINAL_SUBMIT_BUTTON_TEXTS,
  isChannelsCreateEntryText,
  pickChannelsCreateEntryText,
  isSafeToutiaoDraftRestoreAction,
  sameToutiaoAccountKey,
  resolveLocalVideoForUpload,
  resolvePrimaryVideoMediaAssetId,
  uploadLocalVideoToPage,
  isVideoUploadDoneText,
  checkVideoUploadDone,
} = require('../.build/publish-page.js');
const { getPlatformPageSpec } = require('../.build/publish-page-spec.js');

function createMockCDP(handler) {
  const calls = [];
  return {
    calls,
    async request(method, params, timeoutMs, sessionId) {
      calls.push({ method, params, timeoutMs, sessionId });
      return handler(method, params, timeoutMs, sessionId, calls);
    },
  };
}

function withTempDir(fn) {
  return async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ops-tp-p05-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    await fn(dir, t);
  };
}

test('uploadAssetsIfNeeded 守卫：新平台（bilibili/wechat_channels/toutiao）直接 return 不上传图片', () => {
  assert.equal(shouldSkipGenericImageUpload('bilibili'), true);
  assert.equal(shouldSkipGenericImageUpload('wechat_channels'), true);
  assert.equal(shouldSkipGenericImageUpload('toutiao'), true);
  assert.equal(shouldSkipGenericImageUpload('xhs'), false);
  assert.equal(shouldSkipGenericImageUpload('wechat_mp'), false);

  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'publish-page.ts'), 'utf8');
  assert.match(
    source,
    /async function uploadAssetsIfNeeded\(\): Promise<void> \{\s*if \(input\.platform !== 'xhs' && input\.platform !== 'wechat_mp'\) return;/,
    'uploadAssetsIfNeeded 首行必须是 xhs/wechat_mp 守卫'
  );
});

test('hasAnchor("account") 真实登录态检查：未登录返回 false', async () => {
  // 头条：在登录页 / 身份接口未返回 uid -> false
  const toutiaoLoginPage = await evaluateAccountAnchor('toutiao', {
    evaluate: async (expr) => {
      if (expr.includes('location.hostname')) {
        return { hostname: 'mp.toutiao.com', pathname: '/auth/page/login' };
      }
      return JSON.stringify({ ok: true, status: 200, body: JSON.stringify({ data: { user_id: '123' } }) });
    },
    titleExists: async () => true,
  });
  assert.equal(toutiaoLoginPage, false);

  const toutiaoLoggedOut = await evaluateAccountAnchor('toutiao', {
    evaluate: async (expr) => {
      if (expr.includes('location.hostname')) {
        return { hostname: 'mp.toutiao.com', pathname: '/profile_v4/graphic/publish' };
      }
      return JSON.stringify({ ok: false, status: 401, body: '' });
    },
    titleExists: async () => true,
  });
  assert.equal(toutiaoLoggedOut, false);

  const toutiaoNoTitle = await evaluateAccountAnchor('toutiao', {
    evaluate: async (expr) => {
      if (expr.includes('location.hostname')) {
        return { hostname: 'mp.toutiao.com', pathname: '/profile_v4/graphic/publish' };
      }
      return JSON.stringify({ ok: true, status: 200, body: JSON.stringify({ data: { user_id: '123' } }) });
    },
    titleExists: async () => false,
  });
  assert.equal(toutiaoNoTitle, false);

  // B站：nav 接口未登录（code=-101）-> false
  const bilibiliLoggedOut = await evaluateAccountAnchor('bilibili', {
    evaluate: async () => JSON.stringify({ ok: true, status: 200, body: JSON.stringify({ code: -101, data: {} }) }),
  });
  assert.equal(bilibiliLoggedOut, false);

  // 视频号：login.html / 缺少 finderId -> false
  const channelsLoggedOut = await evaluateAccountAnchor('wechat_channels', {
    evaluate: async () => JSON.stringify({ ok: false, status: 401, body: '' }),
  });
  assert.equal(channelsLoggedOut, false);

  // 已登录正向校验（对照）
  const bilibiliLoggedIn = await evaluateAccountAnchor('bilibili', {
    evaluate: async () => JSON.stringify({
      ok: true,
      status: 200,
      body: JSON.stringify({ code: 0, data: { isLogin: true, mid: 42, uname: 'ops' } }),
    }),
  });
  assert.equal(bilibiliLoggedIn, true);
});

test('spec 锚点解析：视频号标题锚点按 micro/content/post/create frame 执行', async () => {
  const spec = getPlatformPageSpec('wechat_channels');
  assert.deepEqual(resolveAnchorSelectors(spec, 'title'), spec.titleSelectors);
  assert.deepEqual(resolveAnchorSelectors(spec, 'channels-title'), spec.titleSelectors);
  assert.equal(resolveAnchorSelectors(spec, '不存在的中文锚点'), null);

  const cdp = createMockCDP(async (method, params, _timeoutMs, sessionId) => {
    if (method === 'Target.getTargets') {
      return {
        targetInfos: [
          { targetId: 'page-1', type: 'page', url: 'https://channels.weixin.qq.com/platform/post/list' },
          { targetId: 'oopif-1', type: 'iframe', url: 'https://channels.weixin.qq.com/micro/content/post/create' },
        ],
      };
    }
    if (method === 'Target.attachToTarget') {
      return { sessionId: 'sess-iframe' };
    }
    if (method === 'Runtime.evaluate') {
      assert.equal(sessionId, 'sess-iframe', '视频号锚点必须在 micro/content frame 的 session 内执行');
      return { result: { value: true } };
    }
    throw new Error(`意外请求 ${method}`);
  });
  const visible = await evaluateAnchorVisibility(cdp, spec, 'title');
  assert.equal(visible, true);
});

test('preparePage 视频号：点击文案精确属于进入编辑器文案且不含最终发表提交', () => {
  assert.deepEqual([...CHANNELS_CREATE_ENTRY_TEXTS], ['发表视频', '发表图文']);
  assert.equal(isChannelsCreateEntryText('发表视频'), true);
  assert.equal(isChannelsCreateEntryText(' 发表视频 '), true);
  assert.equal(isChannelsCreateEntryText('发表图文'), true);
  assert.equal(isChannelsCreateEntryText('发表'), false);
  assert.equal(isChannelsCreateEntryText('发布'), false);
  assert.equal(isChannelsCreateEntryText('立即投稿'), false);
  assert.equal(isChannelsCreateEntryText('发表视频并发布'), false);
  assert.equal(isChannelsCreateEntryText('定时发表'), false);
  for (const forbidden of FINAL_SUBMIT_BUTTON_TEXTS) {
    assert.equal(isChannelsCreateEntryText(forbidden), false, `最终提交文案不得被当作进入编辑器入口：${forbidden}`);
  }
  assert.equal(pickChannelsCreateEntryText(['发表', '发布', '发表视频']), '发表视频');
  assert.equal(pickChannelsCreateEntryText(['发表', '发布', '投稿']), null);

  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'publish-page.ts'), 'utf8');
  assert.match(source, /if \(!wanted\.includes\(label\)\) continue;/);
  assert.match(source, /if \(forbidden\.includes\(label\)\) continue;/);
  assert.match(source, /const wanted = \$\{json\(\[\.\.\.CHANNELS_CREATE_ENTRY_TEXTS\]\)\}/);
});

test('头条草稿恢复弹窗安全策略：只点继续编辑/恢复，不点丢弃危险项', () => {
  assert.equal(isSafeToutiaoDraftRestoreAction('继续编辑'), true);
  assert.equal(isSafeToutiaoDraftRestoreAction('恢复草稿'), true);
  assert.equal(isSafeToutiaoDraftRestoreAction('我知道了'), true);
  assert.equal(isSafeToutiaoDraftRestoreAction('丢弃草稿'), false);
  assert.equal(isSafeToutiaoDraftRestoreAction('删除'), false);
  assert.equal(isSafeToutiaoDraftRestoreAction('放弃编辑'), false);
  assert.equal(isSafeToutiaoDraftRestoreAction('发布'), false);
  assert.equal(sameToutiaoAccountKey('toutiao_creator:12345', 'toutiao_user_id:12345'), true);
  assert.equal(sameToutiaoAccountKey('toutiao_user_id:12345', 'toutiao_user_id:99999'), false);
});

test('本地索引未命中：拒绝设置文件并抛 local_video_missing', async () => {
  await assert.rejects(
    () => resolveLocalVideoForUpload('asset-missing', { readEntry: async () => null }),
    (error) => error.code === 'local_video_missing' && /本机媒体索引/.test(error.message)
  );
  assert.equal(resolvePrimaryVideoMediaAssetId({
    manifest: { fields: { platform_fields: { primary_video_media_asset_id: ' asset-1 ' } } },
  }), 'asset-1');
});

test('sha256 不匹配：拒绝设置文件且不调用 DOM.setFileInputFiles', withTempDir(async (dir) => {
  const videoPath = path.join(dir, 'cut.mp4');
  const content = Buffer.from('fake-video-bytes-for-sha256-check');
  fs.writeFileSync(videoPath, content);
  const entry = {
    mediaAssetId: 'asset-1',
    localPath: videoPath,
    mtimeMs: Date.now(),
    sha256: '0'.repeat(64),
    fileName: 'cut.mp4',
  };
  await assert.rejects(
    () => resolveLocalVideoForUpload('asset-1', {
      readEntry: async () => entry,
      hash: async () => crypto.createHash('sha256').update('different').digest('hex'),
    }),
    (error) => error.code === 'local_video_hash_mismatch'
  );

  const cdp = createMockCDP(async (method) => {
    throw new Error(`哈希不匹配时不应发起 CDP 请求，实际收到 ${method}`);
  });
  const spec = getPlatformPageSpec('bilibili');
  await assert.rejects(
    () => uploadLocalVideoToPage(cdp, spec, 'asset-1', {
      resolveVideo: (id) => resolveLocalVideoForUpload(id, {
        readEntry: async () => entry,
        hash: async () => crypto.createHash('sha256').update('different').digest('hex'),
      }),
    }),
    (error) => error.code === 'local_video_hash_mismatch'
  );
  assert.equal(cdp.calls.some((call) => call.method === 'DOM.setFileInputFiles'), false);
}));

test('本地索引未命中时 uploadLocalVideoToPage 不调用 DOM.setFileInputFiles', async () => {
  const cdp = createMockCDP(async (method) => {
    throw new Error(`索引未命中时不应发起 CDP 请求，实际收到 ${method}`);
  });
  const spec = getPlatformPageSpec('wechat_channels');
  await assert.rejects(
    () => uploadLocalVideoToPage(cdp, spec, 'asset-missing', {
      resolveVideo: (id) => resolveLocalVideoForUpload(id, { readEntry: async () => null }),
    }),
    (error) => error.code === 'local_video_missing'
  );
  assert.equal(cdp.calls.some((call) => call.method === 'DOM.setFileInputFiles'), false);
});

test('本地视频上传成功路径：原路径直传并轮询上传完成', withTempDir(async (dir) => {
  const videoPath = path.join(dir, 'cut.mp4');
  fs.writeFileSync(videoPath, 'video-content');
  const sha256 = crypto.createHash('sha256').update('video-content').digest('hex');
  const entry = {
    mediaAssetId: 'asset-ok',
    localPath: videoPath,
    mtimeMs: Date.now(),
    sha256,
    fileName: 'cut.mp4',
  };
  const cdp = createMockCDP(async (method, params) => {
    if (method === 'Runtime.evaluate') {
      const expression = String(params && params.expression || '');
      if (expression.includes('data-ops-video-input')) return { result: { value: true } };
      if (expression.includes('.file-item-content-status-text')) {
        return { result: { value: { present: true, visible: true, text: '上传完成' } } };
      }
      throw new Error(`未知 evaluate 表达式：${expression.slice(0, 80)}`);
    }
    if (method === 'DOM.enable') return {};
    if (method === 'DOM.getDocument') return { root: { nodeId: 1 } };
    if (method === 'DOM.querySelector') return { nodeId: 2 };
    if (method === 'DOM.setFileInputFiles') return {};
    throw new Error(`意外请求 ${method}`);
  });
  const spec = getPlatformPageSpec('bilibili');
  const result = await uploadLocalVideoToPage(cdp, spec, 'asset-ok', {
    resolveVideo: (id) => resolveLocalVideoForUpload(id, {
      readEntry: async () => entry,
      hash: async () => sha256,
    }),
    timeoutMs: 1_000,
    pollMs: 1,
  });
  assert.equal(result.localPath, videoPath);
  const setCall = cdp.calls.find((call) => call.method === 'DOM.setFileInputFiles');
  assert.ok(setCall, '必须调用 DOM.setFileInputFiles');
  assert.deepEqual(setCall.params.files, [videoPath]);
  assert.equal(setCall.params.nodeId, 2);

  assert.equal(isVideoUploadDoneText('bilibili', '上传中 50%'), false);
  assert.equal(isVideoUploadDoneText('bilibili', '上传完成'), true);
  const doneCdp = createMockCDP(async (method, params) => {
    assert.equal(method, 'Runtime.evaluate');
    assert.ok(String(params.expression).includes('.file-item-content-status-text'));
    return { result: { value: { present: true, visible: true, text: '上传完成' } } };
  });
  assert.equal(await checkVideoUploadDone(doneCdp, spec), true);
}));
