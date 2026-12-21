# W6-E19：documentparse `-race` 整包超时诊断 + G7-09/G7-10 本地 mock 合同补齐（2026-12-21）

> 脱敏证据：仅记录机器配置、命令、耗时、通过/失败计数与是否 DATA RACE，不含文档正文、路径或密钥。
> 本文件不覆盖既有 `race-and-b13-b02-verification-2026-12-21.md`。

## 0. 环境与口径

- 机器：ASUS TUF Gaming F15 FX506HCB；Intel Core i5-11400H（6 核 / 12 线程）；16 GiB RAM；Windows 11 64 位。
- 工具链：`go version go1.26.10 windows/amd64`（toolchain 自动下载；任务基线 Go 1.24.5）。
- 本机 PostgreSQL localhost:5440 在线；documentparse 包本身不依赖数据库。
- 运行前置：`$env:PATH = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + $env:PATH`；`$env:NO_PROXY='127.0.0.1,localhost,::1'`。
- 分类口径：① 默认 `-timeout 10m` 不够；② 测试组织 / 每用例串行与资源竞争；③ 真实缺陷（worker 进程 / 临时文件 / goroutine / WASI 实例泄漏或清理缺失）。

## 1. 结论（根因判定）

**根因：类别 ② 为主（测试组织 + 每次调用重复编译 wazero 模块），叠加 `-race` 插桩导致的编译变慢与 worker 二进制内存基线抬高；不是类别 ③ 的代码泄漏缺陷。**

- 全程所有 `-race` 运行 **0 次 DATA RACE**；未发现 worker 进程、临时文件、goroutine、WASI 实例泄漏或清理缺失。
- 把默认 10m 上限抬到 30m 仍在 1800.149s 被全局超时中止（类别 ① 单独不成立）；真正的约束是**单次 WASI 30s 上下文**与 **worker 256MiB 作业对象上限**在 race 插桩下被突破。
- 非 race 常规整包基线：`go test ./internal/documentparse/ -count=1 -timeout 30m -v` → **PASS，245.782s**（wall 248.46s），全部用例通过。说明生产构建口径下解析链路无缺陷；问题只出现在 race 测试环境。

### 1.1 源码走读（生命周期 / 泄漏核查）

- Worker 子进程（`runner.go` `parseWithWindowsWorker`）：`cmd.Wait()` 回收；`limit.Close()` 释放作业对象（`KILL_ON_JOB_CLOSE`，`limits_windows.go:26`）；stdin 显式关闭；stdout/stderr 为内存缓冲；**无临时文件**；启动失败/写 stdin 失败/关 stdin 失败均 `Kill + Wait` 回收。
- WASI 实例（`runner.go` `runWASIContext`）：`runtime.Close(ctx)` 延迟关闭，回收编译模块与实例；本函数未 spawn goroutine；编译模块由 runtime 统一关闭。
- 包内共享可变状态：`parserSlots` 为容量 2 的信号量通道（`runner.go:29`），Parse 取槽后 defer 释放；`service.go` 的 handler 槽位同理。未见并发写共享变量。
- 观测到的失败栈（worker 内 `runtime.persistentalloc` / GC sweep）发生在 **wazero 解码/编译 6.2MB parser.wasm** 期间（`runner.go:187` `CompileModule`），属于内存上限触顶，不是句柄/实例/goroutine 累积泄漏。

### 1.2 两类 race 下失败形态

1. **进程内 WASI 30s 上下文超时**：race 插桩使 wazero 解码/编译变慢，单次调用超过 `runWASIContext` 的 30s context，回执为 `parser module failed`（`runner.go:199`）。受影响：大部分 Adversarial、ParseDOCX、CSV 形状/编码拒绝、未知扩展名元数据用例。
2. **Worker 子进程 OOM**：race 测试二进制自带 race 运行时内存基线，叠加 wazero 解码，超过 256MiB 作业对象上限（`limits_windows.go:27`），子进程 `runtime: cannot allocate memory`；父进程回执 `document parser worker failed`。受影响：5/6/8 MiB Windows worker、并发 worker。
3. **大文件 worker 超 SLA**：32MiB worker 在 race 下超过 40s 测试 SLA（`qa21_scaling_probe_windows_test.go:276`）。

