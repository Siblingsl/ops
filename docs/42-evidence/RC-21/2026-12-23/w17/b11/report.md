# W17-B11（O15，D-237 第二阶段红线守卫与最小合规实现）证据报告

- 日期：2026-12-23
- 决策依据：D-250（owner 书面批准 B-11 草案 §2 红线修订与 Q1–Q8）、D-237 第二阶段；草案 `docs/42-evidence/B-11/second-stage-owner-review-draft.md`
- 范围口径：后端最小合规切片；**未**改 `AGENTS.md` / `docs/46` / `docs/90` / `docs/04/05/06/08` 等共享文档（W17-DOCS 并行负责）；**未**执行 `git add/commit/push`。
- 仓库：`F:\code\project\OPS`；执行环境：Windows 本地。

## 1. 最小合规实现判断

本切片只落地「显式勾选清单 + 一次性授权 + 逐项审计」的守卫骨架，不接线任何业务写入、外部发布或批量草稿入库：

- 首批动作类型白名单仅 `readonly`（查询 / 汇总 / 建议生成）；`write`/`draft`/`publish`/`export`/`create`/`update`/`delete`/`submit` 等一律 409 `grant_action_not_allowed`。
- 清单必须由调用方显式逐项给出：空清单、>20 项、重复 `item_id`、非法 UUID、空 `item_hash`、携带 `all`/`include_all`/`scope_all`/`select_all` 全量语义字段均拒绝。
- token 只存 SHA-256 哈希；明文仅在创建响应一次性返回，不落库、不写日志、不进审计表。
- 每个 apply 请求只针对清单内单项；不接受数组 / 批量参数；不提供整份清单执行接口。
- 过期 / 已撤销 / 已消费一律拒绝；跨工作区 / 跨用户（非授权人、非 owner、非超管）一律 404，不泄露存在性。
- 逐项审计：每项一条记录，独立状态 / 失败隔离；失败项不影响其余成功项；同一授权内失败项可在 TTL 内单项重试，不扩批、不续期。
- 智能体工具目录未为 B-11 新增任何批量执行工具（守卫测试断言目录不含 grant 路径 / grant 工具名）。

> 说明：apply 在本切片内只写授权台账与逐项审计，并生成只读结果摘要 digest；尚未接线真实业务只读查询/汇总/建议生成链路。该后续接线必须沿用本文件白名单与守卫，不得放开写入类动作。

## 2. 新增 / 修改文件

### 新增

| 文件 | 说明 |
| --- | --- |
| `server/internal/db/migrations/00158_agent_batch_grant.sql` | 迁移号顺延当前最大 00157；两张表：`agent_batch_grant`（授权台账）、`agent_batch_grant_item_audit`（逐项审计）；Down 带数据保护（有记录拒绝回滚），空库才可退。 |
| `server/internal/app/agent_grants.go` | 授权创建 / 撤销 / 单项 apply 处理器、校验、清单哈希、token 签发与校验、逐项审计写入、失败隔离。 |
| `server/internal/app/agent_grants_guard_test.go` | B-11 替代守卫测试（新文件，不删除 / 不跳过 / 不放宽既有 HC-01~31）。 |

### 修改

| 文件 | 说明 |
| --- | --- |
| `server/internal/app/server.go` | 鉴权分组内接入 `registerAgentGrantRoutes`（与 `registerAgentRoutineRoutes` 同构）。 |
| `server/internal/app/agent_workbench.go` | 特性名清单新增 `agent_batch_grant`；默认关（未进 `agentFeatureDefaultOn`）。 |
| `server/internal/app/agent_catalog_test.go` | HC28 路由分类清单补登 3 条授权路由。 |
| `shared/types.ts` | `AgentWorkbenchFeatureName` 联合类型补 `agent_batch_grant`。 |
| `renderer/pages/settings/Admin.tsx` | 管理页特性标签补 `agent_batch_grant`（默认关说明）。 |
| `renderer/tests/admin-feature-labels.test.mjs` | 特性总数计数 29 → 30（默认开 13 不变；默认关 16 → 17）。 |
| `renderer/tests/g02-structure-guard.test.mjs` | G-02 计数复核：迁移 157 → 158、deltas 88 → 90（路由 140 不变）。 |
| `renderer/tests/fixtures/g02-structure-baseline.json` | checkpoint 迁移 / flag 清单同步；deltas 补登记迁移 00158 与 flag `agent_batch_grant`，决策回链 D-250。 |
| `renderer/e2e/gate03-default-tiering-desktop.spec.ts` | 空 env 默认关名单补 `agent_batch_grant`；总数 29 → 30。 |
| `renderer/e2e/d126-unified-settings.spec.ts` | 全量特性名单补 `agent_batch_grant`；概览计数 13 / 29 → 13 / 30，默认关 16 → 17。 |

