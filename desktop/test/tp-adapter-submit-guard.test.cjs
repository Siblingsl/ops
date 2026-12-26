const assert = require('node:assert/strict');
const test = require('node:test');

const {
  createDesktopPublishAdapter,
  DESKTOP_NO_DIRECT_SUBMIT_PLATFORMS,
  DRAFT_MANUAL_HANDOFF_CODE: ADAPTER_DRAFT_MANUAL_HANDOFF_CODE
} = require('../.build/publish/adapter.js');
const { PublishExecutorError, DRAFT_MANUAL_HANDOFF_CODE } = require('../.build/publish/errors.js');
const { createXhsPublishAdapter } = require('../.build/publish/xhs.js');
const { createToutiaoPublishAdapter } = require('../.build/publish/toutiao.js');
const { createBilibiliPublishAdapter } = require('../.build/publish/bilibili.js');
const { createChannelsPublishAdapter } = require('../.build/publish/channels.js');
const { runDesktopPublishTask } = require('../.build/publish/executor.js');

const FORBIDDEN_PLATFORMS = ['xhs', 'toutiao', 'bilibili', 'wechat_channels'];

function request(overrides = {}) {
  return {
    taskId: 'task-tp-p01',
    workspaceId: 'ws-tp-p01',
    accountId: 'acc-tp-p01',
    workId: 'work-tp-p01',
    platform: 'wechat_channels',
    manifest: {
      fields: { title: '草稿标题', body_text: '草稿正文', tags: [], schedule_at: '' },
      assets: [{ role: 'cover', width: 900, height: 1200 }]
    },
    mode: 'desktop',
    accountName: '测试账号',
    ...overrides
  };
}

function page(overrides = {}) {
  return {
    currentAccountName: async () => '测试账号',
    hasAnchor: async () => true,
    tabCount: async () => 1,
    fillFields: async () => undefined,
    readbackFields: async () => ({
      title: '草稿标题',
      body: '草稿正文',
      tags: [],
      cover: { present: true, ratio: 0.75 },
      schedule: ''
    }),
    captureScreenshot: async () => 'ZmFrZS1qcGVn',
    ...overrides
  };
}

test('TP-P01 导出常量：四平台集合精确且 DRAFT_MANUAL_HANDOFF_CODE 同源 re-export', () => {
  assert.ok(DESKTOP_NO_DIRECT_SUBMIT_PLATFORMS instanceof Set);
  assert.deepEqual([...DESKTOP_NO_DIRECT_SUBMIT_PLATFORMS].sort(), [...FORBIDDEN_PLATFORMS].sort());
  assert.equal(DESKTOP_NO_DIRECT_SUBMIT_PLATFORMS.size, 4);
  assert.equal(DRAFT_MANUAL_HANDOFF_CODE, 'draft_manual_handoff_required');
  assert.equal(ADAPTER_DRAFT_MANUAL_HANDOFF_CODE, DRAFT_MANUAL_HANDOFF_CODE);
});

test('TP-P01 submit fail-closed：四个平台适配器任何模式/显式标志均拒绝且 submitNow 零调用', async () => {
  let submitNowCalls = 0;
  let countFilledCalls = 0;
  const sharedPage = page({
    submitNow: async () => { submitNowCalls += 1; },
    countFilledPages: async () => { countFilledCalls += 1; return 1; }
  });
  const directFactories = [
    ['xhs', () => createXhsPublishAdapter(sharedPage)],
    ['toutiao', () => createToutiaoPublishAdapter(sharedPage)],
    ['bilibili', () => createBilibiliPublishAdapter(sharedPage)],
    ['wechat_channels', () => createChannelsPublishAdapter(sharedPage)],
    ...FORBIDDEN_PLATFORMS.map((platform) => [platform, () => createDesktopPublishAdapter({
      platform,
      version: 'test-v1',
      anchors: { account: 'a', title: 't', editor: 'e' },
      page: sharedPage
    })])
  ];

  for (const [platform, make] of directFactories) {
    const adapter = make();
    for (const req of [
      request({ platform, mode: 'manual', explicitSubmitNow: false }),
      request({ platform, mode: 'manual', explicitSubmitNow: true }),
      request({ platform, mode: 'desktop', explicitSubmitNow: false }),
      request({ platform, mode: 'desktop', explicitSubmitNow: true }),
      request({ platform, mode: 'api', explicitSubmitNow: true })
    ]) {
      await assert.rejects(
        () => adapter.submit(req),
        (err) => err instanceof PublishExecutorError && err.code === 'direct_submit_not_supported'
      );
    }
  }
  assert.equal(submitNowCalls, 0);
  assert.equal(countFilledCalls, 0);
});

test('TP-P01 submit 守卫不误伤集合外平台：仍按既有显式提交契约执行', async () => {
  let submits = 0;
  const adapter = createDesktopPublishAdapter({
    platform: 'other_platform',
    version: 'test-v1',
    anchors: { account: 'a', title: 't', editor: 'e' },
    page: page({ submitNow: async () => { submits += 1; } })
  });
  const result = await adapter.submit(request({ platform: 'other_platform', mode: 'api', explicitSubmitNow: true }));
  assert.equal(result.state, 'submitted');
  assert.equal(submits, 1);
});

