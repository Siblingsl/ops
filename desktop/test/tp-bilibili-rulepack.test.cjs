const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const {
  getBilibiliRulePack,
  loadDefaultBilibiliRulePack,
  validateBilibiliRulePack,
  createBilibiliPublishAdapter,
} = require('../.build/publish/bilibili.js');

const SRC_PACK_PATH = path.join(__dirname, '..', 'src', 'platforms', 'rules', 'bilibili.default.json');
const BUILD_PACK_PATH = path.join(__dirname, '..', '.build', 'platforms', 'rules', 'bilibili.default.json');

function clonePack(pack = loadDefaultBilibiliRulePack()) {
  return JSON.parse(JSON.stringify(pack));
}

function request(overrides = {}) {
  return {
    taskId: 'task-tp-d07',
    workspaceId: 'workspace-1',
    accountId: 'account-1',
    workId: 'work-1',
    platform: 'bilibili',
    manifest: {
      fields: {
        title: '测试稿件标题',
        body_text: '第一段正文。第二段正文。',
        tags: ['教程'],
        schedule_at: '',
      },
      assets: [],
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
      tags: ['教程'],
      cover: { present: false },
      schedule: '',
    }),
    captureScreenshot: async () => 'data:image/jpeg;base64,/9j/test',
    saveDraft: async () => {},
    ...overrides,
  };
}

test('TP-D07：loadDefaultBilibiliRulePack / getBilibiliRulePack 真实加载不抛错且深度冻结', () => {
  const pack = loadDefaultBilibiliRulePack();
  assert.equal(getBilibiliRulePack(), pack);
  assert.ok(Object.isFrozen(pack));
  assert.ok(Object.isFrozen(pack.anchors));
  assert.ok(Object.isFrozen(pack.selectors));
  assert.equal(pack.schema_version, 1);
  assert.equal(pack.platform, 'bilibili');
  assert.equal(pack.publish_adapter_version, 'bilibili-fill-v1');
  assert.equal(pack.adapter_version, 'bilibili-1');
  assert.ok(!Number.isNaN(Date.parse(pack.updated_at)));

  const validated = validateBilibiliRulePack(clonePack(pack));
  assert.equal(validated.ok, true, validated.ok ? '' : validated.reason);
});

test('TP-D07：src 与 .build 规则包一致，未新增 schema 外无校验键', () => {
  const srcRaw = JSON.parse(fs.readFileSync(SRC_PACK_PATH, 'utf8'));
  const buildRaw = JSON.parse(fs.readFileSync(BUILD_PACK_PATH, 'utf8'));
  assert.deepEqual(buildRaw, srcRaw);

  const pack = loadDefaultBilibiliRulePack();
  assert.deepEqual(Object.keys(pack).sort(), Object.keys(srcRaw).sort());
  assert.deepEqual(Object.keys(pack.selectors).sort(), [
    'draft_save_texts',
    'editor',
    'image_tab_container',
    'image_tab_texts',
    'note_card',
    'note_card_covers',
    'shadow_save_button_class',
    'shadow_save_host',
    'tag_chips',
    'tag_input',
    'title',
  ]);
});

test('TP-D07：anchors 为真实 CSS 选择器，prefill 仅含一个文件 input 选择器', () => {
  const { anchors } = loadDefaultBilibiliRulePack();
  assert.equal(
    anchors.account,
    ".header-right, .bili-header__bar, .account-info, [class*='user-info']"
  );
  assert.equal(
    anchors.title,
    ".video-title-content input, input[placeholder*='稿件标题'], input[placeholder*='标题'], .video-title input"
  );
  assert.equal(
    anchors.editor,
    ".archive-info-editor .ql-editor, textarea[placeholder*='简介'], div[contenteditable='true'][placeholder*='简介']"
  );
  assert.equal(anchors.prefill.length, 1);
  assert.deepEqual([...anchors.prefill], ["input[type='file']"]);
  for (const placeholder of ['bilibili-account', 'bilibili-title', 'bilibili-editor', 'bilibili-upload']) {
    assert.ok(!JSON.stringify(anchors).includes(placeholder), `仍存在占位锚点 ${placeholder}`);
  }
});

test('TP-D07：selectors.title/editor/tag_input 与 shadow 保存草稿配置符合 §10.2', () => {
  const { selectors, urls, challenge } = loadDefaultBilibiliRulePack();
  assert.deepEqual([...selectors.title], [
    'input[placeholder*="稿件标题"]',
    'input[placeholder*="标题"]',
    'input[name="title"]',
    '.video-title-content input',
    '.video-title input',
  ]);
  assert.ok(!selectors.title.includes('.article-title input'));
  assert.deepEqual([...selectors.editor], [
    '.archive-info-editor .ql-editor',
    'textarea[placeholder*="简介"]',
    '.ql-editor[contenteditable="true"]',
    'div[contenteditable="true"][placeholder*="简介"]',
  ]);
  assert.ok(selectors.tag_input.includes('.tag-input-wrp input'));
  assert.ok(selectors.tag_input.includes("input[placeholder*='创建标签']"));
  assert.ok(selectors.shadow_save_host.startsWith('bilibili-publish-btn'));
  assert.ok(selectors.shadow_save_button_class.length > 0);
  assert.ok(!selectors.draft_save_texts.some((text) => text.includes('发布')));

  assert.equal(urls.publish, 'https://member.bilibili.com/platform/upload/video/frame');
  assert.equal(challenge.pause_on_challenge, true);
  assert.equal(challenge.submit_blocked, true);
});

test('TP-D07：适配器 preflight 将真实 CSS 锚点传给 hasAnchor 并保持版本字符串', async () => {
  const pack = loadDefaultBilibiliRulePack();
  const checked = [];
  const page = basePage({
    hasAnchor: async (anchor) => {
      checked.push(anchor);
      return true;
    },
  });
  const adapter = createBilibiliPublishAdapter(page);
  assert.equal(adapter.version, 'bilibili-fill-v1');
  const evidence = await adapter.preflight(request());
  assert.equal(evidence.anchors_ok, true);
  assert.equal(evidence.adapter_version, 'bilibili-fill-v1');
  assert.deepEqual(checked, [pack.anchors.account, ...pack.anchors.prefill]);
  assert.ok(!checked.includes('bilibili-account'));
  assert.ok(!checked.includes('bilibili-upload'));
});

test('TP-D07：红线不变——submit 拒绝、验证码交人工、危险规则包拒绝', async () => {
  const adapter = createBilibiliPublishAdapter(basePage());
  await assert.rejects(() => adapter.submit(request()), (err) => err.code === 'direct_submit_not_supported');

  const challenged = createBilibiliPublishAdapter(basePage({ detectChallenge: async () => true }));
  const fillResult = await challenged.fill(request());
  assert.equal(fillResult.state, 'awaiting_user');
  assert.equal(fillResult.errorCode, 'challenge_handoff_required');

  const badDraft = clonePack();
  badDraft.selectors.draft_save_texts = ['立即发布'];
  assert.equal(validateBilibiliRulePack(badDraft).ok, false);

  const badDomain = clonePack();
  badDomain.urls.publish = 'https://member.evil-bilibili.example.com/upload';
  assert.equal(validateBilibiliRulePack(badDomain).ok, false);

  const badChallenge = clonePack();
  badChallenge.challenge.pause_on_challenge = false;
  assert.equal(validateBilibiliRulePack(badChallenge).ok, false);
});
