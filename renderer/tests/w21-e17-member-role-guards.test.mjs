import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { resolve, join, relative } from 'node:path'

// W21 E-17：前端 owner 角色入口清理与守卫。
// 后端 W20 已收紧：PATCH member 拒绝 role=owner、邀请仅 editor/viewer、存量 owner 邀请码消费拒绝、
// 智能体工具枚举不含 owner。本切片把前端可见入口对齐到同一契约：
// 1) 成员编辑下拉与邀请角色下拉都不得出现 owner 可选项；
// 2) 所有者只能经「转让」流程变更，转让入口必须保留；
// 3) 角色只读展示仍需支持 owner（合法 owner 的 badge 不能被弄坏）。
// 红线：不触碰 renderer/pages/agent/*、renderer/styles.css、renderer/styles/desktop-creative.css 等受保护未提交文件。

const read = (path) => readFileSync(resolve(process.cwd(), path), 'utf8')

test('E-17：成员编辑下拉不提供 owner 选项，仅 editor/viewer', () => {
  const members = read('pages/settings/Members.tsx')

  // 成员角色直设 Select 内不得出现 owner 可选项。
  assert.ok(!/<option value="owner">/.test(members), '成员编辑下拉仍含 owner 可选项')

  // 成员编辑下拉仍保留 editor/viewer 两个可选项。
  assert.ok(members.includes('<option value="editor">编辑者</option>'))
  assert.ok(members.includes('<option value="viewer">观察者</option>'))

  // 角色直设载荷类型收窄为 editor/viewer，不再允许把 owner 作为可设角色。
  assert.ok(members.includes("const role = e.target.value as 'editor' | 'viewer'"))
  assert.ok(!/const role = e\.target\.value as WorkspaceRole/.test(members))
})

test('E-17：邀请角色下拉不提供 owner 选项，状态类型收窄为 editor/viewer', () => {
  const members = read('pages/settings/Members.tsx')

  // 邀请 Select 内不得出现 owner 可选项。
  assert.ok(!/<Select[^>]*value=\{inviteRole\}[\s\S]*?<option value="owner">/.test(members))

  // 邀请角色状态与提交载荷只接受 editor/viewer。
  assert.ok(members.includes("useState<'editor' | 'viewer'>('editor')"))
  assert.ok(members.includes("setInviteRole(e.target.value as 'editor' | 'viewer')"))
  assert.ok(members.includes("post<WorkspaceInvite>('/workspaces/current/invites', { role: inviteRole"))
})

test('E-17：转让所有者入口保留，角色变更不经过成员编辑下拉直设 owner', () => {
  const members = read('pages/settings/Members.tsx')

  // 转让接口调用仍在。
  assert.ok(members.includes("post('/workspaces/current/transfer', { user_id: m.user_id })"))
  // 转让按钮文案仍在。
  assert.ok(members.includes('转让'))
  // 转让确认弹窗保留。
  assert.ok(members.includes('把所有者转让给'))
})

test('E-17：角色只读展示仍支持 owner，合法 owner 的 badge 不被弄坏', () => {
  const members = read('pages/settings/Members.tsx')

  // ROLE_LABEL 仍为 owner 保留只读展示文案。
  assert.ok(members.includes("owner: '所有者'"))
  assert.ok(members.includes('editor: \'编辑者\''))
  assert.ok(members.includes('viewer: \'观察者\''))

  // 非下拉分支仍用 ROLE_LABEL 渲染角色 badge。
  assert.ok(members.includes('<Badge>{ROLE_LABEL[m.role] || m.role}</Badge>'))
  // 邀请码 badge 同样按 ROLE_LABEL 展示。
  assert.ok(members.includes('<Badge tone="gray">{ROLE_LABEL[i.role] || i.role}</Badge>'))

  // owner 头像底色区分仍保留。
  assert.ok(members.includes("m.role === 'owner' ? 'bg-ink-100 text-ink-800'"))
})

test('E-17：受保护与常规前端源码中不存在其他 owner 直设下拉选项', () => {
  const roots = ['pages', 'layout', 'components', 'lib']
  // 受保护未提交文件与产物目录不参与扫描（见任务切片红线）。
  const protectedPrefixes = ['pages/agent/']
  const protectedFiles = [
    'styles.css',
    'styles/desktop-creative.css',
  ]
  const scanExt = /\.(tsx|ts)$/

  const collected = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry)
      const rel = relative(process.cwd(), full).replace(/\\/g, '/')
      if (statSync(full).isDirectory()) {
        if (!['node_modules', '.git', 'walkthrough', 'e2e', 'tests', 'scripts'].includes(entry)) walk(full)
        continue
      }
      if (!scanExt.test(full)) continue
      collected.push(rel)
    }
  }
  for (const root of roots) walk(root)

  const offenders = []
  for (const rel of collected) {
    if (protectedPrefixes.some((p) => rel.startsWith(p))) continue
    if (protectedFiles.some((p) => rel.endsWith(p))) continue
    const source = read(rel)
    if (/<option value="owner">/.test(source)) offenders.push(rel)
  }
  assert.deepEqual(offenders, [], `发现其他 owner 直设下拉选项：${offenders.join(', ')}`)
})
