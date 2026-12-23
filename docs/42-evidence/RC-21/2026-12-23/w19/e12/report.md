# W19 E-12（RC-22 解冻）证据报告 — Windows UIA / 窗口截图：本地可做部分与测试

- 日期：2026-12-23
- 任务：W19 E-12（docs/46 §46.5 缺口清单；RC-22 已由 D-252 解冻，可先做本地可验证部分）
- 范围：桌面 worker 窗口枚举的失败 / 降级与脱敏边界、权限守卫负例测试；不触碰用户真实桌面数据，不执行高风险操作。
- 工作树：`F:\code\project\OPS`；未 commit / 未 push；未改 `shared/`、未改 `docs/46`、未动受保护未提交文件。

## 1. 现状复核（开工前）

已读规格与现有实现：

- `docs/46-未完成功能实施总规划与并行任务拆解-2026-12-21.md` §46.5 E-12（UE-12-1 复核清单；UE-12-2 窗口截图 + 脱敏 + 不落公开目录；UE-12-3 UIA 真 GUI 主链路 + 模型/渲染器通道；UE-12-4 开关/配额/审计/红线守卫测试，默认关，viewer/代访问 403）。
- `docs/90-决策与变更记录.md` D-252：RC-22 解冻，先做本地可验证部分；真 GUI 旅程缺物理设备/人工现场环境时如实阻塞，不伪造真机验收。
- 现有代码：
  - 桌面 worker：`desktop/src/computer-worker/`（contract / capture / redaction / policy / scope / native / observe / tree / resolve / index）。
  - 桌面 IPC / 授权：`desktop/src/ipc/computer.ts`、`computer-worker-host.ts`、`computer-authorizations.ts`、`computer-command-executor.ts`。
  - 服务端：`server/internal/app/agent_computer.go`、`agent_computer_commands.go`、`computer_contract.go`、`agent_computer_errors.go`。

复核结论：服务端租约生命周期、前台互斥、generation CAS、设备确认闭环、硬禁区、跨用户隔离、viewer 403、功能开关默认关等可达负例，既有 W17/W17C02/W17C07 等测试已覆盖；桌面截图采集准入、脱敏复核、证据出口白名单、摘要不落公开目录等既有 CF-DESK-04/05 测试已覆盖。

本次只补两处**本地可确定性验证**的缺口：
1. 窗口枚举 `listWindows` 的进程失败 / 输出非 JSON / 非数组归一 / 字段过滤 / 截断 / 硬禁区标记分支，此前只在真实 PowerShell 路径上触发，无注入式 mock 单测。
2. 代访问（AdminOverride）身份碰不到任何电脑控制路由的守卫负例（既有测试只显式覆盖 viewer 403，未覆盖代访问入口）。

## 2. 实际改动清单

### 2.1 `desktop/src/computer-worker/native.js`（最小重构，向后兼容）

- 抽出 `defaultEnumRunner(script, callback)`：保持原 PowerShell 枚举命令、参数、超时、`windowsHide`、`maxBuffer` 完全不变。
- `listWindows(runner)` 增加可选注入接缝：`runner` 仅用于无真 GUI 定向测试；缺省走 `defaultEnumRunner`，生产行为不变。
- 错误诊断兼容非 Error 对象（`err.message` 缺省时回退固定串，截断 120 字符）。
- 导出 `defaultEnumRunner` 供测试与后续复用；未新增任何对外命令、未新增截图原文出口。
- 行为不变性：进程调用失败 → `enum_failed` + `windows: []`；输出非 JSON → `enum_parse_failed` + `windows: []`；不把部分旧清单当成可用枚举结果。

### 2.2 `desktop/test/computer-worker-windows.test.cjs`（新增，注入式 mock，7 例）

覆盖（全部不触达真实 shell / 真 GUI）：

- runner 报错 → `enum_failed`，`windows` 为空，诊断保留。
- stdout 非 JSON → `enum_parse_failed`，`windows` 为空。
- 单对象（非数组）归一；缺 Id / 缺标题 / `null` 条目被过滤。
- pid 数值化；进程名截 64、标题截 120。
- 硬禁区标记：进程名 / 标题命中禁区即 `forbidden=true`，良性目标 `false`。
- 空白 stdout → 空清单，不报错。
- 枚举脚本由 worker 内部生成，不接受外部脚本；脚本内无 `Invoke-Expression`/`iex`。

### 2.3 `server/internal/app/agent_computer_override_test.go`（新增，1 例）

- `TestW17ComputerGuardAdminOverrideDenied`：登录永久超管并进入当前工作区（与 `TestAG03AdminOverrideGate` 同一入口），随后断言：
  - 创建前台租约 → 403；
  - 租约列表查询 → 403；
  - 设备确认 → 403。
- 分层事实（已在测试注释写明）：路由先经 `agentAccess`，代访问身份一律 `403 agent_disabled`，不会进入处理器内 `computerGuard`；`computerGuard` 内的 AdminOverride / viewer 分支属纵深防御，HTTP 路径不可直达。因此本用例锁定的是“代访问碰不到电脑控制路由”这一可观测契约，**未伪造** `computerGuard` 直达分支的返回码。

