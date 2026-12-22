# W15-A：BE-03 路由权限清单漂移逐条评审与收口

- 任务：W15-A / BE-03 路由权限清单漂移逐条评审与收口
- 基线 HEAD：`953628a6`（main）
- 评审范围：`scripts/check-route-permissions.mjs --check` 报出的 652 → 677、新增 25、移除 0 的全部路由
- 对照依据：`docs/06-数据与技术架构.md`、`docs/45-安卓与iOS设备连接器开发文档.md` §5.1/§5.2/§838、同类 computer/browser 路由与既有 `docs/acceptance/route-permissions.json` 先例
- 红线遵守：未 `git add/commit/push`；未改 docs/08、docs/46、docs/28、.gitignore、AGENTS.md、受保护测试、需求.txt、debug.log、desktop 锁文件或 owner/外部资源项；工作树中他人遗留改动（`.gitignore`、`AGENTS.md`、`agent_run_test.go`、`e19_goal_budget_concurrency_test.go`、`debug.log`、`需求.txt`、test-results）一律未触碰。

## 1. 运行命令与原始结果

| 命令 | 结果 |
|---|---|
| `node scripts/check-route-permissions.mjs --check`（写入前） | exit 1；`BE-03 路由数变化：清单 652 → 现取 677` |
| `node docs/42-evidence/RC-21/2026-12-22/w14/w14_d_route_diff.mjs` | 新增 25、移除 0（清单见 §3） |
| `node scripts/check-route-permissions.mjs --write` | exit 0；`written 677 routes → docs\acceptance\route-permissions.json` |
| `node scripts/check-route-permissions.mjs --check`（写入后复核） | exit 0；`BE-03 清单核对通过：677 条路由，可疑项 no_guard=405 no_ws=333 no_audit=520 未找到=0` |

> 静态扫描口径：`no_guard_detected / no_workspace_filter_detected / no_audit_detected` 是**文本未命中**，不等于越权；须逐条人工复核（与 `be03-permission-matrix.mjs` 头注语义一致）。

## 2. 分类口径

- **A 已正确受保护**：handler 体内可直接命中扫描列守卫/归属，且角色、workspace、审计结论与设计一致。
- **B 需要补充守卫/workspace/审计（真实缺口）**：实现与设计 §838 或同类先例存在实际隔离/归属差距，已按最小修复处理并补定向测试。
- **C 工具静态规则需豁免但实现已安全**：真实保护由 helper 函数、非扫描名单守卫（`deviceGuard`/`deviceCommandGuard`/`requireDeviceFeature`/桌面证明封装）、内部事务函数承担；静态扫描不可见，但人工复核确认安全。

## 3. 25 条逐项评审

证据列格式：`文件:行号`。文件前缀 `server/internal/app/`。

