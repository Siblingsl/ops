// B-15 / UB-15-1 回归夹具与评测脚本单测（Node 内置 test，无第三方依赖）。
// 运行：node --test scripts/regression-eval.test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const { loadFixtures, scoreCase, detectOutlineSkeleton } = await import('./regression-eval.mjs');

function readArchive(fixture) {
  return fs.readFileSync(path.join(root, fixture.source_archive), 'utf8');
}

test('夹具：固定 10 篇样本，字段齐全且归档存在', () => {
  const { raw, byKey } = loadFixtures();
  assert.equal(byKey.size, 10);
  const expected = ['wc-01', 'wc-02', 'wc-03', 'wc-04', 'wc-05', 'xhs-02', 'xhs-03', 'xhs-04', 'xhs-05', 'xhs-06'];
  assert.deepEqual([...byKey.keys()].sort(), [...expected].sort());
  for (const c of raw.cases) {
    assert.ok(c.viewpoint, `${c.key} 缺 viewpoint`);
    assert.ok(Array.isArray(c.required_points) && c.required_points.length > 0, `${c.key} 缺 required_points`);
    assert.ok(c.baseline && typeof c.baseline.total === 'number', `${c.key} 缺 baseline.total`);
    assert.ok(fs.existsSync(path.join(root, c.source_archive)), `${c.key} 归档缺失：${c.source_archive}`);
    const serialized = JSON.stringify(c);
    assert.doesNotMatch(serialized, /sk-[A-Za-z0-9]|api[_-]?key\s*[:=]\s*['"][^'"]+/i, `${c.key} 疑似泄漏密钥`);
  }
});

test('wc-04：标题四栏缺栏被规则捕获（基线返工样本）', () => {
  const { byKey } = loadFixtures();
  const fixture = byKey.get('wc-04');
  const result = scoreCase(fixture, readArchive(fixture), 'archive_baseline');
  for (const missing of ['栏目二：下周计划', '栏目三：个人心得']) {
    assert.ok(result.checks.uncovered_points.some((p) => p.includes(missing.split('：')[0])), `应缺 ${missing}`);
  }
  assert.equal(result.pass, false);
});

test('wc-05：归档基线与占位符记录保留（浅覆盖判定需人工抽检）', () => {
  const { byKey } = loadFixtures();
  const fixture = byKey.get('wc-05');
  const result = scoreCase(fixture, readArchive(fixture), 'archive_baseline');
  assert.equal(result.source, 'archive_baseline');
  assert.equal(result.baseline.total, 17);
  assert.ok(result.checks.placeholder_hits >= 1, '基线残留占位符应被记录');
});

test('xhs-05：归档基线保留（要点浅覆盖判定需人工抽检）', () => {
  const { byKey } = loadFixtures();
  const fixture = byKey.get('xhs-05');
  const result = scoreCase(fixture, readArchive(fixture), 'archive_baseline');
  assert.equal(result.source, 'archive_baseline');
  assert.equal(result.baseline.total, 15);
});

test('xhs-06：快写一级标题泄漏与提纲骨架被判定', () => {
  const { byKey } = loadFixtures();
  const fixture = byKey.get('xhs-06');
  const markdown = readArchive(fixture);
  const result = scoreCase(fixture, markdown, 'archive_baseline');
  assert.equal(result.checks.h1_leak, true);
  assert.equal(result.checks.outline_skeleton, true);
  assert.ok(result.checks.skeleton_reasons.length > 0);
  assert.equal(result.pass, false);
});

test('成段成文样本不误判为骨架', () => {
  const prose = `## 周末整理素材

周六晚上我把通勤记下的三条原话翻出来，挑最有感触的一条展开写。先写当时对方说的原句，再补我自己遇到的场景，最后整理成一段可以直接用的笔记。整个过程大概半小时，写完顺手存在选题库里。`;
  const { skeleton } = detectOutlineSkeleton(prose);
  assert.equal(skeleton, false);
});

test('脚本守卫：不发起 HTTP 请求，不含写操作路由入口', () => {
  const source = fs.readFileSync(path.join(here, 'regression-eval.mjs'), 'utf8');
  assert.doesNotMatch(source, /fetch\(|http\.request|https\.request|axios|new WebSocket/i);
  assert.doesNotMatch(source, /['"`]\/(api\/)?(batch|bulk|publish-all|submit-all|all-confirm)/i);
});
