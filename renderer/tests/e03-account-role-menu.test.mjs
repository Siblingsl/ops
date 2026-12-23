import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

// W17 E-03（O11，选项 A）：
// 1) `/agent` AddMenu「例行任务」入口仅在后端 `routines` 开关真实为 true 时出现；
// 2) 执行角色选择收敛到账户菜单（桌面用户菜单），与 AI 对话页共享选择；
//    观察者只读沿用既有 disabled 规则，不伪造可用状态；
// 3) AddMenu 浮层外部点击 / Escape / 滚动 / 缩放收起，触发禁用时收起。
// 红线：不新增批量执行、一键确认或外部写入处理器。

const read = (path) => readFileSync(resolve(process.cwd(), path), 'utf8')

test('E-03：例行任务入口由 routinesEnabled 条件渲染，默认关不伪造', () => {
  const addMenu = read('pages/agent/AddMenu.tsx')
  assert.ok(addMenu.includes('routinesEnabled?: boolean'))
  assert.ok(addMenu.includes("id: 'routine' as const, label: '例行任务'"))
  // 例行任务项不得被硬编码 disabled 占位。
  assert.ok(!/\{ id: 'routine', label: '例行任务'[^}]*disabled:/.test(addMenu))

  const agent = read('pages/Agent.tsx')
  assert.ok(agent.includes('const routinesEnabled = bootstrapData?.features?.routines === true'))
  const composer = read('pages/agent/AgentComposer.tsx')
  assert.ok(composer.includes('routinesEnabled={v.routinesEnabled}'))
})

test('E-03：执行角色选择在账户菜单与对话页之间共享，走既有 /agent-roles 接口', () => {
  const agent = read('pages/Agent.tsx')
  assert.ok(agent.includes("import { useAgentRoleSelection } from '@/lib/agent-role-selection'"))
  assert.ok(agent.includes('const [selectedRoleID, setSelectedRoleID] = useAgentRoleSelection()'))
  // 发送载荷仍由 agent_roles 开关 + 已选角色双重守卫，沿用既有契约。
  assert.ok(agent.includes('!edit && bootstrapData?.features.agent_roles && selectedRoleID ? { role_id: selectedRoleID }'))

  const shell = read('layout/ShellChrome.tsx')
  assert.ok(shell.includes("queryKey: ['agent-roles']"))
  assert.ok(shell.includes("get<{ roles: AgentRole[] }>('/agent-roles')"))
  assert.ok(shell.includes('useAgentRoleSelection()'))
  // 开关显式开启且角色列表非空才渲染账户菜单角色区。
  assert.ok(shell.includes('agentRolesEnabled && accountMenuRoles.length > 0'))
})

test('E-03：账户菜单角色选择观察者禁用，不出现批量执行/外部写入处理器', () => {
  const shell = read('layout/ShellChrome.tsx')
  assert.ok(shell.includes('disabled={!canWrite || rolesQuery.isLoading}'))

  const forbidden = ['全部执行', '一键执行', '批量执行', '全部确认', '批量确认', '全部入库', '批量入库', 'runAll', 'confirmAll', 'batchRun']
  for (const phrase of forbidden) {
    assert.ok(!shell.includes(phrase), `账户菜单出现禁用批量文案或处理器：${phrase}`)
  }
})

test('E-03：角色选择共享模块按用户/工作区隔离，切换身份回到默认（无角色）', () => {
  const mod = read('lib/agent-role-selection.ts')
  assert.ok(mod.includes('resolveScope(userId, workspaceId)'))
  assert.ok(mod.includes("ops:agent-role-changed"))
  assert.ok(mod.includes('key === scopeKey ? sharedRoleID'))
})

test('E-03：AddMenu 浮层外部点击 / Escape / 滚动 / 缩放收起，触发禁用时收起', () => {
  const addMenu = read('pages/agent/AddMenu.tsx')
  for (const handler of ['menuRef.current && !menuRef.current.contains', "event.key === 'Escape'", "addEventListener('scroll', onScroll, true)", "addEventListener('resize', onResize)"]) {
    assert.ok(addMenu.includes(handler), `AddMenu 缺少收起逻辑：${handler}`)
  }
  assert.ok(addMenu.includes('if (disabled) setOpen(false)'))
  assert.ok(addMenu.includes('data-testid={ADD_MENU_TRIGGER_TESTID}'))
  assert.ok(addMenu.includes('data-testid={ADD_MENU_LIST_TESTID}'))
})
