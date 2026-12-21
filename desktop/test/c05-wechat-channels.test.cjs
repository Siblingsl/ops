// C-05（UC-05-1~4）：微信视频号接入桌面侧单测。
// 覆盖：RulePack schema/冻结、submit 三层拒绝（适配器层 direct_submit_not_supported）、
// 草稿回读夹具、受控采集骨架解析、注册表接线。真实扫码闭环见 RC-MP-03（阻塞）。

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
  parseChannelsMetrics
} = require('../.build/platforms/channels.js');

const {
  createChannelsPublishAdapter,
  CHANNELS_DIRECT_SUBMIT_ERROR_CODE
} = require('../.build/publish/channels.js');

const { createDefaultDesktopPublishAdapterRegistry } = require('../.build/publish/registry.js');

const BUILD_PACK_PATH = path.join(__dirname, '..', '.build', 'platforms', 'rules', 'channels.default.json');
const BASE_PACK = JSON.parse(fs.readFileSync(BUILD_PACK_PATH, 'utf8'));

function clonePack() {
  return JSON.parse(JSON.stringify(BASE_PACK));
}

const MANIFEST = {
  fields: {
    title: '周末去看海',
    body_text: '沿着海岸线走一走，把风装进背包。',
    tags: ['周末出行'],
    schedule_at: ''
  },
  assets: [{ role: 'cover', width: 1080, height: 1440 }]
};

function fakePage(options = {}) {
  const draftCalls = [];
  return {
    draftCalls,
    currentAccountName: async () => 'OPS视频号测试号',
    hasAnchor: async () => true,
    fillFields: async () => {},
    readbackFields: async () => ({
      title: '周末去看海',
      body: '沿着海岸线走一走，把风装进背包。',
      tags: ['周末出行'],
      cover: { present: true, ratio: 1080 / 1440 },
      schedule: ''
    }),
    captureScreenshot: async () => 'data:image/png;base64,fixture',
    saveDraft: async () => { draftCalls.push('draft'); },
    submitNow: options.submitNow ?? null
  };
}

test('内置 channels.default.json 存在、通过校验且深度冻结', () => {
  const defaultPath = defaultChannelsRulePackPath();
  assert.equal(path.basename(defaultPath), 'channels.default.json');
  assert.ok(fs.existsSync(defaultPath), '内置规则包必须随包存在');
  assert.ok(fs.existsSync(BUILD_PACK_PATH), '.build 必须复制内置规则包');

  for (const key of [
    'schema_version', 'platform', 'adapter_version', 'mapping_version',
    'updated_at', 'urls', 'anchors', 'selectors',
    'publish_adapter_version', 'api_paths', 'share_hosts', 'readback'
  ]) {
    assert.ok(Object.prototype.hasOwnProperty.call(BASE_PACK, key), `缺少顶层键 ${key}`);
  }

  const validated = validateChannelsRulePack(BASE_PACK);
  assert.equal(validated.ok, true, validated.ok ? '' : validated.reason);
  assert.equal(Object.isFrozen(validated.pack), true, '规则包顶层必须冻结');
  assert.equal(Object.isFrozen(validated.pack.urls), true);
  assert.equal(Object.isFrozen(validated.pack.selectors), true);
  assert.equal(Object.isFrozen(validated.pack.selectors.title), true);
  assert.equal(Object.isFrozen(validated.pack.anchors.prefill), true);
  assert.equal(Object.isFrozen(validated.pack.readback.observation_field_paths), true);

  const first = loadDefaultChannelsRulePack();
  const second = loadDefaultChannelsRulePack();
  assert.equal(first, second, '内置规则必须缓存为同一冻结对象');
  assert.equal(CHANNELS_ADAPTER_VERSION, first.adapter_version);
  assert.equal(CHANNELS_MAPPING_VERSION, first.mapping_version);
});

test('RulePack 选择器/文案不变量：非空、括号配平、不含发布词', () => {
  const pack = loadDefaultChannelsRulePack();
  const scalarGroups = ['tag_input', 'tag_chips', 'note_card', 'shadow_save_host', 'shadow_save_button_class', 'image_tab_container'];
  for (const group of scalarGroups) {
    const value = pack.selectors[group];
    assert.equal(typeof value, 'string', `selectors.${group} 必须是字符串`);
    assert.ok(value.trim().length > 0, `selectors.${group} 不得为空串`);
    assert.ok(!value.includes('发布'), `selectors.${group} 不得含发布词（D-222）`);
    assert.equal(value.split('[').length, value.split(']').length, `选择器方括号不配平: ${value}`);
    assert.equal(value.split('(').length, value.split(')').length, `选择器圆括号不配平: ${value}`);
  }
  for (const group of ['title', 'editor', 'note_card_covers', 'image_tab_texts', 'draft_save_texts']) {
    const entries = pack.selectors[group];
    assert.ok(entries.length > 0, `selectors.${group} 不得为空`);
    for (const entry of entries) {
      assert.ok(typeof entry === 'string' && entry.trim().length > 0, `selectors.${group} 条目不得为空`);
      assert.ok(!entry.includes('发布'), `selectors.${group} 不得含发布词（D-222）`);
    }
  }
  for (const key of ['note_body_keys', 'comment_id_keys', 'comment_body_keys', 'comment_time_keys']) {
    assert.ok(pack.readback[key].length > 0, `readback.${key} 不得为空`);
  }
});

