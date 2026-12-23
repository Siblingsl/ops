# W16-F02 测试债收口报告（本地全量失败定位 + 定向回归 + 全量基线记录）

- 切片：W16-F02（只做本切片；未改 `docs/08`、`docs/46`、`docs/90`、`route-permissions.json`；未 git add/commit/push）
- 基线 HEAD：`f23f0b6d`（W15 已收口）
- 执行环境：Windows（本机 ASUS），PowerShell 7；Go `go1.26.12 windows/amd64`；后端 PostgreSQL 由 `deploy/docker-compose.dev.yml` 起在 `localhost:5440`（库 `ops_test`）
- 执行时间：2026-12-23
- 范围约束：未删除/跳过/放宽 HC-01~31、g02 或既有测试；未写真实密钥日志；A-03/F-06 ≥8h 长跑与真实平台采集保持用户豁免，未写通过。

## 0. 结论速览

| 项 | 结论 | 处置 |
|---|---|---|
| `TestC3CompleteWritesOfficeManifest` | **测试夹具/隔离缺口**（非产品缺陷、非隐私扫描覆盖、非资源竞争）。用例断言正式入库 `complete=200`，但未按 UINT-W2/B-02 双条件门禁 opt-in `OPS_CX_FORMAL_DOWNLOADS=1`；503 报 `scanner_unverified` 只是门禁统一错误码，隐私扫描本身 `scanner_ok/policy_ready/level=pass/errors=0/findings=[]` | 已最小修复：用例首行 `t.Setenv("OPS_CX_FORMAL_DOWNLOADS","1")`，`t.Setenv` 结束自动还原；未改任何断言 |
| `TestC3CompleteWritesDualOfficeManifestHash` | 同上 | 同上 |
| `TestOPT03StatementTimeoutKeepsHealthzAvailable` | **测试计时/本机环境资源敏感**（非产品缺陷、非 DB 代码缺陷、非扫描覆盖）。单跑 PASS；全量内偶发越窗或包级 8m 预算被长跑用例吃掉，超时落在活跃长用例上 | 本切片不放宽断言、不改产品代码；记录为未闭环环境敏感项，建议 Linux/CI 基线验收 |
| `go test ./...` | 22 包通过；`internal/db`、`internal/app` 在本机并行负载下包级超时（12m 保护），无单测断言失败被删除/跳过 | 真实记录，见 §4 |
| `go test ./internal/app -shuffle=on -count=1` | 946 跑 / 932 过 / 5 失败；5 条隔离复跑全部 PASS，判定为顺序/共享 env 依赖 flake | 真实记录，见 §4.2 |
| `be03-permission-matrix.mjs` / 设备 helper 扫描 / `web/dist` | 均为脚本/产物残留或扫描名单缺口，非越权缺陷；本切片只给证据与建议，未做无关重构 | 见 §5 |

## 1. 环境与基线核验

- `git rev-parse --short HEAD` = `f23f0b6d`。
- 工作树在开工前已存在他人/历史未提交改动（`.gitignore`、`AGENTS.md`、`agent_run_test.go`、`e19_goal_budget_concurrency_test.go`、`content_conversion_test.go`、`conversion_matrix.go`、`debug.log`、`docs/46*`、`server/test-results/*`、`需求.txt`、以及并行切片新增的 `w16_acd_*_test.go` 等）。**本切片未触碰上述文件**；本切片唯一改动的受跟踪源码文件见 §3。
- `go build ./...`、`go vet ./internal/app`：退出码 0。
- HC 测试未被删除/跳过：`server/internal/app/` 下 `func TestHC\d+` 共 37 个函数（覆盖 HC-01~31），定向回归 §4.5 全部通过。

## 2. 失败根因定位

### 2.1 C3 两条 503 `scanner_unverified`（已修复）

#### 2.1.1 复现（隔离，不带形式下载开关）

命令：

```powershell
cd F:\code\project\OPS\server
go test ./internal/app -run 'TestC3CompleteWritesOfficeManifest|TestC3CompleteWritesDualOfficeManifestHash' -count=1 -v -timeout 5m
```

退出码：**1**（日志：`c3-isolated-no-flag.log`）。两条均在 `POST /api/v1/builds/{id}/complete` 返回 **503**：

