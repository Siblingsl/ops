'use strict';

// TP-P06：publish-page.ts 下篇（填表映射、双态存草稿、回读与提交拒绝）定向单测。
// 不启动 Electron/浏览器：通过导出纯函数与 mock 运行时验证红线契约。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  buildPlatformFillPlan,
  buildPlatformReadbackActual,
  pickClosestCoverCandidate,
  normalizeReadbackTagChip,
  performSaveDraft,
  isDraftSaveLabelAllowed,
  pickDraftSaveLabel,
  pickDraftSaveCandidate,
  isDraftAutosavePendingText,
  isDraftAutosaveConfirmedText,
  isDraftSuccessText,
  assertDirectSubmitNotForbidden,
} = require('../.build/publish-page.js');
const { expectedCoverSpec } = require('../.build/publish/readback.js');
const { getPlatformPageSpec } = require('../.build/publish-page-spec.js');
const { DRAFT_MANUAL_HANDOFF_CODE } = require('../.build/publish/errors.js');

function createDraftRuntime(platform, spec, overrides = {}) {
  const calls = [];
  const runtime = {
    platform,
    spec,
    timeoutMs: overrides.timeoutMs ?? 0,
    pollMs: 1,
    evaluate: async (expression) => {
      calls.push({ type: 'evaluate', expression });
      if (overrides.evaluate) return await overrides.evaluate(expression, calls);
      return '';
    },
    request: async (method, params) => {
      calls.push({ type: 'request', method, params });
      if (overrides.request) return await overrides.request(method, params, calls);
      return {};
    },
    clickAt: async (x, y) => {
      calls.push({ type: 'click', x, y });
      if (overrides.clickAt) await overrides.clickAt(x, y, calls);
    },
    sleep: async () => {},
    now: overrides.now ?? Date.now,
    onEvent: overrides.onEvent,
    shadowSaveHost: overrides.shadowSaveHost,
    shadowSaveButtonClass: overrides.shadowSaveButtonClass,
    networkConfirmed: overrides.networkConfirmed,
  };
  return { runtime, calls };
}

test('视频号无草稿按钮时 saveDraft 抛 DRAFT_MANUAL_HANDOFF_CODE 且不点击任何按钮', async () => {
  const spec = getPlatformPageSpec('wechat_channels');
  assert.equal(spec.draftStrategy, 'channels_auto');
  const { runtime, calls } = createDraftRuntime('wechat_channels', spec, {
    evaluate: async () => [],
  });
  await assert.rejects(
    () => performSaveDraft(runtime),
    (error) => error.code === DRAFT_MANUAL_HANDOFF_CODE && error.name === 'PublishExecutorError'
  );
  assert.equal(calls.some((call) => call.type === 'click'), false, '找不到草稿按钮时绝不点击');
  assert.equal(calls.some((call) => call.type === 'request' && String(call.method).startsWith('Input.')), false);

  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'publish-page.ts'), 'utf8');
  assert.match(source, /throw new PublishExecutorError\(\s*DRAFT_MANUAL_HANDOFF_CODE/);
});

