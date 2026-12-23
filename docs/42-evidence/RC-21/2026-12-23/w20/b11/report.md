# W20-B11：B-11 剩余本地只读子动作（汇总 / 建议生成）核查报告

- 日期：2026-12-23
- 任务：W20 本地切片，只做本地，不碰 A-02 / B-15 / B-05。判断在既有 D-250.15 红线内，是否可**纯本地、无新决策**补齐"汇总 / 建议生成"等只读子动作；可做则落最小后端只读逻辑 + 前端展示 + 守卫测试，不可做则明确所需决策与边界。
- 决策依据：D-250.15（O15，owner 已批准的 B-11 红线修订 Q1–Q8）、D-237 第二阶段、W17（`7ab55e75` 守卫骨架）、W18（`e416015b` 真实只读摘要链路 + 前端逐项入口）。
- 仓库：`F:\code\project\OPS`；执行环境：Windows 本地；Postgres `5440`；`NO_PROXY=127.0.0.1,localhost,::1`。
- 口径：未改 `shared/`、`docs/46/90/04/05/06/08`、`AGENTS.md`；未执行 `git add / commit / push`；工作树中他人在途改动保持原样。

## 1. 结论摘要

**本轮判断：不能在不新增决策的前提下纯本地补齐"汇总 / 建议生成"只读子动作。**

- 现有只读白名单与 apply 链路只覆盖 **查询**（W18 已接线：本地库 `work JOIN platform_account` 只读摘要）。
- **汇总**：服务端跨项聚合需要新增授权级只读路由（第 4 条 grant 路由），与 Q5 三条路由口径、`grantRoutes==3` 守卫及 HC28 路由分类冲突；聚合口径（分组维度、计数范围、是否纳入正文/检查/素材字段）在 `docs/04/06` 未定义，属产品语义决策。
- **建议生成**：模型生成被既有只读链路边界排除（不调用模型 / 外部）；本地模板建议的规则集与文案口径、结果契约（是否落审计 / 台账、是否绑定清单哈希、返回结构）在 `docs/04/05/06` 未定义；DB CHECK 锁死 `action_type`，区分建议动作需迁移。现有确定性规则模块归属 B-15（`writing_quality_rules.go`），不在本切片范围，未接入、未改动。
- **本轮未改任何业务代码**：未新增 action_type、路由、迁移、默认值、flag、工具；未新增"全部执行 / 批量"按钮或接口。仅产出本报告与测试日志（见 §5）。
- 可在**不触发新决策**前提下保留的本地边界（现状已合规，见 §4）：逐项勾选 / 逐项执行 / 单项重试 / 撤销未执行项；token 内存一次性展示；逐项审计、失败隔离；过期 / 撤销 / 消费 / 跨工作区 / 跨用户拒绝；只读链路无业务表写操作、无外部发布。

## 2. 已读基线材料

| 材料 | 位置 |
| --- | --- |
| W18-B11 证据报告 | `docs/42-evidence/RC-21/2026-12-23/w18/b11/report.md` |
| docs/46 B-11 行与 §B-11 规格 | `docs/46-未完成功能实施总规划与并行任务拆解-2026-12-21.md`（L216 / L244 / L723–733 / L1267–1276 / L1478） |
| docs/90 D-250.15 / D-237 / D-251.1 | `docs/90-决策与变更记录.md`（L1371 / L3655 / L3881–3905 / L3944–3953） |
| 服务端授权链路 | `server/internal/app/agent_grants.go` |
| 服务端守卫 / 只读链路测试 | `server/internal/app/agent_grants_guard_test.go`、`agent_grants_readonly_test.go` |
| 前端契约 / 面板 / 守卫 | `renderer/lib/agent-grant.ts`、`renderer/components/agent-grant-panel.tsx`、`renderer/tests/b11-agent-grant.test.mjs` |
| 授权模型迁移 | `server/internal/db/migrations/00158_agent_batch_grant.sql` |
| B-11 第二阶段草案（8 问结论） | `docs/42-evidence/B-11/second-stage-owner-review-draft.md` |

## 3. 红线与现状盘点（代码证据）

