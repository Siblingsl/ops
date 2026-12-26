'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const { getPlatformPageSpec } = require('../.build/publish-page-spec.js');
const { normalizePlatformExpectedCover, BILIBILI_PLATFORM_COVER_RATIO } = require('../.build/publish/readback.js');

test('TP-Q04 B站真机校准：账号锚点/标签芯片/风控选择器与分区控件优先级', () => {
  const spec = getPlatformPageSpec('bilibili');
  assert.ok(spec.anchors['bilibili-account'].includes('.cc-header'));
  assert.equal(spec.tagChipsSelector, '.tag-container .label-item-v2-container');
  assert.equal(spec.challengeSelectors.includes('[class*="captcha"]'), false);
  assert.equal(spec.challengeSelectors.includes('[class*="verify"]'), false);
  assert.ok(spec.challengeSelectors.includes('.geetest_panel'));

  const rulePack = JSON.parse(readFileSync(path.join(__dirname, '..', 'src', 'platforms', 'rules', 'bilibili.default.json'), 'utf8'));
  assert.ok(rulePack.anchors.account.includes('.cc-header'));
  assert.deepEqual(rulePack.anchors.prefill, ['.bcc-upload']);

  const source = readFileSync(path.join(__dirname, '..', 'src', 'publish-page.ts'), 'utf8');
  const selectControllerAt = source.indexOf("'.select-controller'");
  const bccSelectAt = source.indexOf("const triggerSelectors = [", source.indexOf('selectBilibiliPartition'));
  assert.ok(selectControllerAt > bccSelectAt, '分区触发表必须包含 .select-controller');
  assert.ok(source.indexOf("'.select-controller'", bccSelectAt) < source.indexOf("'.bcc-select'", bccSelectAt), '.select-controller 必须先于 .bcc-select');
  assert.ok(source.includes('for (const char of Array.from(tag))'), 'B站标签必须逐字符 insertText，避免整串输入被首次重渲染吞掉');
  assert.ok(source.includes('cdp.request(\'Input.insertText\', { text: char })'));
  // 注入到页面执行的脚本字符串里不能残留 TypeScript 类型断言，否则真实页面会 SyntaxError。
  assert.equal(/\(\w+ as HTMLElement\)\.click\(\)/.test(source), false);

  // TP-Q04 真机：B站封面上传（添加封面 → 封面制作弹窗 image input → 完成 → 确认同步）
  // 与已选封面背景图回读（不对整页 img 取候选）。
  assert.ok(source.includes('uploadBilibiliCoverIfNeeded'));
  assert.ok(source.includes("clickVisibleExactTextWithMouse('添加封面')"));
  assert.ok(source.includes("clickVisibleExactTextWithMouse('确认同步')"));
  assert.ok(source.includes('.cover-content .cover-slot .cover-img'));
  // B站存草稿按钮是 span.submit-draft 且位于首屏下方：候选选择器需含 [class*="draft"]，
  // 点击前必须先滚动进视口。
  assert.ok(source.includes('[class*="save"], [class*="draft"]'));
  assert.ok(source.includes("scrollIntoView({ block: 'center', inline: 'center' })"));
  // B站点存草稿成功后直接跳草稿箱（无 toast），成功回执需识别该跳转。
  assert.ok(source.includes('upload-manager/article'));
  assert.ok(source.includes('group=draft'));
  assert.deepEqual(normalizePlatformExpectedCover('bilibili', { present: true, ratio: 16 / 9 }), {
    present: true,
    ratio: BILIBILI_PLATFORM_COVER_RATIO
  });
  assert.deepEqual(normalizePlatformExpectedCover('bilibili', { present: false, ratio: null }), { present: false, ratio: null });
  assert.equal(BILIBILI_PLATFORM_COVER_RATIO, 4 / 3);
});

test('TP-Q04 B站登录核验探针：真实读到公开作品与指标后才提升 catalog/metrics 能力', () => {
  const runtime = readFileSync(path.join(__dirname, '..', 'src', 'platform-login-runtime.ts'), 'utf8');
  assert.ok(runtime.includes('export async function probeBilibiliReadCapabilities'));
  assert.ok(runtime.includes('collectBilibiliWorks(session,'));
  assert.ok(runtime.includes("if (platform === 'bilibili')"));
  assert.ok(runtime.includes('metricsReadable ? \'supported\' : \'unknown\''));
  const identity = readFileSync(path.join(__dirname, '..', 'src', 'platform-identity.ts'), 'utf8');
  assert.ok(identity.includes('adapterVersion: BILIBILI_ADAPTER_VERSION'));
  assert.ok(identity.includes('mappingVersion: BILIBILI_MAPPING_VERSION'));
  const client = readFileSync(path.join(__dirname, '..', 'src', 'platform-client.ts'), 'utf8');
  assert.ok(client.includes("bilibili: { adapterVersion: 'bilibili-1', mappingVersion: 1 }"));
});