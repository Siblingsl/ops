'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  PlatformProfileError,
  validatePlatformId,
} = require('../.build/platform-profile.js');
const {
  PLATFORM_ALLOWED_ORIGINS,
  isAllowedPlatformUrl,
} = require('../.build/platform-worker.js');

const FIVE_PLATFORMS = ['wechat_mp', 'xhs', 'toutiao', 'bilibili', 'wechat_channels'];

test('validatePlatformId 接受 5 个平台并拒绝未接入平台与空串', () => {
  for (const platform of FIVE_PLATFORMS) {
    assert.equal(validatePlatformId(platform), platform);
  }
  for (const bad of ['douyin', '']) {
    assert.throws(
      () => validatePlatformId(bad),
      (err) => err instanceof PlatformProfileError && err.code === 'platform_not_supported',
      bad
    );
  }
});

test('PLATFORM_ALLOWED_ORIGINS 覆盖 5 平台且只写 origin 不带路径', () => {
  assert.deepEqual(Object.keys(PLATFORM_ALLOWED_ORIGINS).sort(), [...FIVE_PLATFORMS].sort());
  for (const platform of FIVE_PLATFORMS) {
    const origins = PLATFORM_ALLOWED_ORIGINS[platform];
    assert.ok(Array.isArray(origins) && origins.length > 0, platform);
    for (const origin of origins) {
      assert.equal(new URL(origin).origin, origin, `${platform}: ${origin}`);
      assert.equal(new URL(origin).pathname, '/', `${platform}: ${origin}`);
    }
  }
});

test('isAllowedPlatformUrl 放行 5 平台各自白名单 origin 的页面 URL', () => {
  const pages = {
    wechat_mp: ['https://mp.weixin.qq.com/cgi-bin/home'],
    xhs: ['https://creator.xiaohongshu.com/publish', 'https://www.xiaohongshu.com/explore'],
    toutiao: ['https://mp.toutiao.com/profile_v4/index', 'https://www.toutiao.com/article/1'],
    bilibili: [
      'https://member.bilibili.com/platform/home',
      'https://passport.bilibili.com/login',
      'https://www.bilibili.com/video/BV1xx',
      'https://api.bilibili.com/x/web-interface/nav',
      'https://space.bilibili.com/1',
    ],
    wechat_channels: ['https://channels.weixin.qq.com/platform'],
  };
  for (const platform of FIVE_PLATFORMS) {
    for (const url of pages[platform]) {
      assert.equal(isAllowedPlatformUrl(url, platform), true, `${platform}: ${url}`);
    }
  }
});

test('isAllowedPlatformUrl 拒绝非列出子域与跨平台 origin', () => {
  assert.equal(isAllowedPlatformUrl('https://evil.bilibili.com/', 'bilibili'), false);
  assert.equal(isAllowedPlatformUrl('https://member.bilibili.com/', 'xhs'), false);
  assert.equal(isAllowedPlatformUrl('https://mp.toutiao.com/', 'wechat_mp'), false);
  assert.equal(isAllowedPlatformUrl('https://open.weixin.qq.com/connect/qrconnect', 'wechat_channels'), false);
});

test('PLATFORM_ALLOWED_ORIGINS 不含 open.weixin.qq.com', () => {
  for (const platform of Object.keys(PLATFORM_ALLOWED_ORIGINS)) {
    const origins = PLATFORM_ALLOWED_ORIGINS[platform];
    assert.ok(!origins.includes('https://open.weixin.qq.com'), platform);
    assert.ok(!origins.some((origin) => new URL(origin).hostname === 'open.weixin.qq.com'), platform);
  }
});
