// TP-C02：视频号响应拦截采集驱动单测（mock CDP 事件发射器，离线运行）。
// 覆盖多页多接口累积、sessionId 精确传参、errCode/data 解包、嵌套 object 与 0 赞、
// 无 POST 重放、finally 退订、超时刷新兜底后 catalog_response_not_observed。

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  CHANNELS_POST_LIST_URL,
  collectWechatChannelsWorks,
  extractChannelsFeedItems
} = require('../.build/platforms/channels-collect.js');

const POST_LIST_PATH = '/cgi-bin/mmfinderassistant-bin/post/post_list';
const POST_STAT_PATH = '/cgi-bin/mmfinderassistant-bin/statistic/post_list';
const ACCOUNT_KEY = 'wechat_channels_finder:sphTEST';

function createMockCdp(options = {}) {
  const listeners = new Set();
  const calls = [];
  const bodies = new Map();
  let currentUrl = options.initialUrl || 'https://channels.weixin.qq.com/platform';
  let probe = options.probe || {
    url: currentUrl,
    title: '视频号助手',
    text: '作品列表',
    textLength: 4,
    frameUrls: [],
    scriptSrcs: [],
    selectors: [],
    visibleSelectors: []
  };

  const cdp = {
    listeners,
    calls,
    bodies,
    onEvent(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setProbe(next) { probe = next; },
    emit(method, params, sessionId) {
      for (const listener of [...listeners]) listener(method, params, sessionId);
    },
    emitResponse({ requestId, url, body, responseSessionId, loadingSessionId, status = 200 }) {
      bodies.set(requestId, typeof body === 'string' ? body : JSON.stringify(body));
      cdp.emit('Network.responseReceived', { requestId, response: { url, status } }, responseSessionId);
      cdp.emit('Network.loadingFinished', { requestId }, loadingSessionId);
    },
    async request(method, params, timeoutMs, sessionId) {
      calls.push({ method, params, timeoutMs, sessionId });
      if (method === 'Runtime.evaluate') {
        const expression = String(params && params.expression || '');
        if (expression === 'location.href') return { result: { value: currentUrl } };
        if (expression.includes('frameUrls')) return { result: { value: probe } };
        if (expression.includes('下一页')) {
          if (options.onNextPage) options.onNextPage(cdp);
          return { result: { value: options.nextPageResult === undefined ? true : options.nextPageResult } };
        }
        if (expression.includes('刷新') || expression.includes('重新加载')) {
          if (options.onRefresh) options.onRefresh(cdp);
          return { result: { value: options.refreshResult === undefined ? 'refresh' : options.refreshResult } };
        }
        return { result: { value: '' } };
      }
      if (method === 'Network.enable') return {};
      if (method === 'Page.navigate') {
        currentUrl = String(params && params.url || '');
        if (options.onNavigate) options.onNavigate(cdp);
        return { frameId: 'frame-1' };
      }
      if (method === 'Network.getResponseBody') {
        return { body: bodies.get(params && params.requestId) };
      }
      return {};
    }
  };
  return cdp;
}

function fakeClockOptions(overrides = {}) {
  let clock = 1_000;
  return {
    externalAccountKey: ACCOUNT_KEY,
    observedAt: '2026-12-25T06:00:00.000Z',
    maxPages: 1,
    pageTimeoutMs: 200,
    retryTimeoutMs: 200,
    paginationTimeoutMs: 200,
    pollIntervalMs: 5,
    settleMs: 0,
    navigationTimeoutMs: 200,
    evaluateTimeoutMs: 200,
    sleep: async (ms) => { clock += Math.max(1, ms); },
    now: () => clock,
    ...overrides
  };
}

function withFetchGuard(fn) {
  const original = globalThis.fetch;
  const fetchCalls = [];
  globalThis.fetch = (...args) => {
    fetchCalls.push(args);
    throw new Error('fetch 不应被调用');
  };
  return Promise.resolve()
    .then(() => fn(fetchCalls))
    .finally(() => { globalThis.fetch = original; });
}

test('TP-C02.1 多页多条 post_list+postStat 全收齐、sessionId 精确传参、嵌套 object 与 0 赞、退订无泄漏', () =>
  withFetchGuard(async (fetchCalls) => {
    const cdp = createMockCdp({
      onNavigate(mock) {
        mock.emitResponse({
          requestId: 'req-list-1',
          url: `https://channels.weixin.qq.com${POST_LIST_PATH}?page=1`,
          responseSessionId: 'child-session-1',
          loadingSessionId: 'wrong-loading-session-1',
          body: {
            errCode: 0,
            data: {
              list: [
                {
                  objectId: 'work-1',
                  objectDesc: { description: '第一页作品' },
                  likeCount: 0,
                  monotonicData: { commentCount: { commentCount: 2 } }
                },
                {
                  object: {
                    objectId: 'work-2',
                    objectDesc: { description: '嵌套对象作品', mediaType: 2 },
                    likeCount: 5
                  }
                },
                { objectDesc: { description: '缺少编号的无效行' } }
              ]
            }
          }
        });
        mock.emitResponse({
          requestId: 'req-stat-1',
          url: `https://channels.weixin.qq.com${POST_STAT_PATH}?page=1`,
          responseSessionId: undefined,
          loadingSessionId: 'wrong-loading-session-2',
          body: {
            errCode: 0,
            data: { post_list: [{ objectId: 'work-3', objectDesc: { description: '统计页作品' }, likeCount: 7 }] }
          }
        });
      },
      onNextPage(mock) {
        mock.emitResponse({
          requestId: 'req-list-2',
          url: `https://channels.weixin.qq.com${POST_LIST_PATH}?page=2`,
          responseSessionId: 'child-session-2',
          loadingSessionId: undefined,
          body: {
            errCode: 0,
            data: { object_list: [{ objectId: 'work-4', objectDesc: { description: '第二页作品' }, likeCount: 1 }] }
          }
        });
        mock.emitResponse({
          requestId: 'req-stat-2',
          url: `https://channels.weixin.qq.com${POST_STAT_PATH}?page=2`,
          responseSessionId: 'child-session-2',
          loadingSessionId: 'wrong-loading-session-4',
          body: {
            errCode: 0,
            data: { feeds: [{ objectId: 'work-5', objectDesc: { description: '第二页统计作品' }, likeCount: 0 }] }
          }
        });
      }
    });

    const result = await collectWechatChannelsWorks(cdp, fakeClockOptions({ maxPages: 2 }));

    assert.equal(result.status, 'ok');
    assert.equal(result.errorCode, null);
    assert.equal(result.facts.length, 5);
    assert.equal(result.skippedInvalidRows, 1);
    assert.equal(result.observations.length, 5);
    assert.equal(result.works.length, 5);

    const factById = new Map(result.facts.map((fact) => [fact.externalID, fact]));
    assert.equal(factById.get('work-1').likes, 0, '真实 0 赞必须保留');
    assert.equal(factById.get('work-1').comments, 2, 'monotonicData 嵌套 commentCount 解包');
    assert.equal(factById.get('work-2').likes, 5, '嵌套 object 解包');
    assert.equal(factById.get('work-2').remote_content_type, 'wechat_channels_image');
    assert.equal(factById.get('work-3').likes, 7);
    assert.equal(factById.get('work-4').likes, 1);
    assert.equal(factById.get('work-5').likes, 0);

    const obs1 = result.observations.find((draft) => draft.external_id === 'work-1');
    assert.ok(obs1);
    assert.equal(obs1.source, 'wechat_channels_browser');
    assert.equal(obs1.temporal_kind, 'cumulative');
    assert.equal(obs1.as_of_at, '2026-12-25T06:00:00.000Z');
    assert.equal(obs1.adapter_version, 'channels-1');
    assert.equal(obs1.mapping_version, 1);
    assert.equal(obs1.values.like_count.value, 0);
    assert.equal(obs1.values.comment_count.value, 2);
    assert.equal(obs1.values.view_times, undefined, '缺失指标不填 0');
    const work1 = result.works.find((work) => work.external_id === 'work-1');
    assert.equal(work1.remote_content_type, 'wechat_channels_video');

    const bodyCalls = cdp.calls.filter((call) => call.method === 'Network.getResponseBody');
    assert.equal(bodyCalls.length, 4, '4 条响应全部取 body，不提前退订');
    const sessionOf = (requestId) => bodyCalls.find((call) => call.params.requestId === requestId).sessionId;
    assert.equal(sessionOf('req-list-1'), 'child-session-1', '取 responseReceived 时记录的 sessionId');
    assert.equal(sessionOf('req-stat-1'), null, '主 session 第 4 参传 null');
    assert.equal(sessionOf('req-list-2'), 'child-session-2');
    assert.equal(sessionOf('req-stat-2'), 'child-session-2');

    const enableCalls = cdp.calls.filter((call) => call.method === 'Network.enable');
    assert.ok(enableCalls.some((call) => call.sessionId === undefined), '主 session 开启 Network');
    assert.ok(enableCalls.some((call) => call.sessionId === 'child-session-1'), '子会话补开 Network');
    assert.ok(enableCalls.some((call) => call.sessionId === 'child-session-2'), '新子会话补开 Network');

    const navCalls = cdp.calls.filter((call) => call.method === 'Page.navigate');
    assert.equal(navCalls.length, 1);
    assert.equal(navCalls[0].params.url, CHANNELS_POST_LIST_URL);
    assert.equal(result.evidence.captured_count, 4);
    assert.equal(result.evidence.post_list_count, 2);
    assert.equal(result.evidence.post_stat_count, 2);
    assert.equal(result.evidence.pagination_clicks, 1);

    assert.equal(fetchCalls.length, 0, '全程不得调用 fetch 重放 POST');
    const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'platforms', 'channels-collect.ts'), 'utf8');
    assert.equal(/\bfetch\s*\(/.test(source), false, '源码不得包含 fetch 重放');

    assert.equal(cdp.listeners.size, 0, '函数退出后监听器已退订');
    const before = cdp.calls.filter((call) => call.method === 'Network.getResponseBody').length;
    cdp.emitResponse({
      requestId: 'req-after-exit',
      url: `https://channels.weixin.qq.com${POST_LIST_PATH}`,
      responseSessionId: 'child-session-3',
      body: { errCode: 0, data: { list: [{ objectId: 'late' }] } }
    });
    const after = cdp.calls.filter((call) => call.method === 'Network.getResponseBody').length;
    assert.equal(after, before, '退订后不再处理新事件');
  }));

