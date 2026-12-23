# W18-E19 文档解析本地可关闭部分：wazero 重复编译超时定位、最小修复与验证

- 任务：W18-E19（`docs/46 §11.7 E-19`，文档解析本地可关闭部分）。重点：完整 `internal/documentparse` 解析套件与 CSV 空包用例在本机 wazero 编译阶段超时（exit 1，非断言失败）；W16 未记通过。本路定位根因、本地实跑复现、做最小修复并重复验证；不改共享文档、不 `git add/commit/push`。
- 基线 HEAD：`057d353e`；执行环境：本机 Windows 11，PowerShell 7.6.4；Go 工具链 `go1.26.12 windows/amd64`（go.mod 要求 1.26.0 / toolchain 1.26.12，GOTOOLCHAIN=auto 自动切换）。
- 机器资源：11th Gen Intel i5-11400H，6 核 12 线程，物理内存 15.7 GB。
- 范围红线：只动 `server/internal/documentparse/` 相关单测/脚本；未改 `internal/app`、runtime 全局、共享 `docs/04/05/06/08/46/90`、`shared/`、`renderer/`、`desktop/`、`deploy/`、锁文件；仓库内他人/并行切片遗留的未提交改动一律未触碰、未回退。
- 数据边界：本路只跑合成夹具（测试内置 ZIP/CSV/PDF/XML），未对真实用户文档解析，未触发任何外部平台写入或发布。

## 0. 结论（先说判断）

**根因是产品/工程可修复缺陷，不是环境硬限制，也不是测试断言失败：** `runWASIContext` 每次解析都新建 wazero runtime、把内嵌的 `parser.wasm`（约 6.2 MB）重新 JIT 编译一遍。单次 in-process 编译本机约 3–5 s；套件内数十次解析累加，撞穿 W16 采用的 90 s / 180 s 短超时，表现为 wazevo 编译阶段超时退出（非 guest 断言失败）。并发/内存不是主因；Windows 本机只影响 worker 子进程路径，in-process 解析路径同样重复编译。

**最小修复（仅 `runner.go`）：** 进程内用 `sync.Once` 缓存 wazero runtime 与编译产物（compiled module），禁止网络导入守卫在编译期只跑一次；每次解析仍**实例化独立模块实例**（各自线性内存、stdin/stdout），解析结束 `defer mod.Close(ctx)` 释放该实例内存，编译产物保留复用。逐次解析的隔离性不变。

**本地已可关闭的部分：** 修复后完整 `internal/documentparse` 非 `-race` 套件 **46 PASS / 0 FAIL / 7 SKIP**（7 个 SKIP 为 env 门控慢探针，按设计跳过，非本路跳过），退出码 0；32 MiB SLA 7.27 s、峰值 186.7 MiB（< 30 s、< 256 MiB 上限）。

**仍阻塞、未记通过：**
- 阶段 C 物理/真机外部阻塞（沿用 W16 / `docs/46 §11.7 E-19`）：真实外部平台写入链路、物理文档采集/OCR、专用 runner 上的真实并发与资源 SLA，本机不具备条件。
- 本机 `-race` 全套件无法跑完：worker 子进程在 256 MiB Job 内存上限下叠加 race shadow 分配器，抛 `runtime: cannot allocate memory`，并级联 30 s/40 s SLA 超时。该问题在 **HEAD 基线同样复现**（16 FAIL、20 m panic），非本次改动引入；需要更大内存的 race 专用 runner 或放宽 race 诊断用 worker 内存上限。
- env 门控慢探针（`E19_PROBE=1`、`A21_BASELINE=1`）本机未开启，未跑。

## 1. 定位过程

### 1.1 代码路径核查

- `server/internal/documentparse/runner.go`
  - `Parse`（Windows）→ `parseWithWindowsWorker`：以测试二进制为子进程拉起 `RunWorker`；Linux 走 `runWASI`（`service_linux.go` 侧car）。
  - `runWASI` → `runWASIContext`：修复前每次调用都：`wasmFS.ReadFile("parser.wasm")` → 新建 `wazero.RuntimeWithConfig` → `wasi_snapshot_preview1.Instantiate` → **`runtime.CompileModule`** → 导入函数网络守卫 → `InstantiateModule` → 输出 `limitedBuffer`；`defer runtime.Close(ctx)` 在调用末尾关闭整个 runtime。
  - 测试内 `parseInWASI`（`runner_test.go`）直接调 `runWASI`，与 Linux 服务路径同走 `runWASIContext`，因此 in-process 用例每次也重新编译。
