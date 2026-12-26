// TP-D08：视频号规则包修正与 platforms/channels.ts 纯解析增强单测。
// 全部通过 .build 编译产物离线验证，不访问真实平台、不发网络请求。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  defaultChannelsRulePackPath,
  loadDefaultChannelsRulePack,
  validateChannelsRulePack
} = require('../.build/platforms/rules/channels-loader.js');

const {
  CHANNELS_ADAPTER_VERSION,
  CHANNELS_MAPPING_VERSION,
  CHANNELS_COLLECTION_POLICY,
  CHANNELS_ASSISTANT_PATHS,
  parseChannelsMetrics,
  parseChannelsDomIdentity,
  mapChannelsFeedItem,
  fetchChannelsMetrics
} = require('../.build/platforms/channels.js');

const BUILD_PACK_PATH = path.join(__dirname, '..', '.build', 'platforms', 'rules', 'channels.default.json');

test('规则包：loader 真实加载校验通过，urls.publish/anchors/selectors 按真机值修正', () => {
  assert.equal(fs.existsSync(defaultChannelsRulePackPath()), true);
  assert.equal(fs.existsSync(BUILD_PACK_PATH), true);
  const rawOnDisk = JSON.parse(fs.readFileSync(BUILD_PACK_PATH, 'utf8'));
  const validated = validateChannelsRulePack(rawOnDisk);
  assert.equal(validated.ok, true, validated.ok ? '' : validated.reason);

  const pack = loadDefaultChannelsRulePack();
  assert.equal(pack.urls.publish, 'https://channels.weixin.qq.com/platform/post/list');
  assert.notEqual(pack.updated_at, '2026-12-21T00:00:00+08:00');

  assert.deepEqual(pack.anchors, {
    account: '.finder-info .finder-nickname, .finder-nickname, .finder-ui-desktop-menu',
    title: ".short-title-wrap input, .form .form-item input[placeholder*='标题'], input[placeholder*='标题']",
    editor: ".post-desc-box .input-editor, div.input-editor, div.input-editor[contenteditable='true']",
    prefill: ["input[type='file']"]
  });
  assert.deepEqual(pack.selectors.title, [
    '.short-title-wrap input',
    ".form .form-item input[placeholder*='标题']",
    "input[placeholder*='标题']"
  ]);
  assert.deepEqual(pack.selectors.editor, [
    '.post-desc-box .input-editor',
    'div.input-editor',
    "div.input-editor[contenteditable='true']"
  ]);
  assert.deepEqual(pack.selectors.draft_save_texts, ['存为草稿', '保存草稿', '存草稿']);
  for (const text of pack.selectors.draft_save_texts) {
    assert.equal(text.includes('发布'), false);
  }
});

test('规则包：api_paths 保持原值且全部以 /api/ 开头（diff 为空）', () => {
  const pack = loadDefaultChannelsRulePack();
  const expectedApiPaths = {
    user_info: '/api/account/info',
    posted_notes: '/api/post/list',
    personal_info: '/api/account/detail',
    comment_page: '/api/comment/page'
  };
  assert.deepEqual(pack.api_paths, expectedApiPaths);
  for (const value of Object.values(pack.api_paths)) {
    assert.ok(value.startsWith('/api/'));
  }
});

test('CHANNELS_ASSISTANT_PATHS 与兼容导出常量/函数就位', async () => {
  assert.deepEqual(CHANNELS_ASSISTANT_PATHS, {
    postList: '/cgi-bin/mmfinderassistant-bin/post/post_list',
    postStat: '/cgi-bin/mmfinderassistant-bin/statistic/post_list'
  });
  assert.equal(CHANNELS_ADAPTER_VERSION, 'channels-1');
  assert.equal(CHANNELS_MAPPING_VERSION, 1);
  assert.equal(CHANNELS_COLLECTION_POLICY.manualOnly, true);
  assert.equal(CHANNELS_COLLECTION_POLICY.rateLimitMs, 30_000);
  assert.equal(CHANNELS_COLLECTION_POLICY.readOnly, true);
  assert.equal(CHANNELS_COLLECTION_POLICY.supportsAutoTrigger, false);

  assert.equal(typeof fetchChannelsMetrics, 'function');
  const compat = await fetchChannelsMetrics({ fetchJSON: async () => ({}) }, { accountKey: 'a1' });
  assert.deepEqual(compat, { facts: [], hasMore: false });
});

