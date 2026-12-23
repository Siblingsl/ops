# W17-E03（O11，代码/测试；owner 批准 E-03=A）报告

- 日期：2026-12-23
- 范围：桌面 `/agent` AddMenu 渲染「例行任务」入口；执行角色选择收敛到账户菜单；复核并修复 CF-P2-DOC-DRV-01（真实 Electron 中 `/agent` AddMenu 浮层不弹出/不稳定）。
- 边界：未修改 `docs/04/05/06/08/16/23/28/35/44/46/90` 等共享文档；未执行 `git add` / `commit` / `push`；未删除/跳过/放宽既有 HC 与单测；未新增批量执行、一键确认或外部写入处理器；B-10 只读/提案红线保持不变。

## 1. 入口与角色切换行为

### 1.1 例行任务入口（AddMenu）

- 入口渲染严格由后端 feature `routines` 真实为 `true` 驱动：`Agent.tsx` 中 `routinesEnabled = bootstrapData?.features?.routines === true`，经 `AgentComposer` 透传 `AddMenu` 的 `routinesEnabled`；开关默认关时不渲染「例行任务」项，不伪造可用状态。
- AddMenu 触发按钮 testid `desktop-agent-add-menu-trigger`，浮层列表 testid `desktop-agent-add-menu-list`；菜单项 `例行任务`（`id: 'routine'`）。
- 既有 `agent_routines` 受限例行任务面板的 B-10 红线未改动：本切片未触碰受限面板、未引入批量/外部写入。

### 1.2 账户菜单角色切换（选项 A）

- 执行角色（AgentRole）选择从 AI 对话页设置对话框之外，收敛到桌面用户菜单（账户菜单）：`renderer/layout/ShellChrome.tsx` 的 `UserMenu` 弹窗内新增「执行角色」区。
- 出现条件：`agent_roles` feature 显式开启 **且** 角色列表非空；关闭或无角色时该区不渲染。
- 数据源复用既有接口 `GET /agent-roles`（React Query 键 `['agent-roles']`，与对话页共享缓存）；权限沿用既有规则：观察者（`canWrite === false`）选择器禁用，不伪造可编辑态；加载中禁用。
- 选择状态在账户菜单与 AI 对话页之间共享（会话内存态，按用户/工作区隔离；切换身份/工作区回到默认「无角色」）。`Agent.tsx` 发送载荷仍由 `agent_roles` 开关 + 已选角色双重守卫，沿用既有契约。
- 非桌面形态的对话设置对话框内角色选择器保持原样，未删除。

## 2. 实际改动清单（文件 / 精确符号）

| 文件 | 改动 |
| --- | --- |
| `renderer/lib/agent-role-selection.ts`（新增） | 跨菜单/页面共享的执行角色选择：内存态按 `userId:workspaceId` 隔离；`getSelectedAgentRoleID` / `setSelectedAgentRoleID` / `useAgentRoleSelection`；变更事件 `ops:agent-role-changed`。不做任何写操作。 |
| `renderer/pages/Agent.tsx` | 引入 `useAgentRoleSelection`；`selectedRoleID` 由本地 `useState('')` 改为共享 hook；其余角色请求/发送载荷/设置对话框接线不变。 |
| `renderer/layout/ShellChrome.tsx` | `UserMenu` 内新增执行角色选择区：`useAgentBootstrap` 读 `agent_roles`、`useQuery` 拉 `/agent-roles`、`useCanWrite` 守卫；`Select` 选项含「默认（无角色）」；`disabled={!canWrite \|\| rolesQuery.isLoading}`。 |
| `renderer/pages/agent/AddMenu.tsx` | 浮层稳健性修复：触发按钮进入禁用态时收起浮层；新增滚动（capture，推迟一帧挂载）/ 窗口缩放收起；清理时移除全部监听；保留既有外部点击与 Escape 关闭；保留按钮/列表 testid 与 `aria-haspopup`/`aria-expanded`。 |
| `renderer/styles/desktop-creative.css` | 账户菜单角色区样式 `.desktop-user-role-section` / `-label` / `-select`（仅 `data-presentation=ops-creative-desktop`）。 |
| `renderer/playwright.config.ts` | 注册两条新定向用例：`e03-account-role-menu.spec.ts`（sharedScenarios）、`e03-add-menu-electron.spec.ts`（desktop-windows-electron）。 |
| `renderer/e2e/e03-account-role-menu.spec.ts`（新增） | 定向 E2E：账户菜单角色区可见可选、选择重开菜单保持；AddMenu 列表弹出、「例行任务」可达、Escape 关闭。 |
| `renderer/e2e/e03-add-menu-electron.spec.ts`（新增） | 真实 Electron 定向复核：真实窗口内 AddMenu 触发按钮弹出列表、「例行任务」可达、点击外部与 Escape 关闭；teardown 先 `app.exit(0)` 再 `close()`（与既有真实 Electron 用例同口径）。 |
| `renderer/tests/e03-account-role-menu.test.mjs`（新增） | 5 个静态守卫用例：例行任务入口开关条件渲染、角色选择共享/接口、观察者禁用且无批量文案、共享模块隔离、AddMenu 收起逻辑与 testid。 |

## 3. CF-P2-DOC-DRV-01 复核结论

### 3.1 静态复核