未触碰：`server/internal/app/agent_run_test.go`、`server/internal/app/e19_goal_budget_concurrency_test.go` 等既有受保护 / 在途文件；未删除或改写任何 HC 断言。

## 3. 数据表 / Flag / 路由

### 3.1 表 `agent_batch_grant`

- `id` uuid PK；`workspace_id` / `user_id` 外键 CASCADE。
- `action_type text` CHECK 仅 `'readonly'`。
- `item_ids uuid[]`、`item_hashes text[]`：长度 1–20、两数组长度相等、`item_ids` 无重复（`cardinality = array_length`）。
- `manifest_hash text`、`token_hash text`；`max_items int` CHECK 1–20；`ttl_minutes int` CHECK 1–15。
- `expires_at timestamptz`、`consumed_at`、`revoked_at`、`created_at`。
- 索引：`(workspace_id, user_id, created_at DESC)`。

### 3.2 表 `agent_batch_grant_item_audit`

- `id` uuid PK；`grant_id` 外键 CASCADE；`workspace_id` / `user_id` 外键。
- `item_id uuid`、`item_hash text`、`action_type text`。
- `status text` CHECK 枚举 `succeeded / failed / skipped / denied`；`error_code` ≤80；`result_digest` ≤128；`attempt smallint` CHECK 1–5。
- 索引：`(grant_id, created_at DESC)`、`(grant_id, item_id)`。

### 3.3 Flag

- 名称：`agent_batch_grant`；**默认关**。DB 特性表未登记前不开放；进程 env `OPS_AGENT_WORKBENCH_FEATURES` 显式列出同样生效（单测兼容口径，与既有特性一致）。

### 3.4 路由（鉴权分组，与既有受限例行任务同构）

| 方法 | 路径 | 职责 |
| --- | --- | --- |
| POST | `/api/v1/agent/grants` | 显式清单创建授权，返回一次性 token、清单哈希、TTL。 |
| POST | `/api/v1/agent/grants/{id}/revoke` | 授权人本人 / owner / 超管撤销未执行项。 |
| POST | `/api/v1/agent/grants/{id}/items/{itemId}/apply` | 单项执行：逐项校验 token / 过期 / 撤销 / 消费 / 清单内 / hash / 权限，写逐项审计。 |

错误码：`agent_feature_unavailable`、`validation_failed`、`grant_action_not_allowed`、`grant_revoked`、`grant_consumed`、`grant_expired`、`grant_item_not_in_list`、`grant_manifest_mismatch`、`grant_token_invalid`、`not_found`。

## 4. 守卫覆盖（`agent_grants_guard_test.go`）

| # | 守卫场景 | 用例 | 结果 |
| --- | --- | --- | --- |
| 1 | flag 关：创建 / 撤销 / 单项执行一律 409，不泄露存在性 | `TestAgentGrantFeatureFlagOff` | PASS |
| 2 | 空清单 / 全量语义字段 / 重复项 / >20 项 / 非白名单动作拒绝 | `TestAgentGrantCreateRejectsEmptyAllDuplicates` | PASS |
| 3 | 逐项审计与失败隔离：先成功者不被重复执行；未成功者不消费授权；两项记录互不合并 | `TestAgentGrantHappyPathPerItemAudit`、`TestAgentGrantFailIsolation` | PASS |
| 4 | 撤销后 apply 拒绝；重复撤销拒绝 | `TestAgentGrantRevokeRejectsApply` | PASS |
| 5 | TTL 过期后拒绝 | `TestAgentGrantExpiredRejectsApply` | PASS |
| 6 | 跨工作区 / 跨用户（同区 editor 非授权人）拒绝 404 | `TestAgentGrantCrossWorkspaceAndCrossUserReject` | PASS |
| 7 | 清单外 item 拒绝；item_hash 不符（对象状态变化）拒绝；库内清单被改动后拒绝 | `TestAgentGrantManifestMismatchAndItemNotInList` | PASS |
| 8 | 缺 token / 伪造 token 拒绝；明文 token 不落库、不进审计 | `TestAgentGrantTokenReject` | PASS |
| 9 | 授权路由路径禁词扫描（batch/bulk/all/publish/submit/send/push/export/schedule/cron/mass/apply-all 等）；授权路由数量必须为 3，不得新增整份清单执行接口 | `TestAgentGrantRoutesForbiddenWordsScan` | PASS |
| 10 | 智能体工具目录不得登记授权 / 批量执行工具 | `TestAgentGrantNoBatchToolInCatalog` | PASS |

