'use strict';

/**
 * DEV-DC06 D-1 · 帧导航守卫的回环 phonebeam 会话源放行单测（docs/45 §7.4 / §7.5）。
 *
 * 业务窗口的 will-frame-navigate / will-redirect 仅额外豁免本机回环 phonebeam 会话源：
 * 127.0.0.1 / localhost / ::1 带显式端口的 embed 页、embed.js、health、ws；
 * 外部站点、无端口回环页、伪造主机名与带用户信息 URL 一律拒绝。
 */

const assert = require('node:assert/strict');
const test = require('node:test');
const { isDeviceConnectorLoopbackUrl } = require('../.build/device-connector/loopback-origin.js');

test('放行本机回环 phonebeam 会话源（embed / embed.js / health / ws）', () => {
  assert.equal(isDeviceConnectorLoopbackUrl('http://127.0.0.1:51234/?embed=1'), true);
  assert.equal(isDeviceConnectorLoopbackUrl('http://127.0.0.1:51234/'), true);
  assert.equal(isDeviceConnectorLoopbackUrl('http://localhost:51234/?embed=1'), true);
  assert.equal(isDeviceConnectorLoopbackUrl('http://[::1]:51234/embed.js'), true);
  assert.equal(isDeviceConnectorLoopbackUrl('http://127.0.0.1:51234/health'), true);
  assert.equal(isDeviceConnectorLoopbackUrl('ws://127.0.0.1:51234/ws'), true);
  assert.equal(isDeviceConnectorLoopbackUrl('ws://localhost:51234/ws'), true);
});

test('拒绝外部站点与伪装成回环的地址', () => {
  const rejected = [
    'https://example.com/?embed=1',
    'https://127.0.0.1.example.com:51234/?embed=1',
    'http://127.0.0.1.evil.test:51234/?embed=1',
    'http://192.168.1.10:51234/?embed=1',
    'http://127.0.0.1@evil.test:51234/?embed=1',
    'http://user:pass@127.0.0.1:51234/?embed=1',
    'http://127.0.0.1:51234/admin',
    'http://127.0.0.1:51234/health?x=1',
    'http://127.0.0.1/?embed=1',
    'http://127.0.0.1:51234/?foo=1',
    'http://localhost:51234/api/v1/accounts',
    'ws://127.0.0.1:51234/other',
    'file:///C:/Windows/System32/calc.exe',
    'javascript:alert(1)',
    'not a url',
  ];
  for (const url of rejected) {
    assert.equal(isDeviceConnectorLoopbackUrl(url), false, `应拒绝 ${url}`);
  }
});