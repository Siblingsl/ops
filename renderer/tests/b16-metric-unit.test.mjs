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

// B-16：复盘指标单位 count 双端同步。
// 契约：手工补录表单与截图校对表均可提交合法 read_unit/share_unit；显式 count 落库；
// 缺省/unknown 保持 unknown，不默认 count；比率（%）与未选单位不得写入计数字段。

test('手工补录表单：count 口径可选、缺省 unknown、提交 read_unit/share_unit，无批量入库按钮', async () => {
  const review = await readSource('pages/Review.tsx');
  // 缺省 unknown，不默认计数。
  assert.match(review, /useState<string>\(base\?\.read_unit \|\| 'unknown'\)/);
  assert.match(review, /useState<string>\(base\?\.share_unit \|\| 'unknown'\)/);
  // 阅读 / 分享口径下拉均包含 count。
  const readSelect = review.match(/<Select value={readUnit}[\s\S]*?<\/Select>/)[0];
  const shareSelect = review.match(/<Select value={shareUnit}[\s\S]*?<\/Select>/)[0];
  assert.ok(readSelect.includes('value="count"'), '阅读口径下拉缺少 count');
  assert.ok(shareSelect.includes('value="count"'), '分享口径下拉缺少 count');
  // 提交体带 read_unit/share_unit。
  assert.ok(review.includes('read_unit: readUnit'));
  assert.ok(review.includes('share_unit: shareUnit'));
  // 红线：不得新增批量起草/确认/入库按钮。
  assert.ok(!/全部起草|全部确认|全部入库|一键入库/.test(review));
});

test('截图校对表：量级选项覆盖个/万/千/%/未知，count/wan/qian 归一为 count，比率/未知拒绝写入', async () => {
  const src = await readSource('pages/review-screenshots.tsx');
  for (const label of ['个', '万', '千', '%', '未知']) {
    assert.ok(src.includes(label), `缺少量级选项 ${label}`);
  }
  // 比率类与未选单位必须拒绝写入计数字段。
  assert.ok(src.includes("unit === 'percent'"));
  assert.ok(src.includes("unit === 'unknown'"));
  // magnitudeToDBUnit：count/wan/qian → count；percent/unknown → null。
  assert.match(src, /export function magnitudeToDBUnit\(unit: MagnitudeUnit\): string \| null/);
  assert.match(src, /if \(unit === 'count' \|\| unit === 'wan' \|\| unit === 'qian'\) return 'count'/);
  // 确认入库时按 reads/shares 字段映射 read_unit/share_unit。
  assert.ok(src.includes("if (f.key === 'reads') readUnit = dbUnit"));
  assert.ok(src.includes("if (f.key === 'shares') shareUnit = dbUnit"));
  assert.ok(src.includes('body.read_unit = readUnit'));
  assert.ok(src.includes('body.share_unit = shareUnit'));
  // 逐行确认：每行独立调用 confirmRow，没有批量处理器。
  assert.ok(src.includes('const confirmRow = async'));
  assert.ok(!/confirmAll|importAll|batchImport/.test(src));
});

test('归一化倍数冻结：1.2 万 → 12000、3 千 → 3000，量级下拉随字段渲染', async () => {
  const src = await readSource('pages/review-screenshots.tsx');
  assert.match(src, /MAGNITUDE_MULTIPLIER/);
  assert.match(src, /wan: 10000/);
  assert.match(src, /qian: 1000/);
  assert.match(src, /MAGNITUDE_OPTIONS\.map\(/);
});

test('手工补录数值与单位下拉不共用一个 label：数值输入可访问名精确为字段名，单位保留独立名称', async () => {
  const review = await readSource('pages/Review.tsx');
  const block = review.match(/<Field key=\{f\.key\} label=\{f\.label\}[^>]*>[\s\S]*?<\/Field>/)?.[0] ?? '';
  assert.match(block, /<Field key=\{f\.key\} label=\{f\.label\} plain>/, '多控件字段未使用 plain 容器，label 会把单位选项文案并入数值输入名');
  assert.match(block, /aria-label=\{f\.label\}/, '数值输入缺少与字段名一致的显式可访问名');
  assert.match(block, /aria-label=\{`\$\{f\.label\}单位`\}/, '单位下拉缺少独立可访问名');
});