## 2. `-race` 重跑记录（命令 / 耗时 / 结果 / DATA RACE）

原始日志：`server/test-results/e19/`（未入库）。

### 2.1 整包（30m 上限）

- 命令：`go test -race ./internal/documentparse/ -count=1 -timeout=30m -v`
- 结果：**FAIL**，`1800.149s`（命中 30m 全局超时），ELAPSED 1812.89s；日志 `race-full-30m.log`。
- 计数：**5 PASS / 22 FAIL / 7 SKIP**；**DATA RACE = 0**。
- 未跑到（全局超时中止）：Linux service 用例（Windows 本就 build-tag 跳过）、后续 ParseDOCX 流式/接受类用例、PDF 用例、WASM 源校验/内存分配器用例等。

通过明细（整包日志）：

| 用例 | 结果 | 耗时 |
|---|---|---|
| TestAdversarialDOCXRejectsDirectoryOnlyEntries | PASS | 28.02s |
| TestAdversarialDOCXRejectsDuplicatePartName | PASS | 29.56s |
| TestAdversarialParseRejectsOversizedPayloadWithoutFilesystemAccess | PASS | 0.03s |
| TestQA26ProbeThirtyTwoMiBDocumentEntryWindowsWorker | PASS | 2.84s |
| TestQA26ProbeThirtyTwoMiBWorkerJobPeak | PASS | 3.11s |

失败明细（整包日志，类别见 §1.2）：

| 用例 | 耗时 | 失败形态 |
|---|---|---|
| TestAdversarialDOCXRejectsTooManyEntries | 35.28s | 进程内 WASI 30s |
| TestAdversarialDOCXRejectsPathTraversalEntry（3 子例） | 95.01s | 进程内 WASI 30s |
| TestAdversarialDOCXRejectsNonZipBytes | 34.82s | 进程内 WASI 30s |
| TestAdversarialDOCXRejectsEmptyArchive | 32.02s | 进程内 WASI 30s |
| TestAdversarialDOCXRejectsEmbeddedBinEntry | 30.14s | 进程内 WASI 30s |
| TestAdversarialXMLPartsRejectDTDEntityVariants（12 子例） | 375.36s | 进程内 WASI 30s |
| TestAdversarialBareDoctypeExternalSystemIsInert | 34.42s | 进程内 WASI 30s |
| TestAdversarialMainDocumentDoesNotExpandUnknownEntities | 36.91s | 进程内 WASI 30s |
| TestAdversarialPDFRejectsCorruptBytes | 34.05s | 进程内 WASI 30s |
| TestAdversarialCSVRejectsEmpty | 39.10s | 进程内 WASI 30s |
| TestA21ThirtyTwoMiBWithinSLA | 44.51s | 大文件 worker 超 SLA |
| TestParseCSVReportsExtractedAndInjectedCharacters | 0.11s | Worker OOM |
| TestParseCSVRejectsEncodingAndShapeLimits（4 子例） | 165.30s | 进程内 WASI 30s |
| TestParseDOCXExtractsTextAndRejectsExternalLinksAndMacros | 37.99s | 进程内 WASI 30s |
| TestParseDOCXRequiresDirectExtendedPropertiesPagesDeclaration（3 子例） | 115.30s | 进程内 WASI 30s |
| TestParseDOCXRejectsCaseInsensitiveDuplicatePartNames | 35.29s | 进程内 WASI 30s |
| TestParseDOCXRejectsNonCanonicalPartPath | 42.00s | 进程内 WASI 30s |
| TestParseDOCXRejectsEncryptedZIPEntryFlag | 41.76s | 进程内 WASI 30s |
| TestParseDOCXMinimalOPCPackageAndRejectsExternalRootRelationship | 61.62s | 进程内 WASI 30s |
| TestParseDOCXRejectsIncompleteOPCPackage（4 子例） | 202.22s | 进程内 WASI 30s |
| TestParseDOCXRejectsForeignOPCMetadataElements（2 子例） | 71.60s | 进程内 WASI 30s |
| TestParseDOCXRejectsMissingOrDuplicatePackageRelationshipIDs（2 子例） | 79.51s | 进程内 WASI 30s |