test('TP-C02.2 超时兜底：探针正常 → 点击刷新再监听 → 仍无响应记 catalog_response_not_observed 不伪造', () =>
  withFetchGuard(async (fetchCalls) => {
    let refreshClicks = 0;
    let probeCalls = 0;
    const cdp = createMockCdp({
      onNavigate() { /* 不发射任何响应 */ },
      onRefresh() { refreshClicks += 1; },
      probe: {
        url: 'https://channels.weixin.qq.com/platform/post/list',
        title: '视频号助手',
        text: '作品列表正常加载',
        textLength: 8,
        frameUrls: [],
        scriptSrcs: [],
        selectors: [],
        visibleSelectors: []
      }
    });
    const originalRequest = cdp.request.bind(cdp);
    cdp.request = async (method, params, timeoutMs, sessionId) => {
      if (method === 'Runtime.evaluate' && String(params && params.expression || '').includes('frameUrls')) {
        probeCalls += 1;
      }
      return originalRequest(method, params, timeoutMs, sessionId);
    };

    const result = await collectWechatChannelsWorks(cdp, fakeClockOptions({
      maxPages: 1,
      pageTimeoutMs: 40,
      retryTimeoutMs: 40,
      pollIntervalMs: 5
    }));

    assert.equal(result.status, 'catalog_response_not_observed');
    assert.equal(result.stopReason, 'catalog_response_not_observed');
    assert.equal(result.errorCode, null);
    assert.equal(result.facts.length, 0);
    assert.equal(result.observations.length, 0);
    assert.equal(result.works.length, 0);
    assert.equal(result.evidence.catalog_response_not_observed, true);
    assert.equal(result.evidence.refresh_clicked, true);
    assert.equal(result.evidence.refresh_result, 'refresh');
    assert.equal(result.evidence.captured_count, 0);
    assert.ok(probeCalls >= 1, '超时后先检查登录/滑块探针');
    assert.equal(refreshClicks, 1, '探针正常后点击刷新再监听一次');
    assert.equal(fetchCalls.length, 0);
    assert.equal(cdp.listeners.size, 0);
  }));

