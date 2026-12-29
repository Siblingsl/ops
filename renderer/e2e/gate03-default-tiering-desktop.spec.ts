import { expect, test } from '@playwright/test'
import { execFileSync, spawn } from 'node:child_process'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// CF-GATE-03（90 D-187 P6 / D-190 / REF41 A6·A7）：「默认部署可达性」断言——不设
// OPS_AGENT_WORKBENCH_FEATURES 时，A 档 11 项 + REF41 A6/A7 的 agent_roles、
// workflow_templates 共 13 项默认开；B 档 5 项、C 档 3 项与 D-190 P2 的
// operations_directory / side_chat / today_ops 共 11 项默认关（总计 24 项）。
// 主桌面 E2E 服务的 env 是 config 里显式写死的长清单（既有用例依赖它，不动），
// 所以这里由用例自拉一个空 env 的 ops-e2e 实例（独立端口 8185/8195），
// 直接对它注册账号并读 /agent/bootstrap。
// 桌面端只有这一套 E2E，本用例断言名单必须与
// server/internal/app/agent_workbench.go 的 agentFeatureDefaultOn 同步维护。

const tierAOn = [
  'workbench_ui', 'conversation_organize', 'context_refs', 'skill_requests', 'artifacts',
  'run_control', 'event_resume', 'plans', 'goals', 'routines', 'document_parse',
  'agent_roles', 'workflow_templates',
]
const tierOff = [
  'chrome_connect', 'browser_workspace', 'personal_memories', 'plugin_mcp', 'subagents',
  'voice_dictation', 'voice_realtime', 'computer_use',
  'operations_directory', 'side_chat', 'today_ops', 'device_connector', 'conversation_share',
  'content_conversion', 'agent_routines', 'external_provider_sync', 'agent_batch_grant',
  'agent_window_browser_enabled', 'agent_window_batch_approve', 'agent_window_external_publish',
  'agent_browser_mcp_gateway', 'agent_window_cdp_expose',
]

const defaultAPI = 'http://127.0.0.1:8185'
const binary = join(tmpdir(), `ops-e2e-gate03-desktop-${process.platform}.exe`)

test('CF-GATE-03 P6：空 env 时工作台特性按 D-187+D-190+REF41 A6/A7+D-263 默认可达（13 开 / 22 关，共 35 项）', async ({ browser }) => {
  // go run 在 Windows 下是双进程树（go.exe + 编译产物），kill 不净；预编译成单二进制再 spawn。
  test.setTimeout(300_000)
  execFileSync('go', ['build', '-o', binary, './cmd/ops-e2e'], { cwd: resolve('../server'), stdio: 'pipe' })
  // 必须继承 CI 的 OPS_E2E_ADMIN_URL（CI 的 Postgres 暴露在 5432），否则空 env 会退回
  // 本地开发默认 5440 连不上库，进程在迁移阶段退出、/healthz 永远不通过。
  // 同时显式剔除 OPS_AGENT_WORKBENCH_FEATURES，保证验证的是默认档位。
  const inheritedEnv = { ...process.env }
  delete inheritedEnv.OPS_AGENT_WORKBENCH_FEATURES
  const stderr: string[] = []
  const proc = spawn(binary, [], {
    env: {
      ...inheritedEnv,
      ...(process.env.NO_PROXY ? { NO_PROXY: process.env.NO_PROXY } : {}),
      ...(process.env.no_proxy ? { no_proxy: process.env.no_proxy } : {}),
      OPS_E2E_LISTEN: '127.0.0.1:8185',
      OPS_E2E_MOCK_LISTEN: '127.0.0.1:8195',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  proc.stderr?.on('data', (chunk) => stderr.push(String(chunk).slice(-4000)))
  try {
    expect(proc.pid, '空 env ops-e2e 进程应已启动').toBeTruthy()
    const context = await browser.newContext()
    try {
      let healthy = false
      for (let i = 0; i < 240 && !healthy; i++) {
        if (proc.exitCode !== null) break
        await new Promise((done) => setTimeout(done, 1000))
        try {
          const res = await context.request.get(`${defaultAPI}/healthz`, { timeout: 2000 })
          healthy = res.ok()
        } catch { /* 迁移/启动中，继续等 */ }
      }
      expect(healthy, `空 env ops-e2e 实例应在预算内通过 /healthz（exit=${String(proc.exitCode)} stderr=${stderr.join('')}`).toBeTruthy()

      const registered = await context.request.post(`${defaultAPI}/api/v1/auth/register`, {
        data: { username: `gate03d-${Date.now()}`, password: 'local-e2e-password-123' },
      })
      expect(registered.ok(), await registered.text()).toBeTruthy()

      const me = await (await context.request.get(`${defaultAPI}/api/v1/auth/me`)).json()
      const bootstrap = await (await context.request.fetch(`${defaultAPI}/api/v1/agent/bootstrap`, {
        headers: { 'X-CSRF-Token': me.csrf_token },
      })).json()

      for (const name of tierAOn) {
        expect(bootstrap.features[name], `A 档 ${name} 应默认开`).toBe(true)
      }
      for (const name of tierOff) {
        expect(bootstrap.features[name], `非 A 档 ${name} 应默认关`).toBe(false)
      }
      expect(Object.keys(bootstrap.features).length).toBe(35)
    } finally {
      await context.close()
    }
  } finally {
    proc.kill('SIGTERM')
    try { rmSync(binary, { force: true }) } catch { /* 清理失败不影响结论 */ }
  }
})
