'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { parseIdentityByPlatform } = require('../.build/platform-identity.js');

const toutiaoPayload = JSON.stringify({ data: { user_id: 123456789, name: '头条作者A' } });
const toutiaoLoggedOut = JSON.stringify({ data: {}, message: '未登录' });
const bilibiliPayload = JSON.stringify({ code: 0, data: { isLogin: true, mid: 987654, uname: 'B站UP主' } });
const bilibiliLoggedOut = JSON.stringify({ code: -101, data: { isLogin: false } });
const channelsPayload = JSON.stringify({ finderId: 'sphFixture001', nickName: '视频号A' });
const channelsLoggedOut = JSON.stringify({ finderId: '', nickName: '' });
const xhsPayload = JSON.stringify({ data: { userId: 'xhs-fixture', redId: 'red-fixture' } });

test('模块源码不 import platform-login-runtime（防循环依赖）', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'platform-identity.ts'), 'utf8');
  const importLines = source.split(/\r?\n/).filter((line) => /^\s*import\b/.test(line));
  assert.equal(importLines.some((line) => /platform-login-runtime/.test(line)), false, importLines.join('\n'));
});

test('toutiao 分发：解析出 toutiao_user_id 前缀，未登录 payload 透传 null', async () => {
  const identity = await parseIdentityByPlatform('toutiao', toutiaoPayload);
  assert.equal(identity.externalAccountKey, 'toutiao_user_id:123456789');
  assert.equal(identity.displayName, '头条作者A');
  assert.equal(identity.capabilities.login, 'supported');
  assert.equal(identity.capabilities.profile, 'supported');
  assert.equal(identity.capabilities.catalog, 'unknown');
  assert.equal(identity.capabilities.metrics, 'unknown');

  assert.equal(await parseIdentityByPlatform('toutiao', toutiaoLoggedOut), null);
  assert.equal(await parseIdentityByPlatform('toutiao', ''), null);
  assert.equal(await parseIdentityByPlatform('toutiao', 'not-json'), null);
});

test('bilibili 分发：解析出 bilibili_mid 前缀，未登录返回 null', async () => {
  const identity = await parseIdentityByPlatform('bilibili', bilibiliPayload);
  assert.equal(identity.externalAccountKey, 'bilibili_mid:987654');
  assert.equal(identity.displayName, 'B站UP主');
  assert.equal(identity.capabilities.login, 'supported');
  assert.equal(identity.capabilities.adapterVersion, 'bilibili-1');
  assert.equal(identity.capabilities.mappingVersion, 1);

  assert.equal(await parseIdentityByPlatform('bilibili', bilibiliLoggedOut), null);
  assert.equal(await parseIdentityByPlatform('bilibili', '{}'), null);
});

test('wechat_channels 分发：解析出 wechat_channels_finder 前缀，未登录返回 null', async () => {
  const identity = await parseIdentityByPlatform('wechat_channels', channelsPayload);
  assert.equal(identity.externalAccountKey, 'wechat_channels_finder:sphFixture001');
  assert.equal(identity.displayName, '视频号A');
  assert.equal(identity.capabilities.login, 'supported');

  assert.equal(await parseIdentityByPlatform('wechat_channels', channelsLoggedOut), null);
  assert.equal(await parseIdentityByPlatform('wechat_channels', '<html>login</html>'), null);
});

test('helpers 上下文中的 browserVersion 透传到 capabilities 与探针 context', async () => {
  const seen = [];
  const identity = await parseIdentityByPlatform('bilibili', bilibiliPayload, {
    browserVersion: 'Chrome/fixture',
    now: '2026-12-25T00:00:00.000Z',
    probeXhs: async (payload, context) => {
      seen.push({ payload, context });
      return null;
    }
  });
  assert.equal(identity.capabilities.browserVersion, 'Chrome/fixture');
  // 纯解析平台不会误触 xhs 探针。
  assert.equal(seen.length, 0);
});

test('wechat_mp 分支通过 helpers.probeWechat 处理并透传上下文；缺 helper fail-closed', async () => {
  const calls = [];
  const payload = { biz_list: { list: [{ bizuin: 'fixture-bizuin', username: 'gh_fixture001' }] } };
  const identity = await parseIdentityByPlatform('wechat_mp', payload, {
    browserVersion: 'Chrome/fixture',
    now: '2026-12-25T00:00:00.000Z',
    currentUserName: 'gh_fixture001',
    probeWechat: async (receivedPayload, context) => {
      calls.push({ receivedPayload, context });
      return {
        externalAccountKey: 'wechat_biz:fixture-bizuin',
        displayName: 'gh_fixture001',
        capabilities: { backendLogin: 'supported', browserVersion: context.browserVersion }
      };
    }
  });
  assert.equal(identity.externalAccountKey, 'wechat_biz:fixture-bizuin');
  assert.equal(identity.displayName, 'gh_fixture001');
  assert.equal(identity.capabilities.backendLogin, 'supported');
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].receivedPayload, payload);
  assert.deepEqual(calls[0].context, {
    browserVersion: 'Chrome/fixture',
    now: '2026-12-25T00:00:00.000Z',
    currentUserName: 'gh_fixture001'
  });

  assert.equal(await parseIdentityByPlatform('wechat_mp', payload), null);
  assert.equal(await parseIdentityByPlatform('wechat_mp', payload, { probeXhs: async () => ({ externalAccountKey: 'xhs_user_id:wrong', displayName: 'wrong', capabilities: {} }) }), null);
});