test('非官方域名与草稿文案混入发布词均被规则包拒绝', () => {
  const evil = clonePack();
  evil.urls.publish = 'https://channels.weixin.qq.com.evil.example/publish';
  assert.equal(validateChannelsRulePack(evil).ok, false);

  const plainHttp = clonePack();
  plainHttp.urls.creator_origin = 'http://channels.weixin.qq.com/';
  assert.equal(validateChannelsRulePack(plainHttp).ok, false);

  const publishWord = clonePack();
  publishWord.selectors.draft_save_texts = ['存为草稿', '立即发布'];
  const rejected = validateChannelsRulePack(publishWord);
  assert.equal(rejected.ok, false);
  assert.match(rejected.reason, /发布/, '回落原因必须点名发布词禁令');
});

test('适配器：任何提交意图在适配器层拒绝 direct_submit_not_supported，不调用 submitNow', async () => {
  const page = fakePage();
  const adapter = createChannelsPublishAdapter(page);
  assert.equal(adapter.platform, 'wechat_channels');
  assert.equal(adapter.version, BASE_PACK.publish_adapter_version);

  const request = {
    taskId: 'task-c05', workspaceId: 'w', accountId: 'a', workId: 'work',
    platform: 'wechat_channels', manifest: MANIFEST, mode: 'desktop', accountName: 'OPS视频号测试号',
    explicitSubmitNow: true
  };

  await assert.rejects(
    () => adapter.submit(request),
    (error) => error.code === CHANNELS_DIRECT_SUBMIT_ERROR_CODE
  );
  assert.deepEqual(page.draftCalls, [], 'submit 拒绝路径不得保存草稿');
  assert.equal(page.submitNow, null, '适配器不得暴露/调用 submitNow');

  // 非显式、非 filled 等其它意图同样在适配器层拒绝，不区分状态分支。
  await assert.rejects(
    () => adapter.submit({ ...request, explicitSubmitNow: false }),
    (error) => error.code === CHANNELS_DIRECT_SUBMIT_ERROR_CODE
  );
});

test('草稿回读夹具：回读一致后只存草稿，evidence.draft_saved=true，不进入提交分支', async () => {
  const page = fakePage();
  const adapter = createChannelsPublishAdapter(page);
  const request = {
    taskId: 'task-c05-draft', workspaceId: 'w', accountId: 'a', workId: 'work',
    platform: 'wechat_channels', manifest: MANIFEST, mode: 'desktop', accountName: 'OPS视频号测试号'
  };

  const preflight = await adapter.preflight(request);
  assert.equal(preflight.platform, 'wechat_channels');
  const filled = await adapter.fill(request);
  assert.equal(filled.state, 'filled');

  const readback = await adapter.readback(request);
  assert.equal(readback.state, 'awaiting_user');
  assert.equal(readback.readback.ok, true);
  assert.equal(readback.evidence.draft_saved, true);
  assert.ok(typeof readback.evidence.draft_saved_at === 'string');
  assert.deepEqual(page.draftCalls, ['draft'], '回读通过后只允许调用一次存草稿');

  // 回读成功后适配器不提供提交结果；submit 必须继续走拒绝路径。
  await assert.rejects(
    () => adapter.submit({ ...request, explicitSubmitNow: true }),
    (error) => error.code === CHANNELS_DIRECT_SUBMIT_ERROR_CODE
  );
});

test('受控采集骨架：解析播放/完播/转发/红心/评论/收藏，缺失字段保持 null', () => {
  assert.equal(CHANNELS_COLLECTION_POLICY.manualOnly, true);
  assert.equal(CHANNELS_COLLECTION_POLICY.readOnly, true);
  assert.equal(CHANNELS_COLLECTION_POLICY.supportsAutoTrigger, false);
  assert.ok(CHANNELS_COLLECTION_POLICY.rateLimitMs >= 30_000);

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
  assert.equal(fact.views, 12800);
  assert.equal(fact.finishRate, 42);
  assert.equal(fact.shares, 36);
  assert.equal(fact.likes, 512);
  assert.equal(fact.comments, 88);
  assert.equal(fact.favorites, 207);

  const partial = parseChannelsMetrics({ id: 'ch-1002', title: '无指标' });
  assert.ok(partial);
  assert.equal(partial.views, null);
  assert.equal(partial.finishRate, null);
  assert.equal(partial.shares, null);
  assert.equal(partial.likes, null);
  assert.equal(partial.comments, null);
  assert.equal(partial.favorites, null);

  assert.equal(parseChannelsMetrics(null), null);
  assert.equal(parseChannelsMetrics({}), null);
});

test('注册表已接线 wechat_channels 适配器', () => {
  const registry = createDefaultDesktopPublishAdapterRegistry(fakePage());
  const platforms = registry.list().map((item) => item.platform);
  assert.ok(platforms.includes('wechat_channels'), `注册表缺少 wechat_channels: ${platforms.join(',')}`);
  const adapter = registry.get('wechat_channels');
  assert.ok(adapter);
  assert.equal(adapter.platform, 'wechat_channels');
});