### 2.2 分组 A：WASM 核心 / 内存分配器 / 未知扩展名

- 命令：`go test -race ./internal/documentparse/ -count=1 -timeout=10m -v -run 'TestWASISourceMatchesGeneratedArtifact|TestWindowsWASIMemoryAllocatorGrowthAndLimits|TestParserRejectsUnknownExtensionWithoutReadingFilesystem'`
- 结果：**FAIL**，34.403s（ELAPSED 58.12s）；日志 `race-group-core.log`；**DATA RACE = 0**。
  - PASS：TestWASISourceMatchesGeneratedArtifact 0.07s；TestWindowsWASIMemoryAllocatorGrowthAndLimits 0.00s。
  - FAIL：TestParserRejectsUnknownExtensionWithoutReadingFilesystem 34.15s（仍走进程内 WASI，30s 上下文超时）。

### 2.3 分组 B：Windows worker 子进程

- 命令：`go test -race ./internal/documentparse/ -count=1 -timeout=10m -v -run 'TestParseFiveMiB|TestParseSixMiB|TestParseEightMiB|TestParseSixMiBDocumentEntryConcurrent'`
- 结果：**FAIL**，32.896s（ELAPSED 38.81s）；日志 `race-group-worker.log`；**DATA RACE = 0**。
  - 4/4 FAIL：5 MiB 0.51s、6 MiB 0.77s、8 MiB 0.79s 均 Worker OOM（`cannot allocate memory`）；并发 worker 30.74s（worker 0 OOM，worker 1 触 30s 上限）。

### 2.4 应用侧 E19（含本次新增 G7 合同测试）

- 命令：`go test -race ./internal/app/ -run 'TestE19' -count=1 -v -timeout=10m`
- 结果：**PASS**，22.924s（ELAPSED 99.10s）；日志 `race-app-e19.log`；**DATA RACE = 0**。
- 9 个顶层用例 PASS：本次新增 5 个 G7 合同用例 + 既有 4 个（预算并发、取消中止、飞行中取消、首 token 超时）。

## 3. `go vet` 既有告警（保留，未改动）

- 告警：`wasm_memory_windows.go:71:30 possible misuse of unsafe.Pointer`。
- 判定与保留理由：
  - `m.base` 来自 `windows.VirtualAlloc` 的虚存预留，地址在进程生命周期内固定，不被 GC 移动；uintptr 不参与 GC 扫描，运行期语义安全。vet 无法证明该稳定性，故静态告警，属良性发现。
  - 消除告警需把 `base` 由 uintptr 改为 unsafe.Pointer 并改动内存分配/释放/切片构造三处热路径；这是生产 WASI 内存路径，改动引入 GC 指针语义风险，且需再跑一轮约 4 分钟非 race 全包回归验证。本次按最小完整修改原则**不改动**，保留告警，留待专门的内存路径评审连同回归一起处理。
- 本次新增的 app 测试文件 `go vet ./internal/app/` 无新增告警。

## 4. G7-09 / G7-10 本地 mock 合同补齐

### 4.1 需求原文定位

- G7-09（`docs/archive/26-全局功能审计与点击验收台账.md:85`）：用量统计与上限；真实模型质量属阻塞项。
- G7-10（同台账 :86）：模型配置（供应商 / 路由 / 自检 / 预算）；独立模型测试按钮；真实供应商与模型效果未验证。
- 设计契约：`docs/16-系统智能体设计.md` §13.5（阶段 C 收口：工具调用质量、抗注入、引用/出处可追溯、可用模型基准）；`docs/08` UE-19-4（真实/独立模型质量验收因无产品侧真实模型凭据未执行）。
- 既有覆盖：`e19_provider_cancel_test.go`（取消 / 飞行中取消 / 首 token 超时不重试）、`e19_goal_budget_concurrency_test.go`（预算并发 CAS 不超扣）、`opt19_test.go`（熔断快速失败 / 恢复）。

### 4.2 新增测试文件

`server/internal/app/e19_g7_provider_contract_test.go`（package app，不改动任何他人已改文件）。本地 mock 覆盖合同：

