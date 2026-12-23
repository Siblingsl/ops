# W18-F02：本地可定位 flake / 测试稳定性（本地定位与最小修复）

- 任务：W18-F02；基线 HEAD `057d353e`；仓库 `F:\code\project\OPS`。
- 范围：仅 F-02 相关测试/守卫源码；未改 `docs/46/08/90` 等共享文档；未 `git add/commit/push`。
- 输入背景：`docs/42-evidence/RC-21/2026-12-23/w16/f02/report.md`（全量 shuffle 946 跑 5 失败，5 条隔离复跑全 PASS；OPT03 隔离 PASS 33.73s）。
- 环境：Windows + Docker Desktop PG `127.0.0.1:5440`；Go 1.24.5。并行切片当时在改 `renderer/desktop/agent_grants*` 等文件，本任务未触碰。

## 1. 结论总览

| W16 失败用例 | 根因分类 | 处置状态 |
|---|---|---|
| TestExternalImportPreviewCommitIdempotent（imports=2 want1） | 夹具行残留：两个外部导入用例在共享主人工作区遗留 preview 批次/来源，未清理 | **已根治并重复验证** |
| TestAW11ArtifactDownloadRechecksSourceAndSecrets（POST works 404 want200） | 测试会话泄漏：`TestComputerCommandOwnership` 注册 guest 后未 restore，父会话留在 guest 工作区，后续按主人工作区查账号 404 | **已根治并重复验证** |
| TestCX13TopicStockLegacyUnknownAdoption（POST topics 404） | 同上会话泄漏 | **已根治并重复验证** |
| TestW16V07TTSFailureKeepsLedger（422 voice_capability_unsupported，want 502） | 同上会话泄漏：`seedVoiceRoute` 在 guest 工作区落路由，后续按主人工作区解析路由未命中 | **已根治并重复验证** |
| TestW13M01CandidateNotInjectedThenActiveInjected（候选记忆泄漏进 system prompt） | 夹具状态残留：`TestBE01PersonalMemoryDedupAcrossWorkspaces` 在主人工作区确认了 active 记忆，用例结束未停用，注入后续用例 | **已根治并重复验证** |
| TestOPT03StatementTimeoutKeepsHealthzAvailable（时长/探针计数敏感） | 环境与负载敏感：断言窗口 29–35s、healthz 计数 ≥25 绑定 30s statement_timeout 契约；隔离复跑 33.74s / 32 checks 通过 | **仅定位，未改动**（环境敏感，见 §5） |

补充：定位过程中发现一处产品侧次要缺陷——外部导入「幂等回放已有批次」分支未把 `records` 从预览 jsonb 还原到响应 DTO（首预览有记录、回放响应 Records 为空）。已最小修复并纳入回归（见 §4）。

## 2. 逐条根因 / 修复 / 验证

### 2.1 TestExternalImportPreviewCommitIdempotent —— 导入批次/来源夹具残留

**根因**
包内所有用例共用同一个主人工作区与测试库（`env_test.go` TestMain 一次性建库）。以下两个用例向主人工作区落了行，但用例结束没有清理：

- `TestExternalImportWorkspaceIsolation`：`INSERT INTO external_data_source` + `external_data_import`（preview）。
- `TestExternalImportLinkText`：预览成功即 `INSERT INTO external_data_import`（preview 批次，`external_imports.go:253`），未清理。

`TestExternalImportPreviewCommitIdempotent` 的历史列表断言要求 `len(imports)==1`。shuffle 顺序下上述残留批次排在它之前时，计数变成 2。W16 全量日志里该用例失败在 `external_imports_test.go:177 imports=2, want 1`。

另：同库重复跑（`-count≥2`）时，上一轮遗留批次会让下次预览按文件摘要命中「已有批次」，走幂等分支；该分支当时未还原 Records（见 §4），第二轮起先在 `records=0` 暴露。

**修复（测试夹具隔离，未改断言阈值）**
- `TestExternalImportWorkspaceIsolation`：`t.Cleanup` 按 ID 删除其 `external_data_import` 与 `external_data_source`。
- `TestExternalImportLinkText`：`t.Cleanup` 按 `preview.ID` 删除其 `external_account_fact`、`external_data_import`，并按 `preview.SourceID` 删除来源。
- `TestExternalImportPreviewCommitIdempotent`：`t.Cleanup` 按 `preview.ID` 删除本用例事实行与批次，保证重复跑/后续用例不残留。

**验证**
- 定向子集 shuffle `-count=5`：45 跑 45 过，0 失败（`subset-shuffle-r4`，EXIT=0）。
- 外部导入专项 shuffle `-count=3`：全过（`ext-import-repro-r2.log`，`ok 17.385s`）。
- 隔离单跑 `-count=5`：5/5 过（`idem-alone-count5-r2.log`）。

