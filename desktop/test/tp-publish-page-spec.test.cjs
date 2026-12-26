'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');

const { PLATFORM_PAGE_SPECS, getPlatformPageSpec } = require('../.build/publish-page-spec.js');

const DRAFT_STRATEGIES = new Set(['xhs_button', 'button', 'autosave', 'channels_auto']);
const UPLOAD_KINDS = new Set(['image', 'video', 'none']);

function assertStringArray(value, label, allowEmpty = true) {
  assert.ok(Array.isArray(value), `${label} 必须是数组`);
  if (!allowEmpty) assert.ok(value.length > 0, `${label} 不能为空数组`);
  for (const item of value) assert.equal(typeof item, 'string', `${label} 元素必须是字符串`);
}

function assertSpecShape(spec, expectedPlatform) {
  assert.ok(spec && typeof spec === 'object', `${expectedPlatform} spec 必须是对象`);
  assert.equal(spec.platform, expectedPlatform);
  assert.ok(spec.anchors && typeof spec.anchors === 'object' && !Array.isArray(spec.anchors));
  for (const [key, value] of Object.entries(spec.anchors)) {
    assertStringArray(value, `${expectedPlatform}.anchors.${key}`, false);
  }
  assertStringArray(spec.titleSelectors, `${expectedPlatform}.titleSelectors`, false);
  assertStringArray(spec.editorSelectors, `${expectedPlatform}.editorSelectors`, false);
  if (spec.shortTitleSelectors !== undefined) {
    assertStringArray(spec.shortTitleSelectors, `${expectedPlatform}.shortTitleSelectors`);
  }
  assertStringArray(spec.tagInputSelectors, `${expectedPlatform}.tagInputSelectors`);
  assert.equal(typeof spec.tagChipsSelector, 'string');
  assert.equal(typeof spec.inlineTags, 'boolean');
  assert.ok(DRAFT_STRATEGIES.has(spec.draftStrategy), `${expectedPlatform}.draftStrategy 非法`);
  assertStringArray(spec.draftSaveTexts, `${expectedPlatform}.draftSaveTexts`);
  assert.equal(typeof spec.draftForbiddenButtonPattern, 'string');
  assert.equal(typeof spec.draftSuccessPattern, 'string');
  assertStringArray(spec.draftAutosaveResponseHints, `${expectedPlatform}.draftAutosaveResponseHints`);
  assertStringArray(spec.videoFileInputSelectors, `${expectedPlatform}.videoFileInputSelectors`);
  assert.equal(typeof spec.videoUploadDoneSelector, 'string');
  assertStringArray(spec.challengeSelectors, `${expectedPlatform}.challengeSelectors`);
  assert.ok(UPLOAD_KINDS.has(spec.uploadAcceptKind), `${expectedPlatform}.uploadAcceptKind 非法`);

  const forbidden = new RegExp(spec.draftForbiddenButtonPattern);
  for (const text of spec.draftSaveTexts) {
    assert.equal(forbidden.test(text), false, `${expectedPlatform} 禁词正则误伤草稿文案 ${text}`);
  }
  new RegExp(spec.draftSuccessPattern);
}

test('导出 PLATFORM_PAGE_SPECS 与 getPlatformPageSpec，包含四个平台完整配置', () => {
  assert.ok(PLATFORM_PAGE_SPECS && typeof PLATFORM_PAGE_SPECS === 'object');
  assert.equal(typeof getPlatformPageSpec, 'function');
  for (const platform of ['xhs', 'toutiao', 'bilibili', 'wechat_channels']) {
    assert.equal(PLATFORM_PAGE_SPECS[platform], getPlatformPageSpec(platform));
    assertSpecShape(getPlatformPageSpec(platform), platform);
  }
});

test('getPlatformPageSpec 对未知平台及原型链属性返回 null', () => {
  assert.equal(getPlatformPageSpec('unknown_platform'), null);
  assert.equal(getPlatformPageSpec(''), null);
  assert.equal(getPlatformPageSpec('wechat_mp'), null);
  assert.equal(getPlatformPageSpec('__proto__'), null);
  assert.equal(getPlatformPageSpec('toString'), null);
  assert.equal(getPlatformPageSpec('constructor'), null);
});

test('头条 spec：选择器、autosave 策略与草稿成功正则不误判「保存中」', () => {
  const spec = getPlatformPageSpec('toutiao');
  assert.deepEqual(spec.titleSelectors, [
    'textarea[placeholder*="标题"]',
    'input[placeholder*="标题"]',
    '.article-title textarea',
    '.title-input textarea',
    'textarea.byte-input__textarea'
  ]);
  assert.deepEqual(spec.editorSelectors, [
    '.ProseMirror',
    'div[contenteditable="true"][data-placeholder]',
    'div.editor-content[contenteditable="true"]',
    '#ueditor_0'
  ]);
  assert.deepEqual(spec.tagInputSelectors, []);
  assert.equal(spec.draftStrategy, 'autosave');
  assert.deepEqual(spec.draftSaveTexts, []);
  assert.equal(spec.draftForbiddenButtonPattern, '发布|预览|定时|删除|取消');
  assert.equal(spec.draftSuccessPattern, '草稿已保存|已自动保存|已保存到草稿');
  assert.equal(spec.editorFrameUrlPattern, '');
  assert.equal(spec.uploadAcceptKind, 'image');

  const forbidden = new RegExp(spec.draftForbiddenButtonPattern);
  for (const word of ['发布', '预览', '定时', '删除', '取消', '立即发布']) {
    assert.ok(forbidden.test(word), `头条禁词应拦截：${word}`);
  }
  const success = new RegExp(spec.draftSuccessPattern);
  assert.equal(success.test('草稿保存中…'), false);
  assert.equal(success.test('正在保存草稿'), false);
  assert.equal(success.test('保存中'), false);
  assert.ok(success.test('草稿已保存'));
  assert.ok(success.test('已自动保存'));
  assert.ok(success.test('已保存到草稿'));
});

