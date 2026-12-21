# E-19 文档解析边界 / 预算并发 / 阶段 C 收口证据（2026-12-21）

> 脱敏证据：仅记录机器配置、样本规模、耗时、内存与结果，不含文档正文、路径或密钥。
> 范围：docs/46 E-19（UE-19-1～UE-19-4）。真实/独立模型质量（G7-09/G7-10）因无产品侧真实模型凭据**未验证**，阶段 C 关闭句**未关闭**。

## 0. 环境

- 机器：ASUS TUF Gaming F15 FX506HCB；Intel Core i5-11400H（6 核 / 12 线程）；16 GiB RAM；Windows 11 专业工作站版（Build 26300，64 位）。
- 解析运行时：Windows 本机 goja/WASM 文档解析器（`server/internal/documentparse`，`parser.wasm` 由 `wasm/main.go` 编译生成，`parser-source.sha256` 已同步）。

## 1. UE-19-1 解析器安全与结构边界

- 解析器修复（fail-closed）：`parseDOCX` 在部件名校验处新增 `unsafePartPath`，拒绝以 `/` 开头或含 `..` 段的 ZIP 条目名（返回 `docx_invalid`），防止路径穿越/绝对路径部件被接受。
- 新增对抗用例 `server/internal/documentparse/adversarial_boundary_test.go`（13 个）：
  - ZIP/OPC：条目数超限、路径穿越条目、非 ZIP 字节、空归档、仅目录条目、重复部件名、内嵌二进制条目。
  - XML：DOCTYPE 内嵌实体变体、裸 DOCTYPE 外部 SYSTEM 惰性处理、未知实体不展开。
  - 其它：PDF 损坏字节、CSV 空文件、超大负载在无文件系统访问的前提下被拒。
- 结果：`go test ./internal/documentparse/ -count=1` 全包通过（本机 252.4s，含全部既有回归与新增对抗用例）；`go test ./internal/documentparse/ -count=1 -timeout 280s` 在 E19_PROBE 关闭时为 PASS。
- `go vet ./internal/documentparse/` 仅有一处既有告警 `wasm_memory_windows.go:71:30 possible misuse of unsafe.Pointer`（历史代码，未在本次修改），`go test` 默认 vet 子集通过。

## 2. UE-19-2 资源矩阵与超大文档（Windows，本机实测，`E19_PROBE=1`）

样本由 `e19BuildDOCX` 构造（展开 XML 规模 × 页数 × 额外条目），探针直接起 worker 进程并读取 Job Object 峰值内存。

| 样本 | 展开量 / 页数 / 条目 | 归档字节 | 耗时 | 峰值内存 | 结果 |
|---|---|---|---|---|---|
| large-docx | 19.5 MiB（≈20 MiB 上限）/ 100 页 / 0 | 20,972,552（> 20 MiB 输入上限 20,971,520） | 15.13s | 245.8 MiB | `error: exit status 1`（归档字节超 20 MiB 上限，worker fail-closed 拒绝，输出 0 字节） |
| boundary | 4 MiB / 100 页 / 256 项 | 4,232,664 | 5.20s | 185.7 MiB | `ok`，输出 41 字节 |

- 说明：large-docx 打包后归档字节略高于 20 MiB 输入上限，被既有上限 fail-closed 拒绝，记录为「明确拒绝」而非降级/异步；未因探针放宽任何上限。
- 并发（6 路并存，内部解析槽位池 2）：6 worker 全部 `ok`；单路耗时 3.23s–10.19s，平均 6.61s，最长 10.19s；堆在用内存 38,464 KB（前）→ 40,928 KB（后），无持续增长迹象。
- 取消与截止：队列已满时立即（0s）返回 `document parser capacity timeout`；超期样本 104ms 内返回 `document parser exceeded its 30 second limit`。
- 原始日志（未入库）：`server/test-results/e19-probe.log`（第一轮探针）、`e19-docparse-full.log`（E19_PROBE 全包）。

## 3. UE-19-3 G7-07/G7-08 预算并发与中断恢复

- `server/internal/app/e19_goal_budget_concurrency_test.go`：`TestE19GoalBudgetConcurrentClaimNoOverdeduct` — 目标预算并发 CAS 领取不超扣、不丢账（PASS，0.92s）。
- `server/internal/app/e19_provider_cancel_test.go`：`TestE19ProviderCallCancelAbortsWithoutRetry`、`TestE19ProviderCallInFlightCancelDoesNotRetry`、`TestE19ProviderCallFirstTokenTimeoutDoesNotRetry` — provider 调用取消/首 token 超时中止且不重复重试（PASS）。
- 结果：`go test ./internal/app -run 'TestE19' -count=1 -timeout 280s` → `ok ops/internal/app 10.56s`；`go test ./internal/app -run 'TestE19' -count=1` → PASS。未修改任何预算/重试阈值。

## 4. UE-19-4 阶段 C 与真实/独立模型验收

- 真实/独立模型质量验收（G7-09/G7-10）：本机无产品侧真实模型凭据（外部网关 127.0.0.1:3425 可达但无产品侧授权 Key），**未执行**；不得以 mock 结果代替。
- 因此 `docs/16` 阶段 C 关闭句保持「未关闭」，docs/46 E-19 真实模型余量保持外部阻塞，待真实模型 Key 具备后由主窗口补测并回写。

## 5. 复现命令

```powershell
cd server
go test ./internal/documentparse/ -count=1 -timeout 280s
go test ./internal/app -run 'TestE19' -count=1 -timeout 280s
# 资源矩阵探针（可选，耗时 ~30s，需显式开关）
$env:E19_PROBE='1'; go test ./internal/documentparse -run 'TestE19ResourceMatrix' -count=1 -v -timeout 280s
```