test('禁词正则拦截「发表/发布/投稿」按钮绝不点击', async () => {
  const texts = ['存草稿', '保存草稿', '存为草稿'];
  const pattern = '发表|发布|投稿|预览|定时|删除|取消';
  for (const forbidden of ['发表', '发布', '投稿', '立即投稿', '定时发布']) {
    assert.equal(isDraftSaveLabelAllowed(forbidden, texts, pattern), false, `禁词按钮不得放行：${forbidden}`);
    // 即使错误配置把禁词写进 draftSaveTexts，也由红线兜底拒绝。
    assert.equal(isDraftSaveLabelAllowed(forbidden, [forbidden], pattern), false);
  }
  assert.equal(isDraftSaveLabelAllowed('存为草稿', texts, pattern), true);
  assert.equal(pickDraftSaveLabel(['发表', '发布', '投稿'], texts, pattern), null);
  assert.equal(pickDraftSaveLabel(['发表', '存为草稿', '投稿'], texts, pattern), '存为草稿');
  assert.equal(pickDraftSaveCandidate([
    { label: '发表', x: 10, y: 10 },
    { label: '发布', x: 20, y: 20 },
    { label: '投稿', x: 30, y: 30 },
  ], texts, pattern), null);

  const spec = getPlatformPageSpec('bilibili');
  assert.equal(spec.draftStrategy, 'button');
  const forbiddenOnly = createDraftRuntime('bilibili', spec, {
    evaluate: async (expression) => {
      if (expression.includes('querySelectorAll')) {
        return [
          { label: '发表', x: 11, y: 22 },
          { label: '发布', x: 33, y: 44 },
          { label: '投稿', x: 55, y: 66 },
        ];
      }
      return '';
    },
  });
  await assert.rejects(
    () => performSaveDraft(forbiddenOnly.runtime),
    (error) => error.code === 'draft_save_button_missing'
  );
  assert.equal(forbiddenOnly.calls.some((call) => call.type === 'click'), false, '禁词按钮绝不点击');

  const withSafe = createDraftRuntime('bilibili', spec, {
    evaluate: async (expression) => {
      if (expression.includes('querySelectorAll')) {
        return [
          { label: '发表', x: 11, y: 22 },
          { label: '存为草稿', x: 120, y: 80 },
          { label: '投稿', x: 55, y: 66 },
        ];
      }
      return '草稿保存成功';
    },
  });
  await performSaveDraft(withSafe.runtime);
  const clicks = withSafe.calls.filter((call) => call.type === 'click');
  assert.deepEqual(clicks.map((call) => [call.x, call.y]), [[120, 80]], '只点击安全草稿按钮坐标');

  // 视频号只有禁词按钮时同样绝不点击，按人工交接处理。
  const channelsSpec = getPlatformPageSpec('wechat_channels');
  const channelsForbidden = createDraftRuntime('wechat_channels', channelsSpec, {
    evaluate: async (expression) => {
      if (expression.includes('querySelectorAll')) {
        return [
          { label: '发表', x: 1, y: 1 },
          { label: '发布', x: 2, y: 2 },
          { label: '投稿', x: 3, y: 3 },
        ];
      }
      return '';
    },
  });
  await assert.rejects(
    () => performSaveDraft(channelsForbidden.runtime),
    (error) => error.code === DRAFT_MANUAL_HANDOFF_CODE
  );
  assert.equal(channelsForbidden.calls.some((call) => call.type === 'click'), false);
});

test('autosave 下「保存中」文本不被误判为保存完成', async () => {
  const pattern = '草稿已保存|已自动保存|已保存到草稿';
  assert.equal(isDraftAutosavePendingText('草稿保存中...'), true);
  assert.equal(isDraftAutosavePendingText('保存中'), true);
  assert.equal(isDraftAutosavePendingText('草稿已保存'), false);
  assert.equal(isDraftAutosaveConfirmedText('草稿保存中', pattern), false);
  assert.equal(isDraftAutosaveConfirmedText('保存中', '已保存'), false, '保存中不得被成功词误判');
  assert.equal(isDraftAutosaveConfirmedText('草稿已保存', pattern), true);
  assert.equal(isDraftAutosaveConfirmedText('已自动保存', pattern), true);
  assert.equal(isDraftSuccessText('草稿保存中', pattern), false);

  const spec = getPlatformPageSpec('toutiao');
  assert.equal(spec.draftStrategy, 'autosave');
  const pending = createDraftRuntime('toutiao', spec, {
    evaluate: async () => '草稿保存中',
    timeoutMs: 0,
  });
  await assert.rejects(
    () => performSaveDraft(pending.runtime),
    (error) => error.code === 'draft_save_unconfirmed' && /自动保存超时/.test(error.message)
  );
  assert.equal(pending.calls.some((call) => call.type === 'click'), false, 'autosave 策略不点任何按钮');

  const saved = createDraftRuntime('toutiao', spec, {
    evaluate: async () => '草稿已保存',
    timeoutMs: 0,
  });
  await performSaveDraft(saved.runtime);

  let listener = null;
  let triggered = false;
  const networkSaved = createDraftRuntime('toutiao', spec, {
    timeoutMs: 500,
    onEvent: (fn) => { listener = fn; return () => { listener = null; }; },
    request: async (method) => {
      if (method === 'Network.getResponseBody') return { body: JSON.stringify({ code: 0, err_no: 0, message: '保存成功' }) };
      return {};
    },
    evaluate: async () => {
      if (!triggered && listener) {
        triggered = true;
        listener('Network.responseReceived', {
          requestId: 'req-ok-1',
          response: { url: 'https://mp.toutiao.com/mp/agw/article/publish?source=mp&type=article', status: 200 },
        }, 'session-1');
      }
      return '草稿保存中';
    },
  });
  await performSaveDraft(networkSaved.runtime);
  assert.equal(triggered, true);
  assert.equal(listener, null, '网络监听必须在结束后退订');
});

