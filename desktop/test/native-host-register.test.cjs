// D-243（O12 / EXT-01 保守边界）Native Host 注册来源白名单守卫回归：
//  host manifest `allowed_origins` 只允许本扩展自身的合法 chrome-extension 来源，
//  不把任意 web origin / 其它扩展写进注册文件。
//
// 仅加载 register.cjs 导出的纯函数守卫；不执行 main()（不写注册表/文件）。
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const register = require('../src/native-host/register.cjs');

const VALID_ID = 'pljfmphjdcjebpopmehdomkchfemdkgb';

test('D-243 注册：合法 32 位 a-p 扩展 ID 通过，非法形态拒绝', () => {
  assert.equal(register.isValidExtensionId(VALID_ID), true);
  assert.equal(register.isValidExtensionId('a'.repeat(32)), true);
  assert.equal(register.isValidExtensionId('a'.repeat(16)), false, '长度不足拒绝');
  assert.equal(register.isValidExtensionId('A'.repeat(32)), false, '大写拒绝');
  assert.equal(register.isValidExtensionId('q'.repeat(32)), false, '越界字母拒绝');
  assert.equal(register.isValidExtensionId(''), false);
  assert.equal(register.isValidExtensionId(null), false);
  assert.equal(register.isValidExtensionId(undefined), false);
});

test('D-243 注册：extensionOrigin 只生成 chrome-extension://<id>/，非法 ID 抛错', () => {
  assert.equal(register.extensionOrigin(VALID_ID), `chrome-extension://${VALID_ID}/`);
  assert.throws(() => register.extensionOrigin('https://example.com'), /无效的扩展 ID/);
  assert.throws(() => register.extensionOrigin(''), /无效的扩展 ID/);
});

test('D-243 注册：allowed_origins 仅含本扩展一个 chrome-extension 来源', () => {
  const origins = register.allowedOriginsForExtension(VALID_ID);
  assert.deepEqual(origins, [`chrome-extension://${VALID_ID}/`]);
  for (const origin of origins) {
    assert.match(origin, /^chrome-extension:\/\/[a-p]{32}\/$/);
  }
});

test('D-243 注册：isAllowedHostOrigin 拒绝 web 来源与其它扩展来源', () => {
  assert.equal(register.isAllowedHostOrigin(`chrome-extension://${VALID_ID}/`, VALID_ID), true);
  assert.equal(register.isAllowedHostOrigin('https://mp.weixin.qq.com', VALID_ID), false);
  assert.equal(register.isAllowedHostOrigin('http://localhost:8766', VALID_ID), false);
  assert.equal(register.isAllowedHostOrigin('chrome-extension://' + 'b'.repeat(32) + '/', VALID_ID), false);
  assert.equal(register.isAllowedHostOrigin('', VALID_ID), false);
});
