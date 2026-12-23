# W18-B11（O15 / D-250.15 后续）真实只读业务链路接线 + 前端入口 证据报告

- 日期：2026-12-23
- 任务：W18-B11；承接 W17（commit `7ab55e75` / HEAD `057d353e`）守卫骨架；决策依据 D-250.15（owner 批准的 B-11 红线修订 Q1–Q8）、D-237 第二阶段。
- 范围口径：服务端把首批 `readonly` 动作接到本地库真实只读查询；前端补逐项勾选 / 逐项执行入口。**未**改 `AGENTS.md` / `docs/46` / `docs/90` / `docs/04/05/06/08` 等共享文档；**未**执行 `git add / commit / push`。
- 仓库：`F:\code\project\OPS`；执行环境：Windows 本地；Postgres `5440`；`NO_PROXY=127.0.0.1,localhost,::1`。

## 1. 实现范围

### 1.1 服务端（`server/internal/app/agent_grants.go`）

在 W17 三路由 / 三守卫骨架不变的前提下，把 apply 从「只写 digest 审计、返回假摘要」改为接真实本地业务只读链路：

- **真实只读查询**：apply 单项时按 `workspace_id + item_id` 联表 `work JOIN platform_account a ON a.id=w.account_id`，条件 `w.id=$1 AND a.workspace_id=$2 AND w.deleted_at IS NULL`，只取摘要字段：标题、内容形态、形态族、状态、所属账号名、版本号、更新时间。**不调用外部网络 / 平台 / 模型 / 发布链路**；查询函数内不含任何业务表写操作。
- **对象不存在 / 已删除 / 跨工作区**：查不到记录返回 `404 grant_item_not_found`；逐项落 `failed` 审计（`error_code=work_not_found`），返回非 200，不把失败当成功。
- **对象状态变更绑定**：创建授权时服务端按本工作区真实对象重算 canonical 哈希（工作区、作品 ID、标题、形态、形态族、状态、版本号、更新时间 RFC3339Nano、账号名的 SHA-256）并回填 `item_hash`；apply 时按当前库状态重算，与授权清单绑定哈希不符即落 `failed` 审计（`error_code=grant_manifest_mismatch`）并返回 `409 grant_manifest_mismatch`。标题 / 形态 / 状态 / 版本 / 更新时间 / 账号任一变化即清单失效。
- **创建即校验**：清单引用不存在 / 已删除 / 跨工作区对象时拒绝创建授权（`404 grant_item_not_found`），不把不存在对象登记进台账。
- **成功只读返回**：apply 成功后响应 `result` 为真实作品摘要（`work_id / title / content_format / format_family / status / account_name / revision / updated_at`）；`result_digest` 绑定授权、项、动作、摘要规范哈希与时间，逐项审计仍写 `succeeded` 记录。
- **失败隔离**：失败项落独立 `failed` 审计，不影响其余成功项；失败项可在 TTL 内单项重试，不扩批、不续期；重试上限 5 次（沿用 W17 口径）。
- **既有守卫全部保留**：flag 默认关（`agent_batch_grant`，未进默认开名单）；白名单动作仅 `readonly`；空清单 / >20 项 / 重复项 / 全量语义字段拒绝；token 只存哈希、明文一次性返回；单请求单项、无数组 / 批量参数；过期 / 撤销 / 消费 / 跨工作区 / 跨用户拒绝；工具目录不新增批量工具。

### 1.2 前端（renderer）

- **契约层** `renderer/lib/agent-grant.ts`：创建授权、单项执行、撤销未执行项三个 API；常量上限 20 项、TTL 15 分钟、flag 名 `agent_batch_grant`；无批量 / 整份清单执行函数；token 仅内存使用，不落 `localStorage` / `sessionStorage`、不写日志。
- **面板** `renderer/components/agent-grant-panel.tsx`：
  - 仅在后端 flag `agent_batch_grant` 开启时渲染（`useAgentBootstrap().features`）。
  - 作品逐项勾选（**无全选 / 全选当前页按钮**）；「为已勾选的 N 项申请授权」按钮在 0 项或 >20 项时禁用。
  - 确认弹窗列出项数、动作类型（只读查询）、每项标题、15 分钟有效期、一次性说明；确认按钮不默认聚焦（描述段落携带 `autoFocus`）。
  - 创建后 token 仅在面板内存展示一次；逐项卡片展示 待执行 / 执行中 / 成功摘要 / 失败原因；每项单独「执行此项」；失败项单项「重试此项」；提供「撤销未执行项」。
  - 不存在循环自动执行整份清单的按钮或函数；文案不含「全部执行 / 一键执行 / 全部确认 / 全选执行 / 批量执行全部 / 全选」。
- **入口** `renderer/pages/Works.tsx`：作品页头部在 flag 开启且可写时出现「只读授权」按钮，打开授权面板；无独立批量入口。

## 2. 新增 / 修改文件

### 新增

