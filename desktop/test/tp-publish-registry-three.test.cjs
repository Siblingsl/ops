const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { PLATFORM_PUBLISH_URLS, platformPublishUrl } = require('../.build/publish/platform-urls.js');
const { createDefaultDesktopPublishAdapterRegistry } = require('../.build/publish/registry.js');
const { TOUTIAO_ADAPTER_VERSION } = require('../.build/publish/toutiao.js');

function mockPage(overrides = {}) {
  return {
    currentAccountName: async () => 'OPS测试号',
    hasAnchor: async () => true,
    ...overrides
  };
}

function submitRequest(platform, overrides = {}) {
  return {
    taskId: 'task-p02',
    workspaceId: 'workspace-1',
    accountId: 'account-1',
    workId: 'work-1',
    platform,
    manifest: { title: '测试标题' },
    mode: 'api',
    explicitSubmitNow: true,
    accountName: 'OPS测试号',
    ...overrides
  };
}

test('TP-P02 PLATFORM_PUBLISH_URLS 含 4 个官方 https 发布地址且保持精确字面量', () => {
  assert.deepEqual(Object.keys(PLATFORM_PUBLISH_URLS), ['xhs', 'toutiao', 'bilibili', 'wechat_channels']);
  assert.equal(PLATFORM_PUBLISH_URLS.toutiao, 'https://mp.toutiao.com/profile_v4/graphic/publish');
  assert.equal(
    PLATFORM_PUBLISH_URLS.bilibili,
    'https://member.bilibili.com/platform/upload/video/frame?page_from=creative_home_top_upload'
  );
  assert.equal(PLATFORM_PUBLISH_URLS.wechat_channels, 'https://channels.weixin.qq.com/platform/post/list');

  const expectedHosts = {
    xhs: 'creator.xiaohongshu.com',
    toutiao: 'mp.toutiao.com',
    bilibili: 'member.bilibili.com',
    wechat_channels: 'channels.weixin.qq.com'
  };
  for (const [platform, host] of Object.entries(expectedHosts)) {
    const parsed = new URL(PLATFORM_PUBLISH_URLS[platform]);
    assert.equal(parsed.protocol, 'https:', `${platform} 必须 https`);
    assert.equal(parsed.hostname, host, `${platform} 域名须为官方创作域`);
    assert.equal(platformPublishUrl(platform), PLATFORM_PUBLISH_URLS[platform]);
  }
  assert.equal(platformPublishUrl('douyin'), undefined);
});

test('TP-P02 platform-urls.ts 不 import ./bilibili（防循环依赖）', () => {
  const source = readFileSync(path.join(__dirname, '..', 'src', 'publish', 'platform-urls.ts'), 'utf8');
  assert.equal(/from\s+['"]\.\/bilibili['"]/.test(source), false);
  assert.equal(/require\(\s*['"]\.\/bilibili['"]/.test(source), false);
});

test('TP-P02 默认注册表按 xhs/toutiao/wechat_channels/bilibili 顺序注册且 exact 命中', () => {
  const registry = createDefaultDesktopPublishAdapterRegistry(mockPage());
  const list = registry.list();
  assert.equal(list.length, 4);
  assert.deepEqual(
    list.map((item) => [item.platform, item.version]),
    [
      ['xhs', 'xhs-fill-v1'],
      ['toutiao', 'toutiao-fill-v1'],
      ['wechat_channels', 'channels-fill-v1'],
      ['bilibili', 'bilibili-fill-v1']
    ]
  );
  for (const platform of ['xhs', 'toutiao', 'wechat_channels', 'bilibili']) {
    const adapter = registry.get(platform);
    assert.ok(adapter, `${platform} 适配器必须已注册`);
    assert.equal(adapter.platform, platform);
  }
  assert.equal(TOUTIAO_ADAPTER_VERSION, 'toutiao-fill-v1');
  assert.equal(registry.get('douyin'), undefined);
  assert.equal(registry.get('wechat_mp'), undefined);
  assert.equal(registry.get('Bilibili'), undefined);
});

test('TP-P02 注册后 bilibili 与 wechat_channels submit 均拒绝 direct_submit_not_supported 且不点发布', async () => {
  let submits = 0;
  const registry = createDefaultDesktopPublishAdapterRegistry(mockPage({
    submitNow: async () => { submits += 1; },
    countFilledPages: async () => 1
  }));
  for (const platform of ['bilibili', 'wechat_channels']) {
    const adapter = registry.get(platform);
    await assert.rejects(
      () => adapter.submit(submitRequest(platform)),
      (err) => err.code === 'direct_submit_not_supported'
    );
    await assert.rejects(
      () => adapter.submit(submitRequest(platform, { mode: 'desktop', intent: 'submit' })),
      (err) => err.code === 'direct_submit_not_supported'
    );
  }
  assert.equal(submits, 0, 'B站与视频号绝不调用页面 submitNow');
});

test('TP-P02 头条适配器未显式满足提交条件时拒绝且不点发布', async () => {
  let submits = 0;
  const registry = createDefaultDesktopPublishAdapterRegistry(mockPage({
    submitNow: async () => { submits += 1; },
    countFilledPages: async () => 1
  }));
  const toutiao = registry.get('toutiao');
  await assert.rejects(() =>
    toutiao.submit(submitRequest('toutiao', { mode: 'desktop', explicitSubmitNow: false }))
  );
  assert.equal(submits, 0);
});