- wazero v1.9.0 API（`runtime.go`）明确支持：`CompileModule` 得到的 `CompiledModule` 可由同一 runtime 多次 `InstantiateModule`，避免重复解码/编译；每次实例化各自拥有独立线性内存。这正是官方推荐的复用形态。
- 测试与资源：`limits_windows.go` worker Job 进程内存上限 256 MiB；`runner_test.go` 含 5/6/8 MiB worker、并发 6 MiB、高压缩/聚合 zip bomb、大条目截断等用例；`qa21`/`qa26` 探针含 32 MiB SLA 与作业峰值；`adversarial_boundary_test.go` 11 顶层 + CSV 空包 + 超大载荷。

### 1.2 超时归因判断

| 候选 | 结论 | 依据 |
| --- | --- | --- |
| 首次/重复编译耗时 | **主因** | 单用例隔离跑 `TestAdversarialCSVRejectsEmpty` PASS 5.32 s（一次编译）；对抗整组 30 次解析累加 95.68 s，单次编译 3.0–4.7 s；W16 goroutine 栈卡在 `runtime.CompileModule` / `wazevo` 编译阶段 |
| 并发/内存压力 | 次要，非主因 | 并发 6 MiB worker 修复后 4.36 s 通过；失败用例是顺序累加编译，不是并发争用；256 MiB Job 上限只在 `-race` 子进程成为硬约束 |
| Windows 本机环境 | 影响 worker 路径，非根因 | in-process `parseInWASI` 在 Windows 同样重复编译；Linux 服务路径每次请求也重新编译，缓存修复对两侧都有效 |
| 测试/初始化缺陷 | **是（可修）** | 同一不可变内嵌 WASM 被逐次重复 JIT；缺编译产物缓存。断言、夹具、CSV 空包解析路径本身正确（隔离跑与修复后均通过） |

## 2. 本地复现（修复前基线）

工作目录 `F:\code\project\OPS\server`。日志在本证据目录。

| # | 命令 | 退出码 | 测试二进制耗时 | 结果 |
| --- | --- | --- | --- | --- |
| 1 | `go test ./internal/documentparse/ -run TestAdversarialCSVRejectsEmpty -v -count=1 -timeout 20m` | 0 | 5.464 s（单用例 5.32 s） | PASS；CSV 空包解析路径正确，单次编译即过 |
| 2 | `go test ./internal/documentparse/ -run TestAdversarial -v -count=1 -timeout 10m` | 0 | 95.675 s（墙钟 102.4 s） | 对抗子集全 PASS，但每次解析重新编译；`TestAdversarialCSVRejectsEmpty` 4.39 s；`TestAdversarialXMLPartsRejectDTDEntityVariants` 41.93 s（12 子项逐次编译） |

- 对照 W16 `docs/42-evidence/RC-21/2026-12-23/w16/rem-bef/`：预算并发 33.4 s PASS；对抗边界 11 顶层（15 子项）PASS；完整解析套件 180 s 超时 panic、对抗子集 90 s 超时 CSV 空包未记通过，栈卡在编译阶段。本路复现与之一致：把超时放到 10 m 后基线能跑完，但累计编译开销 95.7 s，说明原短预算下必然超时。
- 资源采样：基线运行时主进程采样 WS 约 14 MB（采样对象为 `go` 启动器，真实测试二进制为子进程）；机器 15.7 GB 内存，非内存耗尽导致。

## 3. 最小修复

### 3.1 改动（仅 `server/internal/documentparse/runner.go`）

1. 新增包级 `sync.Once` 缓存：`parserRuntime`、`parserCompiled`、`parserInitErr`。
2. 新增 `ensureParserModule(ctx)`：首次调用时建 runtime、实例化 WASI、读取内嵌 `parser.wasm`、`CompileModule`、跑网络导入守卫（`sock`/`network`），失败记录到 `parserInitErr`；之后调用直接返回缓存编译产物。
3. `runWASIContext`：取缓存编译产物 → `InstantiateModule` 独立实例（stdin 喂入、stdout 接 `limitedBuffer`、stderr 丢弃）→ `defer mod.Close(ctx)` 释放该实例内存 → 返回输出字节。

### 3.2 隔离与安全边界（未放宽）