## 5. 验证记录（命令 / 退出码 / 耗时）

环境：本地 PostgreSQL `5440`；`NO_PROXY=127.0.0.1,localhost,::1`。

| 验证项 | 命令 | 退出码 | 耗时 | 日志 |
| --- | --- | --- | --- | --- |
| B-11 授权守卫定向测试 | `go test ./internal/app/ -run 'TestAgentGrant' -v -count=1` | 0 | 11.971s（11 用例全 PASS） | `grant-guard.log` |
| HC28 目录 / 路由分类 | `go test ./internal/app/ -run 'TestHC28' -v -count=1` | 0 | 15.480s（4 用例全 PASS） | `hc28.log` |
| HC 定向（HC01–HC30） | `go test ./internal/app/ -run 'TestHC' -count=1` | 0 | 73.629s，`ok ops/internal/app`，无 `--- FAIL` | `hc-directed.log` |
| 例行任务 / 对话共享回归 | `go test ./internal/app/ -run 'TestAgentRoutine|TestConversationShare' -count=1` | 0 | 12.493s，`ok` | （会话输出，未单独落盘） |
| 迁移演练：空库 Up + 旧库升级 | `go test ./internal/db/ -run 'TestF04FreshUpDrill|TestF04LegacyUpgradeDrill' -count=1` | 0 | Fresh Up 17.84s（version=158，二次 Up 幂等 PASS）；Legacy 10.63s（version=158） | （会话输出） |
| `go vet`（app 包） | `go vet ./internal/app/` | 0 | 无输出 | `go-vet-app.log` |
| 路由权限清单 | `node scripts/check-route-permissions.mjs --check` | 0 | 677 条路由，未找到 0 | `route-permissions.log` |
| G-02 结构基线 | `node scripts/g02-structure-guard.mjs` | 0 | `PASS routes=111->140 migrations=111->158 deltas=90 exceptions=2` | `g02.log` |
| renderer 全量单测 | `pnpm test:unit` | 0 | 523 / 523 PASS，0 fail | `renderer-unit.log` |
| renderer 类型检查 | `pnpm typecheck`（`tsc -b --noEmit`） | 0 | 无报错 | `typecheck.log` |

补充说明：

- 全 server `go vet ./...` 存在 1 条既有告警：`internal/documentparse/wasm_memory_windows.go:71: possible misuse of unsafe.Pointer`。该文件本次未触碰，属基线遗留；`internal/app` 包 vet 干净。
- 新增 3 条授权路由登记在 `agent_grants.go`（与 B-10 受限例行任务路由同构，均不进入 `check-route-permissions.mjs` 的 REGISTRY_FILES 文本扫描范围）；路由总数基线 677 不变。G-02 路由快照 140 不变；新增迁移 00158 与 flag `agent_batch_grant` 已回链 D-250。

## 6. 明确未做项（不在本切片交付）

1. 未实现任何写入类动作：不新增草稿入库 / 覆盖作品 / 外部发布 / 外发提交接口；写入类未获 owner 二次批准前保持关闭。
2. 未接线真实业务只读查询 / 汇总 / 建议生成执行链路；apply 当前只落台账与只读摘要 digest。
3. 未提供整份清单执行 / 批量确认 / 批量执行接口；未新增「全部执行」按钮或对应接口（前后端均未新增）。
4. 未在智能体工具目录登记任何 B-11 批量工具；未改动既有工具注册表。
5. 未更新共享设计文档（`docs/04/05/06/08/16/23/28/46/90`、`AGENTS.md`）；特性分层文案若需落到 `docs/design/workbench-feature-tiering`，由 W17-DOCS 同步（本工单仅改必要测试 / 代码）。
6. 未执行 `git add / commit / push`；工作树中他人或在途改动保持原样，未覆盖、未回退。
7. 迁移 00158 的逐版本 Down 守卫矩阵（f04 drill 静态清单）尚未补登 158；其 Down 已按既有数据保护模板实现（有记录拒绝回滚）。是否补登矩阵条目属后续演练工单。

## 7. 已知风险与待复核

- 只读动作真实执行接线时，需复核结果摘要 digest 是否覆盖对象版本 / 快照，避免清单绑定哈希被绕过。
- token 在授权有效期内可被重复用于单项 apply（一次性体现在授权不可转让、不可扩批；非单次单次使用）。如需「单次使用即失效」，属后续红线修订，需 owner 再批准。
- E2E 桌面形态用例（gate03 / d126）计数已同步，但本轮未跑桌面 Playwright 全量；建议在桌面 CI 复核 13 开 / 17 关、共 30 项的默认口径。
