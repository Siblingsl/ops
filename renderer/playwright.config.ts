import path from 'node:path'
import { defineConfig, devices } from '@playwright/test'

// Playwright 在 Windows 上用 `taskkill /T /F` 回收 webServer 进程树。
// 宿主若裁剪过 PATH（例如 Agent 沙箱），cmd 能找到（ComSpec），taskkill 却找不到，
// 表现为用例结束后 runner 一直等 webServer 退出。显式补回系统目录。
function ensureWindowsSystemPath() {
  if (process.platform !== 'win32') return
  const root = process.env.SystemRoot || 'C:\\Windows'
  const required = [path.join(root, 'System32'), path.join(root, 'System32', 'Wbem')]
  const current = (process.env.PATH || '').split(path.delimiter).filter(Boolean)
  const missing = required.filter((entry) => !current.some((item) => item.toLowerCase() === entry.toLowerCase()))
  if (missing.length) process.env.PATH = [...missing, ...current].join(path.delimiter)
}
ensureWindowsSystemPath()

// 本机 HTTP_PROXY 会接管回环健康检查并返回 404，webServer 会一直等到超时。
// 桌面用例全部走 127.0.0.1，显式放行回环。
if (!process.env.NO_PROXY) process.env.NO_PROXY = '127.0.0.1,localhost,::1'
if (!process.env.no_proxy) process.env.no_proxy = process.env.NO_PROXY

// IDE / Agent 宿主常注入 ELECTRON_RUN_AS_NODE=1（它自己就跑在 Electron 里）。
// 该变量会让 electron.exe 退化为 Node 解释器，`--user-data-dir`、`--remote-debugging-port`
// 等 GUI 参数被当成坏选项，报 "bad option" 后退出码 9，真实窗口用例全部无法启动。
// 桌面 e2e 必须启动真正的客户端窗口，因此在加载配置时清除它。
delete process.env.ELECTRON_RUN_AS_NODE
process.env.OPS_E2E_MOCK_BASE_URL = 'http://127.0.0.1:8297/v1'