test('TP-C02.3 前置检查跳登录页直接返回 login_required，不导航不硬解析', () =>
  withFetchGuard(async (fetchCalls) => {
    const cdp = createMockCdp({
      initialUrl: 'https://channels.weixin.qq.com/login.html?redirect=%2Fplatform%2Fpost%2Flist'
    });
    const result = await collectWechatChannelsWorks(cdp, fakeClockOptions());
    assert.equal(result.status, 'login_required');
    assert.equal(result.stopReason, 'login_required');
    assert.equal(result.errorCode, 'platform_login_required');
    assert.equal(result.facts.length, 0);
    assert.equal(result.observations.length, 0);
    assert.equal(cdp.calls.some((call) => call.method === 'Page.navigate'), false);
    assert.equal(cdp.listeners.size, 0);
    assert.equal(fetchCalls.length, 0);
  }));

test('TP-C02.4 外层 errCode 非 0 如实报 platform_error/challenge_required，不硬解析 data', () =>
  withFetchGuard(async (fetchCalls) => {
    const makeCdp = (body) => createMockCdp({
      onNavigate(mock) {
        mock.emitResponse({
          requestId: 'req-err',
          url: `https://channels.weixin.qq.com${POST_LIST_PATH}`,
          responseSessionId: undefined,
          body
        });
      }
    });

    const platformErr = await collectWechatChannelsWorks(makeCdp({
      errCode: 1001,
      errMsg: '系统繁忙',
      data: { list: [{ objectId: 'should-not-parse' }] }
    }), fakeClockOptions());
    assert.equal(platformErr.status, 'platform_error');
    assert.equal(platformErr.errorCode, 'platform_error');
    assert.equal(platformErr.facts.length, 0);
    assert.equal(platformErr.observations.length, 0);
    assert.equal(platformErr.evidence.errors.length, 1);
    assert.equal(platformErr.evidence.errors[0].code, '1001');

    const challengeErr = await collectWechatChannelsWorks(makeCdp({
      errCode: 2002,
      errMsg: '请完成安全验证',
      data: { list: [{ objectId: 'should-not-parse' }] }
    }), fakeClockOptions());
    assert.equal(challengeErr.status, 'challenge_required');
    assert.equal(challengeErr.errorCode, 'platform_challenge_required');
    assert.equal(challengeErr.facts.length, 0);
    assert.equal(challengeErr.evidence.errors[0].kind, 'challenge_required');
    assert.equal(fetchCalls.length, 0);
  }));