test('parseChannelsMetrics：老 fixture.post 路径与顶层兼容路径不破坏', () => {
  const fixture = {
    post: {
      id: 'ch-1001',
      title: '海边散步记录',
      view_times: '12800',
      finish_rate: '42%',
      share_times: 36,
      like_count: 512,
      comment_count: 88,
      favorite_count: 207
    }
  };
  const fact = parseChannelsMetrics(fixture);
  assert.ok(fact);
  assert.equal(fact.externalID, 'ch-1001');
  assert.equal(fact.title, '海边散步记录');
  assert.equal(fact.views, 12800);
  assert.equal(fact.finishRate, 42);
  assert.equal(fact.shares, 36);
  assert.equal(fact.likes, 512);
  assert.equal(fact.comments, 88);
  assert.equal(fact.favorites, 207);

  const partial = parseChannelsMetrics({ id: 'ch-1002', title: '无指标' });
  assert.ok(partial);
  assert.equal(partial.externalID, 'ch-1002');
  assert.equal(partial.title, '无指标');
  for (const key of ['views', 'finishRate', 'shares', 'likes', 'comments', 'favorites']) {
    assert.equal(partial[key], null, `${key} 应为 null`);
  }

  assert.equal(parseChannelsMetrics(null), null);
  assert.equal(parseChannelsMetrics({}), null);
});

test('mapChannelsFeedItem：ID 优先级与 {object} 解包、无效 ID 返回 null', () => {
  const byObjectId = mapChannelsFeedItem({
    objectId: 'obj-1', exportId: 'exp-1', export_id: 'eid-1', id: 'id-1', share_id: 'sh-1',
    objectDesc: { description: '标题1' }
  });
  assert.equal(byObjectId.externalID, 'obj-1');

  const byExportId = mapChannelsFeedItem({ objectId: '0', exportId: 'exp-1', id: 'id-1' });
  assert.equal(byExportId.externalID, 'exp-1');

  const byExportUnder = mapChannelsFeedItem({ objectId: '', exportId: '0', export_id: 'eid-1', id: 'id-1' });
  assert.equal(byExportUnder.externalID, 'eid-1');

  const byId = mapChannelsFeedItem({ export_id: '', id: 'id-1', share_id: 'sh-1' });
  assert.equal(byId.externalID, 'id-1');

  const byShareId = mapChannelsFeedItem({ id: '0', share_id: 'sh-1' });
  assert.equal(byShareId.externalID, 'sh-1');

  assert.equal(mapChannelsFeedItem({ objectId: '0', exportId: '', id: 0 }), null);
  assert.equal(mapChannelsFeedItem({ objectDesc: { description: '没有ID' } }), null);
  assert.equal(mapChannelsFeedItem(null), null);
  assert.equal(mapChannelsFeedItem('not-object'), null);

  const wrapped = mapChannelsFeedItem({
    object: {
      objectId: 'inner-obj-9',
      objectDesc: { description: '内层作品' },
      likeCount: 7
    }
  });
  assert.ok(wrapped);
  assert.equal(wrapped.externalID, 'inner-obj-9');
  assert.equal(wrapped.title, '内层作品');
  assert.equal(wrapped.likes, 7);
});

test('mapChannelsFeedItem：描述清洗 <em> 标签与 HTML 实体、od 回退顺序', () => {
  const fact = mapChannelsFeedItem({
    objectId: 'clean-1',
    objectDesc: {
      description: '<em class="highlight">海边</em>&amp;日落&nbsp;第一行\n第二行',
      shortTitle: '短标题优先'
    }
  });
  assert.equal(fact.title, '短标题优先');
  assert.equal(fact.description, '海边&日落 第一行\n第二行');
  assert.equal(mapChannelsFeedItem({ objectId: 'clean-1b', objectDesc: { description: '海边&第一行\n第二行' } }).title, '海边&第一行');

  const fallbackTitle = mapChannelsFeedItem({
    objectId: 'clean-2',
    desc: { shortTitle: '短标题&lt;精选&gt;' }
  });
  assert.equal(fallbackTitle.title, '短标题<精选>');

  const itemFallback = mapChannelsFeedItem({ objectId: 'clean-3', description: 'item描述', title: 'item标题' });
  assert.equal(itemFallback.title, 'item描述');
});