- `TestC3CompleteWritesOfficeManifest`（`cx_office_export_test.go:226`）：`complete: status=503`，`error.code=scanner_unverified`。
- `TestC3CompleteWritesDualOfficeManifestHash`（`cx_office_export_test.go:552`）：`complete dual office: status=503`，同上。

报文隐私段关键字段（两条一致）：

```
scanner_ok=true, policy_ready=true, level=pass, errors=0, findings=[], blocked_by=[]
coverage: html_dom_attributes_css=scanned, text=scanned, 图片侧 exif/metadata/visible_text=not_scanned
```

#### 2.1.2 根因判断

门禁代码：`server/internal/app/cx_build_validate.go:378-387`

```go
ready := scannerOK && policyReady && errCount == 0
if !ready || !cxFormalDownloadsEnabled() || !cxPrivacyScannerHealthOK() {
    // 503 scanner_unverified
}
```

- 本例 `ready=true`（`scanner_ok && policy_ready && errors=0`），`cxPrivacyScannerHealthOK()=true`；唯一不满足的门禁项是 **`!cxFormalDownloadsEnabled()`**（`server/internal/app/cx_privacy_health.go`，读 `OPS_CX_FORMAL_DOWNLOADS`，默认关闭）。
- 503 的 `scanner_unverified` 是该双条件门禁的统一错误码，**不代表隐私扫描未过**；报文里扫描结果为 pass。图片侧 `not_scanned` 覆盖项按设计不参与 `ready` 判定（与现有 C3/OPT 用例口径一致）。
- 时间线：B-02（`560ecd53`）加入双条件门禁、UINT-W2（`f2162ac1`）接线；这两条 C3 用例写于 `e4b891d2`（REF41 C1-C3），门禁落地后未补 opt-in。其余正式路径用例（`cx10_cover_build_test.go` 等）均在首行 `t.Setenv("OPS_CX_FORMAL_DOWNLOADS","1")`。
- 分类：**测试夹具/隔离缺口**。产品门禁行为符合设计（默认关闭）；不是产品缺陷、不是隐私扫描覆盖缺口、不是数据库/资源竞争。

#### 2.1.3 对照验证（隔离，Shell 显式带开关）

命令：`go test ./internal/app -run '...' -count=1 -v -timeout 5m`（进程环境 `OPS_CX_FORMAL_DOWNLOADS=1`）

退出码：**0**（日志：`c3-isolated-flag-on.log`），两条 PASS。证明根因即开关未 opt-in。

### 2.2 `TestOPT03StatementTimeoutKeepsHealthzAvailable`（未改代码，环境敏感）

#### 2.2.1 复现记录

- 隔离单跑：`go test ./internal/app -run 'TestOPT03StatementTimeoutKeepsHealthzAvailable' -count=1 -v -timeout 5m` → 退出码 **0**，`--- PASS ... (33.73s)`，healthz 探测 32 次（日志：`opt03-isolated.log`）。
- 本次 `go test ./...` 全量内：该用例 `--- PASS ... (29.72s)`，healthz 29 次（日志：`go-test-all.jsonl`）。
- 历史登记：`docs/18 §7.2`、`docs/90:1658` 已记录该系列为「本机 Postgres（Docker 桌面版）性能抖动即失败；独跑通过、根因未闭环」。

#### 2.2.2 根因判断

- 用例断言窗口很紧：慢 SQL 在 **29–35s** 被 `statement_timeout=30s` 取消，且约 30s 内 healthz 探测 **≥25** 次。Windows + Docker Desktop PG 在全量负载下，服务端取消回执与探测响应存在抖动，可能把 elapsed 推出 29–35s 窗口、或把探测次数压到 25 以下。
- 所谓「全量内 8m 超时」：`internal/app` 包在本机全量累计时长本身接近/超过 8m 预算（W8 基线 529.5s；本次并行负载下更长），runner 超时被 kill 时落在当时活跃的长用例（OPT03/OPT15 这类 30s 计时用例）上，并非 OPT03 用例自身死锁。
- 分类：**测试计时/本机环境资源敏感**。不是产品缺陷（statement_timeout/healthz 设计有效）、不是 DB 代码缺陷、不是扫描覆盖问题。
- 本切片**未**改该用例断言、未改产品代码（放宽计时窗口属禁止的断言放松）。是否做非放松的探针/计时加固，另立任务评审（见 §6）。

## 3. 修改文件

本切片唯一改动的受跟踪源码：

