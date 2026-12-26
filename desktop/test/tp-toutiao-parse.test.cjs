'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { parseToutiaoIdentity } = require('../.build/platforms/toutiao.js');

test('顶层 user_id 解析：数字 uid 转字符串并使用 toutiao_user_id: 前缀', () => {
  const result = parseToutiaoIdentity(JSON.stringify({
    user_id: 123456789012345,
    name: '头条作者A',
    screen_name: '备用名'
  }));
  assert.deepEqual(result, {
    externalAccountKey: 'toutiao_user_id:123456789012345',
    displayName: '头条作者A'
  });
});

test('data.user_id 优先于顶层 user_id，名称优先取 data.name', () => {
  const result = parseToutiaoIdentity(JSON.stringify({
    data: { user_id: '  data-uid-1  ', name: '内层昵称' },
    user_id: 'top-uid',
    name: '外层昵称'
  }));
  assert.deepEqual(result, {
    externalAccountKey: 'toutiao_user_id:data-uid-1',
    displayName: '内层昵称'
  });
});

test('userId / uid 字段形态兼容与 trim', () => {
  assert.deepEqual(parseToutiaoIdentity(JSON.stringify({ userId: '  uid-2  ', screen_name: '屏名1' })), {
    externalAccountKey: 'toutiao_user_id:uid-2',
    displayName: '屏名1'
  });
  assert.deepEqual(parseToutiaoIdentity(JSON.stringify({ data: { userId: 987654321, screen_name: '屏名2' } })), {
    externalAccountKey: 'toutiao_user_id:987654321',
    displayName: '屏名2'
  });
  assert.deepEqual(parseToutiaoIdentity(JSON.stringify({ uid: 'uid-3' })), {
    externalAccountKey: 'toutiao_user_id:uid-3',
    displayName: ''
  });
  assert.deepEqual(parseToutiaoIdentity(JSON.stringify({ uid: 42, name: '' })), {
    externalAccountKey: 'toutiao_user_id:42',
    displayName: ''
  });
});

test('名称候选顺序：name 缺失时回退 screen_name，均缺失为空字符串', () => {
  assert.deepEqual(parseToutiaoIdentity(JSON.stringify({
    data: { user_id: 'u1', screen_name: '内层screen' },
    name: '外层name',
    screen_name: '外层screen'
  })), {
    externalAccountKey: 'toutiao_user_id:u1',
    displayName: '外层name'
  });
  assert.deepEqual(parseToutiaoIdentity(JSON.stringify({
    data: { user_id: 'u2', screen_name: '内层screen' }
  })), {
    externalAccountKey: 'toutiao_user_id:u2',
    displayName: '内层screen'
  });
});

test('未登录 / 空 data / uid 缺失或纯空白返回 null', () => {
  const cases = [
    {},
    { data: {} },
    { data: null },
    { code: 1100, message: 'not login', data: null },
    { user_id: '' },
    { user_id: '   ' },
    { user_id: null },
    { user_id: {} },
    { user_id: true },
    { data: { user_id: '' }, user_id: 'top-should-not-override-nullish' }
  ];
  for (const input of cases) {
    assert.equal(parseToutiaoIdentity(JSON.stringify(input)), null, JSON.stringify(input));
  }
});

test('2026-12-25 真机校准：creator_center/user_info 顶层 user_id_str / user_id / name 解析', () => {
  const result = parseToutiaoIdentity(JSON.stringify({
    auth_type: -1,
    code: 0,
    is_creator: false,
    media_id: 1798200782438123,
    message: 'success',
    name: '实测头条号',
    user_id: 674430698667456,
    user_id_str: '674430698667456'
  }));
  assert.deepEqual(result, {
    externalAccountKey: 'toutiao_user_id:674430698667456',
    displayName: '实测头条号'
  });
  // user_id_str 优先，避免大整数精度风险；业务码非 0 一律视为未登录/失败。
  assert.deepEqual(parseToutiaoIdentity(JSON.stringify({
    code: 0,
    user_id: 1,
    user_id_str: ' 9007199254740993 ',
    name: '字符串UID'
  })), {
    externalAccountKey: 'toutiao_user_id:9007199254740993',
    displayName: '字符串UID'
  });
  assert.equal(parseToutiaoIdentity(JSON.stringify({ code: 16, user_id: '1', name: '不应采信' })), null);
});

test('非 JSON、空字符串、数组、null 字面量等容错返回 null 不抛异常', () => {
  for (const raw of ['', '   ', 'not json', '{broken', 'null', '[]', '123', '"str"', undefined, null]) {
    assert.doesNotThrow(() => parseToutiaoIdentity(raw));
    assert.equal(parseToutiaoIdentity(raw), null);
  }
});
