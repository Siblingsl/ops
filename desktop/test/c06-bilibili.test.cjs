const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  validateBilibiliRulePack,
  loadDefaultBilibiliRulePack,
  createBilibiliPublishAdapter,
} = require('../.build/publish/bilibili.js');

const BUILD_PACK_PATH = path.join(__dirname, '..', '.build', 'platforms', 'rules', 'bilibili.default.json');
const BASE_PACK = JSON.parse(fs.readFileSync(BUILD_PACK_PATH, 'utf8'));

function clonePack() {
  return JSON.parse(JSON.stringify(BASE_PACK));
}

function request(overrides = {}) {
  return {
    taskId: 'task-c06',
    workspaceId: 'workspace-1',
    accountId: 'account-1',
    workId: 'work-1',
    platform: 'bilibili',
    manifest: {
      fields: {
        title: '测试稿件标题',
        body_text: '第一段正文。第二段正文。',
        tags: ['教程', '实测'],
        schedule_at: '',
      },
      assets: [{ asset_id: 'asset-1', role: 'cover', width: 1280, height: 720 }],
    },
    mode: 'desktop',
    accountName: 'B站测试号',
    ...overrides,
  };
}

function basePage(overrides = {}) {
  return {
    currentAccountName: async () => 'B站测试号',
    hasAnchor: async () => true,
    readbackFields: async () => ({
      title: '测试稿件标题',
      body: '第一段正文。第二段正文。',
      tags: ['教程', '实测'],
      // TP-Q04 真机：B站作品编辑页已选封面槽位展示平台裁剪保存的 4:3 封面（1200×900）。
      cover: { present: true, ratio: 4 / 3 },
      schedule: '',
    }),
    captureScreenshot: async () => 'data:image/jpeg;base64,/9j/test',
    saveDraft: async () => {},
    ...overrides,
  };
}

// ---- UC-06-1：RulePack schema 校验 ----

test('C-06 RulePack：内置 bilibili.default.json 通过 schema 校验并冻结', () => {
  const pack = loadDefaultBilibiliRulePack();
  assert.equal(pack.platform, 'bilibili');
  assert.equal(pack.challenge.pause_on_challenge, true);
  assert.equal(pack.challenge.submit_blocked, true);
  assert.ok(pack.domains.includes('member.bilibili.com'));
  assert.ok(pack.domains.includes('passport.bilibili.com'));
  assert.ok(pack.domains.includes('space.bilibili.com'));
  assert.ok(Object.isFrozen(pack));
});

test('C-06 RulePack：非白名单官方域被拒绝', () => {
  const pack = clonePack();
  pack.urls.publish = 'https://member.evil-bilibili.example.com/upload';
  const result = validateBilibiliRulePack(pack);
  assert.equal(result.ok, false);
  assert.match(result.reason, /白名单/);
});

test('C-06 RulePack：草稿保存文案含「发布」被拒绝（D-222 红线）', () => {
  const pack = clonePack();
  pack.selectors.draft_save_texts = ['存草稿', '立即发布'];
  const result = validateBilibiliRulePack(pack);
  assert.equal(result.ok, false);
  assert.match(result.reason, /发布/);
});

test('C-06 RulePack：验证码未声明暂停被拒绝', () => {
  const pack = clonePack();
  pack.challenge.pause_on_challenge = false;
  const result = validateBilibiliRulePack(pack);
  assert.equal(result.ok, false);
  assert.match(result.reason, /暂停/);
});

test('C-06 RulePack：回读字段夹具含 B站分区/自制转载/标签/封面/动态文案键', () => {
  const pack = loadDefaultBilibiliRulePack();
  const keys = pack.readback.bilibili_field_keys;
  for (const key of ['title', 'tid', 'copyright', 'tags', 'cover', 'description', 'dynamic_text']) {
    assert.ok(keys[key], `回读字段缺少 ${key}`);
  }
  assert.ok(pack.readback.observation_field_paths.coins, '缺少投币回读路径');
  assert.ok(pack.readback.observation_field_paths.danmaku, '缺少弹幕回读路径');
});

// ---- UC-06-1：只存草稿 / 验证码暂停 / submit 拒绝 ----

test('C-06 适配器：submit 意图直接拒绝 direct_submit_not_supported', async () => {
  const adapter = createBilibiliPublishAdapter(basePage());
  await assert.rejects(() => adapter.submit(request()), (err) => err.code === 'direct_submit_not_supported');
});

test('C-06 适配器：检测到验证码时 fill 暂停交人工，不继续填写', async () => {
  const page = basePage({
    detectChallenge: async () => true,
  });
  const adapter = createBilibiliPublishAdapter(page);
  const result = await adapter.fill(request());
  assert.equal(result.state, 'awaiting_user');
  assert.equal(result.errorCode, 'challenge_handoff_required');
  assert.equal(result.evidence.challenge_handoff, true);
});

test('C-06 适配器：检测到验证码时 readback 暂停交人工', async () => {
  const page = basePage({
    detectChallenge: async () => true,
  });
  const adapter = createBilibiliPublishAdapter(page);
  const result = await adapter.readback(request());
  assert.equal(result.state, 'awaiting_user');
  assert.equal(result.errorCode, 'challenge_handoff_required');
});

test('C-06 适配器：回读通过后只存草稿，evidence 记录 draft_saved 且不进入提交分支', async () => {
  let draftSaved = false;
  const page = basePage({
    saveDraft: async () => {
      draftSaved = true;
    },
  });
  const adapter = createBilibiliPublishAdapter(page);
  await adapter.preflight(request());
  await adapter.fill(request());
  const result = await adapter.readback(request());
  assert.equal(draftSaved, true, '必须调用保存草稿');
  assert.equal(result.state, 'awaiting_user');
  assert.equal(result.evidence.draft_saved, true);
  assert.equal(result.errorCode, undefined);
});

test('C-06 适配器：保存草稿失败如实返回 draft_save_failed，不冒充已落草稿箱', async () => {
  const page = basePage({
    saveDraft: async () => {
      throw new Error('草稿按钮不可用');
    },
  });
  const adapter = createBilibiliPublishAdapter(page);
  const result = await adapter.readback(request());
  assert.equal(result.state, 'failed');
  assert.equal(result.errorCode, 'draft_save_failed');
  assert.match(result.errorMessage, /草稿按钮不可用/);
});
