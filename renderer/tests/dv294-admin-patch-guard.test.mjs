// DV2-94：系统管理成员变更的密码确认与 updated_at 乐观锁（静态守卫）。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8')

test('DV2-94 S04T07 成员变更要求密码确认并带 updated_at 乐观锁', () => {
  const admin = read('../pages/settings/Admin.tsx')
  assert.match(admin, /data-testid="admin-user-action-dialog"/)
  assert.match(admin, /data-testid="admin-user-action-password"/)
  assert.match(admin, /post\('\/auth\/reauth', \{ password \}\)/)
  assert.match(admin, /updated_at: action\.updatedAt/)
  assert.match(admin, /该成员状态已被他人修改，请刷新后重试/)
  assert.match(admin, /reauth_required/)
  const server = read('../../server/internal/app/admin.go')
  assert.match(server, /s\.requireReauth\(r\.Context\(\)\)/)
  assert.match(server, /version_conflict/)
  assert.match(server, /updated_at/)
})