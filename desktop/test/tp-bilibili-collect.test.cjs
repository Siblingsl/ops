'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const {
  collectBilibiliWorks,
  BILIBILI_SPACE_ORIGIN,
  BILIBILI_VIEW_API_URL,
} = require('../.build/platforms/bilibili-collect.js');
const {
  BILIBILI_ADAPTER_VERSION,
  BILIBILI_MAPPING_VERSION,
} = require('../.build/platforms/bilibili.js');

function createSleep() {
  const calls = [];
  const sleep = async (ms) => {
    calls.push(ms);
  };
  return { sleep, calls };
}

function viewResponse(stat, extra = {}) {
  return {
    code: 0,
    message: '0',
    data: {
      bvid: extra.bvid,
      title: extra.title || '',
      pubdate: extra.pubdate,
      stat,
    },
  };
}

function createMockCdp({ cardsPages, viewResponder }) {
  const calls = [];
  const pages = Array.isArray(cardsPages) ? cardsPages : [cardsPages];
  let extractIndex = 0;
  let viewIndex = 0;
  const cdp = {
    request: async (method, params, timeoutMs, sessionId) => {
      calls.push({ method, params, timeoutMs, sessionId });
      if (method === 'Page.enable') return {};
      if (method === 'Page.navigate') return { frameId: 'frame-1' };
      if (method !== 'Runtime.evaluate') throw new Error(`unexpected CDP method: ${method}`);
      const expression = params && typeof params.expression === 'string' ? params.expression : '';
      if (expression.includes('.bili-video-card')) {
        const page = pages[Math.min(extractIndex, pages.length - 1)] || [];
        extractIndex += 1;
        return { result: { type: 'string', value: JSON.stringify(page) } };
      }
      if (expression.includes('scrollTo')) {
        return { result: { type: 'boolean', value: true } };
      }
      if (expression.includes('/x/web-interface/view')) {
        const match = /bvid=(BV[0-9A-Za-z]{10})/.exec(expression);
        const bvid = match ? match[1] : '';
        const item = typeof viewResponder === 'function'
          ? viewResponder(bvid, viewIndex)
          : viewResponder;
        viewIndex += 1;
        if (item && item.__networkError) throw new Error(item.__networkError);
        const payload = typeof item === 'string' ? item : JSON.stringify(item);
        return {
          result: {
            type: 'string',
            value: JSON.stringify({ ok: true, status: 200, body: payload }),
          },
        };
      }
      throw new Error(`unexpected Runtime.evaluate expression: ${expression.slice(0, 80)}`);
    },
  };
  return { cdp, calls };
}

function viewCalls(calls) {
  return calls.filter(
    (call) => call.method === 'Runtime.evaluate'
      && call.params
      && typeof call.params.expression === 'string'
      && call.params.expression.includes('/x/web-interface/view')
  );
}

function assertValidObservationDraft(draft) {
  const allowedSources = new Set([
    'wechat_browser', 'xhs_browser', 'toutiao_browser',
    'bilibili_browser', 'wechat_channels_browser', 'file', 'screenshot', 'paste', 'manual',
  ]);
  assert.ok(allowedSources.has(draft.source), `unexpected source: ${draft.source}`);
  assert.equal(draft.scope, 'work');
  assert.ok(draft.external_id && String(draft.external_id).trim() !== '');
  assert.ok(draft.external_account_key.includes(':'));
  assert.ok(draft.mapping_version > 0);
  assert.ok(Object.keys(draft.values).length > 0);
  if (draft.temporal_kind === 'cumulative') {
    assert.ok(typeof draft.as_of_at === 'string' && draft.as_of_at.trim() !== '', '累计观测必须带 as_of_at');
  }
  for (const key of Object.keys(draft.values)) {
    assert.ok(draft.field_paths[key] && draft.field_paths[key].trim() !== '', `缺少字段路径: ${key}`);
  }
}