const desktopOnly = [
  'w01-editor-special-states.spec.ts',
  'w02-compare.spec.ts',
  // DV2 十页永久视觉回归基线；Windows / Linux 各存一套快照，CI 只校验 Linux 快照。
  'visual-baseline.spec.ts',
  'agent-p0-conversation-v2.spec.ts',
  'agent-fn10-operation-directory.spec.ts',
  'agent-fn10-directory-error.spec.ts',
  'agent-fn11-today-ops-states.spec.ts',
  'agent-p1-fn02-pending.spec.ts',
  'agent-p1-fn05-goal-evidence.spec.ts',
  'agent-p1-fn06-capabilities.spec.ts',
  'agent-p1-ix11-onboarding.spec.ts',
  'agent-p1-ix09-palette.spec.ts',
  'agent-p1-ix04-selection.spec.ts',
  'agent-p1-ui09-statusbar.spec.ts',
  'agent-p0-ot02-a11y.spec.ts',
  'agent-p0-ot01-perf.spec.ts',
  'agent-p0-ix01-context.spec.ts',
  'agent-p0-ix02-commands.spec.ts',
  'agent-p0-ix03-skills.spec.ts',
  'agent-p0-ix10-attachments.spec.ts',
  'agent-p0-fn03-timeline.spec.ts',
  'agent-p0-fn04-review.spec.ts',
  'agent-p0-fn01-list.spec.ts',
  'agent-p0-br10-settings.spec.ts',
  'cx01-task-list-desktop.spec.ts',
  'cx13-comment-inbox.spec.ts',
  'i3-comment-clusters.spec.ts',
  'i5-peer-compare.spec.ts',
  'i6-followers.spec.ts',
  'i7-conversion.spec.ts',
  'a3-capability-gaps.spec.ts',
  'a6-agent-roles.spec.ts',
  'ref41-governance-ui.spec.ts',
  'ref41-c-permissions.spec.ts',
  'a8-agent-cost.spec.ts',
  'a1-a2-agent-trust.spec.ts',
  'a7-workflow.spec.ts',
  'c1-panel-review.spec.ts',
  'c2-cover-copy.spec.ts',
  'c3-office-export.spec.ts',
  'i2-benchmark-decompose.spec.ts',
  'cx13-account-timezone-desktop.spec.ts',
  'cx13-standards.spec.ts',
  'p10-profile-tab-states.spec.ts',
  's02-ai-models.spec.ts',
  // AI-31（W9 L8）：AI 接入简化主流程回归（裁决 A：仅追加本文件到 desktopOnly 白名单）。
  'ai-access-simplify.spec.ts',
  's03-writing-style.spec.ts',
  's04-usage-report.spec.ts',
  's04-data-export.spec.ts',
  's04-hot-sources.spec.ts',
  's04t02-quality-verdict-owner.spec.ts',
  's04t06-trash-purge-reauth.spec.ts',
  's04t04-prompt-template-cas.spec.ts',
  's04t07-admin-user-patch-guard.spec.ts',
  'cx12-skeleton-reference.spec.ts',
  'cx18-benchmark.spec.ts',
  'cx11-writing-basis.spec.ts',
  'cx07-author-heading.spec.ts',
  'cx07-desktop-theme.spec.ts',
  'cx08-visual-dna.spec.ts',
  'cx03-section-evidence-desktop.spec.ts',
  'cx02-desktop-build-panel.spec.ts',
  'session-failure.spec.ts',
  'qa26-b1-endform-desktop.spec.ts',
  'qa26-b6-profile-positioning-desktop.spec.ts',
  'gate03-default-tiering-desktop.spec.ts',
  'desktop-images-restoration.spec.ts',
  'desktop-creative-ui.spec.ts',
  'desktop-quick-collect.spec.ts',
  'desktop-agent-account-model.spec.ts',
  'desktop-editor-restoration.spec.ts',
  'desktop-dashboard-restoration.spec.ts',
  'p05-calendar.spec.ts',
  'desktop-ops-restoration.spec.ts',
  'desktop-agent-restoration.spec.ts',
  'desktop-materials-restoration.spec.ts',
  'desktop-review-restoration.spec.ts',
  'd02-video-review.spec.ts',
  'd122-preferences-electron.spec.ts',
  'desktop-toutiao-stats.spec.ts',
  'desktop-creative-restoration.spec.ts',
  'platform-sync-echo.spec.ts',
  'd126-unified-settings.spec.ts',
  'd126-settings-electron.spec.ts',
  's04-tool-catalog.spec.ts',
  'g8-system-electron.spec.ts',
  'd131-platform-login-entry.spec.ts',
  'd132-current-account-settings.spec.ts',
  'd133-platform-account-sync-ui.spec.ts',
  'd148-platform-metrics-refresh-resume-ui.spec.ts',
  'platform-sync-details.spec.ts',
  'pb12-platform-partial-coverage.spec.ts',
  'st08-sensitive-word-undo.spec.ts',
  'toutiao-preview.spec.ts',
  'toutiao-ui.spec.ts',
  // OPT-W05：新建作品流桌面防回归（原 Web nw-p0..p5 的核心断言浓缩）。
  'nw-create-work-desktop.spec.ts',
  'p02c-cold-start-desktop.spec.ts',
  'w00-work-overview-desktop.spec.ts',
  // DV2-46 主窗线 P06/P07/P09/P11 生产状态与字段闭环。
  'p06-materials-production.spec.ts',
  'p07-p11-p09-production-states.spec.ts',
  // DV2-81：AUDIT 附录 D 四页专项（W03 / W05 / W06 / P12）。
  'w03-w05-w06-p12-work-surfaces.spec.ts',
  // DV2-89：W04 发布前检查专项（优先级汇总 / 通过项分段 / 失败重试 / 重新检查）。
  'w04-pre-publish-check.spec.ts',
  // DV2-90：N01–N04 原生页交互（离线重试 / 侧边栏两态 / 配对弹窗 / 桥诊断）。
  'n01-n04-native-pages.spec.ts',
]

