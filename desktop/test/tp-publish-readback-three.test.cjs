const assert = require('node:assert/strict');
const test = require('node:test');

const {
  buildPublishReadback,
  expectedCoverSpec,
} = require('../.build/publish/readback.js');

function manifest(overrides = {}) {
  return {
    fields: {
      title: '测试短标题六字',
      body_text: '视频号描述正文\n\n#话题一 #话题二',
      tags: [],
      schedule_at: '',
      ...overrides.fields,
    },
    assets: overrides.assets !== undefined ? overrides.assets : [],
  };
}

function actual(overrides = {}) {
  return {
    title: '测试短标题六字',
    body: '视频号描述正文 #话题一 #话题二',
    tags: [],
    cover: { present: true, ratio: 0.75 },
    schedule: '',
    ...overrides,
  };
}

test('TP-D09 expectedCoverSpec：cover > cover_portrait > cover_landscape 优先级', () => {
  const landscape = { role: 'cover_landscape', width: 1920, height: 1080 };
  const portrait = { role: 'cover_portrait', width: 900, height: 1200 };
  const cover = { role: 'cover', width: 1600, height: 900 };
  const inline = { role: 'inline', width: 100, height: 100 };

  assert.deepEqual(expectedCoverSpec(manifest({ assets: [landscape, inline] })), {
    present: true,
    ratio: 1920 / 1080,
  });
  assert.deepEqual(expectedCoverSpec(manifest({ assets: [landscape, portrait] })), {
    present: true,
    ratio: 0.75,
  });
  assert.deepEqual(expectedCoverSpec(manifest({ assets: [landscape, portrait, cover] })), {
    present: true,
    ratio: 1600 / 900,
  });
  assert.deepEqual(expectedCoverSpec(manifest({ assets: [portrait, cover] })), {
    present: true,
    ratio: 16 / 9,
  });
  assert.deepEqual(expectedCoverSpec(manifest({ assets: [inline] })), {
    present: false,
    ratio: null,
  });
  assert.deepEqual(expectedCoverSpec(manifest({ assets: undefined })), {
    present: false,
    ratio: null,
  });
});

test('TP-D09 expectedCoverSpec：缺 width/height 时 ratio 为 null 且 present=true', () => {
  const spec = expectedCoverSpec(manifest({
    assets: [{ role: 'cover_portrait', width: 0, height: 1200 }],
  }));
  assert.deepEqual(spec, { present: true, ratio: null });

  const cmp = buildPublishReadback(manifest({
    assets: [{ role: 'cover_landscape', width: 1920 }],
  }), actual({ cover: { present: true, ratio: 0.75 } }));
  assert.equal(cmp.fields.cover.expected_present, true);
  assert.equal(cmp.fields.cover.ok, true);

  const missing = buildPublishReadback(manifest({
    assets: [{ role: 'cover_landscape', width: 1920 }],
  }), actual({ cover: { present: false, ratio: 0 } }));
  assert.equal(missing.fields.cover.ok, false);
  assert.equal(missing.ok, false);
});

test('TP-D09 expectedCoverSpec：platform_fields.covers / 顶层 covers 兜底且 assets 优先', () => {
  const pf = { covers: [
    { role: 'cover_landscape', width: 1600, height: 900 },
    { role: 'cover_portrait', width: 900, height: 1200 },
  ] };
  const fromPf = manifest({ fields: { platform_fields: { covers: pf.covers } }, assets: [] });
  assert.deepEqual(expectedCoverSpec(fromPf), { present: true, ratio: 0.75 });

  const fromTop = { assets: [], covers: pf.covers };
  assert.deepEqual(expectedCoverSpec(fromTop), { present: true, ratio: 0.75 });

  const assetsWin = manifest({ fields: { platform_fields: { covers: pf.covers } }, assets: [
    { role: 'cover', width: 1600, height: 900 },
  ] });
  assert.deepEqual(expectedCoverSpec(assetsWin), { present: true, ratio: 16 / 9 });
});