| 文件 | 说明 |
| --- | --- |
| `server/internal/app/agent_grants_readonly_test.go` | 真实只读链路测试：成功摘要字段核对、对象缺失 / 软删除拒绝、对象变更拒绝、未知对象拒绝创建、只读链路无写入 / 发布路径静态扫描。 |
| `renderer/lib/agent-grant.ts` | 前端授权契约类型与 API（创建 / 单项执行 / 撤销）。 |
| `renderer/components/agent-grant-panel.tsx` | 逐项勾选、申请授权弹窗、逐项执行 / 重试 / 撤销面板。 |
| `renderer/tests/b11-agent-grant.test.mjs` | 前端守卫：禁词扫描、token 不落持久存储、契约常量、接口路径与单项语义、无循环自动执行、确认按钮不聚焦。 |

### 修改

| 文件 | 说明 |
| --- | --- |
| `server/internal/app/agent_grants.go` | 新增只读作品摘要查询、canonical 哈希计算、创建回填绑定哈希、apply 真实只读链路与失败审计；成功响应返回真实摘要。 |
| `server/internal/app/agent_grants_guard_test.go` | 既有用例改为在 owner 工作区播种真实账号 + 作品（`seedGrantWork`）后走真实链路；11 例 W17 守卫断言未删、未跳、未放宽。 |
| `renderer/pages/Works.tsx` | 作品页接入只读授权面板入口（flag 门控）。 |

未触碰：`server.go`（路由仍为 W17 三条，未新增路由）、`agent_workbench.go`（flag 已在 W17 登记）、`shared/types.ts`、`Admin.tsx`、`scripts/route-permissions.json`、G-02 baseline、权限矩阵；未新增迁移（00158 保持当前最大）。

## 3. API / 前端行为契约

### 3.1 路由（未新增，沿用 W17 三条）

| 方法 | 路径 | 本切片行为 |
| --- | --- | --- |
| POST | `/api/v1/agent/grants` | 服务端按显式 `item_id` 查本工作区真实作品，回填 canonical 哈希；对象不存在 / 跨区拒绝创建；返回一次性 token、清单哈希、TTL。 |
| POST | `/api/v1/agent/grants/{id}/revoke` | 撤销未执行项；已成功项不受影响。 |
| POST | `/api/v1/agent/grants/{id}/items/{itemId}/apply` | 单请求单项；本地库只读摘要；失败落 `failed` 审计并返回非 200；成功返回真实摘要。 |

### 3.2 成功 apply 响应 `result` 字段

```json
{
  "grant_id": "…",
  "item_id": "…",
  "status": "succeeded",
  "attempt": 1,
  "result": {
    "work_id": "…",
    "title": "B11 授权测试作品",
    "content_format": "long_article",
    "format_family": "",
    "status": "drafting",
    "account_name": "B11 授权测试账号",
    "revision": 1,
    "updated_at": "…"
  },
  "result_digest": "…",
  "expires_at": "…"
}
```

### 3.3 错误码（本切片新增 / 沿用）

- `grant_item_not_found`（404）：对象不存在 / 已删除 / 跨工作区。
- `grant_manifest_mismatch`（409）：授权后对象状态已变化。
- 沿用：`agent_feature_unavailable`、`grant_action_not_allowed`、`grant_revoked`、`grant_consumed`、`grant_expired`、`grant_item_not_in_list`、`grant_token_invalid`、`validation_failed`、`not_found`。

## 4. 守卫覆盖（服务端测试）

| # | 场景 | 用例 | 结果 |
| --- | --- | --- | --- |
| 1 | flag 关：三路由一律 409 | `TestAgentGrantFeatureFlagOff` | PASS |
| 2 | 空清单 / 全量语义 / 重复 / >20 / 非白名单动作拒绝 | `TestAgentGrantCreateRejectsEmptyAllDuplicates` | PASS |
| 3 | 逐项审计、失败隔离、不重复执行、不消费授权 | `TestAgentGrantHappyPathPerItemAudit`、`TestAgentGrantFailIsolation` | PASS |
| 4 | 撤销后 apply 拒绝 | `TestAgentGrantRevokeRejectsApply` | PASS |
| 5 | TTL 过期拒绝 | `TestAgentGrantExpiredRejectsApply` | PASS |
| 6 | 跨工作区 / 跨用户 404 | `TestAgentGrantCrossWorkspaceAndCrossUserReject` | PASS |
| 7 | 清单外 / 哈希不符 / 库内清单被改拒绝 | `TestAgentGrantManifestMismatchAndItemNotInList` | PASS |
| 8 | token 缺 / 伪造拒绝；明文不落库不落审计 | `TestAgentGrantTokenReject` | PASS |
| 9 | 授权路由禁词扫描；路由数必须为 3 | `TestAgentGrantRoutesForbiddenWordsScan` | PASS |
| 10 | 工具目录不登记授权 / 批量工具 | `TestAgentGrantNoBatchToolInCatalog` | PASS |
| 11 | 成功返回真实作品摘要并写 succeeded 审计；token 明文不进审计 | `TestAgentGrantApplyReturnsRealWorkSummary` | PASS |
| 12 | 缺失 / 软删除对象落 failed 审计、不当成功；失败不消费授权 | `TestAgentGrantApplyRejectsMissingOrDeletedWork` | PASS |
| 13 | 授权后标题 / 版本 / 更新时间变化 → manifest 失效拒绝 | `TestAgentGrantApplyRejectsChangedObject` | PASS |
| 14 | 未知 / 跨区对象拒绝创建授权 | `TestAgentGrantCreateRejectsUnknownItem` | PASS |
| 15 | 只读链路源码无业务表写操作、无发布 / 外发动作 | `TestAgentGrantReadonlyNoWriteOrPublishPath` | PASS |