- 每次解析仍是新模块实例：独立线性内存、独立 stdin/stdout；实例在解析结束关闭，不跨解析共享 guest 内存或状态。
- 编译产物来自内嵌不可变 `parser.wasm`；网络导入守卫在编译期执行一次，结论对后续实例有效。
- 未改 `Request`/`Parse`/`RunWorker`/版本号等对外契约；未删、未跳、未放宽任何测试或断言；未新增批量/外部写入工具。
- 缓存 runtime 在进程生命周期内持有，不再逐次关闭；进程退出由系统回收。Linux 侧car 服务与 Windows worker 子进程分别在各自进程内首次解析时完成一次编译。

## 4. 修复后验证

### 4.1 非 `-race` 完整套件

| # | 命令 | 退出码 | 测试二进制耗时 | 结果 |
| --- | --- | --- | --- | --- |
| 1 | `go test ./internal/documentparse/ -run TestAdversarial -v -count=1 -timeout 10m` | 0 | 5.462 s（墙钟 12.2 s，含 Go 构建） | 对抗子集全 PASS；首项 4.75 s 为一次性编译，其余 0.02–0.03 s；`TestAdversarialCSVRejectsEmpty` 0.02 s |
| 2 | `go test ./internal/documentparse/... -v -count=1 -timeout 20m`（首版，未补实例 Close） | 0 | 60.550 s | 46 PASS / 0 FAIL / 7 SKIP；后补实例 Close 后复跑见下 |
| 3 | `go test ./internal/documentparse/... -v -count=1 -timeout 20m`（终版） | 0 | 56.324 s（墙钟 60.2 s） | **46 PASS / 0 FAIL / 7 SKIP**，无 panic、无超时 |

- 7 个 SKIP 全部为 env 门控慢探针（代码内显式 `t.Skip`，非本路跳过）：
  - `TestE19ResourceMatrixLargeDOCX` / `Boundary` / `Concurrency` / `CancelAndDeadline`（需 `E19_PROBE=1`）。
  - `TestA21BaselineScalingProbe` / `CostAttributionProbe` / `InflateAttributionProbe`（需 `A21_BASELINE=1`）。

### 4.2 关键 SLA / 资源指标（终版日志 `full-fixed2.out.log`）

| 用例 | 结果 | 指标 |
| --- | --- | --- |
| `TestA21ThirtyTwoMiBWithinSLA` | PASS 7.37 s | `DEV-A21_SLA elapsed=7.269s peak_mib=186.7 injected=20000`（< 30 s、< 256 MiB） |
| `TestQA26ProbeThirtyTwoMiBDocumentEntryWindowsWorker` | PASS 6.99 s | `DEV-QA26_METRIC_DOCX_32MIB_WINDOWS_WORKER elapsed=6.900s` |
| `TestQA26ProbeThirtyTwoMiBWorkerJobPeak` | PASS 6.82 s | `DEV-QA26_32MIB_JOB_PROBE elapsed=6.717s` |
| `TestParseFiveMiBDocumentEntryThroughWindowsWorker` | PASS 3.95 s | 5 MiB 条目 |
| `TestParseSixMiBDocumentEntryThroughWindowsWorker` | PASS 4.37 s | 6 MiB 条目 |
| `TestParseEightMiBDocumentEntryThroughWindowsWorker` | PASS 4.12 s | 8 MiB 条目 |
| `TestParseSixMiBDocumentEntryConcurrentWindowsWorkers` | PASS 4.36 s | 并发 worker |
| 高压缩 / 聚合 zip bomb、大条目 / 8 MiB 条目截断 | PASS | 0.32–0.87 s，fail-closed 与截断断言保持 |

### 4.3 构建标签编译

| 命令 | 退出码 |
| --- | --- |
| `GOOS=linux GOARCH=amd64 go build ./internal/documentparse/` | 0 |
| `go build ./internal/documentparse/`（windows/amd64） | 0 |

### 4.4 `-race` 复核（含 HEAD 基线对照）

| 跑次 | 代码 | 退出码 | 耗时 | 结果 |
| --- | --- | --- | --- | --- |
| `full-race` | 修复后（首版，未补实例 Close） | 1 | 180.4 s | 8 FAIL；worker 子进程 `runtime: cannot allocate memory`，级联 30 s/40 s SLA 超时 |
| `base-race` | **HEAD 基线（runner.go 恢复未改）** | 1 | 1200.11 s（20 m `testing` panic） | 16 FAIL；同样 `cannot allocate memory` 与 30 s/40 s 超时，覆盖多个 in-process 对抗用例 |

