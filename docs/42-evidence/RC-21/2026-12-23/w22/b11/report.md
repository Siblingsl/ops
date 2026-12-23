# W22 B-11「只补本地确定性汇总」切片证据报告

- 基线：`main @ 1a01673b`（仓库 `F:\code\project\OPS`）
- 日期：2026-12-23（Asia/Shanghai）
- 范围：仅本地可完成；**未 commit、未 push、未 stage 任何文件**；未改 `docs/04/05/06/08/90/46`（由 Organizer 统一回写）。
- 切片目标：为现有 B-11 只读一次性授权增加 `summary`（本地确定性汇总）动作，保留现有 `readonly` 查询动作；严格保持 D-250.15 红线。

## 1. 改动文件清单

### 本次新增

| 文件 | 说明 |
| --- | --- |
| `server/internal/db/migrations/00160_agent_grant_summary_action.sql` | 迁移：`agent_batch_grant.action_type` CHECK 从 `('readonly')` 扩为 `('readonly','summary')`；expand-contract 与回滚口径写在文件头注释 |
| `server/internal/db/agent_grant_summary_migration_test.go` | 迁移专项测试：FreshUp / LegacyUpgrade（含旧 readonly 行与审计行保留）/ Down 带 summary 行拒绝 / Down 空表 / ReUp |
| `server/internal/app/agent_grant_summary_test.go` | 后端 B-11 专项测试：summary 单项 apply 成功、审计 `action_type=summary`、段落数/字符数与确定性摘要、hash 变化拒绝、readonly 行为不被改变、非允许动作拒绝、无批量/数组/全选参数 |

### 本次修改

| 文件 | 说明 |
| --- | --- |
| `server/internal/db/f04_migration_drill_test.go` | F04 矩阵追加 00160 条目（带 summary 行 Down 拒绝、空表 Down、ReUp）；约束抽查追加 readonly/summary 正向写入与非法动作拒绝 |
| `server/internal/app/agent_grants.go` | 白名单扩展为 `readonly`/`summary`；本地只读查询聚合段落数/正文字符数；固定顺序确定性摘要文本；结果 JSON 新增 omitempty 字段；哈希规范绑定段落数/字符数 |
| `renderer/lib/agent-grant.ts` | `AgentGrantActionType = 'readonly' \| 'summary'`；`createAgentGrant(items, actionType='readonly')` 默认兼容；结果摘要类型补 summary 专属字段 |
| `renderer/components/agent-grant-panel.tsx` | 动作类型选择（只读查询 / 本地确定性汇总）；确认弹窗与结果卡片体现 summary 摘要文本与段落/字符统计；仍逐项手动勾选、逐项点击执行/重试 |
| `renderer/tests/b11-agent-grant.test.mjs` | 契约常量与动作选择守卫；summary 创建请求断言；逐项单请求、无整清单循环执行断言 |
| `renderer/tests/fixtures/g02-structure-baseline.json` | checkpoint 迁移登记 00160（160）；deltas 登记 00160/added/决策 D-255（占位，待 Organizer 回写 docs/90） |
| `renderer/tests/g02-structure-guard.test.mjs` | checkpoint 预期：迁移 159→160、deltas 91→92、路由保持 140；补 D-255 注释 |

### 未触碰（受保护 / 并行切片遗留）

- 受保护未提交文件零改动：`.gitignore`、`renderer/pages/agent/*`、`renderer/styles.css`、`renderer/styles/desktop-creative.css`、`server/internal/app/agent_run_test.go`、`server/internal/app/e19_goal_budget_concurrency_test.go`、`server/test-results/*`；`git diff --stat -- server/internal/app/hc_test.go` 为空，旧 HC-01~31 测试未删、未跳、未放宽。
- 工作树中另有并行切片（W22 B-09）遗留的未提交改动：`server/internal/app/cx_office_structure.go`、`server/internal/app/cx_office_structure_test.go`、`renderer/e2e/agent-p1-ix04-selection.spec.ts`。**本切片未修改、未 stage 这些文件**，保持原样。

## 2. 迁移与接口契约

### 2.1 迁移 00160

- **Up（expand）**：先用 `pg_constraint` 定位并删除 00158 匿名 CHECK（auto 名 `agent_batch_grant_action_type_check`），再落地命名 CHECK `action_type IN ('readonly','summary')`；`00158` 文件本身未改。
- **Down（contract）**：若存在 `action_type='summary'` 的行，`RAISE EXCEPTION` 拒绝破坏性回滚（保留数据、前滚修复）；无 summary 行时恢复原 CHECK（仅 readonly）。
- 审计表 `agent_batch_grant_item_audit.action_type` 本就无 CHECK 约束，无需变更；`summary` 与 `readonly` 均落逐项审计。
- DO 块均带 `-- +goose StatementBegin/End` 标记，全新库迁移可解析。

