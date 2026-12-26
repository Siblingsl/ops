const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');

const { createToutiaoPublishAdapter } = require('../.build/publish/toutiao.js');
const { buildPlatformReadbackActual } = require('../.build/publish-page.js');
const {
  buildPublishReadback,
  normalizePlatformExpectedCover,
  TOUTIAO_PLATFORM_COVER_RATIO
} = require('../.build/publish/readback.js');
const { getPlatformPageSpec } = require('../.build/publish-page-spec.js');

test('TP-Q02 头条适配器：回读通过后调用 autosave 草稿确认，任务 awaiting_user 且 draft_saved=true，不触发提交', async () => {
  let saveDrafts = 0;
  let submits = 0;
  const adapter = createToutiaoPublishAdapter({
    currentAccountName: async () => '头条测试号',
    hasAnchor: async () => true,
    fillFields: async () => {},
    readbackFields: async () => ({
      title: '头条自动草稿验收',
      body: '这是一段用于校验头条桌面端回读与自动保存草稿的正文。',
      tags: [],
      // 2026-12-25 真机：900×1200 封面经头条上传确认后预览 natural 为 900×701（平台单图固定 900×700 裁剪）。
      cover: { present: true, ratio: 900 / 701 },
      schedule: ''
    }),
    captureScreenshot: async () => 'AAAA',
    saveDraft: async () => { saveDrafts += 1; },
    submitNow: async () => { submits += 1; }
  });
  const req = {
    taskId: 'task-toutiao-draft',
    workspaceId: 'workspace-1',
    accountId: 'account-1',
    workId: 'work-1',
    platform: 'toutiao',
    mode: 'desktop',
    accountName: '头条测试号',
    manifest: {
      fields: {
        title: '头条自动草稿验收',
        body_text: '这是一段用于校验头条桌面端回读与自动保存草稿的正文。',
        tags: []
      },
      assets: [{ role: 'cover', width: 900, height: 1200 }]
    }
  };
  const result = await adapter.readback(req);
  assert.equal(result.state, 'awaiting_user');
  assert.equal(result.evidence.draft_saved, true);
  assert.equal(saveDrafts, 1, '头条回读通过后必须走一次 autosave 草稿确认');
  assert.equal(submits, 0, '头条不得进入提交分支');
});

test('TP-Q02 头条封面：期望比例按平台单图 900×700 裁剪归一，回读仍用真实预览比例', () => {
  const spec = getPlatformPageSpec('toutiao');
  assert.ok(spec.draftAutosaveResponseHints.includes('/mp/agw/article/publish'), '应包含真机抓包实测的草稿自动保存请求 path');
  assert.equal(spec.draftAutosaveResponseHints.includes('draft'), false, '宽泛 draft 片段会误匹配后台草稿轮询，不得保留');
  const normalized = normalizePlatformExpectedCover('toutiao', { present: true, ratio: 0.75 });
  assert.equal(normalized.present, true);
  assert.ok(Math.abs(normalized.ratio - 900 / 700) < 1e-9, `头条期望比例应归一为 900/700，实际 ${normalized.ratio}`);
  assert.deepEqual(normalizePlatformExpectedCover('toutiao', { present: false, ratio: null }), { present: false, ratio: null });
  assert.deepEqual(normalizePlatformExpectedCover('toutiao', { present: true, ratio: null }), { present: true, ratio: null });
  assert.deepEqual(normalizePlatformExpectedCover('wechat_channels', { present: true, ratio: 0.75 }), { present: true, ratio: 0.75 });

  // 2026-12-25 真机：900×1200 封面经头条上传确认后，预览 natural 900×701。
  const actual = buildPlatformReadbackActual({
    platform: 'toutiao',
    snapshot: {
      title: '标题',
      body: '正文',
      chips: [],
      hashes: [],
      images: [{ width: 900, height: 701, src: 'https://image-tt-private.toutiao.com/x~tplv-tt-cover-v2.image', className: '' }]
    },
    expectedCover: normalized
  });
  assert.equal(actual.cover.present, true);
  assert.ok(Math.abs(actual.cover.ratio - 900 / 701) < 1e-9, '回读比例必须是真实预览 naturalWidth/naturalHeight');
  assert.ok(Math.abs(actual.cover.ratio - normalized.ratio) <= 0.02, '真实预览比例与平台归一期望比例应在容差内');
  assert.equal(normalized.ratio, TOUTIAO_PLATFORM_COVER_RATIO);

  // adapter 回读调用 buildPublishReadback(manifest, actual, platform)：头条封面比较用归一期望比例。
  const manifest = {
    fields: { title: '标题', body_text: '正文', tags: [] },
    assets: [{ role: 'cover', width: 900, height: 1200 }]
  };
  const compared = buildPublishReadback(manifest, actual, 'toutiao');
  assert.equal(compared.fields.cover.ok, true, `头条真实预览应判 ok，实际 ${JSON.stringify(compared.fields.cover)}`);
  assert.equal(compared.fields.cover.expected_ratio, '1.29');
  assert.equal(buildPublishReadback(manifest, actual).fields.cover.ok, false, '未传 platform 时保持历史比较口径');
});