test('TP-P01 DRAFT_MANUAL_HANDOFF_CODE：readback 与 runDesktopPublishTask 落 awaiting_user 且 draft_saved=false', async () => {
  const handoffMessage = '页面未提供草稿保存按钮，已保留填好的表单，请核对后直接人工发表';
  let submits = 0;
  const adapter = createDesktopPublishAdapter({
    platform: 'wechat_channels',
    version: 'test-v1',
    anchors: { account: 'a', title: 't', editor: 'e' },
    saveDraftAfterReadback: true,
    page: page({
      saveDraft: async () => { throw new PublishExecutorError(DRAFT_MANUAL_HANDOFF_CODE, handoffMessage); },
      submitNow: async () => { submits += 1; }
    })
  });

  const direct = await adapter.readback(request());
  assert.equal(direct.state, 'awaiting_user');
  assert.equal(direct.readback.ok, true);
  assert.equal(direct.evidence.draft_saved, false);
  assert.equal(direct.evidence.manual_handoff_reason, handoffMessage);
  assert.equal(direct.errorCode, DRAFT_MANUAL_HANDOFF_CODE);

  const receipts = [];
  const taskResult = await runDesktopPublishTask({
    claim: async () => ({ ...request(), intent: 'fill' }),
    heartbeat: async () => undefined,
    result: async (_taskId, payload) => { receipts.push(payload); },
    registry: { get: () => adapter }
  });
  assert.equal(taskResult.state, 'awaiting_user');
  assert.equal(taskResult.evidence.draft_saved, false);
  assert.equal(taskResult.evidence.manual_handoff_reason, handoffMessage);
  assert.deepEqual(receipts, [taskResult]);
  assert.equal(submits, 0);
});

test('TP-P01 普通存草稿异常与伪造 code 普通 Error 均 failed/draft_save_failed，不冒充人工交接', async () => {
  const failures = [
    new Error('草稿弹窗超时未确认'),
    Object.assign(new Error('非 PublishExecutorError 的普通错误'), { code: DRAFT_MANUAL_HANDOFF_CODE })
  ];
  for (const failure of failures) {
    const adapter = createDesktopPublishAdapter({
      platform: 'wechat_channels',
      version: 'test-v1',
      anchors: { account: 'a', title: 't', editor: 'e' },
      saveDraftAfterReadback: true,
      page: page({ saveDraft: async () => { throw failure; } })
    });
    const result = await adapter.readback(request());
    assert.equal(result.state, 'failed');
    assert.equal(result.errorCode, 'draft_save_failed');
    assert.notEqual(result.evidence.draft_saved, true);
  }
});

test('TP-P01 真实风控/验证码与普通填表失败不误判为无存草稿人工交接', async () => {
  let saves = 0;
  const bilibili = createBilibiliPublishAdapter(page({
    detectChallenge: async () => true,
    saveDraft: async () => { saves += 1; }
  }));
  const challenge = await bilibili.readback(request({ platform: 'bilibili' }));
  assert.equal(challenge.state, 'awaiting_user');
  assert.equal(challenge.errorCode, 'challenge_handoff_required');
  assert.equal(challenge.evidence.challenge_handoff, true);
  assert.equal(saves, 0);

  // saveDraft 阶段才冒出的验证码/风控错误仍交人工处理，不伪装成普通成功也不误标无存草稿。
  const lateChallenge = createDesktopPublishAdapter({
    platform: 'bilibili',
    version: 'test-v1',
    anchors: { account: 'a', title: 't', editor: 'e' },
    saveDraftAfterReadback: true,
    page: page({
      readbackFields: async () => ({
        title: '草稿标题',
        body: '草稿正文',
        tags: [],
        cover: { present: true, ratio: 4 / 3 },
        schedule: ''
      }),
      saveDraft: async () => { throw new PublishExecutorError('challenge_handoff_required', '出现滑块验证'); }
    })
  });
  // TP-Q04 真机校准后 B 站平台封面槽位固定为 4:3（1600×1200），用例封面需与平台规格一致，
  // 否则会先触发 readback_mismatch 而走不到 saveDraft 的风控交接分支。
  const lateResult = await lateChallenge.readback(request({
    platform: 'bilibili',
    manifest: {
      fields: { title: '草稿标题', body_text: '草稿正文', tags: [], schedule_at: '' },
      assets: [{ role: 'cover', width: 1600, height: 1200 }]
    }
  }));
  assert.equal(lateResult.state, 'awaiting_user');
  assert.equal(lateResult.errorCode, 'challenge_handoff_required');
  assert.equal(lateResult.evidence.challenge_handoff, true);
  assert.equal(lateResult.evidence.draft_saved, false);

  // 回读不一致属于填表/回读失败：直接 failed，绝不进入 saveDraft 或人工交接。
  const mismatch = createDesktopPublishAdapter({
    platform: 'wechat_channels',
    version: 'test-v1',
    anchors: { account: 'a', title: 't', editor: 'e' },
    saveDraftAfterReadback: true,
    page: page({
      readbackFields: async () => ({
        title: '别的标题', body: '草稿正文', tags: [], cover: { present: true, ratio: 0.75 }, schedule: ''
      }),
      saveDraft: async () => { saves += 1; }
    })
  });
  const mismatchResult = await mismatch.readback(request());
  assert.equal(mismatchResult.state, 'failed');
  assert.equal(mismatchResult.errorCode, 'readback_mismatch');
  assert.equal(saves, 0);
});