### 2.2 后端接口（路由零新增）

- 既有路由保持不变：`POST /api/v1/agent/grants`、`POST /api/v1/agent/grants/{id}/items/{itemId}/apply`、`POST /api/v1/agent/grants/{id}/revoke`。
- 创建请求新增可选 `action_type`（默认 `readonly`）；非白名单动作（`suggest`/`suggestion`/`model`/`write`/`draft`/`publish`/`export`/`create`/`update`/`delete`/`submit` 等）一律 409 `grant_action_not_allowed`。
- 单项 apply 结果摘要在 readonly 原有投影（`work_id/title/content_format/format_family/status/account_name/revision/updated_at`）基础上，summary 动作额外返回：
  - `action_type`、`summary_text`、`section_count`、`body_chars`，全部 `omitempty`；旧 readonly 客户端响应结构保持兼容（测试断言 readonly 响应不携带 summary 专属字段）。
- **确定性口径**：段落数 = `work_section` 按 `work_id` 计数；正文字符数 = `char_length(content_md)` 求和（SQL 字符口径，非字节）；汇总文本固定顺序：`标题 / 账号 / 形态 / 状态 / 版本 / 段落数 / 正文字符数`。同一对象重复计算结果稳定一致。
- 工作区隔离：外层 `work JOIN platform_account` 按 `workspace_id` 过滤且 `work.deleted_at IS NULL`；跨工作区、已删除对象一律 404，不泄露存在性；聚合子查询仅作用于已通过工作区校验的 `work_id`。
- **未接**：建议生成、模型调用、费用边界、任何外部写入/发布；未新增 agent 工具；未新增批量/整清单执行路由；`agent_batch_grant` flag 默认关口径未变（`agent_batch_grant` 在 `agentWorkbenchFeatureNames` 但不在 `agentFeatureDefaultOn`）。

### 2.3 既有授权行为保留

- token 只存哈希、TTL 15 分钟、清单 hash / 对象 hash 校验、`attempt ≤ 5`、逐项审计、失败隔离、已成功项不得重复消费、撤销后拒绝 apply、过期拒绝 apply、跨用户/跨工作区拒绝——全部沿用 00158 既有实现，未改。
- 对象哈希规范在原字段基础上追加 `section_count`、`body_chars`；段落/正文变化即 `grant_manifest_mismatch`。
  - 兼容说明：若存在由旧版本创建、尚未消费的存量授权行，其 `item_hash` 按旧公式计算；升级后 apply 会按新公式复核而判为 mismatch。本切片在 flag 默认关、真实只读业务链路未接线的前提下落地；如需跨版本兼容旧授权，应在后续接线时一并评估（本切片未回填、未改旧数据）。

## 3. 红线核验对照（D-250.15）

| 红线要求 | 本切片状态 |
| --- | --- |
| 仅用户显式勾选有限清单（1–20） | 保留；前端仍逐项勾选，无全选/全部语义；后端 `agentGrantReservedAllFields` 保留拒绝 |
| TTL 15 分钟 | 未改（`agentGrantTTL = 15min`） |
| token 只存哈希 | 未改 |
| 一次性 / 逐项校验 / 逐项审计 / 逐项重试 / 失败隔离 | 未改；summary 与 readonly 同链路逐项落审计 |
| 单请求单项 | 保留；apply 路径仅绑定单项，无数组/批量参数；测试断言成功项不扩批 |
| 不新增整清单执行 / 数组批量执行 / 全选或全部语义 / 批量工具 | 未新增；前端守卫断言无 `applyAgentGrantItem(...map)` 整清单调用 |
| 不开放写入类 / 外部发布 | 未开放；无写业务表、无外部网络/平台/模型调用 |
| 不接建议生成 / 模型调用 / 费用边界 | 未接；代码无模型/费用引用 |
| 不新增 agent 工具 | 未新增；`TestAgentGrantNoBatchToolInCatalog` 通过 |
| flag `agent_batch_grant` 默认关 | 未改 |
| 不写真实密钥 | 未写 |

## 4. 分层验证记录

环境：本地 Windows；PostgreSQL `127.0.0.1:5440`；`OPS_TEST_ADMIN_URL=postgres://ops:ops_dev_password@127.0.0.1:5440/postgres?sslmode=disable`；独立 `GOCACHE=%TEMP%\ops-w22-gocache`；目录锁 `%TEMP%\ops-w22-app-test.lock`（串行、finally 清理）。