### 2.2 / 2.3 / 2.4 AW11、CX13 404 与 V07 语音 422 —— 测试会话泄漏

**根因**
`TestComputerCommandOwnership`（`agent_computer_command_test.go`）通过 `env.registerClient(...)` 注册了一个 guest（`other`），用例内只做了 `other.expectErr(...)`，**没有调用 `other.restore(env)`**。

`registerClient` 会把 `env.client` / `env.csrf` 换成 guest 会话。未 restore 时，后续用例的 HTTP 请求都走 guest 的 cookie 工作区：

- AW11：`env.accounts(t)` 的共享夹具账号在主人工作区，guest 工作区按 ID 查账号 → 404（`accounts.go:112` 工作区不匹配返回 `errNotFound`）。
- CX13：同样按 guest 工作区查账号 → 404。
- V07 语音：`seedVoiceRoute(t, "tts", ...)` 用 `env.me(t).Workspace.ID` 落路由与 provider；父会话已是 guest 工作区，路由落进 guest 工作区。随后 `w16CreateConv` 重新登录主人建会话，合成时按主人工作区 `resolveRoute` 未命中 → 422 `voice_capability_unsupported`（`agent_voice.go` TTS 分支），而不是期望的 502 `voice_provider_unavailable`。

W16 全量顺序里，`TestComputerCommandOwnership` 紧接在这三条失败之前（见 `w16/f02/go-test-app-shuffle.jsonl` 的 run 事件顺序），与根因一致。

**修复**
- `TestComputerCommandOwnership`：`other.expectErr(...)` 之后补 `other.restore(env)`，把父会话（client/csrf）还原到注册前的主人会话。
- 未改动任何断言、未改产品语音路由语义。

**验证**
- 定向子集 shuffle `-count=5`（含泄漏源 + 三条受害用例）：45/45 过，0 失败（`subset-shuffle-r4`，EXIT=0）。
- 相关回归分组（W16V07/V08、W13M01、BE01、ExternalImport、CX13、AW11）：`ok 127.322s`（`related-regression-r1.log`）。
- 日志复核：`TestComputerCommandOwnership` 之后的下一个用例先 `POST /auth/login 200` 回到主人工作区再建会话，父会话已正确还原（`subset-shuffle-r3.jsonl`）。

### 2.5 TestW13M01CandidateNotInjectedThenActiveInjected —— active 记忆残留

**根因**
`TestBE01PersonalMemoryDedupAcrossWorkspaces`（`be01_personal_memory_workspace_dedup_test.go`）在首（主人）工作区把候选记忆确认成 `active`（`confirmedA.State=="active"`），用例结束只切回了工作区，**没有停用/删除这条 active 记忆**。

`personalMemorySystemBlock` 会注入当前工作区的 active 记忆。`TestW13M01...` 的第一条断言是「候选记忆不得注入」（期望 `injected==""`），主人工作区里残留的 BE-01 active 记忆被注入，于是失败。W16 日志泄漏文本为 `BE-01 复现：竞品报告先列证据和日期，再给建议`，与 BE01 用例一致。

仓库内其他 confirm 用例（`agent_personal_memory_test.go` M02/M03 等）均已有 `state='disabled'` 清理；唯独 BE01 缺失。

**修复**
- BE01 用例确认成功后注册 `t.Cleanup`：`UPDATE agent_personal_memory SET state='disabled', revision=revision+1 WHERE id=$1`（按记忆 ID，与当前会话工作区无关，清理确定）。
- 未改 W13M01 的断言，未改记忆注入产品逻辑。

**验证**
- 定向子集 shuffle `-count=5`：45/45 过（`subset-shuffle-r4`，EXIT=0）。
- 相关回归分组：`ok 127.322s`（`related-regression-r1.log`）。

## 3. 已回退的尝试：harness 级 guest 自动还原（避免扩大回归）

定位初期曾在 `registerClient` 内加 `t.Cleanup(func(){ g.restore(e) })`，意图是兜底所有忘记显式 restore 的用例。

实测：开启后 HC 批次在 `TestHC14_TransferOwner` 之后出现 `TestHC16/17/18/19/20/22/25` 共 7 条 `csrf_invalid` 403（`hc-cleanup-r1.jsonl`）；关闭该 harness 改动后 HC 批次恢复全绿（`hc-regression-r2.log`，`ok 75.098s`）。

判断：HC14 转让 owner 流程会轮换会话/csrf，`g.savedC/savedX` 是注册前快照，harness 在 defer 之后再把快照还原回去，与该用例的会话轮换状态相冲突。在 F-02 范围内未进一步拆解 HC14 会话模型；**该 harness 改动已整体回退，`env_test.go` 相对 HEAD 无净改动**。泄漏点改为在 `TestComputerCommandOwnership` 显式 restore（§2.2）。

