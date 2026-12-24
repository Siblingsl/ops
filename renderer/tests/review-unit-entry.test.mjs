import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const here = path.dirname(fileURLToPath(import.meta.url));
const rendererRoot = path.resolve(here, '..');

async function readSource(relative) {
  return fs.readFile(path.join(rendererRoot, relative), 'utf8').then((text) => text.replace(/\r\n/g, '\n'));
}

// B-16：单位枚举与归一化常量（截图识别 + 手工补录共用）。
test('量级单位选项覆盖 个/万/千/%/未知，倍数与归一化口径冻结', async () => {
  const unitSrc = await readSource('lib/metric-unit.ts');
  for (const label of ['个', '万', '千', '%', '未知']) {
    assert.ok(unitSrc.includes(label), `缺少单位选项 ${label}`);
  }
  assert.match(unitSrc, /MAGNITUDE_OPTIONS/);
  assert.match(unitSrc, /wan: 10000/);
  assert.match(unitSrc, /qian: 1000/);
  // 比率类与未选单位必须拒绝写入计数字段。
  assert.ok(unitSrc.includes("unit === 'percent'"));
  assert.ok(unitSrc.includes("unit === 'unknown'"));
  // 1.2 万 → 12000、3 千 → 3000 的倍数口径。
  assert.match(unitSrc, /MAGNITUDE_MULTIPLIER/);
});

test('截图校对表：OCR 量级预填、逐字段单位选择、归一化预览、确认带口径', async () => {
  const src = await readSource('pages/review-screenshots.tsx');
  // 识别结果按字段回传量级 token，草稿初始化时预填。
  assert.ok(src.includes('raw_units'));
  assert.ok(src.includes('units: Object.fromEntries'));
  // 逐字段单位下拉。
  assert.match(src, /MAGNITUDE_OPTIONS\.map\(/);
  // OCR 识别到万/千/% 时高亮标记并允许修正。
  assert.ok(src.includes('OCR 识别：'));
  assert.ok(src.includes('border-amber-400'));
  // 归一化预览文案。
  assert.ok(src.includes('previewCountValue'));
  assert.ok(src.includes('归一化：'));
  // 确认入库时带上阅读/分享口径单位。
  assert.ok(src.includes('body.read_unit = readUnit'));
  assert.ok(src.includes('body.share_unit = shareUnit'));
  // 逐行确认：每行独立调用 confirmRow，没有批量确认处理器。
  assert.ok(src.includes('const confirmRow = async'));
  assert.ok(!/confirmAll|importAll|batchImport/.test(src));
});

test('手工补录表单：口径选择 + 量级下拉 + 归一化预览，历史 unknown 给出说明', async () => {
  const review = await readSource('pages/Review.tsx');
  // 阅读 / 分享口径下拉。
  assert.match(review, /阅读口径/);
  assert.match(review, /分享口径/);
  assert.ok(review.includes('read_unit: readUnit'));
  assert.ok(review.includes('share_unit: shareUnit'));
  // 逐字段量级下拉与归一化预览。
  assert.ok(review.includes('MAGNITUDE_OPTIONS.map('));
  assert.ok(review.includes('归一化：'));
  // 历史 unknown 快照显示不参与率值计算的说明。
  assert.ok(review.includes('口径单位未知：该条不参与收藏率 / 涨粉率 / 互动率计算'));
  // 未知口径不默认计数：缺省状态为 unknown。
  assert.match(review, /useState<string>\(base\?\.read_unit \|\| 'unknown'\)/);
  // 不得新增批量执行按钮。
  assert.ok(!/全部起草|全部确认|全部入库|一键入库/.test(review));
});