test('B站 spec：button 策略、4 项视频 input 选择器、上传完成选择器与语义锚点映射', () => {
  const spec = getPlatformPageSpec('bilibili');
  assert.ok(spec.titleSelectors.includes('input[placeholder*="稿件标题"]'));
  assert.deepEqual(spec.editorSelectors, [
    '.archive-info-editor .ql-editor',
    'textarea[placeholder*="简介"]',
    '.ql-editor[contenteditable="true"]',
    'div[contenteditable="true"][placeholder*="简介"]'
  ]);
  assert.ok(spec.tagInputSelectors.includes('.tag-input-wrp input'));
  assert.ok(spec.tagInputSelectors.some((s) => s.includes('创建标签')));
  assert.equal(spec.inlineTags, false);
  assert.equal(spec.draftStrategy, 'button');
  assert.deepEqual(spec.draftSaveTexts, ['存草稿', '保存草稿', '存为草稿']);
  assert.deepEqual(spec.videoFileInputSelectors, [
    '.bcc-upload input[type="file"]',
    '.bcc-upload input',
    'input[type="file"][accept*="video"]',
    'input[type="file"]'
  ]);
  assert.equal(spec.videoUploadDoneSelector, '.file-item-content-status-text');
  assert.equal(spec.uploadAcceptKind, 'video');
  assert.ok(spec.challengeSelectors.includes('.geetest_panel'));
  assert.ok(spec.challengeSelectors.includes('.geetest_holder'));
  assert.ok(spec.anchors['bilibili-account'].includes('.cc-header'));
  assert.ok(spec.anchors['account'].includes('.cc-header-v2__user'));
  assert.equal(spec.tagChipsSelector, '.tag-container .label-item-v2-container');
  // TP-Q04：B 站正常上传页 body 含 risk-captcha-adapt-pc，绝不能沿用宽泛类名匹配误报验证码。
  assert.equal(spec.challengeSelectors.includes('[class*="captcha"]'), false);
  assert.equal(spec.challengeSelectors.includes('[class*="verify"]'), false);

  for (const key of ['bilibili-account', 'bilibili-title', 'bilibili-editor', 'bilibili-upload', 'account', 'title', 'editor', 'upload']) {
    assertStringArray(spec.anchors[key], `bilibili.anchors.${key}`, false);
  }
  assert.deepEqual(spec.anchors['bilibili-title'], spec.titleSelectors);
  assert.deepEqual(spec.anchors['bilibili-editor'], spec.editorSelectors);

  const forbidden = new RegExp(spec.draftForbiddenButtonPattern);
  for (const word of ['立即投稿', '发布', '发表', '预览']) {
    assert.ok(forbidden.test(word), `B站禁词应拦截：${word}`);
  }
});

test('视频号 spec：micro/content frame、channels_auto 策略、短标题选择器与「发表」禁词', () => {
  const spec = getPlatformPageSpec('wechat_channels');
  const shortTitle = [
    '.short-title-wrap input',
    '.form .form-item input[placeholder*="标题"]',
    'input[placeholder*="标题"]'
  ];
  assert.deepEqual(spec.titleSelectors, shortTitle);
  assert.deepEqual(spec.shortTitleSelectors, shortTitle);
  assert.deepEqual(spec.editorSelectors, [
    '.post-desc-box .input-editor',
    'div.input-editor[contenteditable="true"]',
    '.input-editor',
    'textarea[placeholder*="描述"]'
  ]);
  assert.deepEqual(spec.tagInputSelectors, []);
  assert.equal(spec.inlineTags, false);
  assert.equal(spec.editorFrameUrlPattern, 'micro/content/post/create');
  assert.equal(spec.draftStrategy, 'channels_auto');
  assert.deepEqual(spec.draftSaveTexts, ['存为草稿', '保存草稿', '存草稿']);
  assert.ok(spec.draftForbiddenButtonPattern.includes('发表'));
  assert.equal(spec.uploadAcceptKind, 'video');
  assert.ok(spec.videoFileInputSelectors.length > 0);
  assert.ok(spec.videoUploadDoneSelector.length > 0);

  const forbidden = new RegExp(spec.draftForbiddenButtonPattern);
  for (const word of ['发表', '发表视频', '发布', '投稿', '预览', '预览并发布', '删除', '取消', '定时']) {
    assert.ok(forbidden.test(word), `视频号禁词应拦截：${word}`);
  }
});

test('小红书兼容描述：draftStrategy=xhs_button，禁词不误伤「暂存离开」', () => {
  const spec = getPlatformPageSpec('xhs');
  assert.equal(spec.draftStrategy, 'xhs_button');
  assert.ok(spec.draftSaveTexts.includes('暂存离开'));
  const forbidden = new RegExp(spec.draftForbiddenButtonPattern);
  assert.equal(forbidden.test('暂存离开'), false);
  assert.ok(forbidden.test('发布笔记'));
});

test('DoD：publish-page-spec.ts 未 import ./publish/bilibili', () => {
  const sourcePath = path.join(__dirname, '..', 'src', 'publish-page-spec.ts');
  const source = readFileSync(sourcePath, 'utf8');
  assert.equal(/from\s+['"][^'"]*publish\/bilibili['"]/.test(source), false);
  assert.equal(/require\(\s*['"][^'"]*publish\/bilibili['"]\s*\)/.test(source), false);
});
