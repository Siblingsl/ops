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

// B-10 / UB-10：受限例行任务前端守卫。
// 红线：面板只允许逐任务暂停/启用/单次运行/编辑/删除；不得出现批量执行、一键确认、全部入库类按钮或文案。

const forbiddenPhrases = [
  '全部执行', '一键执行', '批量执行', '全部确认', '批量确认', '一键确认',
  '全部入库', '全部起草', '批量入库', '批量确认卡片', 'runAll', 'confirmAll', 'batchRun', 'importAll',
];

test('RoutinesPanel：导出组件、走既有 API 封装、无批量执行文案与处理器', async () => {
  const src = await readSource('pages/agent/RoutinesPanel.tsx');
  assert.match(src, /export function RoutinesPanel\(/);
  assert.match(src, /from '@\/lib\/api'/);
  assert.ok(src.includes("get<RestrictedRoutine[]>('/agent/restricted-routines')"), '列表接口应为 /agent/restricted-routines');
  assert.ok(src.includes('`/agent/restricted-routines/${routine.id}/runs`'), '单次运行接口应为 /agent/restricted-routines/:id/runs');
  assert.ok(!src.includes("'/agent/routines") && !src.includes('`/agent/routines'), '不得占用既有 /agent/routines 命名空间');

  for (const phrase of forbiddenPhrases) {
    assert.ok(!src.includes(phrase), `面板出现禁用批量文案或处理器：${phrase}`);
  }

  // 引用的接口路径不得含发布 / 外发 / 导出类动词（JS 关键字 export 不计入）。
  const endpoints = [...src.matchAll(/\/agent\/restricted-routines[^'`\s)]*/g)].map((match) => match[0]);
  assert.ok(endpoints.length > 0, '面板应引用受限任务接口');
  for (const endpoint of endpoints) {
    assert.ok(!/publish|submit-all|send|push|export/i.test(endpoint), `接口路径含禁用动词：${endpoint}`);
  }
});

test('RoutinesPanel：表单覆盖名称/指令/间隔/时区/预算/时长上限，工具白名单只读提示', async () => {
  const src = await readSource('pages/agent/RoutinesPanel.tsx');
  for (const field of ['name', 'instruction', 'intervalMinutes', 'timezone', 'tokens', 'calls', 'maxDurationSec']) {
    assert.ok(src.includes(field), `缺少表单字段 ${field}`);
  }
  assert.ok(src.includes('global_search'), '白名单应明示只读检索工具');
  assert.ok(src.includes('interval_minutes'), '提交体应带间隔分钟数');
  assert.ok(src.includes('budget'), '提交体应带预算');
});

test('agent-routines.css：面板结构样式文件存在并定义面板类', async () => {
  const css = await readSource('styles/agent-routines.css');
  for (const cls of ['agent-routines-panel', 'agent-routines-panel__notice', 'agent-routines-panel__form', 'agent-routines-panel__item']) {
    assert.ok(css.includes(cls), `样式缺少类 ${cls}`);
  }
});
