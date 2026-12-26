// DEV-AI27 验收守卫：桌面端超管「智能体工作台特性」开关必须与服务端登记的全量名单一致。
// 与 web/tests/admin-feature-labels.test.mjs 各自独立校验本端，符合双端独立实现原则。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

function serverFeatureNames() {
  const src = read('../../server/internal/app/agent_workbench.go')
  const block = src.match(/var agentWorkbenchFeatureNames = \[\]string\{([\s\S]*?)\n\}/)
  assert.ok(block, '未找到 agentWorkbenchFeatureNames 声明（服务端名单格式变化，请同步本守卫）')
  return [...block[1].matchAll(/"([a-z_]+)"/g)].map((m) => m[1])
}

function serverDefaultOnNames() {
  const src = read('../../server/internal/app/agent_workbench.go')
  const block = src.match(/var agentFeatureDefaultOn = map\[string\]bool\{([\s\S]*?)\n\}/)
  assert.ok(block, '未找到 agentFeatureDefaultOn 声明（服务端默认值格式变化，请同步本守卫）')
  return [...block[1].matchAll(/"([a-z_]+)": true/g)].map((m) => m[1])
}

function typeFeatureNames() {
  // 6.3 批2：类型定义下沉到仓库根 shared/types.ts，两端 lib/types.ts 仅 re-export。
  const src = read('../../shared/types.ts')
  const start = src.indexOf('export type AgentWorkbenchFeatureName =')
  assert.ok(start >= 0, '未找到 AgentWorkbenchFeatureName 类型')
  const block = src.slice(start).split(/\n\nexport |\n\ntype |\n\ninterface /)[0]
  return [...block.matchAll(/'([a-z_]+)'/g)].map((m) => m[1])
}

function adminLabelNames() {
  const src = read('../pages/settings/Admin.tsx')
  const start = src.indexOf('const AGENT_FEATURE_LABELS')
  assert.ok(start >= 0, '未找到 AGENT_FEATURE_LABELS')
  const block = src.slice(start).split(/\n\]/)[0]
  return [...block.matchAll(/name: '([a-z_]+)'/g)].map((m) => m[1])
}

function adminDefaultOnNames() {
  const src = read('../pages/settings/Admin.tsx')
  const start = src.indexOf('const AGENT_FEATURE_DEFAULT_ON = new Set')
  assert.ok(start >= 0, '未找到 AGENT_FEATURE_DEFAULT_ON')
  const block = src.slice(start).split('])')[0]
  return [...block.matchAll(/'([a-z_]+)'/g)].map((m) => m[1])
}

test('AI27: 桌面端类型覆盖服务端登记的全部工作台特性', () => {
  const server = serverFeatureNames()
  const types = typeFeatureNames()
  assert.ok(server.length >= 19, `服务端特性名单异常：${server.length}`)
  const missing = server.filter((n) => !types.includes(n))
  assert.deepEqual(missing, [], `前端类型缺少特性：${missing.join(', ')}`)
})

test('AI27: 桌面超管页面逐项列出全部工作台特性，无重复无越权名', () => {
  const server = serverFeatureNames()
  const labels = adminLabelNames()
  assert.equal(new Set(labels).size, labels.length, 'AGENT_FEATURE_LABELS 存在重复项')
  const missing = server.filter((n) => !labels.includes(n))
  assert.deepEqual(missing, [], `超管页面缺少开关：${missing.join(', ')}`)
  const unknown = labels.filter((n) => !server.includes(n))
  assert.deepEqual(unknown, [], `超管页面存在服务端不认识的开关：${unknown.join(', ')}`)
})

test('AI27: 特性开关保持逐项开启，不提供一键全开', () => {
  const src = read('../pages/settings/Admin.tsx')
  // 逐项提交的调用点在文件后段（渲染区），需对整份源码检查。
  assert.ok(!/enableAll|enable_all|toggleAll|setAllFeatures|bulkEnable/.test(src), '不得新增批量开启入口（D-117）')
  assert.match(src, /saveAgentFeature\(item\.name, v\)/, '每项开关应逐项提交 name/enabled')
})

test('DV2-65: 空库默认口径固定为 13 开 / 22 关（概览 13 / 35；D-245 新增 conversation_share，D-246 新增 content_conversion / agent_routines / external_provider_sync，D-250 新增 agent_batch_grant，BW-02/D-263 新增五个浏览器窗口开关，均默认关）', () => {
  const all = serverFeatureNames()
  const on = serverDefaultOnNames()
  assert.equal(all.length, 35, `工作台特性总数应为 35，当前 ${all.length}`)
  assert.equal(on.length, 13, `默认开启应为 13，当前 ${on.length}`)
  assert.equal(new Set(on).size, on.length, '默认开启名单存在重复项')
  assert.deepEqual(on.filter((name) => !all.includes(name)), [], '默认开启名单含未登记特性')
})

test('AI27: 管理页默认开名单与服务端一致，卡片计数不硬编码旧总数/默认关数', () => {
  const uiOn = adminDefaultOnNames()
  const serverOn = serverDefaultOnNames()
  assert.deepEqual([...uiOn].sort(), [...serverOn].sort(), '前端默认开名单与服务端 agentFeatureDefaultOn 不一致')
  const src = read('../pages/settings/Admin.tsx')
  assert.doesNotMatch(src, /\/ 24 开|24 项只读|11 项默认关/, '卡片仍硬编码旧特性总数/默认关数')
  assert.match(src, /AGENT_FEATURE_LABELS\.length\} 项只读/)
  assert.match(src, /AGENT_FEATURE_LABELS\.length\} 开/)
  assert.match(src, /AGENT_FEATURE_DEFAULT_OFF_COUNT\} 项默认关/)
})