| # | 红线 / 契约 | 代码现状 | 位置 |
| --- | --- | --- | --- |
| 1 | 首批仅只读；写入类 / 外部动作不在白名单 | `agentGrantAllowedAction` 仅放行 `readonly`；`readonly` 语义覆盖 查询 / 汇总 / 建议生成，但当前实现只做了查询 | `agent_grants.go:124-126` |
| 2 | action_type 白名单 DB 层锁死 | 迁移 CHECK：`action_type IN ('readonly')`；新增区分动作需迁移并改 CHECK | `00158_agent_batch_grant.sql:12` |
| 3 | 路由固定 3 条，禁止整份清单执行接口 | 仅 create / revoke / 单项 apply；守卫断言 `grantRoutes == 3` 并扫禁词（batch/bulk/all/publish/submit/send/push/export/schedule/cron/mass/execute-all/apply-all/draft-import） | `agent_grants.go:117-121`；`agent_grants_guard_test.go:445-465` |
| 4 | 单请求单项，无数组 / 批量参数 | apply 只绑定清单内一项；token 校验、清单内校验、manifest 哈希校验逐项进行 | `agent_grants.go:449-515` |
| 5 | 工具目录不登记授权 / 批量工具 | `TestAgentGrantNoBatchToolInCatalog` 扫描工具目录，命中 grant 路径 / 名称即失败 | `agent_grants_guard_test.go:467-474` |
| 6 | token 只存哈希，不落明文 / 日志 / 审计 | 创建时 `sha256(plaintext)` 落库；明文仅创建响应一次性返回；审计表不含 token 明文 | `agent_grants.go:197-206`；`agent_grants_guard_test.go:341-386` |
| 7 | 逐项审计 / 失败隔离 / 重试上限 | 每项独立 `succeeded` / `failed` 审计；失败不影响其余项；attempt ≤5；全部成功才标记 consumed | `agent_grants.go:517-628` |
| 8 | 权限 / 工作区隔离 | 仅 owner / editor 创建；apply / revoke 按授权人本人或 owner / 超管；跨工作区 / 跨用户 404 不泄露存在性 | `agent_grants.go:257-263`、`379-387`、`356-376` |
| 9 | 只读链路无写操作 / 无外部发布 | `lookupAgentGrantWork` 仅 SELECT 作品摘要字段；测试静态扫描禁止业务表写动词与发布 / 外发动词 | `agent_grants.go:154-169`；`agent_grants_readonly_test.go:231-255` |
| 10 | flag 默认关 | `agent_batch_grant` 未进默认开名单；DB 特性表未登记前默认关；env 显式列出仅用于单测 | `agent_grants.go:34`、`56-67` |

## 4. 子动作逐项可行性判断

### 4.1 汇总（跨授权清单的确定性统计）

**已批准的高层口径**：D-250.15 Q2 首批只读动作含"汇总"；`docs/06` 与草案 §4 均未定义聚合输出契约。

**本地可做、不触发新决策的部分（本轮未实施，仅界定边界）**：
- 前端可从**已逐项取回**的作品摘要做纯展示性计数（如按状态 / 形态分布统计），不发新请求、不读取清单外对象、不新增 action_type / 路由 / 迁移 / 默认值。这属于既有只读结果的呈现层汇总，不构成服务端跨项读取。

**决策缺口（未擅自改动）**：
1. **服务端聚合形态与路由**：若要服务端按授权清单跨项统计，需要第 4 条 grant 只读路由（或 apply 之外的聚合接口）。这与 Q5 三条资源命名口径、`TestAgentGrantRoutesForbiddenWordsScan` 的 `grantRoutes==3` 断言冲突；须 owner 修订红线 / 替代守卫，并在 HC28（`agent_catalog_test.go:272-274`）重新登记路由分类。
2. **聚合口径（产品语义）**：分组维度（状态 / 形态 / 形态族 / 账号）、是否纳入正文摘要、检查状态、素材 / 段落数量，计数范围（仅清单内 vs 工作区），`docs/04/06` 均未定义，需产品 / owner 拍板。
3. **契约与绑定**：聚合结果是否绑定 manifest 哈希、是否进入 `result_digest`、是否逐项审计；跨项读取是否违反"单请求单项"红线，需红线复核后再定。

### 4.2 建议生成

**模型生成路径（本轮排除）**：
- 既有只读链路明确不调用模型 / 外部网络 / 平台 / 发布（W18 口径；本切片约束同口径）。若要模型建议，另涉成本 / 限额 / 脱敏 / 审批与"模型调用是否属于外部链路"的红线定性，属外部决策，不在本地切片内。

**本地模板建议路径（决策门控，本轮未实施）**：
1. **规则集与文案口径未定义**：哪些状态 / 形态 / 字段触发哪条本地模板建议、建议文案与分级，`docs/04/05/06` 未登记；自行拟定规则与文案属产品语义决策，按仓库规则不擅自按未批准新设计实现。
2. **action_type 与迁移**：DB CHECK 锁死 `readonly`；若要区分"建议"动作类型，需新迁移调整 CHECK 约束并同步服务端白名单、前端契约、审计口径。
3. **结果契约未定义**：建议结果是否落审计 / 台账、是否绑定清单哈希、返回结构（建议条目字段、可信度 / 依据引用）、是否进 `result_digest`，均需决策明确。
4. **既有规则模块归属 B-15**：`writing_quality_rules.go`（标题承诺 / 要点缺失等确定性规则）属 B-15 范围；本切片不接入、不改动、不回写其口径。

