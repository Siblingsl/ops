// DV2-93：提示词模板保存的版本 CAS 与 409 后保留编辑内容（静态守卫）。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

test('DV2-93 S04T04 模板保存带 base_version，409 刷新后保留编辑内容', () => {
  const prompts = read('../pages/settings/Prompts.tsx')
  assert.match(prompts, /base_version: editing\.version/)
  assert.match(prompts, /e\.code === 'version_conflict'/)
  assert.match(prompts, /模板已被他人更新，请刷新后重试/)
  // 409 后刷新列表但保留 text，不把用户正在编辑的正文重置成服务端内容。
  assert.match(prompts, /if \(latest\) setEditing\(latest\)/)
  assert.doesNotMatch(prompts, /setText\(latest\.content\)/)
  const server = read('../../server/internal/app/r4.go')
  assert.match(server, /BaseVersion \*int `json:"base_version"`/)
  assert.match(server, /version_conflict/)
  assert.match(server, /ON CONFLICT DO NOTHING/)
})