## 5. 验证记录（命令 / 退出码 / 耗时）

| 验证项 | 命令 | 退出码 | 结果 | 日志 |
| --- | --- | --- | --- | --- |
| B-11 授权守卫 + 真实链路定向测试 | `go test ./internal/app/ -run 'TestAgentGrant' -count=1 -v` | 0 | 16 用例全 PASS（11 W17 + 5 新增）；go test 报告 17.200s | `grant-guard.log` |
| HC28 目录 / 路由分类 | `go test ./internal/app/ -run 'TestHC28' -count=1` | 0 | 4 用例全 PASS，13.111s | （会话输出） |
| HC 定向（HC01–HC31 选择集） | `go test ./internal/app/ -run 'TestHC' -count=1` | 0 | `ok ops/internal/app`，202.264s，无 `--- FAIL` | `hc-directed.log` |
| `go vet`（app 包） | `go vet ./internal/app/` | 0 | 无输出 | `go-vet-app.log` |
| 路由权限清单 | `node scripts/check-route-permissions.mjs` | 0 | 677 条路由，未找到 0 | `route-permissions.log` |
| G-02 结构基线 | `node scripts/g02-structure-guard.mjs` | 0 | `PASS routes=111->140 migrations=111->158 deltas=90 exceptions=2`（无新增迁移 / 路由 / flag） | `g02.log` |
| renderer 全量单测 | `pnpm test:unit` | 0 | 529 / 529 PASS，0 fail（含 6 例 B-11 前端守卫） | `renderer-unit.log` |
| renderer 类型检查 | `pnpm typecheck`（`tsc -b --noEmit`） | 0 | 无报错 | `typecheck.log` |

补充说明：

- 首轮全量 `TestHC` 出现过 7 例 `csrf_invalid` 403 失败（HC16/17/18/19/20/22/25），属会话 / CSRF 在长套件顺序下的瞬时污染；干净基线与当前工作树复跑均为绿色（定向隔离运行同样 PASS），未复现，非本切片改动引入。
- 全 server `go vet ./...` 存在 1 条既有遗留告警（`internal/documentparse/wasm_memory_windows.go` unsafe.Pointer），本次未触碰；`internal/app` 包 vet 干净。
- 路由总数基线 677 不变；G-02 路由快照 140、迁移 158、deltas 90 不变；未新增迁移、未新增路由、未新增 flag。

## 6. 明确未做项（不在本切片交付）

1. **未开放任何写入类动作**：不新增草稿入库 / 覆盖作品 / 外部发布 / 外发提交接口；写入类未获 owner 二次批准前保持关闭。
2. **未开放批量草稿入库 / 外部发布 / 无人值守执行**；未提供整份清单执行 / 批量确认 / 批量执行接口；前后端均无「全部执行 / 一键执行 / 全部确认 / 全选执行」按钮或接口。
3. 智能体工具目录未登记任何 B-11 批量工具；既有工具注册表未改动。
4. 只读动作当前仅落地「作品摘要查询」；建议生成 / 汇总等其余只读子动作未接线（沿用白名单与守卫，后续按工单接入）。
5. 未改共享设计文档（`docs/04/05/06/08/16/23/28/46/90`、`AGENTS.md`）；特性分层文案如需落设计文档，由对应 DOCS 工单同步。
6. 未执行 `git add / commit / push`；工作树中他人或在途改动保持原样，未覆盖、未回退。

## 7. 已知风险与待复核

- token 在授权有效期内仍可被重复用于单项 apply（一次性体现在不可转让 / 不可扩批；非单次单次使用）；如需「单次使用即失效」属后续红线修订，需 owner 再批准。
- 摘要规范哈希当前绑定标题 / 形态 / 状态 / 版本 / 更新时间 / 账号名；后续若作品引入新的快照字段（如封面、正文摘要），需复核绑定哈希是否覆盖，避免清单被绕过。
- 桌面 Playwright 全量 E2E 本轮未跑；建议在桌面 CI 复核 flag 门控与逐项执行动线（gate03 / d126 既有计数未改动）。
- 真实只读子动作若扩展到话题 / 素材等对象，需按本切片口径补对应只读查询、绑定哈希与失败隔离测试，不得放开写入 / 外部链路。