> 备注：全仓 `registerClient` 调用点已逐文件核对，除已修复的 `agent_computer_command_test.go` 外，其余文件均有显式 restore；harness 兜底缺失的风险暂记为遗留观察项（§6）。

## 4. 产品侧次要修复：幂等回放批次未还原 Records

**缺陷**
`previewExternalImport` 命中「工作区 + 文件摘要」已有批次时（`external_imports.go:200` 起），现有分支只解码了 `Mapping/Headers/Errors`，没有从预览 jsonb 还原 `Records`。首预览 `result.Records` 落库在 `preview.records`（`external_imports.go:244`），回放响应却拿到空 Records，响应形态与首预览不一致；重复跑时先在 `records=0` 暴露。

**最小修复**
- 新增 `decodePreviewRecords(raw)`：从预览 jsonb 还原 `records`，空/损坏返回空切片（与 `decodeRowErrors` 同口径）。
- 幂等回放分支补 `existing.Records = decodePreviewRecords(previewRaw)`。
- 未放宽任何既有断言，未改路由/权限/契约字段。

**验证**
- 外部导入专项与子集 shuffle 全过（§2.1）。
- 注意：现有用例没有单独断言「回放已有批次的 Records 非空」，该产品分支的专属回归覆盖偏弱，列入 §6 未闭环项。

## 5. OPT03 复核结论：环境敏感，不硬改

`TestOPT03StatementTimeoutKeepsHealthzAvailable`（`opt03_test.go:71`）：
- 起 `pg_sleep(40)`，依赖库 `statement_timeout=30s` 取消；断言响应落在 **29–35s**、窗口内 healthz 探针 **≥25** 次、错误码 `database_timeout`。
- 隔离复跑：**PASS 33.741815s，healthz 32 checks**（`opt03-isolated-r1.log`），与 W16 记录的 33.73s 一致。

**评估**
- 断言窗口与探针计数直接绑定 30s statement_timeout 产品契约，按红线不得缩短/放宽。
- 测试自身夹具已收尾（probe server/ctx defer 清理；慢 SQL 由库超时取消，无残留连接依赖）。
- 剩余抖动来自 Windows + Docker Desktop PG 在并行负载下的取消回执与 healthz 响应延迟；本机/全量负载下时长与计数可能擦边。现有测试没有不改窗口、不改产品语义又能稳定消除抖动的加固点（探针改进程内直连会失去对真实 HTTP healthz 的覆盖；时钟锚点后移会掩盖真实超时回归）。

**结论**：环境/负载敏感，未改代码；建议以 Linux/CI 基线为准复测，本机偶发擦边不作为产品缺陷。

## 6. 修改文件清单（均在 `server/internal/app/`）

| 文件 | 改动 | 性质 |
|---|---|---|
| `agent_computer_command_test.go` | +1：`other.restore(env)` 显式还原父会话 | 测试隔离修复 |
| `be01_personal_memory_workspace_dedup_test.go` | +8：Cleanup 停用 BE-01 已确认 active 记忆；补 `context` 导入 | 测试夹具清理 |
| `external_imports_test.go` | +22：三处 Cleanup（idempotent 批次/事实、isolation 批次/来源、link-text 批次/事实/来源） | 测试夹具清理 |
| `external_imports.go` | +17：`decodePreviewRecords` + 幂等回放分支还原 Records | 产品次要缺陷修复 |
| `env_test.go` | 净改动 0（harness 自动还原尝试已回退） | — |

未触碰：`.gitignore`、`AGENTS.md`、`agent_run_test.go`、`e19_goal_*`、`需求.txt`、`debug.log`、`docs/46`，以及其他并行切片的改动。

## 7. 实跑命令 / 退出码 / 耗时