test('autosave 下头条 HTTP 200 但业务 code=7050 保存失败不得算成功', async () => {
  const spec = getPlatformPageSpec('toutiao');
  let listener = null;
  let triggered = false;
  const failedSave = createDraftRuntime('toutiao', spec, {
    timeoutMs: 120,
    onEvent: (fn) => { listener = fn; return () => { listener = null; }; },
    request: async (method) => {
      if (method === 'Network.getResponseBody') {
        return { body: JSON.stringify({ code: 7050, err_no: 7050, message: '保存失败', reason: '保存失败', data: { pgc_id: '0' } }) };
      }
      return {};
    },
    evaluate: async () => {
      if (!triggered && listener) {
        triggered = true;
        listener('Network.responseReceived', {
          requestId: 'req-fail-7050',
          response: { url: 'https://mp.toutiao.com/mp/agw/article/publish?source=mp&type=article', status: 200 },
        }, 'session-1');
      }
      return '草稿保存中';
    },
  });
  await assert.rejects(
    () => performSaveDraft(failedSave.runtime),
    (error) => error.code === 'draft_save_unconfirmed'
  );
  assert.equal(triggered, true);
  assert.equal(listener, null);
});

test('autosave 下会话级提前捕获的业务成功（networkConfirmed）直接视为已保存', async () => {
  const spec = getPlatformPageSpec('toutiao');
  let evaluated = false;
  const earlyConfirmed = createDraftRuntime('toutiao', spec, {
    timeoutMs: 0,
    networkConfirmed: () => true,
    evaluate: async () => { evaluated = true; return '草稿保存中'; },
  });
  await performSaveDraft(earlyConfirmed.runtime);
  assert.equal(evaluated, false, '已有业务成功回执时无需再轮询页面文案');
});

test('submitNow 对 4 平台全部抛 direct_submit_not_supported', () => {
  for (const platform of ['xhs', 'toutiao', 'bilibili', 'wechat_channels']) {
    assert.throws(
      () => assertDirectSubmitNotForbidden(platform),
      (error) => error.code === 'direct_submit_not_supported',
      `${platform} 必须 fail-closed`
    );
  }
  assert.doesNotThrow(() => assertDirectSubmitNotForbidden('wechat_mp'));

  const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'publish-page.ts'), 'utf8');
  assert.match(source, /import \{ DESKTOP_NO_DIRECT_SUBMIT_PLATFORMS, type PublishPagePort \} from '\.\/publish\/adapter';/);
  assert.match(source, /DESKTOP_NO_DIRECT_SUBMIT_PLATFORMS\.has\(platform\)/);
  assert.match(source, /assertDirectSubmitNotForbidden\(input\.platform\)/);
  assert.doesNotMatch(source, /if \(input\.platform === 'xhs'\) \{\s*throw errorWithCode\('direct_submit_not_supported'/);
});

