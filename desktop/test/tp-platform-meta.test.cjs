'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  PLATFORM_LABELS,
  PLATFORM_COLLECT_SUPPORTED,
  SUPPORTED_DESKTOP_LOGIN_KEYS,
  platformLabelOf,
} = require('../.build/platforms/platform-meta.js');

const EXPECTED_LABELS = {
  wechat_mp: '公众号',
  xhs: '小红书',
  toutiao: '今日头条',
  bilibili: '哔哩哔哩',
  wechat_channels: '微信视频号',
};

test('PLATFORM_LABELS 包含 5 平台精确中文名且 platformLabelOf 查表一致', () => {
  assert.deepEqual({ ...PLATFORM_LABELS }, EXPECTED_LABELS);
  assert.ok(Object.isFrozen(PLATFORM_LABELS));
  for (const [key, label] of Object.entries(EXPECTED_LABELS)) {
    assert.equal(platformLabelOf(key), label);
  }
});

test('platformLabelOf 对未知 key 与原型链属性名兜底返回「平台」', () => {
  for (const unknown of ['', 'unknown', 'douyin', '__proto__', 'constructor', 'toString', 'hasOwnProperty']) {
    assert.equal(platformLabelOf(unknown), '平台');
  }
  assert.equal(platformLabelOf(undefined), '平台');
  assert.equal(platformLabelOf(null), '平台');
});

test('platformLabelOf 实现为纯查表，无平台硬编码三元链', () => {
  const source = platformLabelOf.toString();
  assert.doesNotMatch(source, /wechat_mp|xhs|toutiao|bilibili|wechat_channels/);
  assert.doesNotMatch(source, /\?/);
});

test('PLATFORM_COLLECT_SUPPORTED 按 Q-TP-01=A 口径含 4 个采集平台、不含头条', () => {
  assert.ok(PLATFORM_COLLECT_SUPPORTED instanceof Set);
  assert.deepEqual(
    [...PLATFORM_COLLECT_SUPPORTED].sort(),
    ['bilibili', 'wechat_channels', 'wechat_mp', 'xhs'].sort(),
  );
  assert.equal(PLATFORM_COLLECT_SUPPORTED.has('toutiao'), false);
});

test('SUPPORTED_DESKTOP_LOGIN_KEYS 精确包含 5 个浏览器会话登录平台', () => {
  assert.ok(SUPPORTED_DESKTOP_LOGIN_KEYS instanceof Set);
  assert.deepEqual([...SUPPORTED_DESKTOP_LOGIN_KEYS].sort(), Object.keys(EXPECTED_LABELS).sort());
  assert.equal(SUPPORTED_DESKTOP_LOGIN_KEYS.size, 5);
});
