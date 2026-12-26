'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  BILIBILI_EXTERNAL_KEY_PREFIX,
  BILIBILI_ADAPTER_VERSION,
  BILIBILI_MAPPING_VERSION,
  BILIBILI_COLLECTION_POLICY,
  BILIBILI_VIEW_METRIC_MAP,
  parseBilibiliIdentity,
  parseBilibiliViewMetrics,
  extractBilibiliBvidFromHref,
  isBilibiliBvid,
  buildBilibiliCanonicalUrl,
  isBilibiliCanonicalUrl,
} = require('../.build/platforms/bilibili.js');

test('常量与限速策略口径', () => {
  assert.equal(BILIBILI_EXTERNAL_KEY_PREFIX, 'bilibili_mid:');
  assert.equal(typeof BILIBILI_ADAPTER_VERSION, 'string');
  assert.equal(BILIBILI_MAPPING_VERSION, 1);
  assert.equal(BILIBILI_COLLECTION_POLICY.rateLimitMs, 3000);
  assert.equal(BILIBILI_COLLECTION_POLICY.maxItemsPerPage, 20);
  assert.ok(Object.isFrozen(BILIBILI_COLLECTION_POLICY));
  assert.deepEqual(BILIBILI_VIEW_METRIC_MAP, {
    view: 'views',
    like: 'likes',
    coin: 'coins',
    danmaku: 'danmaku',
    favorite: 'favorites',
    reply: 'comments',
    share: 'shares',
  });
});

test('parseBilibiliIdentity：code:0 + isLogin:true + 数字 mid 生成 bilibili_mid: key', () => {
  const identity = parseBilibiliIdentity(JSON.stringify({
    code: 0,
    data: { isLogin: true, mid: 12345678, uname: '测试UP主' },
  }));
  assert.deepEqual(identity, {
    externalAccountKey: 'bilibili_mid:12345678',
    displayName: '测试UP主',
    mid: '12345678',
  });
});

test('parseBilibiliIdentity：字符串 mid 去空白、缺省 uname 为空字符串', () => {
  const identity = parseBilibiliIdentity(JSON.stringify({
    code: 0,
    data: { isLogin: true, mid: ' 987654 ' },
  }));
  assert.deepEqual(identity, {
    externalAccountKey: 'bilibili_mid:987654',
    displayName: '',
    mid: '987654',
  });
});

test('parseBilibiliIdentity：-101 未登录、isLogin:false、空 mid、mid=0 均返回 null', () => {
  assert.equal(parseBilibiliIdentity(JSON.stringify({ code: -101, data: { isLogin: false } })), null);
  assert.equal(parseBilibiliIdentity(JSON.stringify({ code: -101, message: '账号未登录' })), null);
  assert.equal(parseBilibiliIdentity(JSON.stringify({ code: 0, data: { isLogin: false, mid: 123 } })), null);
  assert.equal(parseBilibiliIdentity(JSON.stringify({ code: 0, data: { isLogin: true, mid: 0 } })), null);
  assert.equal(parseBilibiliIdentity(JSON.stringify({ code: 0, data: { isLogin: true, mid: '' } })), null);
  assert.equal(parseBilibiliIdentity(JSON.stringify({ code: 0, data: { isLogin: true, mid: '   ' } })), null);
  assert.equal(parseBilibiliIdentity(JSON.stringify({ code: 0, data: null })), null);
});

test('parseBilibiliIdentity：损坏 JSON 与非对象 JSON 不抛异常返回 null', () => {
  assert.equal(parseBilibiliIdentity('{broken json'), null);
  assert.equal(parseBilibiliIdentity(''), null);
  assert.equal(parseBilibiliIdentity('null'), null);
  assert.equal(parseBilibiliIdentity('[]'), null);
});