- 判定：`-race` 失败是**既有本机资源条件**，非本次改动回归。race shadow 分配器叠加 worker 256 MiB Job 上限，子进程无法分配；HEAD 基线同样跑不完。修复后 `-race` 失败数反而由 16 降到 8（in-process 重复编译被缓存消除），但本机仍不具备 `-race` 全量跑完条件。
- 终版补了 `defer mod.Close(ctx)` 释放每实例内存；未在本机再跑一轮完整 `-race`（基线已证明 `-race` 受 worker 内存上限阻断，单轮约 3–20 分钟，且不改变该外部约束结论）。

### 4.5 既有告警（非本路引入）

- `go vet ./internal/documentparse/` 报 `wasm_memory_windows.go:71: possible misuse of unsafe.Pointer`。该文件本路未触碰，为既有分配器实现的 vet 提示；未顺手改造无关代码。

## 5. 本次修改文件

| 文件 | 改动 |
| --- | --- |
| `server/internal/documentparse/runner.go` | 进程内 `sync.Once` 缓存 wazero runtime 与编译产物；`runWASIContext` 复用编译产物、逐次实例化独立模块并 `defer mod.Close(ctx)`；网络导入守卫编译期一次。+48 / −19 行（diff stat） |

未改：`docs/46`、`docs/08`、`docs/90` 等共享文档；`internal/app` 测试与运行时；保护文件 `.gitignore`、`agent_run_test.go`、`e19_goal_budget_concurrency_test.go`、`需求.txt`、`debug.log`（保持工作树原状）。未 `git add/commit/push`。

证据目录：`docs/42-evidence/RC-21/2026-12-23/w18/e19/`
- `report.md`（本文件）
- `csv-empty-r1.out.log` / `.err.log`（基线：CSV 空包单用例隔离跑）
- `adversarial-baseline.out.log`（基线：对抗整组，95.675 s）
- `adversarial-fixed.out.log`（修复后：对抗整组，5.462 s）
- `full-fixed.out.log` / `full-fixed2.out.log`（修复后完整套件；终版为 `full-fixed2`，46 PASS / 0 FAIL / 7 SKIP）
- `full-race.out.log`（修复后 `-race`，8 FAIL）
- `base-race.out.log`（HEAD 基线 `-race`，16 FAIL，20 m panic）
- 对应 `.err.log` 均为空（stderr 无输出）

## 6. 仍阻塞项与不能写“通过”的口径

1. **阶段 C 外部阻塞（沿用 W16 / `docs/46 §11.7 E-19`）：** 真实外部平台写入/发布链路、物理文档采集与 OCR、专用 runner 上的真实并发与资源 SLA，本机不具备条件；本路合成夹具通过不代表真机/外部链路验收。
2. **本机 `-race` 全套件阻断：** 256 MiB worker Job 上限 + race shadow 分配器导致子进程 `cannot allocate memory`；需更大内存的 race 专用 runner，或为 race 诊断放宽 worker 内存上限后再跑。当前不记 `-race` 通过。
3. **env 门控慢探针未跑：** `E19_PROBE=1`（资源矩阵 4 项）、`A21_BASELINE=1`（缩放/成本/膨胀归因 3 项）本机未开启；结论不含这些探针的实测数据。
4. **状态口径：** 文档解析 in-process 解析套件与对抗边界在本机非 race 下验证通过；Linux 服务路径只做了跨平台构建编译验证，未在 Linux 专用 runner 实跑；阶段 C 真机/外部项仍为外部阻塞，不得回填为“已交付/已验收”。

## 7. 建议达标环境命令（供后续工单，本路未执行）

- 非 race 完整套件（本机已通过）：
  ```powershell
  cd server
  go test ./internal/documentparse/... -v -count=1 -timeout 20m
  ```
- `-race` 完整套件（需更大内存或放宽 worker Job 上限的专用 runner）：
  ```powershell
  cd server
  go test ./internal/documentparse/... -race -count=1 -timeout 30m
  ```
- env 门控慢探针（按需显式开启）：
  ```powershell
  $env:E19_PROBE='1'; $env:A21_BASELINE='1'
  go test ./internal/documentparse/... -v -count=1 -timeout 30m
  ```
