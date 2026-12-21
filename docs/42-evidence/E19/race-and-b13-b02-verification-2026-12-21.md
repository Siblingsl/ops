# E-19 `-race` 补跑 + B-13 / B-02 链路核验证据（2026-12-21）

- 环境：Windows PowerShell 7.6.4；`go version go1.24.5 windows/amd64`（`server/go.mod` 指令 `go 1.26.0`，构建自动使用 toolchain 1.26.10）；本地 PostgreSQL `localhost:5440` 在线。
- 执行前置：`$env:PATH = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + $env:PATH`；go test 前 `$env:NO_PROXY='127.0.0.1,localhost,::1'`。
- 本轮性质：只读核验 + 运行测试 + 写本证据文件；未改任何业务代码、未做 git add/commit/push。工作树中存在其它任务遗留的未提交改动（`writing.go`、`r4.go`、`cx_build_validate.go`、`desktop/src/main.ts` 等），均未触碰。
- 脱敏：下文不含真实密钥、令牌、会话 Cookie 或用户私有数据；测试夹具中的 UUID 不收录。

## 1. B-13（CF-CX-17 / T-CX24 CLI 残余）核验

### 1.1 代码核查结论（均已在源码定位）

| 核验点 | 实现位置 | 结论 |
| --- | --- | --- |
| 退出码 0/1/2/3/4/6 稳定映射 | `server/cmd/ops/cli_error.go:23-30`（码值）、`:75-81`（未分类归 1）、`:85-94`（HTTP 状态分类：401/403→2，404/410→4，其余→3） | 已实现 |
| 临时目录先写、fsync、原子 rename 转出；失败清理不留半文件 | `server/cmd/ops/verify.go:438-499`（staging 目录 + 逐条 `os.Rename`）、`:541-579`（`writeExportFile` 临时文件→`Sync`→rename） | 已实现 |
| 跨源重定向不跟随、不转发凭证 | `server/cmd/ops/cli_error.go:111-117`（`cliCheckRedirect`：跨源删 `Authorization`/`Cookie`，返回 `http.ErrUseLastResponse`；同源保留凭证）、`:120-125`（只读 HTTP 客户端） | 已实现 |
| 只读、不建 running build | `server/cmd/ops/verify.go`（仅 `http.MethodGet`）；`main.go:47-50` 仅挂 `verify/export`，无 `build` 子命令；源码守卫测试 `TestVerifyCommandsAreReadOnlySource` | 已实现 |
| 目标路径穿越 / 覆盖门禁 | `verify.go:502-509`（`exportSafeName` 取末段、拒绝 `.`/`..`）、`:512-537`（`ensureExportDir` 非空/非目录未 `--overwrite` 拒绝）、`:542-548`（已存在未覆盖拒绝） | 已实现 |
| 离线范围说明 / 不重放隐私扫描 | `verify.go:176-202`（scope=`local_integrity`）、`:260`（`Rescan="not_performed"`） | 已实现 |

### 1.2 实测命令与结果

工作目录 `server/`。

命令 A（定向用例）：

```
go test ./cmd/ops/ -run 'TestVerify|TestEnsureExport|TestWriteExport|TestValidateCLI|TestExportSafe' -count=1 -v
```

- 结果：**PASS，17/17 通过，0 失败**；包耗时 `0.110s`（命令墙钟约 3.3s）。
- 覆盖：退出码矩阵、401→2、base-url 不合规→6、目录/文件冲突→2、原子写无临时残留、半途失败 staging 清理、跨源重定向不跟随且无凭证转发、同源凭证保留、离线归档通过/篡改检出/重复资产序列、overwrite 门禁、穿越文件名剥离、只读源码守卫。

命令 B（整包）：

```
go test ./cmd/ops/ -count=1
```

- 结果：**PASS，17/17 通过，0 失败**；包耗时 `0.120s`（命令墙钟约 2.2s）。包内实际测试函数 17 个（另有 1 个小写 helper `testManifest`，非测试）。

### 1.3 T-CX24 子项证据对照（docs/24:1648）