| # | 方法 | 路径 | handler | 守卫 / 角色 | workspace 过滤 | 审计 | 分类 | 证据与结论 |
|---|---|---|---|---|---|---|---|---|
| 1 | POST | `/desktop/device-connectors/sync` | `handleDesktopDeviceConnectorSync` | 桌面证明（`deviceConnectorProofDevice` → `desktopReadAndVerifyProof`）；`ident` 非空 | SQL `workspace_id=$1 AND user_id=$2 AND desktop_device_id=$3` | `s.audit(DeviceAuditSync)` | C | `device_connector_sync.go:117,122,160,205,242`。证明在一层 helper 内，静态规则不可见；实现含身份、ws/user、审计。 |
| 2 | GET | `/agent/devices` | `handleListAgentDevices` | `ident` 非空；设计允许 viewer 只读本人（§639） | SQL `workspace_id=$1 AND user_id=$2` | 只读列表，不要求审计 | C | `agent_device_capabilities.go:49-55`。无角色闸门是设计口径；ws/user 过滤在 SQL。 |
| 3 | GET | `/agent/device/capabilities` | `handleDeviceCapabilities` | `deviceGuard`（代访问/viewer 403）；feature 投影 | 快照读取 `id.WorkspaceID, id.UserID` | 只读，不要求审计 | C | `agent_device_capabilities.go:139,141,146,165`。`deviceGuard` 不在扫描名单。 |
| 4 | POST | `/agent/conversations/{id}/device-grants` | `handleCreateDeviceGrant` | `requireDeviceFeature` + `deviceGuard` | 会话归属 `id=$1 AND workspace_id=$2 AND user_id=$3`；设备归属 `d.id=$1 AND d.workspace_id=$2 AND d.user_id=$3` | `auditTx(DeviceAuditGrantCreate)` | C | `device_connector_grants.go:144,147,151,196,228,306`。审计在内部事务函数；守卫为非扫描名单。 |
| 5 | GET | `/agent/conversations/{id}/device-grants` | `handleListDeviceGrants` | `requireDeviceFeature` + `deviceGuard` | SQL `g.conversation_id=$1 AND g.user_id=$2 AND g.workspace_id=$3` | 只读，不要求审计 | C | `device_connector_grants.go:334,336,339,360`。 |
| 6 | GET | `/agent/conversations/{id}/device-target-requests` | `handleListDeviceTargetRequests` | `requireDeviceFeature` + `deviceGuard` | SQL `conversation_id=$1 AND user_id=$2 AND workspace_id=$3` | 只读，不要求审计 | C | `device_connector_grants.go:585,587,590,618`。 |
| 7 | POST | `/agent/device-target-requests/{id}/dismiss` | `handleDismissDeviceTargetRequest` | `requireDeviceFeature` + `deviceGuard` | SQL `id=$1 AND user_id=$2 AND workspace_id=$3` | 设计 §841 审计事件清单不含 dismiss，不写审计 | C | `device_connector_grants.go:637,639,642,661`。缺审计属设计豁免，非缺口。 |
| 8 | DELETE | `/agent/device-grants/{id}` | `handleRevokeDeviceGrant` | `requireDeviceFeature` + `deviceGuard` | `revokeDeviceGrant` SQL `id=$1 AND user_id=$2 AND workspace_id=$3` | `s.audit(DeviceAuditGrantRevoke)` | C | `device_connector_grants.go:437,439,442,389,834`。审计在复用函数内。 |
| 9 | POST | `/agent/device-grants/{id}/handoff` | `handleHandoffDeviceGrant` | `requireDeviceFeature` + `deviceGuard` | 同上 `revokeDeviceGrant` ws/user 过滤 | `s.audit(DeviceAuditHandoff)` | C | `device_connector_grants.go:460,462,465,416`。 |
| 10 | GET | `/agent/device-grants/pending` | `handleDesktopDeviceGrantsPending` | 桌面证明 `desktopReadAndVerifyProof` + `desktopVerifiedDevice` | SQL `d.desktop_device_id=$1 AND g.user_id=$2 AND g.workspace_id=$3` | 桌面只读对账，不要求审计 | C | `device_connector_grants.go:682,683,690,704,724`。 |
| 11 | POST | `/agent/device-grants/{id}/device-ack` | `handleDesktopDeviceGrantAck` | 桌面证明 + `desktopVerifiedDevice` | SQL `g.id=$1 AND g.user_id=$2 AND g.workspace_id=$3 AND d.desktop_device_id=$4` | 撤销分支 `s.audit(DeviceAuditGrantRevoke)` | C | `device_connector_grants.go:753,754,761,793,834`。 |
| 12 | POST | `/tools/device/devices` | `handleToolDeviceList` | 委托 `handleListAgentDevices`（同 #2） | 同 #2 | 只读，不要求审计 | C | `agent_tools_device.go:119`。 |
| 13 | POST | `/tools/device/target-requests` | `handleToolDeviceTargetRequestsCreate` | `requireDeviceFeature` + `deviceGuard`；principal 会话绑定 | 插入 `id.WorkspaceID, id.UserID`；活动租约查询原为仅按 conversation_id（**缺口，已修**） | 设计 §841 不含目标请求创建 | **B（已修复）** | `device_connector_grants.go:494,496,499,502,556-560`；查询收口 `device_connector_common.go:229`。 |
| 14 | POST | `/tools/device/handoff` | `handleToolDeviceHandoff` | `requireDeviceFeature` + `deviceGuard`；principal 会话绑定 | 活动租约查询原为仅按 conversation_id（**缺口，已修**）；撤销 `revokeDeviceGrant` 带 ws/user | `s.audit(DeviceAuditHandoff)` | **B（已修复）** | `agent_tools_device.go:125,127,130,133,149`；查询收口 `device_connector_common.go:229`。 |
| 15 | POST | `/tools/device/commands` | `handleToolDeviceCommand` | `deviceCommandGuard`；feature 由 `runDeviceCommand` 复核；**principal 必填，body 不可指定会话/run（已修）** | 活动租约查询原为仅按 conversation_id（**缺口，已修**） | 入队 `s.audit(DeviceAuditCommandQueued)`；硬禁区 `DeviceAuditHardForbidden` | **B（已修复）** | `device_connector_commands.go:266,271,334,354,188,200,419,437`。 |
| 16 | POST | `/agent/device/commands` | `confirmDeviceCommand` | `deviceCommandGuard` + `requireDeviceFeature` | 卡片 `id=$1 AND user_id=$2`；租约 `g.id=$1 AND g.workspace_id=$2 AND g.user_id=$3` | `s.audit(DeviceAuditCommandConfirmed)` | C | `device_connector_commands.go:631,636,639,606,227,739`。 |
| 17 | POST | `/agent/device/cards/{card_id}/cancel` | `cancelDeviceCard` | `deviceCommandGuard` | 卡片 `id=$1 AND user_id=$2` | 设计 §841 不含卡片取消，不写审计 | C | `device_connector_commands.go:746,751,770`。减权动作；缺审计属设计豁免。 |
| 18 | GET | `/agent/device/commands/pending` | `pendingDeviceCommands` | 桌面证明 `desktopDeviceVerified` | 命令绑定 `desktop_device_id` | 桌面只读领取列表，不要求审计 | C | `device_connector_commands.go:1253,1254`。 |
| 19 | POST | `/agent/device/commands/{id}/dispatch` | `dispatchDeviceCommand` | 桌面证明 `desktopDeviceVerified` | SQL `c.id=$1 AND d.desktop_device_id=$2`；CAS 状态校验 | 设计 §841 不含 dispatch，不写审计 | C | `device_connector_commands.go:1304,1305,1327`。 |
| 20 | POST | `/agent/device/commands/{id}/receipt` | `receiptDeviceCommand` | 桌面证明 `desktopDeviceVerified` | SQL `c.id=$1 AND d.desktop_device_id=$2` | `s.audit(DeviceAuditCommandReceipt)`（成功/失败两分支） | C | `device_connector_commands.go:1408,1409,1446,1476,1506`。 |
| 21 | GET | `/agent/device/commands` | `listDeviceCommands` | `deviceCommandGuard` | SQL `c.conversation_id=$1 AND g.workspace_id=$2 AND g.user_id=$3` | 只读，不要求审计 | C | `device_connector_commands.go:782,787,803`。 |
| 22 | GET | `/agent/device/snapshots/{id}` | `getDeviceSnapshot` | `ident` 非空 | `readDeviceSnapshot` SQL `s.id=$1 AND s.workspace_id=$2 AND s.user_id=$3` + 过期校验 | 私有读截图，不要求审计 | C | `device_connector_snapshots.go:130,131,139`；SQL `device_connector_snapshots.go:105-111`。 |
| 23 | GET | `/cx/privacy-scanner/health` | `getCXPrivacyScannerHealth` | 会话中间件组（requireSession/requireCSRF/blockViewerWrites）；viewer 及以上可读 | 无实体数据；审计 target 取当前工作区 | `s.audit(cx_privacy_scanner_health)` | C | `cx_privacy_health.go:161,163`。扫描不返回跨工作区业务正文；静态 no_guard/no_ws 属误报。 |
| 24 | POST | `/accounts/{accountId}/format-suggest` | `formatSuggest` | `requireEditor`（viewer/非 owner-editor 403） | `accountFromPath` → `account(ctx,id)` 按 `workspace_id` 归属 | AI 建议不落库（docs/06:788），不要求审计 | A | `suggest.go:121,122,125`；账号归属 `accounts.go:118-123`。 |
| 25 | POST | `/accounts/{accountId}/profile-suggest` | `profileSuggest` | `requireEditor` | 同 #24 `accountFromPath` | AI 建议不落库（docs/06:789），不要求审计 | A | `suggest.go:325,326,329`。 |