| 文件（绝对路径） | 改动 |
|---|---|
| `F:\code\project\OPS\server\internal\app\cx_office_export_test.go` | +6 行（2 处 `t.Setenv("OPS_CX_FORMAL_DOWNLOADS","1")` + 4 行注释）；两处分别加在 `TestC3CompleteWritesOfficeManifest`、`TestC3CompleteWritesDualOfficeManifestHash` 首行 |

Diff 摘要（`git diff --stat`）：

```
server/internal/app/cx_office_export_test.go | 6 ++++++
1 file changed, 6 insertions(+)
```

改动要点：

- 与仓库既有正式路径用例同一模式：`t.Setenv` 在测试结束自动还原，不污染后续用例进程环境。
- 未删除/跳过/放宽任何断言；未触碰 HC、g02 及其他测试文件。
- 未改 `server/` 业务代码、共享契约、数据表迁移、部署配置。

## 4. 全量/定向测试结果（真实记录，未伪造通过）

### 4.1 `go test ./...`（全仓）

命令（`server/` 目录）：

```powershell
$env:OPS_CX_FORMAL_DOWNLOADS=''
go test ./... -count=1 -timeout 12m -json
```

退出码：**1**（`go-test-all.exit`；原始流 `go-test-all.jsonl`，2.18 MB）。

包级结论：

| 结果 | 包 | 耗时 |
|---|---|---|
| pass | `cmd/ops`、`cmd/ops-mcp`、`internal/ai`、`internal/config`、`internal/crawl`、`internal/cxbuildvalidate`、`internal/cxcanonicaljson`、`internal/cxrendercontract`、`internal/domain/compliance`、`internal/domain/privacy`、`internal/domain/privacy/imagemeta`、`internal/domain/provenance`、`internal/externaldata`、`internal/layout`、`internal/markdownsyntax`、`internal/mock`、`internal/platformfmt`、`internal/reddit`、`internal/secure`、`internal/skills`、`internal/wechat`、`internal/documentparse` | 见 jsonl（documentparse 338.5s） |
| fail | `internal/db` | 720.1s（12m 保护超时 kill，包级 panic，无单测断言失败记录） |
| fail | `internal/app` | 761.805s（12m 保护超时 kill；被并行负载拖长） |

说明：

- 两条 C3 用例在本全量流中均 `pass`（0.35s / 0.40s）；OPT03 本流 `pass` 29.72s。
- `internal/db`、`internal/app` 的包级 kill 是本机并行 W16 切片 + Docker PG 负载下的资源/预算敏感问题；本次未在该运行中取得这两个包的干净收尾。分类见 §4.3、§4.4。

### 4.2 `go test ./internal/app -shuffle=on -count=1`

命令：

```powershell
go test ./internal/app -shuffle=on -count=1 -timeout 12m -json
```

退出码：**1**（`go-test-app-shuffle.exit`；原始流 `go-test-app-shuffle.jsonl`）。

汇总（`parse-jsonl.ps1` 解析）：**run=946，pass=932，fail=5**；包结论 `fail ops/internal/app 357.808s`（包级失败，5 条为单测断言失败）。

5 条失败用例与隔离复跑结果：

| 失败用例（shuffle 内） | 失败报文摘要 | 隔离复跑（5 条同组，14.988s） |
|---|---|---|
| `TestExternalImportPreviewCommitIdempotent` | `external_imports_test.go:171: imports=2, want 1`（幂等重复导入） | PASS（组内） |
| `TestAW11ArtifactDownloadRechecksSourceAndSecrets` | `POST /accounts/.../works => 404 want 200`（账号/作品未命中） | PASS 2.62s |
| `TestCX13TopicStockLegacyUnknownAdoption` | `POST /accounts/.../topics => 404 want 200` | PASS 0.21s |
| `TestW16V07TTSFailureKeepsLedger` | `want voice_provider_unavailable(502)，got 422 voice_capability_unsupported`（语音路由状态受前序用例播种影响） | PASS 0.25s（本流 synthesize 返回 502 符合预期） |
| `TestW13M01CandidateNotInjectedThenActiveInjected` | 候选记忆泄漏进 system prompt | PASS 0.29s |

隔离命令：

```powershell
go test ./internal/app -run 'TestExternalImportPreviewCommitIdempotent|TestAW11ArtifactDownloadRechecksSourceAndSecrets|TestCX13TopicStockLegacyUnknownAdoption|TestW16V07TTSFailureKeepsLedger|TestW13M01CandidateNotInjectedThenActiveInjected' -count=1 -v -timeout 5m
```