- 触发按钮/列表 testid 齐备；浮层为内联绝对定位（向上展开），与既有模型菜单同一模式；祖先 `.desktop-agent-workspace-main` 等虽有 `overflow-hidden`，但列表向上展开于输入台上方可见区，既有真实 Electron 用例 `agent-fn11-today-ops.spec.ts` 已在真实窗口验证该模式不被裁剪。
- 复核发现并补齐的稳健性缺口：
  1. 滚动/缩放后浮层未自动收起，可能残留脱离原位的不可点菜单；
  2. 触发按钮禁用态（开始发送/附件达上限等）时浮层不主动关闭；
  3. 原实现只挂外部点击与 Escape，缺少与既有 `DropdownButton` 一致的滚动（推迟一帧防同帧误杀）/ 缩放关闭。
- 本轮未把浮层改为 portal：现有内联定位在真实 Electron 与 Chromium 两条链路实测均可弹出，无裁剪证据；改动保持最小完整。

### 3.2 真实 Electron 实测

- 真实 Electron 启动可行（既有 `desktop-window-drag.spec.ts` 冒烟：Electron 主进程 + 业务窗口拉起，capabilities 200）。
- 新增 `e03-add-menu-electron.spec.ts` 在 `desktop-windows-electron` 项目实跑通过：真实窗口内定位欢迎态标题 → 点 `desktop-agent-add-menu-trigger` → 列表 `desktop-agent-add-menu-list` 可见 →「例行任务」菜单项可达 → 点击浮层外区域关闭 → 再次打开 → Escape 关闭。
- 结论：CF-P2-DOC-DRV-01 复现路径（触发点击后列表未弹出）在当前实现 + 本轮稳健性修复后**未复现**；浮层在真实 Electron 窗口可弹出、可达、可关闭。

## 4. 验证记录（实跑命令 / 退出码 / 耗时）

工作目录：`F:\code\project\OPS`；命令除注明外均在 `renderer/` 下执行。

| # | 命令 | 退出码 | 耗时 | 结果 | 日志 |
| --- | --- | --- | --- | --- | --- |
| 1 | `pnpm typecheck`（`tsc -b --noEmit`） | 0 | 约 1–2 分钟 | 通过，无类型错误 | 见本目录终端记录（无独立日志文件） |
| 2 | `pnpm test:unit`（`node --test tests/*.test.mjs`） | 0 | 全量 523 用例：523 通过 / 0 失败 | 含本切片 5 个守卫用例全部通过 | 见终端记录 |
| 3 | 定向单测：`node --test tests/e03-account-role-menu.test.mjs` | 0 | < 1s | 5/5 通过 | 见终端记录 |
| 4 | `pnpm build`（`tsc -b && vite build`） | 0 | 1m36s（vite `✓ built in 1m 36s`） | 产物分包正常，无编译错误 | 见终端记录 |
| 5 | `npx playwright test e03-account-role-menu.spec.ts --project=desktop-renderer-shared-scenarios` | 0 | 用例 8.9s，整体 1.3m | 1 passed（账户菜单角色选择 + AddMenu 例行任务入口 + Escape 关闭） | `w17/e03/e2e-run.log` |
| 6 | `npx playwright test e03-add-menu-electron.spec.ts --project=desktop-windows-electron` | 0 | 用例 5.4s，整体 48.0s | 1 passed（真实 Electron 浮层弹出/可达/外部点击/Escape 关闭） | `w17/e03/e2e-electron-run.log` |
| 7 | 冒烟：`npx playwright test desktop-window-drag.spec.ts --project=desktop-windows-electron` | 0 | — | 1 skipped（原生拖动断言在本机跳过）；Electron 主进程与业务窗口成功拉起，capabilities 200 | `w17/e03/electron-smoke.log` |

E2E 产物（截图 / trace）：`.playwright-results/desktop-renderer/e03-add-menu-electron-*`、`.playwright-results/desktop-renderer/e03-account-role-menu-*`（trace.zip 内含 DOM 快照与动作序列）。

## 5. 已知失败与未验项

### 5.1 未由本切片引入的既有失败

- 本轮全量单测复跑结果为 523 通过 / 0 失败；先前工作树中出现过的 G-02 结构守卫失败，归因于其他并行切片的未提交服务端 WIP（迁移/flag/路由快照常量未同步），与本切片改动类别（renderer 组件、样式、E2E、守卫）无关。本切片未删除、跳过或放宽该守卫。

### 5.2 未验项 / 剩余风险

| 项 | 说明 |
| --- | --- |
| 观察者角色在真实 Electron 窗口的禁用态视觉 | E2E 以注册用户（非 viewer）跑通；`disabled` 规则由静态守卫与既有 `useCanWrite` 保证，未构造 viewer 账号做窗口级视觉断言。 |
| 角色选择跨对话/刷新持久化 | 共享态为会话内存，不写入服务端；刷新后回到默认「无角色」，与改造前对话页本地态口径一致。如需跨会话默认角色，须另行立项走用户偏好接口。 |
| 全量桌面 E2E 套件（5287/8287/8297） | 本轮仅跑本切片两条定向用例 + 一条 Electron 冒烟；全量套件未在本轮重跑。 |
| 角色管理后台（`/settings/agent`） | 既有角色增删改/启停逻辑未改动；本切片只复用其只读列表与选择。 |
| 真实 Electron 打包产物 | 本轮使用本地 `.build/main.js` + 开发渲染服务；打包/安装包链路未在本切片验证。 |

## 6. 红线核对

- 未新增「全部执行 / 全部确认 / 全部入库 / 批量执行 / 一键确认」等按钮或接口；账户菜单角色选择仅提交 `role_id` 选择，不触发外部平台写入。
- 例行任务相关面板仍为只读/提案口径；定时任务外部写入限制未放宽。
- 未修改共享文档；证据记录仅落在本目录 `w17/e03/`。