**汇总：A=2，B=3（均已修复），C=20；移除 0。**

## 4. 确认真实缺口与最小修复

### 4.1 缺口：活动租约查询未带 workspace/user 归属（#13/#14/#15）

**设计依据**：docs/45 §838「所有表带 `workspace_id`，查询必带 `workspace_id=$ AND user_id=$`；跨工作区一律 404」；同类 computer 工具链 `loadActiveComputerGrant`/`deviceGrantActiveForConversation` 口径为 `conversation_id + workspace_id + user_id (+ run_id)`。

**问题**：
- `loadActiveDeviceGrant`（命令入队路径）原 SQL 仅按 `conversation_id` 过滤活动租约；
- `deviceGrantActiveForConversation`（handoff / target-request 路径）原 SQL 仅按 `conversation_id` 过滤活动租约；
- `/tools/device/commands` 原允许 body 覆盖 `conversation_id/run_id`，principal 可选，与 computer「模型不持租约句柄、不可指定归属」口径不一致。

**最小修复**（未改表结构、未动外部契约）：
1. `loadActiveDeviceGrant` 增加 `id *identity` 入参，SQL 补 `workspace_id=$2 AND g.user_id=$3`；nil 身份返回 `errUnauthenticated`。调用方 `deviceCommandRun` 传入 `ident(ctx)`。
2. `deviceGrantActiveForConversation`（`device_connector_common.go:229`）增加 `id *identity` 入参，SQL 补 `workspace_id=$2 AND user_id=$3`；nil 身份返回 `errUnauthenticated`。调用方 `handleToolDeviceHandoff`、`createDeviceTargetRequest` 传入当前身份。
3. `handleToolDeviceCommand`：principal 必填（缺失返回 `DeviceInvalidArgs`，422）；会话/run 以服务端注入的 principal 为准，不再接受 body 覆盖；`request_id` 仍按 body/工具门解析。