| # | 命令 | 退出码 | 结论 | 日志 |
| --- | --- | --- | --- | --- |
| 1 | `go build ./...`（server/） | 0 | 全量编译通过，无告警 | `go-build.log`（0 字节 = 干净） |
| 2 | `go vet ./internal/app ./internal/db` | 0 | 通过，无告警 | `go-vet.log`（0 字节 = 干净） |
| 3 | `go test ./internal/app -run 'TestAgentGrant\|TestHC28\|TestW22' -count=1` | 0 | 28 例 PASS：summary 确定性 apply / 变更拒绝 / readonly 不被改变 / 非允许动作拒绝 / 无批量参数；既有 happy-path、撤销、过期、跨工作区、hash 不一致、失败隔离、真实摘要、缺失/删除对象、HC28 目录与路由分类、W22 B-09 scheme 守卫全部通过 | `app-test.log` |
| 4 | `go test ./internal/app -run 'TestHC' -count=1` | 0 | HC-01~31 全套通过（63.039s），无回归 | `app-hc-test.log` |
| 5 | `go test ./internal/db -run 'TestAgentGrantSummary\|TestF04' -count=1 -v` | 0 | 7 例 PASS：FreshUp（version=160，readonly/summary 均可写，write 被拒）、LegacyUpgrade（旧 readonly 行与审计行保留，summary 可写，suggest 被拒）、DownAndReUp（带 summary 行拒绝且数据保留；删 summary 行后 Down 恢复旧 CHECK；空表 Down/ReUp）；F04 FreshUp / LegacyUpgrade / PerMigrationGuardMatrix（00160：UP=PASS DOWN_WITH_DATA=REJECTED DOWN_EMPTY=PASS REUP=PASS）/ ConstraintsDrill（17 条非法拒绝，readonly/summary 正向写入计数=2） | `db-test.log` |
| 6 | `pnpm test:unit`（renderer/） | 1（见 §5.1） | 535 例：531 PASS / 4 FAIL；4 例全部为 G-02 决策回写阻塞（D-255 占位），无其他回归；b11 契约/动作选择 7 例单独复跑 7/7 PASS | `renderer-unit.log`、`renderer-b11-test.log` |
| 7 | `pnpm typecheck`（renderer/，`tsc -b --noEmit`） | 0 | 类型检查通过 | `renderer-typecheck.log` |
| 8 | `node scripts/g02-structure-guard.mjs` | 1（见 §5.1） | 结构快照比对通过（无 UNREGISTERED_STRUCTURE / MANIFEST_DRIFT / DELTA_STALE）；唯一失败：`DECISION_NOT_FOUND: docs/90 不存在决策 D-255（migration:00160_agent_grant_summary_action.sql:added）` | `g02-guard.log` |
| 9 | `node scripts/check-route-permissions.mjs` | 0 | BE-03 清单核对通过：677 条路由，未找到=0；路由面零变化 | `route-permissions.log` |

## 5. 未验项、剩余阻塞与已知风险

### 5.1 阻塞：D-255 决策待 Organizer 回写 docs/90（预期内，未放宽断言）

- 00160 已按占位登记到 G-02 manifest（决策 `D-255`），但本切片按约束不得改 `docs/90`。
- 因此 G-02 相关 4 例在决策标题落库前保持失败：
  1. `G-02：基线 manifest 可由基线 commit 复算，最终工作树全部差异回链 docs/90`（test 314）
  2. `G-02：新增未登记 Agent 路由会失败`（test 316）
  3. `G-02：Shell 一级导航/分组变化会失败`（test 319）
  4. `G-02：D-232 两条 AI 建议路由（server.go）被最小采集器追踪并受未登记守卫约束`（test 322）
- 后三例为次级失败：变异断言路径先命中缺失决策，未走到预期的 UNREGISTERED_STRUCTURE 校验。docs/90 补登 `## D-255` 标题后，本切片未放宽任何守卫断言，应可复跑转绿。
- 除决策回写外，G-02 快照比对本身已通过：路由 140、迁移 160、deltas 92、exceptions 2。

### 5.2 未验 / 未接（不计为通过）

- 建议生成、模型调用、费用边界：本切片未接线，未做端到端验证。
- 真实多人协作、多工作区并发、桌面 Electron 真实窗口 E2E：本切片未运行（`renderer/e2e/`）；仅完成后端定向测试与前端单测/类型检查。
- 真实外部平台采集 / 发布链路：未触碰、未验证。
- 跨版本存量授权行的哈希兼容：见 §2.3 说明；本切片未做回填或旧数据迁移。

### 5.3 变更与影响范围复核

- 影响模块：`server/internal/db`（迁移+测试）、`server/internal/app`（授权链路+测试）、`renderer/lib`、`renderer/components`、`renderer/tests`（守卫/manifest）。
- 未改共享 `shared/` 类型（授权契约仅在 `renderer/lib/agent-grant.ts`）；未改 `desktop/src` 主进程；未改部署配置；未新增数据表。
- 并行切片遗留改动（`cx_office_structure*`、e2e spec）不在本切片影响范围，未纳入本次提交。