test('空间卡片列表 → 公开 view 指标组装完整观测草稿，字段与缺失值口径精确', async () => {
  const cards = [
    { href: 'https://space.bilibili.com/123456/video/BV1xx411c7mD', title: '视频一' },
    { href: '//www.bilibili.com/video/BV1GJ411x7h7?spm_id_from=333', title: '视频二' },
    { href: '/video/BV1xx411c7mD', title: '重复视频一' },
    { href: 'https://evil-bilibili.com/video/BV1yy411c7mE', title: '伪造域名' },
  ];
  const { cdp, calls } = createMockCdp({
    cardsPages: [cards],
    viewResponder: (bvid) => {
      if (bvid === 'BV1xx411c7mD') {
        return viewResponse({
          view: 1200,
          like: 890,
          coin: 0,
          danmaku: 12,
          favorite: 56,
          reply: 34,
          share: 7,
        }, { bvid, title: '视频一 详情标题', pubdate: 1700000000 });
      }
      // 第二个作品缺少 share 字段：缺失指标应为 null 并缺席 values，不能拿 0 冒充。
      return viewResponse({
        view: 0,
        like: 1,
        coin: 5,
        danmaku: 0,
        favorite: 0,
        reply: 2,
      }, { bvid, title: '视频二 详情标题', pubdate: 1700000100 });
    },
  });
  const { sleep, calls: sleepCalls } = createSleep();
  const observedAt = '2026-12-25T10:00:00Z';
  const result = await collectBilibiliWorks(
    { platform: 'bilibili', cdp },
    {
      externalAccountKey: 'bilibili_mid:123456',
      observedAt,
      bindingRevision: 3,
      publishRevision: 4,
      sleep,
      maxPages: 1,
    }
  );

  assert.equal(result.externalAccountKey, 'bilibili_mid:123456');
  assert.equal(result.mid, '123456');
  assert.equal(result.challenge, null);
  assert.equal(result.stopReason, null);
  assert.equal(result.errorCode, null);
  assert.equal(result.errors.length, 0);

  assert.equal(result.works.length, 2);
  const [firstWork, secondWork] = result.works;
  assert.equal(firstWork.externalID, 'BV1xx411c7mD');
  assert.equal(firstWork.external_id, 'BV1xx411c7mD');
  assert.equal(firstWork.bvid, 'BV1xx411c7mD');
  assert.equal(firstWork.title, '视频一');
  assert.equal(firstWork.canonical_url, 'https://www.bilibili.com/video/BV1xx411c7mD');
  assert.equal(firstWork.url, 'https://www.bilibili.com/video/BV1xx411c7mD');
  assert.equal(firstWork.remote_content_type, 'bilibili_video');
  assert.equal(firstWork.remote_status, 'published');
  assert.equal(firstWork.source, 'bilibili_browser');
  assert.equal(firstWork.published_at, '2023-11-14T22:13:20Z');

  assert.equal(secondWork.externalID, 'BV1GJ411x7h7');
  assert.equal(secondWork.canonical_url, 'https://www.bilibili.com/video/BV1GJ411x7h7');
  assert.equal(secondWork.remote_content_type, 'bilibili_video');
  assert.equal(secondWork.remote_status, 'published');
  assert.equal(secondWork.source, 'bilibili_browser');
  assert.equal(secondWork.published_at, '2023-11-14T22:15:00Z');

  assert.equal(result.drafts.length, 2);
  const [firstDraft, secondDraft] = result.drafts;
  assert.equal(firstDraft.row_no, 0);
  assert.equal(firstDraft.scope, 'work');
  assert.equal(firstDraft.external_account_key, 'bilibili_mid:123456');
  assert.equal(firstDraft.external_id, 'BV1xx411c7mD');
  assert.equal(firstDraft.binding_revision, 3);
  assert.equal(firstDraft.publish_revision, 4);
  assert.equal(firstDraft.source, 'bilibili_browser');
  assert.equal(firstDraft.temporal_kind, 'cumulative');
  assert.equal(firstDraft.observed_at, observedAt);
  assert.equal(firstDraft.as_of_at, observedAt);
  assert.equal(firstDraft.adapter_version, BILIBILI_ADAPTER_VERSION);
  assert.equal(firstDraft.mapping_version, BILIBILI_MAPPING_VERSION);
  assert.equal(firstDraft.platform_published_at, '2023-11-14T22:13:20Z');
  assert.deepEqual(
    Object.keys(firstDraft.values).sort(),
    ['coins', 'comments', 'danmaku', 'favorites', 'likes', 'shares', 'views'].sort()
  );
  assert.deepEqual(firstDraft.values.views, { value: 1200, precision: 'exact', unit: 'times' });
  assert.deepEqual(firstDraft.values.likes, { value: 890, precision: 'exact', unit: 'count' });
  assert.deepEqual(firstDraft.values.coins, { value: 0, precision: 'exact', unit: 'count' });
  assert.deepEqual(firstDraft.values.danmaku, { value: 12, precision: 'exact', unit: 'count' });
  assert.deepEqual(firstDraft.values.favorites, { value: 56, precision: 'exact', unit: 'count' });
  assert.deepEqual(firstDraft.values.comments, { value: 34, precision: 'exact', unit: 'count' });
  assert.deepEqual(firstDraft.values.shares, { value: 7, precision: 'exact', unit: 'count' });
  assert.equal(firstDraft.field_paths.views, 'api.view.data.stat.view');
  assert.equal(firstDraft.field_paths.likes, 'api.view.data.stat.like');
  assert.equal(firstDraft.field_paths.coins, 'api.view.data.stat.coin');
  assert.equal(firstDraft.field_paths.danmaku, 'api.view.data.stat.danmaku');
  assert.equal(firstDraft.field_paths.favorites, 'api.view.data.stat.favorite');
  assert.equal(firstDraft.field_paths.comments, 'api.view.data.stat.reply');
  assert.equal(firstDraft.field_paths.shares, 'api.view.data.stat.share');

  assert.equal(secondDraft.row_no, 1);
  assert.equal(secondDraft.external_id, 'BV1GJ411x7h7');
  assert.equal(secondDraft.values.views.value, 0);
  assert.equal(secondDraft.values.likes.value, 1);
  assert.equal(secondDraft.values.coins.value, 5);
  assert.equal(secondDraft.values.danmaku.value, 0);
  assert.equal(secondDraft.values.favorites.value, 0);
  assert.equal(secondDraft.values.comments.value, 2);
  assert.equal(Object.prototype.hasOwnProperty.call(secondDraft.values, 'shares'), false);
  assert.equal(Object.prototype.hasOwnProperty.call(secondDraft.field_paths, 'shares'), false);

  assertValidObservationDraft(firstDraft);
  assertValidObservationDraft(secondDraft);

  assert.equal(result.coverage.pages_read, 1);
  assert.equal(result.coverage.works_discovered, 2);
  assert.equal(result.coverage.works_with_metrics, 2);
  assert.equal(result.coverage.works_without_metrics, 0);

  // 只访问公开空间与公开 view 接口，且不带 credentials（脚本里为 credentials: 'omit'）。
  const navigateCall = calls.find((call) => call.method === 'Page.navigate');
  assert.equal(navigateCall.params.url, `${BILIBILI_SPACE_ORIGIN}/123456/video`);
  const viewEvals = viewCalls(calls);
  assert.equal(viewEvals.length, 2);
  assert.ok(viewEvals[0].params.expression.includes(BILIBILI_VIEW_API_URL));
  assert.ok(viewEvals[0].params.expression.includes("credentials: 'omit'"));
  assert.equal(sleepCalls.length, 2);
});

