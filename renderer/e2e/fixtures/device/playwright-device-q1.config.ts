// 临时验证配置（DEV-DC05-Q1）：仅用于在本机实跑四条 device-*.spec.ts。
// 注意：主配置 playwright.config.ts 的 webServer 特性列表未含 device_connector，且四条 spec 未登记
// testMatch（见 docs/42-evidence/DEV-DC05/README.md B1）；是否提升为正式配置由主窗口裁定。
import path from 'node:path'
import { defineConfig, devices } from '@playwright/test'

if (process.platform === 'win32') {
  const root = process.env.SystemRoot || 'C:\\Windows'
  const required = [path.join(root, 'System32'), path.join(root, 'System32', 'Wbem')]
  const current = (process.env.PATH || '').split(path.delimiter).filter(Boolean)
  if (required.some((entry) => !current.some((item) => item.toLowerCase() === entry.toLowerCase()))) {
    process.env.PATH = [...required, ...current].join(path.delimiter)
  }
}

if (!process.env.NO_PROXY) process.env.NO_PROXY = '127.0.0.1,localhost,::1'
if (!process.env.no_proxy) process.env.no_proxy = process.env.NO_PROXY
delete process.env.ELECTRON_RUN_AS_NODE
process.env.OPS_E2E_MOCK_BASE_URL = 'http://127.0.0.1:8297/v1'

const features = 'workbench_ui,conversation_organize,context_refs,skill_requests,artifacts,run_control,event_resume,plans,goals,routines,document_parse,chrome_connect,browser_workspace,plugin_mcp,personal_memories,operations_directory,side_chat,subagents,today_ops,agent_roles,workflow_templates,device_connector'

export default defineConfig({
  outputDir: '../../../.playwright-results/desktop-renderer',
  testDir: '../..',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: '../../../.playwright-results/desktop-renderer-report' }]],
  use: { baseURL: 'http://127.0.0.1:5287', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    {
      name: 'device-q1-electron',
      testMatch: ['device-settings.spec.ts', 'device-workspace.spec.ts', 'device-ai-loop.spec.ts', 'device-redline.spec.ts'],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } },
    },
  ],
  webServer: [
    {
      command: 'go run ./cmd/ops-e2e',
      cwd: '../../../server',
      url: 'http://127.0.0.1:8287/healthz',
      env: {
        OPS_AGENT_WORKBENCH_FEATURES: features,
        OPS_DOCUMENT_PARSER_SOCKETS: process.env.OPS_DOCUMENT_PARSER_SOCKETS ?? '',
        OPS_E2E_LISTEN: '127.0.0.1:8287',
        OPS_E2E_MOCK_LISTEN: '127.0.0.1:8297',
        OPS_E2E_DESKTOP_AI_ENABLED: '1',
        OPS_E2E_PLATFORM_ENABLED: '1',
      },
      reuseExistingServer: true,
      timeout: 120_000,
    },
    {
      command: 'pnpm dev --host 127.0.0.1 --port 5287 --strictPort',
      cwd: '../..',
      url: 'http://127.0.0.1:5287',
      env: { OPS_API_TARGET: 'http://127.0.0.1:8287' },
      reuseExistingServer: true,
      timeout: 120_000,
    },
  ],
})