## 3. 验证证据（实跑命令 / 退出码 / 结果）

测试环境：Windows（ASUS 本机），Node 见各命令；Go 1.26 工具链。Go 定向测试使用**隔离 GOCACHE**（agent 工作区下 `gocache`），未再清理共享全局缓存。

### 3.1 桌面 worker（Node 内置 test runner）

| # | 命令（cwd = `desktop/`） | 退出码 | 结果 |
|---|---|---|---|
| 1 | `node --test test/computer-*.test.cjs`（基线） | 0 | 201 例：pass 194 / fail 0 / skipped 7（opt-in 真 GUI） |
| 2 | `node --test test/computer-worker-windows.test.cjs`（新增） | 0 | 7 例全部 pass，fail 0 |
| 3 | `node --test test/computer-*.test.cjs`（收尾回归） | 0 | 208 例：pass 201 / fail 0 / skipped 7（opt-in 真 GUI） |

- 日志：`baseline-computer-desktop.log`、`computer-desktop-final.log`、`computer-worker-windows` 含在最终桌面日志内。
- 跳过的 7 例为 `OPS_UIA_MANUAL=1` 才开启的真实记事本 UIA 旅程（C01/C03/C05 子集），按设计不在 CI / 本机默认环境冒充验收。

### 3.2 服务端（Go 定向测试）

| # | 命令（cwd = `server/`；`NO_PROXY=127.0.0.1,localhost,::1`） | 退出码 | 结果 |
|---|---|---|---|
| 1 | `go test ./internal/app/ -run 'TestComputer' -count=1`（基线） | 0 | `ok ops/internal/app 43.944s` |
| 2 | `go test ./internal/app/ -run 'TestW17ComputerGuardAdminOverrideDenied' -count=1 -v` | 0 | `--- PASS: TestW17ComputerGuardAdminOverrideDenied (0.27s)`；`ok ops/internal/app 17.561s` |
| 3 | `go test ./internal/app/ -run 'TestComputer|TestW17|TestA12|TestS05' -count=1`（收尾回归） | 0 | `ok ops/internal/app 44.995s` |

- 日志：`baseline-computer-go.log`、`override-guard-go.log`、`computer-go-final.log`。
- 覆盖断言：代访问下创建 / 列表 / 设备确认三条路由均 403；测试结束后还原 owner 会话，避免污染同包后续用例。

## 4. 未验证 / 阻塞项（如实标注，未伪造真机验收）

1. **真实 GUI UIA 主链路（UE-12-3 主体）**：真实记事本读控件树 / SetValue 输入 / 读回 / 前台聚焦 / 控件定位点击，需要物理 Windows 桌面与人工现场配合；本机仅以 `OPS_UIA_MANUAL` opt-in 跳过，7 例未在本次实跑通过。
2. **真实窗口截图采集（UE-12-2 真机部分）**：worker 后端 PrintWindow 抓图、前台一致性、遮挡/夹带判定的真机表现未在本次实跑；已验证的是注入式采集源下的采集准入、脱敏复核、证据白名单与不落公开目录（既有 CF-DESK-04/05 测试）。
3. **模型 / 渲染器通道接线**：按既有设计与边界测试锁定，本次**未**新增 main IPC / preload 白名单 / 服务端截图通道；渲染器与模型侧入口属 DT-04 / 后续立项，不在本解冻项范围内。
4. **物理设备 / 外部平台写入**：未连接真实外部设备；任何外部发布 / 外部写入不在本次范围，红线未变。
5. **跨端契约联调**：本次仅跑定向 Go 与桌面 worker 单测；未跑桌面 E2E 全量（`desktop/` Playwright），也未做渲染器类型构建复核（改动为 worker CJS 与服务端测试，未触达 TS 界面表面）。

## 5. 环境备注与红线遵守

- 开工时工作树已存在他人/并行会话的未提交改动（`.gitignore`、`agent_run_test.go`、`e19_goal_budget_concurrency_test.go` 及若干未跟踪文档/日志）；本次**未读取、未修改、未回退**这些文件，也未夹带其改动。
- 编译期间观察到并行会话在改 `server/internal/externaldata/parse.go`、`agent_voice.go`、`cx_build_artifacts.go` / 新增 `cx_office_structure.go`，导致 `app` 包间歇性构建失败（如 `cxValidateOfficeStructure undefined`、`recordVoiceCall undefined`）；这些均属并行 A-02 / CX 工作，**未触碰**。待其落定后，Go 定向测试在隔离 GOCACHE 下复跑通过。
- 说明：在收到协调指令前，曾执行过一次 `go clean -cache`（共享全局缓存）；此后按要求改用隔离 GOCACHE，未再清理全局缓存。
- 未在代码 / 日志 / 测试数据写入真实密钥；未执行破坏性 Git 操作；未引入“全部起草 / 全部确认 / 全部入库”类语义；未开放任何外部写入或无人值守执行。

## 6. 交付物路径

- 代码：`desktop/src/computer-worker/native.js`、`desktop/test/computer-worker-windows.test.cjs`、`server/internal/app/agent_computer_override_test.go`
- 证据目录：`docs/42-evidence/RC-21/2026-12-23/w19/e12/`（本报告 + 上述 5 份日志）