| T-CX24 子项 | 本轮证据 | 状态 |
| --- | --- | --- |
| 篡改退出 1 | `TestVerifyLocalDirDetectsTampering`（产物字节不符→OK=false） | 有单测证据 |
| 离线范围说明 | `TestVerifyLocalDirAcceptsIntactArchive`（scope=`local_integrity`、`Rescan=not_performed`） | 有单测证据 |
| 权限与 WARN | 权限：`TestVerifyRemoteUnauthorizedMapsToGateCode2`（401→2）；WARN 未确认分支见下方缺口 | 部分覆盖 |
| 目标路径穿越和覆盖 | `TestExportSafeNameStripsTraversal`、`TestEnsureExportConflictReturnsGateCode2`、`TestWriteExportFileRespectsOverwrite` | 有单测证据 |
| 无半文件 | `TestEnsureExportBuildStagingCleanupOnFailure`、`TestWriteExportFileAtomicNoLeftover` | 有单测证据 |
| 认证重定向安全 | `TestVerifyRemoteCrossOriginRedirectNotFollowed`、`TestExportSafeRedirectPolicyStripsCrossOriginCredentials` | 有单测证据 |
| 不建 running | `TestVerifyCommandsAreReadOnlySource` + `main.go` 无 build 子命令 | 有单测证据 |

### 1.4 B-13 缺口 / 未验证项（不记为已完成）

1. **真实会话/平台联调未做**：上述用例全部基于 `httptest` 本地夹具；Q-CX-07（docs/24:1730）要求的“真实未授权/授权/WARN/失权/跨源重定向测试与脱敏日志”无真实环境证据。
2. **失权（会话中途失效/过期）**：无专门用例覆盖。
3. **CLI 对 WARN 未确认的专属反馈**：规格（docs/24:1023）要求未确认 WARN 时返回 `privacy_unacknowledged` 并引导 UI；当前实现把隐私自洽失败归为 `OK=false`/退出码 1（`verify.go:261-268`、`:168-170`），未见独立的 WARN 门禁退出原因与对应测试。
4. **CSRF**：CLI 仅复用会话 Cookie 头（`verify.go:384-386`），未见 CSRF token 采集/回传逻辑；与 Q-CX-07 前置待确认项一致，本轮未验证服务端是否接受该会话格式。
5. **双端 E2E CLI 配对**：本轮未运行桌面/浏览器端与 CLI 的配对旅程。

## 2. B-02（下载门禁 Q-CX-03/04 收口）核验

### 2.1 代码核查结论

- **双条件门禁**：`OPS_CX_FORMAL_DOWNLOADS=1` 开关（`server/internal/app/cx_privacy_health.go:18-20`，默认关）**且**扫描器健康模型通过（`cxPrivacyScannerHealthOK`，`:142-145`），才解除 `scanner_unverified`。
  - 下载门禁：`cx_build_downloads.go:53-56`。
  - 隐私回执写入：`cx_build_downloads.go:182-184`。
  - complete 链路：`cx_build_validate.go:326-335`（任一不满足按 `scanner_unverified` 失败，不写 `built`）。
- **complete → built**：`cx_build_validate.go:374-382`（`UPDATE work_build SET status='built'`，写 manifest 与摘要，完成后审计 `work_build_complete`，记录 `manifest_sha256`）。
- **四类产物下载与审计**（`cx_build_downloads.go`）：
  - 构建产物：`downloadCXBuildArtifact:223-265`，审计 `work_build_download`（artifact_id/name/kind/sha256）。
  - 图片证据 CSV：`downloadCXBuildEvidenceCSV:267-304`，清单绑定字节/MIME/摘要不符回 409，审计 `work_build_download`。
  - 清单 JSON：`downloadCXBuildManifest:306-332`，规范字节 + 摘要校验，审计 `work_build_download`。
  - 隐私回执：`ackCXBuildPrivacy:128-221`，审计 `work_build_privacy_ack`（report_hash/finding_count）；回执只绑定当前报告哈希，不改 manifest。
- **健康模型**：`cx_privacy_health.go:68-125`（canary 正反例、编码夹具、缺失/误报/漏报判失败）；`:128-139` 版本+TTL 缓存；`:161-169` 只读端点 `GET /api/v1/cx/privacy-scanner/health`，审计 `cx_privacy_scanner_health`。
- 路由登记：`server/internal/app/routes_register.go:55,61-64`。

### 2.2 实测命令与结果

工作目录 `server/`。

命令 A（任务指定定向子集）：