test('-352 风控响应立即停止采集并返回 challenge 标记，不循环轰炸后续作品', async () => {
  const cards = [
    { href: 'https://space.bilibili.com/123456/video/BV1xx411c7mD', title: '视频一' },
    { href: 'https://space.bilibili.com/123456/video/BV1GJ411x7h7', title: '视频二' },
    { href: 'https://space.bilibili.com/123456/video/BV1yy411c7mE', title: '视频三' },
  ];
  const { cdp, calls } = createMockCdp({
    cardsPages: [cards],
    viewResponder: () => ({ code: -352, message: '风控校验失败', data: null }),
  });
  const { sleep, calls: sleepCalls } = createSleep();
  const result = await collectBilibiliWorks(
    { platform: 'bilibili', cdp },
    {
      mid: '123456',
      observedAt: '2026-12-25T10:00:00Z',
      sleep,
      maxPages: 1,
    }
  );

  assert.equal(result.externalAccountKey, 'bilibili_mid:123456');
  assert.equal(result.drafts.length, 0);
  assert.equal(result.works.length, 3);
  assert.ok(result.challenge);
  assert.equal(result.challenge.detected, true);
  assert.equal(result.challenge.code, -352);
  assert.equal(result.challenge.kind, 'risk_control');
  assert.equal(result.challenge.action, 'stopped');
  assert.equal(result.stopReason, 'challenge_required');
  assert.equal(result.errorCode, 'platform_challenge_required');
  assert.equal(result.coverage.incomplete_reason, 'challenge_required');
  assert.equal(result.coverage.works_with_metrics, 0);
  assert.equal(result.errors.length, 1);
  assert.equal(result.errors[0].code, 'bilibili_risk_control_-352');

  // 仅对第一个作品发过一次 view 请求；遇 -352 后不再请求后续两个作品。
  assert.equal(viewCalls(calls).length, 1);
  assert.equal(sleepCalls.length, 1);
  assert.ok(sleepCalls[0] >= 3000);
});