**定向测试**（新文件 `server/internal/app/w15_a_device_grant_scope_test.go`，`w15_a_` 前缀，未改受保护测试）：
- `TestW15ADeviceGrantActiveScopeIsolation`：A 身份查 B 会话的活动租约，`loadActiveDeviceGrant` 与 `deviceGrantActiveForConversation` 均不命中；正向与反向对照均可命中本人租约。
- `TestW15ADeviceCommandRejectsMissingPrincipal`：缺少 agent principal 时 `/tools/device/commands` 返回 `DeviceInvalidArgs`，不能凭 body 会话归属入队。

### 4.2 评审后判定为非缺口的事项

- **dismiss / 卡片取消 / dispatch / pending 未写审计**：docs/45 §841 枚举的设备审计事件为 sync、grant_create、grant_revoke、handoff、command_queued、command_confirmed、command_receipt、hard_forbidden；上述动作不在清单内，与 computer 先例一致。
- **桌面执行端点（pending/dispatch/receipt/grants-pending/device-ack/sync）未复核 feature 闸门**：设计 §632/§637–657 明确该类端点走桌面设备证明；feature 闸门在租约创建/工具入口复核。
- **suggest 端点未写审计**：docs/06:788-789 口径「只返回建议不落库」；既有同类 AI 建议端点清单先例多为 `audit_detected=false`。
- **privacy-scanner/health 无实体 workspace 过滤**：仅返回扫描器规则健康模型，不泄露工作区业务正文；审计记录当前工作区。

## 5. 清单收口与 diff 复核

- 写入前：`--check` exit 1（652 → 677，新增 25 / 移除 0）。
- 写入：`node scripts/check-route-permissions.mjs --write`，exit 0。
- 写入后：`--check` exit 0，677 条，`handler_body_not_found=0`。
- 与备份旧清单逐条比对：
  - **新增 25 条**，与 W14 `w14_d_route_diff.mjs` 输出完全一致（清单见 §3）；
  - **移除 0 条**；
  - **既有条目事实刷新 8 条**（非本次新增路由，系旧清单相对 HEAD 源码的静态事实滞后，`--write` 按生成器口径对齐）：

| 方法 | 路径 | 旧 → 新 |
|---|---|---|
| PUT | `/accounts/{accountId}/profile` | guards `accountFromPath` → `requireEditor,accountFromPath` |
| GET | `/builds/{id}/artifacts/{artifactID}` | audit `false → true` |
| GET | `/builds/{id}/evidence.csv` | audit `false → true` |
| GET | `/builds/{id}/manifest.json` | audit `false → true` |
| POST | `/creation-templates` | guards `[] → [requireEditor]` |
| DELETE | `/creation-templates/{id}` | guards `[] → [requireEditor]` |
| PUT | `/creation-templates/{id}` | guards `[] → [requireEditor]` |
| POST | `/works/{id}/assets` | audit `false → true` |

  上述 8 条 handler 均位于本次未修改的文件（`accounts.go`、`cx_builds.go`、创作模板处理器、`uploadAsset`），与 W15-A 代码修复无因果关系；生成器全量重算时一并刷新，未手工回退（回退会使清单与源码静态事实脱节）。

## 6. 定向验证结果