test('xhs 分支通过 helpers.probeXhs 处理并透传 expectedKey；缺 helper fail-closed', async () => {
  const calls = [];
  const identity = await parseIdentityByPlatform('xhs', xhsPayload, {
    browserVersion: 'Chrome/fixture',
    now: '2026-12-25T00:00:00.000Z',
    expectedKey: 'xhs_user_id:xhs-fixture',
    probeXhs: async (receivedPayload, context) => {
      calls.push({ receivedPayload, context });
      return {
        externalAccountKey: 'xhs_user_id:xhs-fixture',
        displayName: 'red-fixture',
        capabilities: { workList: 'supported', noteContent: 'unknown', browserVersion: context.browserVersion }
      };
    }
  });
  assert.equal(identity.externalAccountKey, 'xhs_user_id:xhs-fixture');
  assert.equal(identity.displayName, 'red-fixture');
  assert.equal(identity.capabilities.workList, 'supported');
  assert.equal(identity.capabilities.noteContent, 'unknown');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].receivedPayload, xhsPayload);
  assert.deepEqual(calls[0].context, {
    browserVersion: 'Chrome/fixture',
    now: '2026-12-25T00:00:00.000Z',
    expectedKey: 'xhs_user_id:xhs-fixture'
  });

  assert.equal(await parseIdentityByPlatform('xhs', xhsPayload), null);
  assert.equal(await parseIdentityByPlatform('xhs', xhsPayload, { probeWechat: async () => ({ externalAccountKey: 'wechat_biz:wrong', displayName: 'wrong', capabilities: {} }) }), null);
});

test('五平台不串台：跨平台 payload 不被误解析，分支互不调用对方探针', async () => {
  // 合法 bilibili payload 在 xhs / wechat_mp 分支不会落到 bilibili 解析器。
  assert.equal(await parseIdentityByPlatform('xhs', bilibiliPayload), null);
  assert.equal(await parseIdentityByPlatform('wechat_mp', bilibiliPayload), null);

  let xhsProbeCalls = 0;
  let wechatProbeCalls = 0;
  const xhsResult = await parseIdentityByPlatform('xhs', bilibiliPayload, {
    probeXhs: async (payload) => {
      xhsProbeCalls += 1;
      // helper 收到的仍是原始 payload，由 helper 自身决定是否解析；这里模拟其识别失败。
      assert.equal(payload, bilibiliPayload);
      return null;
    },
    probeWechat: async () => {
      wechatProbeCalls += 1;
      return { externalAccountKey: 'wechat_biz:should-not-run', displayName: '', capabilities: {} };
    }
  });
  assert.equal(xhsResult, null);
  assert.equal(xhsProbeCalls, 1);
  assert.equal(wechatProbeCalls, 0);

  let xhsProbeCalls2 = 0;
  let wechatProbeCalls2 = 0;
  const wechatResult = await parseIdentityByPlatform('wechat_mp', bilibiliPayload, {
    probeWechat: async () => {
      wechatProbeCalls2 += 1;
      return null;
    },
    probeXhs: async () => {
      xhsProbeCalls2 += 1;
      return { externalAccountKey: 'xhs_user_id:should-not-run', displayName: '', capabilities: {} };
    }
  });
  assert.equal(wechatResult, null);
  assert.equal(wechatProbeCalls2, 1);
  assert.equal(xhsProbeCalls2, 0);

  // 反向：xhs payload 不会被 bilibili / toutiao / wechat_channels 解析，且纯平台分支不触发 helpers。
  let helperCalls = 0;
  const spies = {
    probeWechat: async () => { helperCalls += 1; return null; },
    probeXhs: async () => { helperCalls += 1; return null; }
  };
  assert.equal(await parseIdentityByPlatform('bilibili', xhsPayload, spies), null);
  // toutiao 解析器按 uid 候选字段兼容，故用不含 uid 的 channels payload 验证不串台。
  assert.equal(await parseIdentityByPlatform('toutiao', channelsPayload, spies), null);
  assert.equal(await parseIdentityByPlatform('wechat_channels', xhsPayload, spies), null);
  assert.equal(await parseIdentityByPlatform('bilibili', toutiaoPayload, spies), null);
  assert.equal(await parseIdentityByPlatform('toutiao', bilibiliPayload, spies), null);
  assert.equal(helperCalls, 0);

  // 未知平台返回 null。
  assert.equal(await parseIdentityByPlatform('unknown_platform', bilibiliPayload, spies), null);
  assert.equal(helperCalls, 0);
});