```
go test ./internal/app -run 'TestCXBuildDownload|TestPrivacyHealth|TestCXBuildFormal|TestPrivacyScanner' -count=1 -v -timeout 280s
```

- 结果：**PASS，9/9 通过，0 失败**；包耗时 `6.432s`（命令墙钟约 9.3s）。
- 通过明细：
  - `TestCXBuildDownloadGateBindsCurrentUserReportAndEveryWarning`（本人报告哈希 + 全部 WARN 才放行；viewer 不可写回执；他人回执不复用；截断 WARN 列表保持关闭）
  - `TestCXBuildDownloadGateFormalFlagOffDeniesScannerUnverified`（flag 关 → `scanner_unverified`）
  - `TestCXBuildDownloadGateFormalFlagOnHealthyAllowsClear`（flag 开 + 健康通过 → `clear` 放行）
  - `TestCXBuildDownloadGateHealthFailureDeniesScannerUnverified`（健康模型失败 → `scanner_unverified`）
  - `TestPrivacyHealthModelHealthyBaseline` / `TestPrivacyHealthCanaryCoversEveryActiveRule` / `TestPrivacyHealthMissingCanaryIsUnhealthy` / `TestPrivacyHealthFalsePositiveIsUnhealthy` / `TestPrivacyHealthEndpointReturnsReadOnlyReport`

命令 B（complete→built 四类产物旅程 + 清单/回执闭环，补充子集）：

```
go test ./internal/app -run 'TestCXFormalJourney|TestCXBuildManifestDownload|TestCXBuildPrivacyAck|TestCXBuildOutputSelection' -count=1 -v -timeout 280s
```

- 结果：**PASS，8/8 通过，0 失败**；包耗时 `10.363s`（命令墙钟约 13.2s）。
- 通过明细：
  - `TestCXFormalJourneyStableHTMLCompleteAndDownload`（stable_html：complete→built→下载，正文/manifest/响应头哈希一致）
  - `TestCXFormalJourneyCardsCompleteAndDownload`（xhs_cards：ZIP 包 complete→built→下载校验）
  - `TestCXFormalJourneyCoverCompleteAndDownload`（cover_images：ZIP 包 complete→built→下载校验）
  - `TestCXFormalJourneyLongImageCompleteAndDownload`（long_image：PNG complete→built→下载校验）
  - `TestCXFormalJourneyFlagOffControl`（flag 关：complete 回 503 `scanner_unverified`、不置 built；人工置 built 后下载仍 409 `scanner_unverified`）
  - `TestCXBuildManifestDownloadUsesCanonicalBytesAndSharedGate`（清单规范字节、`X-Content-SHA256`、`Cache-Control: private, no-store`）
  - `TestCXBuildPrivacyAckRejectsIncompleteAndStaleReport`（部分 WARN 回执 422、错 report_hash 409、齐全后放行、重复回执复用）
  - `TestCXBuildOutputSelectionExcludesIntermediateHTML`（中间 base HTML 不得作为选定产物）

### 2.3 B-02 缺口 / 未验证项（不记为已完成）

1. **双端 E2E 真实旅程未跑**：UB-02-4 要求的非注入双端（桌面/浏览器）创建构建→complete→下载四类产物→哈希校验旅程，本轮未运行 Playwright E2E；上述 Go 集成用例经本地测试 HTTP 服务打通，不等同双端 E2E 通过。
2. **evidence.csv 下载链路本轮未重跑**：`cx_evidence_exports_test.go`（含 BOM、篡改清单绑定 409 等）未在本次子集内执行；代码路径已读（见 2.1），但其本轮实测结果未收录。
3. **viewer 只读下载边界、跨工作区越权访问**：本轮定向子集未逐条复核；门禁代码依赖会话中间件的工作区隔离，需在相应旅程/权限用例中补证据。
4. 工作树中 `cx_build_validate.go`、`cx_build_artifacts.go` 存在并发任务的未提交改动；核验中途曾出现一次编译失败（`cx_build_artifacts.go:11` `image/png` 未使用 + 瞬时未定义助手函数），随后复查 `go build ./internal/app/` 与 `go vet ./internal/app/` 均通过（exit 0）。本工单未修改该文件。

## 3. E-19 `-race` 补跑

### 3.1 `go vet` 既有告警（已知记录，不作为测试失败放宽依据）