| 验证项 | 命令 | 结果 |
|---|---|---|
| W15-A 新测试 | `go test ./internal/app -run 'TestW15A' -count=1` | **PASS**（2 条：`TestW15ADeviceGrantActiveScopeIsolation`、`TestW15ADeviceCommandRejectsMissingPrincipal`） |
| 设备连接器定向测试 | `go test ./internal/app -run 'TestDevice|TestDeviceConnector' -count=1` | **PASS**（含 grants/commands/sync/snapshots/迁移/目录/侧问委派等既有用例） |
| 隐私扫描定向测试 | `go test ./internal/app -run 'TestCXPrivacy' -count=1` | **PASS** |
| HC 红线测试 | `go test ./internal/app -run 'TestHC…' -count=1` | **PASS**（59.6s；HC-01~HC-31 未删除/未跳过） |
| G-02 结构守卫 | `node scripts/g02-structure-guard.mjs` | **PASS**：`baseline=3e8be0c1a6f9 routes=111->140 migrations=111->157 deltas=88 exceptions=2`，exit 0 |
| 权限清单收口 | `node scripts/check-route-permissions.mjs --check` | **PASS**，exit 0，677 条 |

### 6.1 全量 app 包测试中的未通过项（基线既有，非本次引入）

`go test ./internal/app -count=1`（8m 超时）出现：

- `TestC3CompleteWritesOfficeManifest` — 失败：`POST /builds/{id}/complete` 返回 503 `scanner_unverified`（隐私扫描覆盖 `image_metadata/image_visible_text/visible_text = not_scanned`，未达 Office 发布条件）。
- `TestC3CompleteWritesDualOfficeManifestHash` — 同上 503 `scanner_unverified`。
- `TestOPT03StatementTimeoutKeepsHealthzAvailable` — 全量运行内 8m 超时 panic；**单独复跑 PASS**（31.0s，healthz 200 持续 29 次检查），判定为全量累积超时/环境抖动，非功能失败。

两条 C3 用例在隔离复跑中同样 503；其链路（Office 导出/隐私扫描校验）不在本次改动文件内，工作树对应生产源码等于 HEAD 基线，属基线既有环境性失败，留待后续 owner 排隐私扫描覆盖条件。未删除/未跳过/未放宽这些测试。

## 7. 未决项与风险

1. **静态扫描名单未覆盖设备域守卫**：`deviceGuard`、`deviceCommandGuard`、`requireDeviceFeature`、`deviceConnectorProofDevice` 不在 `check-route-permissions.mjs` 的 `GUARD_PATTERNS` 内；对应 20 条 C 路由在清单中仍带 `no_guard_detected` 等静态标记。本次按工具语义保留标记；是否扩展扫描名单属工具增强项，未在 W15-A 内改。
2. **be03 旧版矩阵脚本漂移（既有）**：`node scripts/be03-permission-matrix.mjs --check` 仍报大量新增/移除路由漂移（该脚本只解析 `server.go`，其提交清单已长期滞后）。本次未重生成该产物，避免越权扩大改动；如需收口另立任务。
3. **真实模型 / 真机 / 外部平台未验证**：本次验证限于本地 Go 测试与静态守卫；设备真机闭环、真实模型改写质量、真实账号旅程按 docs/45 遗留项继续待验。
4. **C3 Office 清单两条基线失败**：见 §6.1，需在隐私扫描覆盖达标环境复核；不在 W15-A 修复范围。

## 8. 修改文件清单（绝对路径）

代码（本次最小修复）：
- `F:\code\project\OPS\server\internal\app\device_connector_commands.go`（`loadActiveDeviceGrant` 补 ws/user；`handleToolDeviceCommand` principal 必填；调用方传身份）
- `F:\code\project\OPS\server\internal\app\device_connector_common.go`（`deviceGrantActiveForConversation` 补 ws/user）
- `F:\code\project\OPS\server\internal\app\agent_tools_device.go`（handoff 调用传身份）
- `F:\code\project\OPS\server\internal\app\device_connector_grants.go`（target-request 调用传身份）
- `F:\code\project\OPS\server\internal\app\w15_a_device_grant_scope_test.go`（**新增**，W15-A 定向测试）

清单产物：
- `F:\code\project\OPS\docs\acceptance\route-permissions.json`（`--write` 全量重算：652 → 677；新增 25、移除 0、既有事实刷新 8，见 §5）

未提交：按要求未执行 `git add/commit/push`。