test('mapChannelsFeedItem：0 赞保留为 0，点赞候选键顺序正确', () => {
  const zeroLike = mapChannelsFeedItem({ objectId: 'z1', likeCount: 0, like_count: 99 });
  assert.equal(zeroLike.likes, 0);

  const zeroString = mapChannelsFeedItem({ objectId: 'z2', likeCount: '0', countInfo: { likeCount: 50 } });
  assert.equal(zeroString.likes, 0);

  const countInfo = mapChannelsFeedItem({ objectId: 'l2', countInfo: { likeCount: 11 } });
  assert.equal(countInfo.likes, 11);

  const mono = mapChannelsFeedItem({ objectId: 'l3', monotonicData: { countInfo: { likeCount: 22 } } });
  assert.equal(mono.likes, 22);

  const extMono = mapChannelsFeedItem({
    objectId: 'l4',
    objectExtend: { monotonicData: { countInfo: { likeCount: 33 } } }
  });
  assert.equal(extMono.likes, 33);

  const favCount = mapChannelsFeedItem({ objectId: 'l5', favCount: 44 });
  assert.equal(favCount.likes, null, '收藏不再冒充点赞');
  assert.equal(favCount.favorites, 44);

  const absent = mapChannelsFeedItem({ objectId: 'l6' });
  assert.equal(absent.likes, null);
});

test('mapChannelsFeedItem：评论 monotonicData.commentCount 嵌套对象解包', () => {
  const direct = mapChannelsFeedItem({ objectId: 'c1', commentCount: 5, comment_count: 9 });
  assert.equal(direct.comments, 5);

  const snake = mapChannelsFeedItem({ objectId: 'c2', comment_count: 0 });
  assert.equal(snake.comments, 0);

  const nestedMono = mapChannelsFeedItem({
    objectId: 'c3',
    monotonicData: { commentCount: { commentCount: 23 } }
  });
  assert.equal(nestedMono.comments, 23);

  const countInfo = mapChannelsFeedItem({ objectId: 'c4', countInfo: { commentCount: 31 } });
  assert.equal(countInfo.comments, 31);

  const extMono = mapChannelsFeedItem({
    objectId: 'c5',
    objectExtend: { monotonicData: { commentCount: 41 } }
  });
  assert.equal(extMono.comments, 41);

  const missing = mapChannelsFeedItem({ objectId: 'c6' });
  assert.equal(missing.comments, null);
});

test('mapChannelsFeedItem：真机 post_list 指标字段完整映射，缺失仍保持 null 不填 0', () => {
  const fact = mapChannelsFeedItem({
    objectId: 'm1',
    objectDesc: { description: '海边日落#海边\n第二行' },
    readCount: 473,
    likeCount: 3,
    commentCount: 4,
    forwardCount: 0,
    favCount: 1,
    fullPlayRate: 0.232558,
    avgPlayTimeSec: 6.32
  });
  assert.equal(fact.description, '海边日落#海边\n第二行');
  assert.equal(fact.views, 473);
  assert.equal(fact.shares, 0, '真实 0 转发保留');
  assert.equal(fact.favorites, 1);
  assert.ok(Math.abs(fact.finishRate - 23.2558) < 0.001, '0..1 完播率换算为百分数');
  assert.equal(fact.avgPlayTimeSec, 6.32);
  assert.equal(fact.likes, 3);
  assert.equal(fact.comments, 4);
  assert.equal(fact.fieldPaths.view_times, 'mmfinderassistant.item.readCount');
  assert.equal(fact.fieldPaths.share_times, 'mmfinderassistant.item.forwardCount');
  assert.equal(fact.fieldPaths.finish_rate, 'mmfinderassistant.item.fullPlayRate');

  const missing = mapChannelsFeedItem({ objectId: 'm2', likeCount: 0 });
  for (const key of ['views', 'shares', 'favorites', 'finishRate', 'avgPlayTimeSec']) {
    assert.equal(missing[key], null, `${key} 无字段时应为 null`);
  }
});