| 命令（在 `server/` 下） | 退出码 | 耗时 | 结果 |
|---|---|---|---|
| `go test ./internal/app -run '<5 条目标>' -count=1 -v -timeout 5m` | 0 | — | 5/5 PASS（`isolated-group-r1.log`） |
| `go test ./internal/app -run '<子集 8 条>' -shuffle=on -count=5 -json`（r3，含早期版本） | 0 | — | 40/40 PASS（`subset-shuffle-r3.jsonl`） |
| `go test ./internal/app -run '<子集 9 条>' -shuffle=on -count=5 -json`（r4，含 link-text 清理） | 0 | — | 45/45 PASS（`subset-shuffle-r4.jsonl`） |
| `go test ./internal/app -run 'TestExternalImport\|TestW14B' -shuffle=on -count=3 -v` | 0 | 17.385s | 全 PASS（`ext-import-repro-r2.log`） |
| `go test ./internal/app -run 'TestExternalImportPreviewCommitIdempotent' -count=5 -v` | 0 | 10.701s | 5/5 PASS（`idem-alone-count5-r2.log`） |
| `go test ./internal/app -run 'TestHC' -count=1 -timeout 5m`（回退后） | 0 | 75.098s | 全 PASS（`hc-regression-r2.log`） |
| `go test ./internal/app -run 'TestHC\|TestGrant\|TestAgentGrant\|Guard' -count=1 -timeout 5m` | 0 | 192.594s | 全 PASS（`hc-grant-regression.log`） |
| `go test ./internal/app -run 'TestW16V07\|TestW16V08\|TestW13M01\|TestBE01\|TestExternalImport\|TestCX13\|TestAW11' -count=1 -timeout 5m` | 0 | 127.322s | 全 PASS（`related-regression-r1.log`） |
| `go test ./internal/app -run 'TestOPT03StatementTimeoutKeepsHealthzAvailable' -count=1 -v` | 0 | 33.74s | PASS，32 checks（`opt03-isolated-r1.log`） |
| `go vet ./internal/app` | 0 | — | 无告警 |
| `go test ./internal/app -shuffle=on -count=1 -timeout 12m`（全量 r1，link-text 修复前） | 1 | 中途被停 | 不完整；idempotent 仍 imports=2（`full-shuffle-r1.*`） |
| `go test ./internal/app -shuffle=on -count=1 -timeout 12m`（全量 r2，修复后） | 1 | 792.049s（13m12s 被 kill） | 不完整：跑到 1436 用例，11 条失败；**目标 5 条中已跑的 ext idempotent、CX13 PASS，其余 3 条在被杀前未轮到**；11 条失败均不在 W16 原始 5 条内（见 §8） |

## 8. 未闭环项 / 风险

1. **全量 shuffle 未在本机干净跑完**：r2 在 13m12s 被 `go test` 超时 kill（卡在 `TestI2ModelCallDoesNotHoldRowLock`），叠加并行切片在改代码，全量结果不可作为回归判定。目标 5 条的结论以定向重复 shuffle 为准；建议在空闲 Linux/CI 环境补一次全量 `-shuffle=on -count=1` 复核。
2. **r2 观察到的 11 条非目标失败**（未逐条诊断，超出 F-02 范围）：
   `TestA1SimulatedModelDemo`、`TestFN11TodayOpsAggregateAndIsolation`、`TestAW01BootstrapFeatureSwitchesDefaultTiering`、`TestOPT02SlowModelDoesNotHoldTransactionOrDelayDashboard`、`TestA1FabricationNudgeThenBlockOverHTTP(/nudge-then-block)`、`TestToutiaoGatesPromptAndVersionRestore(/long_article)`、`TestP8ProductionRunnerFillsAndSubmitsWechatAPITask`、`TestOPT12HotIndexAndBatchPerformance`、`TestW1403P05RunMCPCallRouteAndCatalog`。
   抽样表现：P8 `task=state queued attempt 0, want submitted/1`；A1 `agent_feature_unavailable 409`；OPT02 耗时 37.99s。多为负载/会话/开关状态敏感，需各自切片或干净基线复核，本任务未改其代码。
3. **幂等回放 Records 缺专属回归断言**：`external_imports.go` 回放分支还原 Records 的修复目前由外部导入专项间接覆盖；建议后续补一条「commit 后再次 preview 命中已有批次、Records 仍为 2 且 Idempotent=true」的断言锁定该产品分支。
4. **harness 级 guest 自动还原未落地**：为避免 HC14 会话回归而回退；当前依赖各调用点显式 restore。若后续再出现 guest 会话泄漏，需先解 HC14 转让流程的会话/CSRF 快照冲突，再考虑兜底。
5. **OPT03 本机擦边风险保留**：时长/计数断言未动；高负载下可能擦边，以 CI/Linux 基线为准。

## 9. 证据日志位置

`docs/42-evidence/RC-21/2026-12-23/w18/f02/`：
- `isolated-group-r1.log`、`idem-alone-count5-r2.log`
- `subset-shuffle-r3.jsonl/.exit/.err`、`subset-shuffle-r4.jsonl/.exit/.err`
- `ext-import-repro.log`（修复前复现）、`ext-import-repro-r2.log`（修复后）
- `hc-regression.log`（harness 回归对照）、`hc-cleanup-r1.jsonl`（harness 开启时 HC 失败）、`hc-regression-r2.log`（回退后 HC 全绿）
- `hc-grant-regression.log`、`related-regression-r1.log`
- `opt03-isolated-r1.log`
- `full-shuffle-r1.*`、`full-shuffle-r2.*`（不完整全量，原始记录）