| 用例 | 合同要点 |
|---|---|
| TestE19G7ContextPackRefsTraceableAndPrivate | 引用回执可追溯：素材 / 数据偏好 ID、记忆计数进入 refs；回执不内联素材原文（隐私边界） |
| TestE19G7FitBudgetTruncationContract | 超预算文本必须给出截断标记，截断后长度不越界；未超限不截断 |
| TestE19G7FallbackRouteIsolationContract | 主备（第二供应商）路由 ID / 密钥 / 模型 / 地址相互独立；未配置备用供应商时 Fallback 为 nil，不得臆造第二供应商 |
| TestE19G7CallModelUsesRouteCredentialsAndModel | 调用按路由携带本路由凭证（Authorization）与模型名；成功调用必须有正文、非空用量；上游仅 1 次请求 |
| TestE19G7UpstreamRejectionNotSilentlyPassed（bad_request / unauthorized 两子例） | 上游 400/401 必须显式报错，不静默通过；失败不返回正文、不产生计费用量、不可重试错误不向上游重放 |

### 4.3 实测结果

- 非 race：`go test ./internal/app/ -run TestE19G7 -count=1 -v` → **PASS**（5 顶层 + 2 子例）。
- race：随 §2.4 `go test -race ./internal/app/ -run 'TestE19'` → **PASS 22.924s，0 DATA RACE**。

### 4.4 阻塞项（不得用 mock 冒充）

- **真实模型质量（G7-09）/ 独立真实模型效果（G7-10）阻塞**：本机无产品侧真实模型凭据（外部网关可达但无授权 Key）。本文件 mock 仅证明机制与合同，**不证明**真实模型的工具调用质量、抗注入能力或回复质量。`docs/16` 阶段 C 关闭句保持「未关闭」；待真实模型 Key 具备后由主窗口补测并回写。
- 本次未新增数据库写库/计费路径断言：现有预算并发 CAS 与调用不重试用例已覆盖「不重复写库 / 不重复计费」的并发语义；模型调用落账行由 runAI 在 DB 层记录，不在本 mock 合同重复断言。

## 5. 未验证项与已知风险

1. 整包 `-race` 因 30m 全局超时未跑全；未到达的 ParseDOCX 流式/接受类、PDF、WASM 源校验/分配器用例未在本轮 `-race` 下观测（分组 A 已覆盖其中两个不依赖 WASI 的用例，PASS）。
2. Worker 256MiB 上限与 race 测试二进制的内存基线冲突，属测试环境约束；生产非 race 构建基线通过。若后续需要 worker 路径 `-race` 绿灯，可选方向（均未实施）：进程级缓存已编译 wazero 模块以消除每次编译成本；或在测试 harness 使用独立非 race 解析二进制 / 仅测试环境放宽 worker 内存上限。
3. 未对 `wasm_memory_windows.go` 的 unsafe 用法做改动；保留既有 vet 告警（§3）。
4. 真实模型凭据相关验收（G7-09/G7-10）维持阻塞，本轮无相关外部调用证据。

## 6. 复现命令

```powershell
cd server
$env:NO_PROXY='127.0.0.1,localhost,::1'
# 非 race 基线（约 246s）
go test ./internal/documentparse/ -count=1 -timeout 30m -v
# 整包 race（30m 上限，本轮 FAIL 于全局超时；0 DATA RACE）
go test -race ./internal/documentparse/ -count=1 -timeout=30m -v
# 分组 A / B
go test -race ./internal/documentparse/ -count=1 -timeout=10m -v -run 'TestWASISourceMatchesGeneratedArtifact|TestWindowsWASIMemoryAllocatorGrowthAndLimits|TestParserRejectsUnknownExtensionWithoutReadingFilesystem'
go test -race ./internal/documentparse/ -count=1 -timeout=10m -v -run 'TestParseFiveMiB|TestParseSixMiB|TestParseEightMiB|TestParseSixMiBDocumentEntryConcurrent'
# 应用侧 E19（含新增 G7 合同）
go test -race ./internal/app/ -run 'TestE19' -count=1 -v -timeout=10m
```
