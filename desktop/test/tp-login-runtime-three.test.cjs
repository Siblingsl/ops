'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  probePlatformIdentity,
  platformLoginSupported,
  assertPlatformLoginSupported
} = require('../.build/platform-login-runtime');
const { PlatformBrowserError } = require('../.build/platform-worker');

const now = '2026-12-25T00:00:00.000Z';
const browserVersion = 'Chrome/fixture';

const bilibiliBody = JSON.stringify({ code: 0, data: { isLogin: true, mid: 987654, uname: 'B站UP主' } });
const bilibiliLoggedOut = JSON.stringify({ code: -101, data: { isLogin: false } });
const channelsBody = JSON.stringify({ finderId: 'sphFixture001', nickName: '视频号A' });
const channelsLoggedOut = JSON.stringify({ finderId: '', nickName: '' });
const toutiaoBody = JSON.stringify({ data: { user_id: 123456789, name: '头条作者A' } });

function sessionFor(platform, body) {
  return {
    platform,
    profileDir: `C:\\profiles\\${platform}\\fixture`,
    browser: {},
    cdp: {
      request: async (method) => {
        if (method === 'Runtime.evaluate') {
          return { result: { type: 'string', value: JSON.stringify({ ok: true, status: 200, body }) } };
        }
        return {};
      },
      collectResponses: async () => null
    }
  };
}

test('bilibili 登录探测产出 bilibili_mid 身份而不是 xhs 身份', async () => {
  const identity = await probePlatformIdentity({
    platform: 'bilibili',
    session: sessionFor('bilibili', bilibiliBody),
    expectedKey: null,
    browserVersion,
    now
  });
  assert.ok(identity);
  assert.equal(identity.externalAccountKey, 'bilibili_mid:987654');
  assert.equal(identity.displayName, 'B站UP主');
  assert.equal(identity.externalAccountKey.startsWith('xhs_'), false);
  assert.equal(identity.capabilities.login, 'supported');
  assert.equal(identity.capabilities.adapterVersion, 'bilibili-1');
  assert.equal(identity.capabilities.mappingVersion, 1);
  assert.equal(identity.capabilities.browserVersion, browserVersion);

  const loggedOut = await probePlatformIdentity({
    platform: 'bilibili',
    session: sessionFor('bilibili', bilibiliLoggedOut),
    expectedKey: null,
    browserVersion,
    now
  });
  assert.equal(loggedOut, null);
});

test('wechat_channels 登录探测产出 wechat_channels_finder 身份', async () => {
  const identity = await probePlatformIdentity({
    platform: 'wechat_channels',
    session: sessionFor('wechat_channels', channelsBody),
    expectedKey: null,
    browserVersion,
    now
  });
  assert.ok(identity);
  assert.equal(identity.externalAccountKey, 'wechat_channels_finder:sphFixture001');
  assert.equal(identity.displayName, '视频号A');

  const loggedOut = await probePlatformIdentity({
    platform: 'wechat_channels',
    session: sessionFor('wechat_channels', channelsLoggedOut),
    expectedKey: null,
    browserVersion,
    now
  });
  assert.equal(loggedOut, null);
});

test('toutiao 登录探测产出 toutiao_user_id 身份', async () => {
  const identity = await probePlatformIdentity({
    platform: 'toutiao',
    session: sessionFor('toutiao', toutiaoBody),
    expectedKey: null,
    browserVersion,
    now
  });
  assert.ok(identity);
  assert.equal(identity.externalAccountKey, 'toutiao_user_id:123456789');
  assert.equal(identity.displayName, '头条作者A');
});

test('supported 只由服务端能力开关决定：含 toutiao 且 enabled 时放行', () => {
  const capability = {
    protocol_version: 1,
    enabled: true,
    platforms: ['wechat_mp', 'xhs', 'toutiao', 'bilibili', 'wechat_channels'],
    purpose: 'platform_collection',
    operations: [],
    limits: {},
    protocol_versions: [1]
  };
  assert.equal(platformLoginSupported(capability, 'toutiao'), true);
  assert.doesNotThrow(() => assertPlatformLoginSupported(capability, 'toutiao'));
  assert.equal(platformLoginSupported(capability, 'bilibili'), true);
  assert.equal(platformLoginSupported({ ...capability, enabled: false }, 'toutiao'), false);
  assert.equal(platformLoginSupported(null, 'toutiao'), false);
  assert.equal(platformLoginSupported(undefined, 'xhs'), false);
});

test('capability.platforms 不含该平台时如实抛 platform_capability_denied 不放行', () => {
  const capability = {
    protocol_version: 1,
    enabled: true,
    platforms: ['wechat_mp', 'xhs'],
    purpose: 'platform_collection',
    operations: [],
    limits: {},
    protocol_versions: [1]
  };
  assert.equal(platformLoginSupported(capability, 'bilibili'), false);
  assert.throws(
    () => assertPlatformLoginSupported(capability, 'bilibili'),
    (error) => error instanceof PlatformBrowserError && error.code === 'platform_capability_denied'
  );
  assert.throws(
    () => assertPlatformLoginSupported(capability, 'toutiao'),
    (error) => error instanceof PlatformBrowserError && error.code === 'platform_capability_denied'
  );
  assert.throws(
    () => assertPlatformLoginSupported({ ...capability, platforms: ['wechat_mp', 'xhs', 'toutiao'] }, 'wechat_channels'),
    (error) => error instanceof PlatformBrowserError && error.code === 'platform_capability_denied'
  );
});