const sharedScenarios = [
  'plugins-settings.spec.ts',
  'agent-workbench.spec.ts',
  'agent-workbench-aw08.spec.ts',
  'agent-workbench-aw12-layout.spec.ts',
  'computer-command-card.spec.ts',
  'agent-documents.spec.ts',
  'agent-events.spec.ts',
  'agent-goals.spec.ts',
  'agent-modes.spec.ts',
  'agent-memory-override.spec.ts',
  'agent-plans-questions.spec.ts',
  'agent-routines.spec.ts',
  'e03-account-role-menu.spec.ts',
  'd122-ui-layout.spec.ts',
  'd123-ui-alignment.spec.ts',
  'skills-boundaries.spec.ts',
  // OPT-W05：技能库 CRUD/完整性/并发/回执，按桌面设置窗形态迁入。
  'skills.spec.ts',
  'skills-completion.spec.ts',
  'skills-concurrency.spec.ts',
  'skills-history.spec.ts',
  'toutiao-completion.spec.ts',
  'sec-rr7-navigation.spec.ts',
  'sec-tiptap3-bubble-menu.spec.ts',
  // UINT-W2 接线：B-07 模板库、B-03 正式下载旅程、B-04 手工卡片预览接构建。
  'tpl-library.spec.ts',
  'cx19-formal-download-journey.spec.ts',
  'ub04-manual-cards-build.spec.ts',
  // UINT-W4 接线：B-10 受限例行任务、B-12 排版模板、B-14 多形态转换、B-16 指标单位 count。
  'b10-restricted-routines.spec.ts',
  'b12-layout-templates.spec.ts',
  'b14-content-conversion.spec.ts',
  'b16-metric-unit.spec.ts',
  // UINT-W6 接线：D-05 视频形态跨平台派生面板。
  'd05-video-derive.spec.ts',
  // W9：B-06 多角色共享导出旅程、D-01 视频资产面板本地旅程。
  'b06-conversation-share.spec.ts',
  'd01-video-assets.spec.ts',
]

// 与 server/internal/app/agent_workbench.go 的 agentWorkbenchFeatureNames（29 项）逐项核对：
// 下列白名单在 E2E API 进程中开启；未列出的默认关特性保持关闭。
// 13 项默认开 + 既有 E2E 场景所需 + UINT-W4/W5 新增的 content_conversion /
// external_provider_sync + conversation_share（B-06）。
// agent_routines：b10-restricted-routines 是「flag 关闭 → 409」红线守卫，主服务白名单保持关闭；
// voice_dictation / voice_realtime / computer_use 无对应 E2E 场景，保持默认关。
const apiFeatures = 'workbench_ui,conversation_organize,context_refs,skill_requests,artifacts,run_control,event_resume,plans,goals,routines,document_parse,chrome_connect,browser_workspace,plugin_mcp,personal_memories,operations_directory,side_chat,subagents,today_ops,agent_roles,workflow_templates,device_connector,conversation_share,content_conversion,external_provider_sync'