test('readbackFields 视频号封面从多张预览图中挑与期望比例差最小项', () => {
  const manifest = {
    fields: {
      title: '视频号标题',
      body_text: '正文内容 #话题甲 #话题乙',
      tags: [],
      platform_fields: { short_title: '视频号标题' },
    },
    assets: [{ asset_id: 'a1', role: 'cover_portrait', width: 750, height: 1000 }],
  };
  const expected = expectedCoverSpec(manifest);
  assert.deepEqual(expected, { present: true, ratio: 0.75 });

  const snapshot = {
    title: '视频号标题',
    body: '正文内容 #话题甲 #话题乙',
    chips: [],
    hashes: ['话题甲', '话题乙'],
    images: [
      { width: 1600, height: 900, src: 'https://channels.weixin.qq.com/landscape.jpg', className: 'cover' },
      { width: 750, height: 1000, src: 'https://channels.weixin.qq.com/portrait.jpg', className: 'cover-preview' },
      { width: 1000, height: 1000, src: 'https://channels.weixin.qq.com/square.jpg', className: 'cover' },
      { width: 750, height: 1000, src: 'https://channels.weixin.qq.com/avatar.jpg', className: 'avatar' },
    ],
  };
  const actual = buildPlatformReadbackActual({
    platform: 'wechat_channels',
    snapshot,
    expectedCover: expected,
  });
  assert.equal(actual.title, '视频号标题');
  assert.equal(actual.cover.present, true);
  assert.ok(Math.abs(actual.cover.ratio - 0.75) < 1e-9, `应选 3:4 竖版封面，实际 ${actual.cover.ratio}`);
  assert.deepEqual(actual.tags, [], '视频号 tags 固定返回空数组');
  assert.equal(actual.body, '正文内容 #话题甲 #话题乙', '视频号正文不剥离尾部话题');
  assert.equal(actual.schedule, '');

  // 期望 16:9 时选横版预览。
  const landscape = buildPlatformReadbackActual({
    platform: 'wechat_channels',
    snapshot,
    expectedCover: { present: true, ratio: 16 / 9 },
  });
  assert.ok(Math.abs(landscape.cover.ratio - 16 / 9) < 1e-9);

  // 只有头像/无有效图时如实 present=false，不伪造比例。
  assert.deepEqual(
    pickClosestCoverCandidate([{ width: 750, height: 1000, src: 'https://x/avatar.png', className: 'avatar' }], 0.75),
    { present: false, ratio: 0 }
  );
  assert.deepEqual(pickClosestCoverCandidate([], 0.75), { present: false, ratio: 0 });

  // 无期望封面时 expectedCoverSpec.present=false。
  assert.deepEqual(expectedCoverSpec({ fields: {}, assets: [] }), { present: false, ratio: null });
});

test('填表映射：视频号短标题/不插标签、头条微头条无标题、B站标签与分区标签', () => {
  const channels = buildPlatformFillPlan('wechat_channels', {
    fields: {
      title: '主标题文本',
      body_text: '描述正文 #已有话题',
      tags: ['不应插入'],
      platform_fields: { short_title: '短标题文本' },
    },
  });
  assert.equal(channels.skipTitle, false);
  assert.equal(channels.title, '短标题文本');
  assert.deepEqual(channels.tags, [], '视频号绝不从 manifest.fields.tags 插话题');
  assert.equal(channels.body, '描述正文 #已有话题');

  const channelsFallback = buildPlatformFillPlan('wechat_channels', {
    fields: { title: '主标题文本', body_text: '描述', tags: ['不应插入'], platform_fields: {} },
  });
  assert.equal(channelsFallback.title, '主标题文本');
  assert.deepEqual(channelsFallback.tags, []);

  const toutiaoMicro = buildPlatformFillPlan('toutiao', {
    fields: {
      title: '微头条标题',
      body_text: '微头条正文',
      tags: [],
      platform_fields: { micro_post: true, topics_to_add: ['候选话题'] },
    },
  });
  assert.equal(toutiaoMicro.skipTitle, true, '微头条无标题框分支必须跳过标题填写');
  assert.deepEqual(toutiaoMicro.tags, [], '头条首期不自动插联想话题');
  assert.deepEqual(toutiaoMicro.topicsToAddHint, ['候选话题']);

  const bilibili = buildPlatformFillPlan('bilibili', {
    fields: {
      title: 'B站标题',
      body_text: '简介正文',
      tags: ['#标签一', '标签二'],
      platform_fields: { tid_label: '知识' },
    },
  });
  assert.equal(bilibili.skipTitle, false);
  assert.deepEqual(bilibili.tags, ['标签一', '标签二']);
  assert.equal(bilibili.tidLabel, '知识');

  assert.equal(normalizeReadbackTagChip(' #标签一× '), '标签一');
  assert.equal(normalizeReadbackTagChip('标签二'), '标签二');
});