test('TP-Q02 头条封面/回读：封面上传只走展示封面容器与弹窗，不把页面图标当封面', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/publish-page.ts'), 'utf8');
  assert.match(src, /async function uploadToutiaoCoverIfNeeded\(\)/);
  assert.match(src, /await uploadToutiaoCoverIfNeeded\(\)/);
  assert.match(src, /\.article-cover-add/);
  assert.match(src, /\.upload-image-panel \.upload-handler input\[type="file"\]/);
  assert.match(src, /platform === 'toutiao' \? '\.article-cover img' : 'img'/, '头条封面回读只允许取 .article-cover 容器内预览，避免抓到 1:1 说明图标');
  assert.match(src, /role === 'cover'/, '头条封面上传只取 role=cover 的资产');
  // 2026-12-25 真机根因：后台 Chrome 窗口非前台时 execCommand 失效，头条必须走受信任输入；
  // 且 autosave 回执必须剔除正文编辑区文本，避免正文含“草稿已保存”造成假成功。
  assert.match(src, /async function insertTrustedText\(text: string\)/);
  assert.match(src, /Input\.insertText/);
  assert.match(src, /fillToutiaoTitle\(plan\.title\)/);
  assert.match(src, /fillToutiaoBody\(plan\.body\)/);
  assert.match(src, /\.ProseMirror, \[contenteditable="true"\]/);
  assert.match(src, /visible\.split\(editableText\)\.join\(' '\)/);
  // 2026-12-25 真机：头条保存接口 HTTP 200 也可能是业务失败 code=7050；必须读响应体确认 code===0。
  assert.match(src, /Network\.getResponseBody/);
  assert.match(src, /parsed\.code \?\? parsed\.err_no/);
  assert.match(src, /if \(code === 0\) networkSaved = true/);
  // 封面确认前必须等上传接口返回远端 https 图片，避免本地 blob 预览被提早确认。
  assert.match(src, /\/\^https:/);
  // 2026-12-25 真机根因：--remote-debugging-pipe 下 navigator.webdriver=true，头条保存接口
  // 返回 HTTP 200 + 业务码 7050；仅发布填写页对头条启用固定启动参数关闭 AutomationControlled。
  assert.match(src, /disableAutomationControlled: input\.platform === 'toutiao'/);
  // 会话开始即监听保存接口，捕获 saveDraft() 之前已返回的自动保存业务成功。
  assert.match(src, /let autosaveBusinessConfirmed = false/);
  assert.match(src, /if \(\(parsed\.code \?\? parsed\.err_no\) === 0\) autosaveBusinessConfirmed = true/);
  assert.match(src, /networkConfirmed: \(\) => autosaveBusinessConfirmed/);
});