```
go vet ./internal/documentparse/
```

- 退出码 1，告警：`internal\documentparse\wasm_memory_windows.go:71:30: possible misuse of unsafe.Pointer`（`unsafe.Slice((*byte)(unsafe.Pointer(m.base)), ...)`，`m.base` 为整数基址）。
- 定性：既有静态告警，本轮未改动该处；不据此跳过、放宽或删除任何测试。

### 3.2 documentparse `-race` 实测

工作目录 `server/`。

命令 C（整包，首跑）：

```
go test -race ./internal/documentparse/ -count=1 -timeout 280s -v
```

- 结果：**FAIL，280.102s 超时中止**（`panic: test timed out after 4m40s`），未跑完整个包。
- 已观测到的通过用例：`TestAdversarialDOCXRejectsTooManyEntries`（28.24s）、`TestAdversarialDOCXRejectsPathTraversalEntry`（85.62s，3 子项均过）、`TestAdversarialDOCXRejectsEmptyArchive`（31.85s）、`TestAdversarialDOCXRejectsDuplicatePartName`（29.04s）、`TestAdversarialDOCXRejectsEmbeddedBinEntry`（27.57s）。
- 已观测到的失败用例：`TestAdversarialDOCXRejectsPathTraversalEntry/parent-dir-deep`（34.20s）、`TestAdversarialDOCXRejectsNonZipBytes`（33.88s）、`TestAdversarialDOCXRejectsEmptyArchive`（31.85s）、`TestAdversarialDOCXRejectsDirectoryOnlyEntries`（35.75s）。失败时返回泛化 `parser module failed`、`ErrorCode` 为空，未见业务断言不匹配。

按耗时拆子集后补跑（记录各子集结果）：

| 子集（`-run`） | 结果 | 明细 |
| --- | --- | --- |
| `TestAdversarial` | **FAIL**，280.111s 超时中止 | 通过：PathTraversal（85.62s，3 子项过）、EmptyArchive 27.57s、DuplicatePartName 28.36s、EmbeddedBin 26.85s；失败：TooManyEntries 33.13s、NonZipBytes 31.47s、DirectoryOnlyEntries 34.22s；`TestAdversarialXMLPartsRejectDTDEntityVariants` 卡在 wazero 寄存器分配（postRegAlloc/regalloc），触发全局超时；其后用例未到达 |
| `TestE19ResourceMatrix\|TestA21\|TestQA26` | **FAIL**，7.777s | 跳过（设计性 env 门控）：E19ResourceMatrix×4（需 `E19_PROBE=1`）、A21Baseline/Cost/Inflate×3（需 `A21_BASELINE=1`）；失败：`TestA21ThirtyTwoMiBWithinSLA`（worker 子进程 `fatal error: runtime: cannot allocate memory`）；通过：QA26ProbeThirtyTwoMiBDocumentEntryWindowsWorker 2.48s、QA26ProbeThirtyTwoMiBWorkerJobPeak 2.58s |
| `TestWASISourceMatchesGeneratedArtifact\|TestWindowsWASIMemoryAllocatorGrowthAndLimits\|TestParserRejectsUnknownExtensionWithoutReadingFilesystem` | **PASS**，55.727s | 3/3 通过；`TestParserRejectsUnknownExtension` 54.63s（race 下偏慢但通过） |
| `TestParseDOCX\|TestParseCSV\|TestParsePDF` | **FAIL**，280.098s 超时中止 | 失败：`TestParseCSVReportsExtractedAndInjectedCharacters`（worker 子进程 OOM，0.09s 即报）；通过：`TestParseCSVRejectsEncodingAndShapeLimits` 111.04s（4 子项过）、`TestParseDOCXExtractsTextAndRejectsExternalLinksAndMacros` 109.95s；`TestParseDOCXRequiresDirectExtendedPropertiesPagesDeclaration` 卡在 wazero 编译/regalloc，全局超时；其后用例未到达 |

基线对照（无 `-race`，同机当前工作树）：

- `go test ./internal/documentparse/ -run 'TestA21ThirtyTwoMiBWithinSLA' -count=1`：**PASS 6.39s**，峰值 186.2 MiB（低于 256 MiB SLA）。
- `go test ./internal/documentparse/ -run 'TestParseCSVReportsExtractedAndInjectedCharacters' -count=1`：**PASS 2.55s**。
- 既有基线日志 `server/test-results/e19-docparse-full.log` 记录无 race 整包 `ok 484.143s`（历史记录，非本轮实测）。