test('parseBilibiliViewMetrics：按 bilibili_metrics.go 键名映射并保留真实 0 值', () => {
  const metrics = parseBilibiliViewMetrics(JSON.stringify({
    code: 0,
    data: {
      bvid: 'BV1xx411c7mD',
      stat: {
        view: 1200,
        danmaku: 0,
        reply: 34,
        favorite: 56,
        coin: 0,
        share: 7,
        like: 890,
      },
    },
  }));
  assert.deepEqual(metrics, {
    views: 1200,
    likes: 890,
    coins: 0,
    danmaku: 0,
    favorites: 56,
    comments: 34,
    shares: 7,
  });
});

test('parseBilibiliViewMetrics：缺失字段或非有限数值为 null，不填 0', () => {
  const partial = parseBilibiliViewMetrics(JSON.stringify({
    code: 0,
    data: { stat: { view: 0, like: 'not-a-number', coin: null } },
  }));
  assert.deepEqual(partial, {
    views: 0,
    likes: null,
    coins: null,
    danmaku: null,
    favorites: null,
    comments: null,
    shares: null,
  });

  const expectedAllNull = {
    views: null, likes: null, coins: null, danmaku: null, favorites: null, comments: null, shares: null,
  };
  assert.deepEqual(parseBilibiliViewMetrics('{bad json'), expectedAllNull);
  assert.deepEqual(parseBilibiliViewMetrics(JSON.stringify({ code: -352, message: '风控校验失败' })), expectedAllNull);
  assert.deepEqual(parseBilibiliViewMetrics(JSON.stringify({ code: 0, data: {} })), expectedAllNull);
});

test('extractBilibiliBvidFromHref：支持相对/绝对链接、query/hash，拒绝非法 BV 与伪造 host', () => {
  assert.equal(extractBilibiliBvidFromHref('https://www.bilibili.com/video/BV1xx411c7mD?spm_id_from=333'), 'BV1xx411c7mD');
  assert.equal(extractBilibiliBvidFromHref('/video/BV1GJ411x7h7/'), 'BV1GJ411x7h7');
  assert.equal(extractBilibiliBvidFromHref('//www.bilibili.com/video/BV1GJ411x7h7?p=1'), 'BV1GJ411x7h7');
  assert.equal(extractBilibiliBvidFromHref('https://bilibili.com/video/BV1GJ411x7h7'), 'BV1GJ411x7h7');

  assert.equal(extractBilibiliBvidFromHref('https://evil-bilibili.com/video/BV1xx411c7mD'), null);
  assert.equal(extractBilibiliBvidFromHref('https://www.bilibili.com.evil.org/video/BV1xx411c7mD'), null);
  assert.equal(extractBilibiliBvidFromHref('https://example.com/video/BV1xx411c7mD'), null);
  assert.equal(extractBilibiliBvidFromHref('https://www.bilibili.com/video/BVshort'), null);
  assert.equal(extractBilibiliBvidFromHref('https://www.bilibili.com/video/BV1xx411c7mDextra'), null);
  assert.equal(extractBilibiliBvidFromHref(''), null);
  assert.equal(extractBilibiliBvidFromHref('not a url'), null);
});

test('BV 与 canonical URL 精确校验', () => {
  assert.equal(isBilibiliBvid('BV1xx411c7mD'), true);
  assert.equal(isBilibiliBvid('BVshort'), false);

  const canonical = buildBilibiliCanonicalUrl('BV1xx411c7mD');
  assert.equal(canonical, 'https://www.bilibili.com/video/BV1xx411c7mD');
  assert.equal(isBilibiliCanonicalUrl(canonical), true);
  assert.equal(buildBilibiliCanonicalUrl('bad-bvid'), null);

  assert.equal(isBilibiliCanonicalUrl('https://evil-bilibili.com/video/BV1xx411c7mD'), false);
  assert.equal(isBilibiliCanonicalUrl('https://bilibili.com.evil.org/video/BV1xx411c7mD'), false);
  assert.equal(isBilibiliCanonicalUrl('http://www.bilibili.com/video/BV1xx411c7mD'), false);
  assert.equal(isBilibiliCanonicalUrl('https://www.bilibili.com/video/BV1xx411c7mD/extra'), false);
});