test('TP-C02.5 extractChannelsFeedItems 按 list→post_list→object_list→objectList→feeds 顺序探测', () => {
  assert.deepEqual(extractChannelsFeedItems({ errCode: 0, data: { list: [{ id: 1 }], feeds: [{ id: 9 }] } }).items, [{ id: 1 }]);
  assert.deepEqual(extractChannelsFeedItems({ errCode: 0, data: { post_list: [{ id: 2 }] } }).items, [{ id: 2 }]);
  assert.deepEqual(extractChannelsFeedItems({ errCode: 0, data: { object_list: [{ id: 3 }] } }).items, [{ id: 3 }]);
  assert.deepEqual(extractChannelsFeedItems({ errCode: 0, data: { objectList: [{ id: 4 }] } }).items, [{ id: 4 }]);
  assert.deepEqual(extractChannelsFeedItems({ errCode: 0, data: { feeds: [{ id: 5 }] } }).items, [{ id: 5 }]);
  assert.deepEqual(extractChannelsFeedItems({ errCode: 0, data: [{ id: 6 }] }).items, [{ id: 6 }]);
  const missing = extractChannelsFeedItems({ errCode: 0, data: { unknown_key: [] } });
  assert.equal(missing.ok, true);
  assert.equal(missing.hasList, false);
  assert.deepEqual(missing.items, []);
  const error = extractChannelsFeedItems({ errCode: '0', data: { list: [] } });
  assert.equal(error.ok, true);
  assert.equal(error.error, null);
});

test('TP-C02.6 真机 post_list 形状（数字 status=1、desc、createTime）映射为 published 作品', () =>
  withFetchGuard(async () => {
    const cdp = createMockCdp({
      onNavigate(mock) {
        mock.emitResponse({
          requestId: 'req-real',
          url: `https://channels.weixin.qq.com/micro/content/cgi-bin/mmfinderassistant-bin/post/post_list`,
          responseSessionId: undefined,
          body: {
            errCode: 0,
            data: {
              list: [{
                objectId: 'export/UzFfRealWork',
                createTime: 1798182301,
                likeCount: 0,
                commentCount: 0,
                readCount: 473,
                favCount: 1,
                status: 1,
                desc: { description: '本来想喂它们，结果被它吓到#海边#海鸥#冬天', mediaType: 4, media: [{ mediaType: 4, width: 1080, height: 1920 }] }
              }]
            }
          }
        });
      }
    });
    const result = await collectWechatChannelsWorks(cdp, fakeClockOptions());
    assert.equal(result.status, 'ok');
    assert.equal(result.works.length, 1);
    assert.equal(result.works[0].remote_status, 'published');
    assert.equal(result.works[0].remote_content_type, 'wechat_channels_video');
    assert.equal(result.works[0].published_at, '2026-12-25T07:05:01.000Z');
    assert.equal(result.works[0].body_text, '本来想喂它们，结果被它吓到#海边#海鸥#冬天');
    assert.equal(result.works[0].metrics.values.like_count.value, 0);
    assert.equal(result.works[0].metrics.values.view_times.value, 473);
    assert.equal(result.works[0].metrics.values.view_times.unit, 'times');
    assert.equal(result.works[0].metrics.values.favorite_count.value, 1);
    assert.equal(result.works[0].metrics.values.finish_rate, undefined, '缺失完播率不填 0');
  }));