### 3.3 app 侧 `-race` 实测

命令 D：

```
go test -race ./internal/app -run 'TestE19|TestParse|TestDocumentParse' -count=1 -v -timeout 280s
```

- 结果：**PASS，6/6 通过，0 失败**；包耗时 `13.081s`（命令墙钟约 70.8s）。
- 通过明细：`TestE19GoalBudgetConcurrentClaimNoOverdeduct`、`TestE19ProviderCallCancelAbortsWithoutRetry`、`TestE19ProviderCallInFlightCancelDoesNotRetry`、`TestE19ProviderCallFirstTokenTimeoutDoesNotRetry`、`TestParseMDSections`、`TestParsePublishLink`。
- 本子集日志中**未出现** `WARNING: DATA RACE`。

### 3.4 失败定性（基于实测，不下未证实结论）

1. 本轮所有 `-race` 日志中**未检出数据竞争报告**（无 `WARNING: DATA RACE`）。
2. 观测到两类 race 下失败模式：
   - **Worker 子进程超内存上限**：race 插桩后的测试可执行文件作为解析 worker 启动，wazero 解码/编译阶段超过 256 MiB 作业内存上限（`limits_windows.go:27`），报 `runtime: cannot allocate memory`。受影响：`TestParseCSVReportsExtractedAndInjectedCharacters`、`TestA21ThirtyTwoMiBWithinSLA`；两者无 race 基线均通过。
   - **in-process WASI 调用超 30s 上下文**：`runWASI` 上下文 30s（`runner.go:171`）；race 下 wazero 模块编译/实例化显著变慢，部分调用超时后返回泛化 `parser module failed`、`ErrorCode` 为空；个别会话在 wazero 寄存器分配阶段挂起，触发测试进程全局 280s 超时。
3. Adversarial 少量用例在不同次 race 运行间时过时败（如 `TestAdversarialDOCXRejectsEmptyArchive`：整包跑失败、Adversarial 子集跑通过），表现为围绕 30s 边界的时序抖动，未观察到确定性断言失败。

### 3.5 本轮 `-race` 未覆盖项（不记为已完成）

- 整包 `internal/documentparse/` 未能在 280s 内跑完；下列用例本轮未在 race 下执行：
  - `TestAdversarialBareDoctypeExternalSystemIsInert`、`TestAdversarialMainDocumentDoesNotExpandUnknownEntities`、`TestAdversarialPDFRejectsCorruptBytes`、`TestAdversarialCSVRejectsEmpty`、`TestAdversarialParseRejectsOversizedPayloadWithoutFilesystemAccess`；
  - 除 `TestParseDOCXExtractsTextAndRejectsExternalLinksAndMacros` 外的多数 in-process `TestParseDOCX*`、`TestParsePDF*`；
  - `TestParseFiveMiB/SixMiB/EightMiBDocumentEntryThroughWindowsWorker`、`TestParseSixMiBDocumentEntryConcurrentWindowsWorkers`（worker 子进程，race 下预计受 256 MiB 上限影响，本轮未跑）。
- E19 资源矩阵 ×4、A21 基线/成本/膨胀 ×3 为 env 门控跳过，本轮未开启对应环境变量。
- 未在 race 下复核 HC-01~HC-31 与 `server/internal/app` 其余大包用例。

## 4. 本轮产物与边界

- 新增文件：`docs/42-evidence/E19/race-and-b13-b02-verification-2026-12-21.md`（本文件）。
- 未改：业务代码、配置、测试、文档其它条目；未执行 git add/commit/push。
- 遗留阻塞 / 建议主窗口跟进：
  1. documentparse `-race` 在本机受 30s WASI 上下文与 256 MiB worker 上限双重约束，wazero 编译插桩后超时/抖动；需评估放宽 worker 内存上限、拉长单调用上下文或拆分 wazero 编译缓存后再跑整包 race。
  2. B-02 双端 E2E 与 evidence.csv 下载实测尚缺证据；B-13 真实会话/平台联调、失权用例、WARN 专属反馈与 CSRF 回传待补。