退出码：**0**（日志：`shuffle-fails-isolated.log`）。

判断：5 条均为**测试顺序 / 共享 env / 本机负载依赖的 flake**（与 `docs/18 §7.2` 记录的「级联受害者」模式一致：前序用例弄坏共享 env 后，后续用例批量 401/404），隔离不复现；**不是本切片 C3 改动引入**（改动仅给两条 C3 用例加环境 opt-in）。级联根因未在本切片深挖（属另一 W16 范围）。

> 记录口径说明：shuffle 流的 `-json` 中未录到 `TestC3CompleteWritesDualOfficeManifestHash` 与 OPT03 三个用例事件（同批其他用例已录），判断为测试二进制/流式日志在本机负载下的记录缺口；这两条 C3 已在 `go-test-all.jsonl` 与隔离复跑中验证通过，OPT03 已在隔离与 `go-test-all.jsonl` 验证通过，未据此宣称 shuffle 全绿。

### 4.3 `internal/db` 包隔离复跑（分类记录）

命令：`go test ./internal/db -count=1 -timeout 12m -json`

退出码：**1**（`go-test-db-isolated.exit` / `.jsonl`）。汇总：**run=44，pass=42，fail=0**；包结论 `fail ops/internal/db 355.852s`（包级 kill，无单测断言失败）。

- 挂起/未收尾用例：`TestExternalDataMigrationDownGuard`。
- 该用例单独复跑：`go test ./internal/db -run 'TestExternalDataMigrationDownGuard' -count=1 -v -timeout 5m` → 退出码 **0**，`PASS (10.28s)`（日志：`db-lasttest-isolated.log`）。

判断：db 包每个迁移用例都 `CREATE DATABASE` 隔离库并重放全量迁移 DDL，本机 Docker PG 下累计 DDL 开销大；包级超时/卡死是**环境与资源敏感**，单测本身不复现失败。W8 基线 db 包曾 372.8s 通过。本切片未改 db 包代码/断言。

### 4.4 其他包

`go-test-all.jsonl` 中除 `internal/db`、`internal/app` 外的 22 个包全部 `pass`；纯函数/配置/领域包无 DB 负载。

### 4.5 HC 定向回归

命令：`go test ./internal/app -run 'TestHC' -count=1 -timeout 5m`

退出码：**0**，`ok ops/internal/app 59.356s`（日志：`hc-targeted.log`）。HC-01~31 未删、未跳、未放宽。

### 4.6 证据文件索引（本目录）

| 文件 | 内容 |
|---|---|
| `c3-isolated-no-flag.log` | 修复前隔离复现：两条 C3 503 `scanner_unverified`（退出 1） |
| `c3-isolated-flag-on.log` | 带 `OPS_CX_FORMAL_DOWNLOADS=1` 隔离：两条 PASS（退出 0） |
| `c3-fixed-isolated.log` | 修复后隔离复跑（无 Shell 开关）：两条 PASS（退出 0） |
| `opt03-isolated.log` | OPT03 隔离单跑 PASS 33.73s |
| `go-test-all.jsonl` / `.exit` | `go test ./...` 原始 JSON 流与退出码（exit 1） |
| `go-test-app-shuffle.jsonl` / `.exit` | `internal/app -shuffle=on -count=1` 原始流（exit 1，5 flake） |
| `shuffle-fails-isolated.log` | 5 条 shuffle 失败隔离复跑全 PASS（退出 0） |
| `go-test-db-isolated.jsonl` / `.exit` | db 包隔离复跑（包级 kill，0 单测失败） |
| `db-lasttest-isolated.log` | db 挂起用例单跑 PASS 10.28s |
| `hc-targeted.log` | HC-01~31 定向回归 PASS（退出 0） |
| `parse-jsonl.ps1` / `extract-fail.ps1` | 本目录 jsonl 解析/失败提取脚本（只读分析，不改业务） |

## 5. 残留项核查（be03 脚本 / 设备 helper 扫描 / `web/dist`）

### 5.1 `scripts/be03-permission-matrix.mjs` 用途与是否需同步