export default defineConfig({
  outputDir: '../.playwright-results/desktop-renderer',
  // 桌面 renderer 只加载自己的用例目录，不再借用 Web 用例目录。
  testDir: './e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: '../.playwright-results/desktop-renderer-report' }]],
  use: { baseURL: 'http://127.0.0.1:5287', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    {
      name: 'desktop-renderer',
      testMatch: desktopOnly,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } },
    },
    {
      name: 'desktop-renderer-shared-scenarios',
      testMatch: sharedScenarios,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } },
    },
    {
      name: 'desktop-windows-electron',
      testMatch: [
        'agent-workbench-ai27-workview.spec.ts',
        'agent-workbench-aw05-electron.spec.ts',
        'agent-ot04-observability.spec.ts',
        'inbrowse-real-electron.spec.ts',
        'browser-pane-real-electron.spec.ts',
        'agent-br09-background-tab.spec.ts',
        'agent-fn12-side-chat.spec.ts',
        'agent-tl05-external-tools.spec.ts',
        'agent-tl06-subagents.spec.ts',
        'agent-fn11-today-ops.spec.ts',
        'e03-add-menu-electron.spec.ts',
        'agent-p1-br08-control.spec.ts',
        'plugins-settings.spec.ts',
        'd131-platform-login-electron.spec.ts',
        'desktop-window-drag.spec.ts', 'desktop-window-zoom.spec.ts', 'platform-intents-real-electron.local.spec.ts',
        'skills-electron.spec.ts', 'toutiao-electron.spec.ts',
        'cx13-account-analysis.spec.ts', 'cx01-render-check.spec.ts', 'cx01-shared-fixtures.spec.ts',
        'cx02-rendering-experiment-electron.spec.ts',
        'cx11-title-diagnosis.spec.ts',
        'cx11-topic-diagnosis.spec.ts',
        'i4-topic-score.spec.ts',
        'skills-procedure.spec.ts',
        'feishu-bot.spec.ts',
        'job-runs.spec.ts',
        'parser-diagnostics.spec.ts',
        'cx13-topic-stock-desktop.spec.ts',
        'cx09-visual-plan.spec.ts',
        'cx09-cards-build.spec.ts',
        'cx16-form-orchestration.spec.ts',
        'tpl-switch.spec.ts',
        'cx11-paste-image-desktop.spec.ts',
        'g4-image-upload-desktop.spec.ts',
        'g2-image-library-electron.spec.ts',
        'g2-workspace-switch-electron.spec.ts',
        'g1-setup.spec.ts',
        'g1-public-preview-electron.spec.ts',
        'g7-action-card-desktop.spec.ts',
        'cx10-cover-build-desktop.spec.ts',
        'c3-office-export-electron.spec.ts',
        'cx13-publish-ledger.spec.ts',
        'cx13-review-multitime.spec.ts',
        'g6-attribution-sample.spec.ts',
        'g6-followers-sync.spec.ts',
        'g6-review-import-quality.spec.ts',
        'g8-export-electron.spec.ts',
        'g8-notifications-electron.spec.ts',
        'g8-settings-gaps.spec.ts',
        'qa26-trash-error-desktop.spec.ts',
        'g8-empty-create.spec.ts',
        'g4-works-list-electron.spec.ts',
        'g4-08-summary.spec.ts',
        'opt36-work-tags.spec.ts',
        'opt38.spec.ts',
        'cx18-benchmark-electron.spec.ts',
        'p1-publish-manifest-desktop.spec.ts',
        'p2-publish-task-board-desktop.spec.ts',
        'p3-publish-readback-desktop.spec.ts',
        'p4-publish-capability-desktop.spec.ts',
        'p5-publish-health-desktop.spec.ts',
        'p6-publish-manual-desktop.spec.ts',
        'p7-publish-patrol-desktop.spec.ts',
        'i1-benchmark-monitor-desktop.spec.ts',
        'i1-a5-benchmark-observe-desktop.spec.ts',
        'ref41-electron-gates.spec.ts',
        'device-settings.spec.ts',
        'device-workspace.spec.ts',
        'device-ai-loop.spec.ts',
        'device-redline.spec.ts',
        // W7（B-02/B-13 收口补齐）：真实 Electron 端隐私 WARN 回执 + manifest/evidence.csv 专用用例。
        'b13-desktop-privacy-warn-receipt.spec.ts',
        // TP-E01：三平台打通桌面 E2E 专属用例（owner 授权补入白名单）。
        'tp-three-platforms-publish.spec.ts',
      ],
      use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 1000 } },
    },
  ],
  webServer: [
    {
      command: 'go run ./cmd/ops-e2e',
      cwd: '../server',
      url: 'http://127.0.0.1:8287/healthz',
      env: {
        OPS_AGENT_WORKBENCH_FEATURES: apiFeatures,
        OPS_DOCUMENT_PARSER_SOCKETS: process.env.OPS_DOCUMENT_PARSER_SOCKETS ?? '',
        OPS_E2E_LISTEN: '127.0.0.1:8287',
        OPS_E2E_MOCK_LISTEN: '127.0.0.1:8297',
        OPS_E2E_DESKTOP_AI_ENABLED: '1',
        // REF41 I1-A5：桌面 claim/公开页采集需要服务端平台能力开关；仅测试进程。
        OPS_E2E_PLATFORM_ENABLED: '1',
        // UINT-W2 接线：B-02/B-03 正式下载门禁开关（cx_formal_downloads，仅测试进程开启）。
        OPS_CX_FORMAL_DOWNLOADS: '1',
      },
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: 'pnpm dev --host 127.0.0.1 --port 5287 --strictPort',
      cwd: '.',
      url: 'http://127.0.0.1:5287',
      env: { OPS_API_TARGET: 'http://127.0.0.1:8287' },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
})