test('mapChannelsFeedItem：图文/视频远端类型、秒毫秒时间与 canonical_url 白名单', () => {
  const video = mapChannelsFeedItem({ objectId: 'v1', objectDesc: { mediaType: 4 } });
  assert.equal(video.remoteContentType, 'wechat_channels_video');
  assert.equal(video.remote_content_type, 'wechat_channels_video');

  const imageByType = mapChannelsFeedItem({ objectId: 'i1', objectDesc: { mediaType: 2 } });
  assert.equal(imageByType.remoteContentType, 'wechat_channels_image');
  assert.equal(imageByType.remote_content_type, 'wechat_channels_image');

  const imageByPic = mapChannelsFeedItem({ objectId: 'i2', item: undefined, pic_info: [{ url: 'x' }], media_type: 1 });
  assert.equal(imageByPic.remoteContentType, 'wechat_channels_image');

  const imageByFormat = mapChannelsFeedItem({
    objectId: 'i3',
    media: [{ fileFormat: 'image/jpeg' }]
  });
  assert.equal(imageByFormat.remoteContentType, 'wechat_channels_image');

  const secTime = mapChannelsFeedItem({ objectId: 't1', createtime: 1700000000 });
  assert.equal(secTime.publishedAt, '2023-11-14T22:13:20.000Z');
  assert.equal(secTime.published_at, '2023-11-14T22:13:20.000Z');

  const msTime = mapChannelsFeedItem({ objectId: 't2', objectDesc: { createTime: 1700000000123 } });
  assert.equal(msTime.publishedAt, '2023-11-14T22:13:20.000Z');

  const noTime = mapChannelsFeedItem({ objectId: 't3' });
  assert.equal(noTime.publishedAt, null);

  const shareUrl = mapChannelsFeedItem({ objectId: 'u1', share_url: 'https://weixin.qq.com/sph/AbCdEf' });
  assert.equal(shareUrl.canonicalUrl, 'https://weixin.qq.com/sph/AbCdEf');
  assert.equal(shareUrl.canonical_url, 'https://weixin.qq.com/sph/AbCdEf');

  const channelsHost = mapChannelsFeedItem({ objectId: 'u2', pageurl: 'https://channels.weixin.qq.com/web/pages/feed?exportid=u2' });
  assert.ok(channelsHost.canonicalUrl && channelsHost.canonicalUrl.startsWith('https://channels.weixin.qq.com/'));

  const cdnRejected = mapChannelsFeedItem({ objectId: 'u3', share_url: 'https://finder.video.qq.com/abc.mp4' });
  assert.equal(cdnRejected.canonicalUrl, null);

  const listPageRejected = mapChannelsFeedItem({ objectId: 'u4', share_url: 'https://channels.weixin.qq.com/platform/post/list' });
  assert.equal(listPageRejected.canonicalUrl, null);

  const missingUrl = mapChannelsFeedItem({ objectId: 'u5' });
  assert.equal(missingUrl.canonicalUrl, null);
  assert.equal(missingUrl.canonical_url, null);
});

test('parseChannelsMetrics：无 body.post 时走真实 item 映射', () => {
  const fact = parseChannelsMetrics({
    objectId: 'real-77',
    objectDesc: { description: '真实接口作品' },
    likeCount: 0,
    monotonicData: { commentCount: { commentCount: 8 } }
  });
  assert.ok(fact);
  assert.equal(fact.externalID, 'real-77');
  assert.equal(fact.title, '真实接口作品');
  assert.equal(fact.likes, 0);
  assert.equal(fact.comments, 8);
  assert.equal(fact.views, null);
});

test('parseChannelsDomIdentity：body JSON、前缀/HTML 实体清洗、原始页面文本与未登录 null', () => {
  assert.deepEqual(
    parseChannelsDomIdentity(JSON.stringify({ finderId: 'sphABC123', nickName: '读书视频号' })),
    { externalAccountKey: 'wechat_channels_finder:sphABC123', displayName: '读书视频号' }
  );

  assert.deepEqual(
    parseChannelsDomIdentity(JSON.stringify({ finderId: '视频号 ID: sphXYZ99', nickName: '昵称&amp;甲' })),
    { externalAccountKey: 'wechat_channels_finder:sphXYZ99', displayName: '昵称&甲' }
  );

  assert.deepEqual(
    parseChannelsDomIdentity(JSON.stringify({ finderId: '视频号ID：sphFULLWIDTH', nickName: '' })),
    { externalAccountKey: 'wechat_channels_finder:sphFULLWIDTH', displayName: '' }
  );

  const fromText = parseChannelsDomIdentity(
    '<div class="finder-nickname">昵称乙</div><div class="finder-uniq-id">视频号 ID： sphRAW77</div>'
  );
  assert.deepEqual(fromText, {
    externalAccountKey: 'wechat_channels_finder:sphRAW77',
    displayName: '昵称乙'
  });

  // 外层 probeIdentity envelope 包装 body 字符串时也可兼容解包。
  assert.deepEqual(
    parseChannelsDomIdentity(JSON.stringify({ ok: true, status: 200, body: JSON.stringify({ finderId: 'sphENV', nickName: 'E' }) })),
    { externalAccountKey: 'wechat_channels_finder:sphENV', displayName: 'E' }
  );

  assert.equal(parseChannelsDomIdentity(''), null);
  assert.equal(parseChannelsDomIdentity('{}'), null);
  assert.equal(parseChannelsDomIdentity(JSON.stringify({ nickName: '只有昵称' })), null);
  assert.equal(parseChannelsDomIdentity(JSON.stringify({ finderId: '' })), null);
  assert.equal(parseChannelsDomIdentity('视频号助手登录页，请先扫码登录'), null);
});
