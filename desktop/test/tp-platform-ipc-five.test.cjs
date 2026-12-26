const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const { PlatformIPCErrorException, validatePayloadShape } = require('../.build/platform-ipc.js');

const accountId = '33333333-3333-4333-8333-333333333333';
const FIVE_PLATFORMS = ['xhs', 'wechat_mp', 'toutiao', 'bilibili', 'wechat_channels'];

test('TP-C03 缺口：open-login 接受 5 平台并继续拒绝未知平台/注入/额外字段', () => {
  for (const platform of FIVE_PLATFORMS) {
    assert.doesNotThrow(() => validatePayloadShape('open-login', { accountId, platform }), platform);
  }
  for (const platform of ['douyin', 'xhs\n', 'unknown', '']) {
    assert.throws(
      () => validatePayloadShape('open-login', { accountId, platform }),
      (err) => err instanceof PlatformIPCErrorException && err.code === 'platform_not_supported',
      JSON.stringify(platform)
    );
  }
  for (const extra of ['script', 'url', 'headers']) {
    assert.throws(
      () => validatePayloadShape('open-login', { accountId, platform: 'bilibili', [extra]: 'x' }),
      /登录参数无效/
    );
  }
});

test('TP-C03 缺口：login-browsers 接受 5 平台并继续拒绝未知平台', () => {
  for (const platform of FIVE_PLATFORMS) {
    assert.doesNotThrow(() => validatePayloadShape('login-browsers', { accountId, platform }), platform);
  }
  for (const platform of ['douyin', 'xhs\n', 'unknown']) {
    assert.throws(
      () => validatePayloadShape('login-browsers', { accountId, platform }),
      (err) => err instanceof PlatformIPCErrorException && err.code === 'ipc_invalid',
      JSON.stringify(platform)
    );
  }
  assert.throws(
    () => validatePayloadShape('login-browsers', { accountId, platform: 'bilibili', extra: true }),
    (err) => err instanceof PlatformIPCErrorException && err.code === 'ipc_invalid'
  );
});

test('TP-C03 缺口：clear-orphan-profiles 接受 5 平台并继续拒绝未知平台', () => {
  for (const platform of FIVE_PLATFORMS) {
    assert.doesNotThrow(() => validatePayloadShape('clear-orphan-profiles', { platform }), platform);
  }
  for (const platform of ['douyin', 'xhs\n', 'unknown', '']) {
    assert.throws(
      () => validatePayloadShape('clear-orphan-profiles', { platform }),
      (err) => err instanceof PlatformIPCErrorException && err.code === 'platform_not_supported',
      JSON.stringify(platform)
    );
  }
  assert.throws(
    () => validatePayloadShape('clear-orphan-profiles', { platform: 'bilibili', extra: true }),
    (err) => err instanceof PlatformIPCErrorException && err.code === 'ipc_invalid'
  );
});

test('TP-C03 缺口：platform-login-ui.js 已放开 5 平台且无旧 3 平台白名单残留', () => {
  const file = path.join(__dirname, '..', 'public', 'settings', 'platform-login-ui.js');
  const source = fs.readFileSync(file, 'utf8');

  // labels 必须补齐新平台。
  assert.match(source, /bilibili:\s*'哔哩哔哩'/);
  assert.match(source, /wechat_channels:\s*'微信视频号'/);

  // 允许列表必须为 5 平台（openRequestedTarget 校验）。
  const fiveList = "'xhs', 'wechat_mp', 'toutiao', 'bilibili', 'wechat_channels'";
  assert.ok(source.includes(fiveList), '应包含 5 平台允许列表');
  assert.ok(!source.includes("['xhs', 'wechat_mp', 'toutiao']"), '不应残留旧 3 平台白名单数组');
  assert.ok(!/\[\s*'xhs'\s*,\s*'wechat_mp'\s*,\s*'toutiao'\s*\]/.test(source), '不应残留旧 3 平台白名单数组（任意空白）');

  // toutiao 专属提示仍限定在 toutiao 分支，其它平台走通用提示。
  assert.match(source, /target\.platform === 'toutiao'\s*\?/);
  assert.ok(source.includes('服务端暂未声明此平台身份能力，完成官方登录也不会自动建立 OPS 连接。'));
});