test('每请求间隔 >= 3000ms 且外部传入更小 rateLimitMs 不得降低下限', async () => {
  const cards = [
    { href: 'https://space.bilibili.com/123456/video/BV1xx411c7mD', title: '视频一' },
    { href: 'https://space.bilibili.com/123456/video/BV1GJ411x7h7', title: '视频二' },
  ];
  const { cdp, calls } = createMockCdp({
    cardsPages: [cards],
    viewResponder: (bvid) => viewResponse({ view: 10, like: 2, coin: 1, danmaku: 0, favorite: 0, reply: 0, share: 0 }, { bvid }),
  });
  const { sleep, calls: sleepCalls } = createSleep();
  const result = await collectBilibiliWorks(
    { platform: 'bilibili', cdp },
    {
      externalAccountKey: 'bilibili_mid:123456',
      observedAt: '2026-12-25T10:00:00Z',
      sleep,
      maxPages: 1,
      rateLimitMs: 100,
    }
  );

  assert.equal(result.drafts.length, 2);
  const viewEvals = viewCalls(calls);
  assert.equal(viewEvals.length, 2);
  assert.ok(viewEvals[0].params.expression.includes('BV1xx411c7mD'));
  assert.ok(viewEvals[1].params.expression.includes('BV1GJ411x7h7'));
  // 每个 view 请求前都 sleep 一次，且间隔不得低于策略下限 3000ms。
  assert.equal(sleepCalls.length, 2);
  for (const ms of sleepCalls) {
    assert.ok(ms >= 3000, `sleep 参数必须 >= 3000ms，实际 ${ms}`);
    assert.equal(ms, 3000);
  }
});

test('单页最多取 20 条，超出部分不进入本轮采集', async () => {
  const cards = [];
  for (let i = 0; i < 25; i += 1) {
    const suffix = String(i).padStart(2, '0');
    cards.push({
      href: `https://space.bilibili.com/123456/video/BV1${suffix}411c7mD`,
      title: `视频-${i}`,
    });
  }
  const { cdp, calls } = createMockCdp({
    cardsPages: [cards],
    viewResponder: (bvid) => viewResponse({ view: 1, like: 0, coin: 0, danmaku: 0, favorite: 0, reply: 0, share: 0 }, { bvid }),
  });
  const { sleep } = createSleep();
  const result = await collectBilibiliWorks(
    { platform: 'bilibili', cdp },
    {
      externalAccountKey: 'bilibili_mid:123456',
      observedAt: '2026-12-25T10:00:00Z',
      sleep,
      maxPages: 1,
      maxItemsPerPage: 50,
    }
  );

  assert.equal(result.works.length, 20);
  assert.equal(result.drafts.length, 20);
  assert.equal(result.coverage.has_more, true);
  assert.equal(result.coverage.incomplete_reason, 'page_budget');
  assert.equal(viewCalls(calls).length, 20);
});
