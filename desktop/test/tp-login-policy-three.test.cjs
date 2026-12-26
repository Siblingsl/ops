'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { isAllowedLoginNavigation } = require('../.build/platform-login-policy.js');
const {
  assertReadOnlyScript,
  parseEvaluateResponse,
  PLATFORM_LOGIN_URLS,
  PLATFORM_IDENTITY_SCRIPTS,
  BILIBILI_IDENTITY_SCRIPT,
  CHANNELS_IDENTITY_SCRIPT,
  TOUTIAO_IDENTITY_SCRIPT
} = require('../.build/platform-login.js');
const { PlatformBrowserError } = require('../.build/platform-worker.js');

const FIVE_PLATFORMS = ['xhs', 'wechat_mp', 'toutiao', 'bilibili', 'wechat_channels'];
const FORBIDDEN_TOKENS = [
  '.click(',
  'document.cookie',
  'localStorage',
  'sessionStorage',
  'method: \'POST\'',
  'PUT',
  'PATCH',
  'DELETE',
  'XMLHttpRequest',
  'WebSocket'
];

test('PLATFORM_LOGIN_URLS 覆盖 5 个平台且保持冻结', () => {
  assert.deepEqual(Object.keys(PLATFORM_LOGIN_URLS).sort(), [...FIVE_PLATFORMS].sort());
  assert.equal(PLATFORM_LOGIN_URLS.wechat_mp, 'https://mp.weixin.qq.com/');
  assert.equal(PLATFORM_LOGIN_URLS.toutiao, 'https://mp.toutiao.com/profile_v4/index');
  assert.equal(PLATFORM_LOGIN_URLS.bilibili, 'https://member.bilibili.com/platform/home');
  assert.equal(PLATFORM_LOGIN_URLS.wechat_channels, 'https://channels.weixin.qq.com/platform');
  assert.equal(Object.isFrozen(PLATFORM_LOGIN_URLS), true);
  for (const platform of FIVE_PLATFORMS) {
    assert.match(PLATFORM_LOGIN_URLS[platform], /^https:\/\//, platform);
  }
});

test('PLATFORM_IDENTITY_SCRIPTS 覆盖 5 个平台且导出三段新增常量', () => {
  assert.deepEqual(Object.keys(PLATFORM_IDENTITY_SCRIPTS).sort(), [...FIVE_PLATFORMS].sort());
  assert.equal(PLATFORM_IDENTITY_SCRIPTS.bilibili, BILIBILI_IDENTITY_SCRIPT);
  assert.equal(PLATFORM_IDENTITY_SCRIPTS.wechat_channels, CHANNELS_IDENTITY_SCRIPT);
  assert.equal(PLATFORM_IDENTITY_SCRIPTS.toutiao, TOUTIAO_IDENTITY_SCRIPT);
  for (const [platform, script] of Object.entries(PLATFORM_IDENTITY_SCRIPTS)) {
    assert.equal(typeof script, 'string', platform);
    assert.ok(script.trim().length > 0, platform);
  }
});

test('头条身份脚本使用真机校准的创作中心 user_info 固定路径（旧 passport 接口已下线）', () => {
  assert.match(TOUTIAO_IDENTITY_SCRIPT, /fetch\('\/mp\/agw\/creator_center\/user_info\?app_id=1231'/);
  assert.ok(!TOUTIAO_IDENTITY_SCRIPT.includes('/passport/user/info/'));
});

test('5 段身份脚本全部通过 assertReadOnlyScript 且不含禁用 token', () => {
  for (const platform of FIVE_PLATFORMS) {
    const script = PLATFORM_IDENTITY_SCRIPTS[platform];
    assert.doesNotThrow(() => assertReadOnlyScript(script, platform), platform);
    for (const token of FORBIDDEN_TOKENS) {
      assert.ok(!script.includes(token), `${platform} 不应包含 ${token}`);
    }
  }
});

test('篡改加入 document.cookie 或 .click( 的脚本必被拒绝', () => {
  for (const platform of FIVE_PLATFORMS) {
    const script = PLATFORM_IDENTITY_SCRIPTS[platform];
    for (const tampered of [
      `${script}; document.cookie`,
      `${script}; document.querySelector('button').click()`,
      `${script}; el.click(`
    ]) {
      assert.throws(
        () => assertReadOnlyScript(tampered, platform),
        (err) => err instanceof PlatformBrowserError && err.code === 'platform_schema_changed',
        platform
      );
    }
  }
  assert.throws(
    () => assertReadOnlyScript('(() => { document.cookie; return ""; })()', 'bilibili'),
    (err) => err instanceof PlatformBrowserError && err.code === 'platform_schema_changed'
  );
  assert.throws(
    () => assertReadOnlyScript('(() => { document.querySelector("a").click(); })()', 'wechat_channels'),
    (err) => err instanceof PlatformBrowserError && err.code === 'platform_schema_changed'
  );
});

test('视频号扫码 iframe 放行，带凭据与伪域一律拒绝', () => {
  const qr = 'https://open.weixin.qq.com/connect/qrconnect?appid=channels&scope=snsapi_login';
  assert.equal(isAllowedLoginNavigation(qr, 'wechat_channels'), true);
  assert.equal(isAllowedLoginNavigation('https://open.weixin.qq.com/cgi-bin/mpqrconnect?appid=channels', 'wechat_channels'), true);
  assert.equal(isAllowedLoginNavigation(qr, 'wechat_mp'), true);
  assert.equal(isAllowedLoginNavigation(qr, 'xhs'), false);
  assert.equal(isAllowedLoginNavigation(qr, 'bilibili'), false);
  assert.equal(isAllowedLoginNavigation(qr, 'toutiao'), false);
  assert.equal(isAllowedLoginNavigation('https://user:pass@open.weixin.qq.com/connect/qrconnect', 'wechat_channels'), false);
  assert.equal(isAllowedLoginNavigation('https://user@open.weixin.qq.com/connect/qrconnect', 'wechat_channels'), false);
  assert.equal(isAllowedLoginNavigation('https://open.weixin.qq.com.evil.com/connect/qrconnect', 'wechat_channels'), false);
  assert.equal(isAllowedLoginNavigation('https://open.weixin.qq.com/connect/authorize', 'wechat_channels'), false);
  assert.equal(isAllowedLoginNavigation('http://open.weixin.qq.com/connect/qrconnect', 'wechat_channels'), false);
});

test('parseEvaluateResponse 契约：仅 ok:true 且 body 为可解析非空对象才算已登录', () => {
  const okEnvelope = (body) => ({ result: { type: 'string', value: JSON.stringify({ ok: true, status: 200, body }) } });

  const bili = parseEvaluateResponse(okEnvelope('{"code":0,"data":{"isLogin":true,"mid":123}}'));
  assert.equal(bili.loggedIn, true);
  assert.equal(bili.payload, '{"code":0,"data":{"isLogin":true,"mid":123}}');

  const channels = parseEvaluateResponse(okEnvelope('{"finderId":"sph123","nickName":"测试号","href":"https://channels.weixin.qq.com/platform"}'));
  assert.equal(channels.loggedIn, true);
  assert.match(channels.payload, /sph123/);

  const toutiao = parseEvaluateResponse(okEnvelope('{"user_id":"123","screen_name":"测试号"}'));
  assert.equal(toutiao.loggedIn, true);

  for (const value of [
    JSON.stringify({ ok: false, status: 401, body: '' }),
    JSON.stringify({ ok: true, status: 200, body: '' }),
    JSON.stringify({ ok: true, status: 200, body: '   ' }),
    JSON.stringify({ ok: true, status: 200, body: 'not json' }),
    JSON.stringify({ ok: true, status: 200, body: '{"base_resp":{"ret":-101}}' }),
    JSON.stringify({ ok: false, status: 0, body: '{"data":{"isLogin":true}}' }),
    'not json at all',
    ''
  ]) {
    const result = parseEvaluateResponse({ result: { type: 'string', value } });
    assert.equal(result.loggedIn, false, value);
    assert.equal(result.payload, null, value);
  }
  assert.equal(parseEvaluateResponse(null).loggedIn, false);
  assert.equal(parseEvaluateResponse({}).loggedIn, false);
});