test('TP-D09 buildPublishReadback：封面 present 双向一致与 0.02 含边界容差', () => {
  const portraitManifest = manifest({ assets: [{ role: 'cover_portrait', width: 900, height: 1200 }] });
  for (const ratio of [0.73, 0.75, 0.77]) {
    const res = buildPublishReadback(portraitManifest, actual({ cover: { present: true, ratio } }));
    assert.equal(res.fields.cover.ok, true, `ratio=${ratio} 应在容差内`);
    assert.equal(res.ok, true);
  }
  for (const ratio of [0.729, 0.771]) {
    const res = buildPublishReadback(portraitManifest, actual({ cover: { present: true, ratio } }));
    assert.equal(res.fields.cover.ok, false, `ratio=${ratio} 应超容差`);
    assert.equal(res.ok, false);
  }
  const absentActual = buildPublishReadback(portraitManifest, actual({ cover: { present: false, ratio: 0 } }));
  assert.equal(absentActual.fields.cover.ok, false);

  // 期望无封面时页面有预览仍判不一致；两侧都无封面则通过
  const noCoverExpected = manifest({ assets: [] });
  const unexpectedPreview = buildPublishReadback(noCoverExpected, actual({ cover: { present: true, ratio: 0.75 } }));
  assert.equal(unexpectedPreview.fields.cover.ok, false);
  assert.equal(unexpectedPreview.fields.cover.expected_present, false);
  const bothAbsent = buildPublishReadback(noCoverExpected, actual({ cover: { present: false, ratio: 0 } }));
  assert.equal(bothAbsent.fields.cover.ok, true);
  assert.equal(bothAbsent.ok, true);
});

test('TP-D09 micro_post=true：标题不一致仍跳过比对并返回 { ok:true, skipped:true }', () => {
  const m = manifest({
    fields: {
      title: '微头条作品原题',
      body_text: '微头条正文内容',
      tags: [],
      platform_fields: { content_format: 'micro_post', micro_post: true },
    },
    assets: [],
  });
  const res = buildPublishReadback(m, actual({ title: '', body: '微头条正文内容', cover: { present: false, ratio: 0 } }));
  assert.deepEqual(res.fields.title, { ok: true, skipped: true });
  assert.equal(res.ok, true);

  // 其它字段仍照常严格比对
  const bodyBad = buildPublishReadback(m, actual({ title: '', body: '别的正文', cover: { present: false, ratio: 0 } }));
  assert.equal(bodyBad.fields.title.ok, true);
  assert.equal(bodyBad.fields.body.ok, false);
  assert.equal(bodyBad.ok, false);
});

test('TP-D09 普通文章 / micro_post 非严格 true：标题不等仍 ok:false', () => {
  for (const platform_fields of [undefined, {}, { micro_post: false }, { micro_post: 1 }, { micro_post: 'true' }]) {
    const m = manifest({ fields: { platform_fields } });
    const res = buildPublishReadback(m, actual({ title: '不一样的标题' }));
    assert.equal(res.fields.title.ok, false);
    assert.equal(res.fields.title.skipped, undefined);
    assert.equal(res.ok, false);
  }
  for (const badPf of [null, [], 'micro_post']) {
    const m = manifest({ fields: { platform_fields: badPf } });
    const res = buildPublishReadback(m, actual({ title: '不一样的标题' }));
    assert.equal(res.fields.title.ok, false);
    assert.equal(res.ok, false);
  }
  const match = buildPublishReadback(manifest(), actual({ cover: { present: false, ratio: 0 } }));
  assert.equal(match.fields.title.ok, true);
  assert.equal(match.ok, true);
});

test('TP-D09 视频号正文含末尾 #话题：期望读 fields.body_text 且不剥离话题尾缀', () => {
  const m = manifest({ assets: [{ role: 'cover_landscape', width: 1600, height: 900 }] });
  const ok = buildPublishReadback(m, actual({ cover: { present: true, ratio: 16 / 9 } }));
  assert.equal(ok.fields.body.ok, true);
  assert.equal(ok.fields.tags.ok, true);

  const droppedTagsInBody = buildPublishReadback(m, actual({
    body: '视频号描述正文',
    cover: { present: true, ratio: 16 / 9 },
  }));
  assert.equal(droppedTagsInBody.fields.body.ok, false);
  assert.equal(droppedTagsInBody.ok, false);
});