### 4.3 现状已合规、本轮保持不变的边界

- 只读查询链路：本地库 SELECT 作品摘要，无业务表写操作、无外部发布 / 外发 / 模型调用。
- 授权模型：逐项勾选（无全选 / 全选当前页）、逐项执行、单项重试、撤销未执行项；TTL 15 分钟、上限 20 项；token 内存一次性展示，不落持久存储、不写日志。
- 守卫：flag 关三路由 409；空清单 / 全量语义 / 重复 / 越界数量 / 非白名单动作拒绝；过期 / 撤销 / 消费 / 清单外 / 哈希不符 / token 伪造拒绝；跨工作区 / 跨用户 404；失败隔离；工具目录无批量工具；路由禁词扫描。
- 未新增任何"全部执行 / 一键执行 / 全部确认 / 全选执行"按钮、接口或工具。

## 5. 本轮改动清单

### 5.1 业务代码

**无业务代码改动。** 未新增 action_type、路由、迁移、默认值、flag、工具；未改 `shared/`、`docs/46/90/04/05/06/08`、`AGENTS.md`；未触碰受保护在途文件（`.gitignore`、`renderer/pages/agent/*`、`renderer/styles*`、`agent_run_test.go`、`e19_goal_budget_concurrency_test.go`）。

### 5.2 本次新增文件（仅证据日志，落 `docs/42-evidence/RC-21/2026-12-23/w20/b11/`）

| 文件 | 说明 |
| --- | --- |
| `report.md` | 本核查报告 |
| `grant-targeted.log` | TestAgentGrant 定向测试日志 |
| `hc28.log` | HC28 路由分类守卫日志 |
| `go-vet-app.log` | `go vet ./internal/app/` 日志 |
| `b11-frontend.log` | B-11 前端守卫定向测试日志 |
| `renderer-unit.log` | renderer 全量单测日志 |
| `typecheck.log` | renderer 类型检查日志 |
| `route-permissions.log` | BE-03 路由权限清单核对日志 |
| `g02.log` | G-02 结构基线守卫日志 |

## 6. 验证记录（命令 / 退出码 / 结果）

服务端测试按目录锁串行执行：`$lock="$env:TEMP\ops-w20-app-test.lock"`，独立 `GOCACHE=$env:TEMP\go-build-w20-b11`，`OPS_TEST_ADMIN_URL=postgres://ops:ops_dev_password@127.0.0.1:5440/postgres?sslmode=disable`。

| 验证项 | 命令 | 退出码 | 结果 | 日志 |
| --- | --- | --- | --- | --- |
| B-11 授权守卫 + 只读链路定向 | `go test ./internal/app/ -run 'TestAgentGrant' -count=1 -v` | 0 | 16 例全 PASS；`ok ops/internal/app 7.368s`（11 W17 守卫 + 5 W18 只读链路） | `grant-targeted.log` |
| HC28 路由分类 | `go test ./internal/app/ -run 'TestHC28' -count=1` | 0 | `ok ops/internal/app 6.728s` | `hc28.log` |
| go vet（app 包） | `go vet ./internal/app/` | 0 | 无输出，无告警 | `go-vet-app.log` |
| B-11 前端守卫定向 | `node --test tests/b11-agent-grant.test.mjs` | 0 | 6/6 PASS，0 fail，3.21s | `b11-frontend.log` |
| renderer 全量单测 | `pnpm test:unit` | 0 | 529/529 PASS，0 fail，21.62s（含 6 例 B-11 前端守卫） | `renderer-unit.log` |
| renderer 类型检查 | `pnpm typecheck`（`tsc -b --noEmit`） | 0 | 无报错 | `typecheck.log` |
| 路由权限清单 | `node scripts/check-route-permissions.mjs --check` | 0 | 677 条路由，未找到 0 | `route-permissions.log` |
| G-02 结构基线 | `node scripts/g02-structure-guard.mjs` | 0 | `PASS routes=111->140 migrations=111->158 deltas=90 exceptions=2`（无新增路由 / 迁移 / flag） | `g02.log` |

补充说明：
- 本轮未改任何路由 / 迁移 / flag，G-02 与路由清单基线与 W18 一致。
- 桌面 Playwright 全量 E2E 本轮未跑；本轮无 UI 改动，flag 门控与逐项执行动线沿用 W18 结论，未复核。