- 用途：旧版 BE-03 权限矩阵生成器，只解析 `server.go` 路由注册 + handler 体文本标记，输出 `docs/acceptance/be03-permission-matrix.json/.md`。
- 现状：`node scripts/be03-permission-matrix.mjs --check` 退出码 **1**，报大量新增/移除路由漂移（脚本提交的清单长期滞后；其 `PERMISSION_MARKERS` 也不含新 helper 守卫）。
- CI 实际守卫：`scripts/check-route-permissions.mjs`（`docs/28:300` 登记于 e2e workflow）。`node scripts/check-route-permissions.mjs --check` 退出码 **0**：`BE-03 清单核对通过：677 条路由，可疑项 no_guard=405 no_ws=333 no_audit=520 未找到=0`。
- 结论：be03 旧脚本**未被 CI 调用**，产物滞后是历史残留；本次未重生成、未删脚本（避免越权扩大改动）。建议后续波次二选一：退役旧脚本，或对齐新生成器重生成清单。

### 5.2 设备 helper 静态权限扫描覆盖

- 现行 `check-route-permissions.mjs` 的 `REGISTRY_FILES` 已含 `agent.go`，设备命令/租约路由已被扫到；其 `GUARD_PATTERNS` 不含 `deviceCommandGuard`、`deviceGuard`、`requireDeviceFeature`、`deviceConnectorProofDevice` 等 helper，因此清单把这些实现标为 `no_guard_detected / no_workspace_filter_detected`（**文本未命中假阴，不等于越权**）。
- 实现侧核查：设备路由在会话中间件 + `agentGate` 之后；handler 用 `ident(r.Context())` 取 principal，租约/授权按 `workspace_id + user_id` 归属过滤（`loadActiveDeviceGrant` / `loadDeviceGrantByID`）。W15-A 已逐条复核 25 条路由：3 条真实缺口（活动租约跨工作区、命令入口 principal 归属）已最小修复并补回归；20 条 C 类为 helper 保护、实现已安全。
- 结论：**扫描名单/标记缺口（工具增强项），非已证实的越权缺陷**。建议把设备 helper 守卫补进 `GUARD_PATTERNS` 并复核标记，另立工具任务。

### 5.3 `web/dist` 空目录

- 现状：`web/` 下仅空 `dist/`；`git ls-files web` 为空（未跟踪）；CI workflow、`.gitignore`、前后端代码均无 `web/dist` 引用（D-224 已物理删除原 `web/`）。
- 结论：属删除残留空目录，安全可清；本切片按「不做无关重构」保留不动。建议后续清理波次删除 `web/` 空残留。

## 6. 仍阻塞 / 未闭环项

1. **本机全量 db/app 包收尾**：本机并行切片 + Docker PG 负载下两包包级超时；未在 Linux CI 复跑，不能据此判定产品回归。
2. **shuffle 5 条 flake**：隔离全过，级联根因（共享 env 污染链）未深挖；属另一 W16 范围。
3. **OPT03 本机全量稳定性**：计时/环境敏感根因未闭环；未改断言、未改产品代码。
4. **db 迁移包本机耗时**：DDL 重放累计开销大，包级预算敏感；未优化。
5. **外部资源豁免**：A-03/F-06 ≥8h 长跑、真实平台采集/真机/凭证/认证号/样表/证书/物理环境保持用户豁免，本切片未跑、未写通过。
6. 并行切片新增/改动文件（`w16_acd_*_test.go`、`content_conversion_test.go`、`conversion_matrix.go` 等）未触碰，其结论以对应切片报告为准。

## 7. 后续 §11 可执行步骤（建议，不在本切片执行）

1. **Linux CI 干净基线**：`ubuntu-latest` + `postgres:16-alpine`，串行 `go test ./... -p 1 -count=1`，对照本机 5 条 flake 与 db 包超时是否复现。
2. **db 迁移包稳定化**（另立任务）：评估串行执行、延长 `-timeout`、或迁移测试复用模板库以减少重复 DDL；不得删除/放宽迁移与约束断言。
3. **BE-03 脚本收口**：退役 `be03-permission-matrix.mjs` 旧产物，或对齐 `check-route-permissions.mjs` 重生成；把 `deviceCommandGuard` 等设备 helper 纳入 `GUARD_PATTERNS` 并人工复核标记。
4. **清理残留**：删除 `web/` 空目录。
5. **OPT03 本地加固**（如需）：单独立任务评审「非放松断言」的探针超时/退避改造；Linux/CI 基线优先。