## 7. 红线核对

| 红线（D-250.15 / D-237） | 本轮核对 |
| --- | --- |
| 不新增"全部执行 / 一键执行 / 全部确认 / 全选执行"按钮或接口 | ✅ 未新增；前端禁词守卫 6 例 PASS |
| 不提供整份清单执行 / 批量确认接口，不接受数组 / 批量参数 | ✅ 路由仍 3 条；`grantRoutes==3` 守卫 PASS；无 apply-all / 批量路径 |
| 写入类 / 批量草稿入库 / 外部发布不开放 | ✅ 未新增写入 / 草稿入库 / 发布动作；白名单仍仅 `readonly` |
| 工具目录不新增批量执行工具 | ✅ `TestAgentGrantNoBatchToolInCatalog` PASS |
| token 只存哈希，不落明文 / 日志 / 审计 | ✅ 既有守卫 PASS；本轮未改 token 契约 |
| 每项独立校验 / 独立审计 / 独立重试，不得扩批 | ✅ 既有链路与失败隔离测试 PASS；本轮未改 |
| 外部平台发布 / 外部写入永不无人值守或批量自动执行 | ✅ 未触及外部链路 |
| 定时 / 例行任务（B-10）不得借 B-11 授权模型绕过 | ✅ 本轮未改 B-10 链路 |
| 不删 / 不跳 / 不放宽 HC-01～HC-31 与既有测试 | ✅ 既有测试零改动；本轮未跳过或放宽任何断言 |
| 不在代码 / 日志 / 测试数据写真实密钥 | ✅ 未写入任何密钥 |
| 不改 `shared/` 与共享设计文档 | ✅ 未改；回写建议见 §8 |

## 8. 所需决策与边界（待 owner / 产品拍板，本轮未落地）

1. **服务端汇总是否新增只读路由**：若需要服务端按授权清单跨项统计，须 owner 修订 Q5 三条路由口径与替代守卫（`grantRoutes==3`），并在 HC28 登记新路由分类；明确聚合维度、计数范围与结果契约（绑定哈希 / digest / 审计口径）。
2. **建议生成的实现路径**：
   - 是否允许调用模型（需同时定性模型调用是否属于"外部链路"，并明确成本 / 限额 / 脱敏 / 审批口径）；
   - 若仅本地模板建议，须由产品 / owner 批准规则集、触发条件、文案分级与结果结构；区分动作类型需迁移调整 `action_type` CHECK。
3. **结果契约**：汇总 / 建议结果是否进入 `result_digest`、是否逐项审计、是否绑定 manifest 哈希、前端展示字段，待决策明确后由对应 DOCS 工单回写 `docs/04/05/06/08`。

## 9. 建议回写内容（供 DOCS 工单同步；本切片未改共享文档）

- **docs/46 B-11 行 / §B-11、docs/90 D-250.15 落地口径、D-251.1**：补注"W20 复核：查询子动作已接线（W18）；汇总 / 建议生成仍处决策门控，未接线；本轮未新增路由 / 迁移 / action_type / flag / 工具，未改既有守卫"。
- **docs/04 FR-B11、docs/06 B-11 契约**：待 §8 三项决策明确后，回写只读子动作枚举（查询 / 汇总 / 建议生成）、各自输出字段与审计 / digest 绑定口径；在决策落地前不把"汇总 / 建议生成"写成已实现。
- **docs/08 UINT-W20**：登记本切片结论——B-11 剩余只读子动作无本地可做增量，阻塞在 owner / 产品决策；验证证据见本报告日志。

## 10. 未做项与剩余风险

- 未开放写入类动作、批量草稿入库、外部发布 / 外发；未提供整份清单执行 / 批量确认入口。
- 未跑桌面 Playwright 全量 E2E（本轮无 UI 改动）；flag 门控与逐项执行动线未做外部复核。
- 现有摘要规范哈希绑定标题 / 形态 / 形态族 / 状态 / 版本号 / 更新时间 / 账号名；后续作品引入新快照字段（封面、正文摘要等）时需复核绑定覆盖范围。
- token 在授权有效期内仍可重复用于单项 apply（一次性体现在不可转让 / 不可扩批，非单次单次使用）；若要"单次使用即失效"属后续红线修订，需 owner 再批准。
- 工作树中既有在途未提交文件（含 `server/internal/app/w20_e17_role_guard_test.go` 等 E-17 相关文件、`renderer/pages/agent/*`、`renderer/styles*`、`.gitignore`、两个 e19/agent_run 测试文件）本轮保持原样，未覆盖、未回退、未提交。
