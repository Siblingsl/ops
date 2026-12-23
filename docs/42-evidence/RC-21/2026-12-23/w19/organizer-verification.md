# W19 Organizer 统一复核（2026-12-23）

## 1. 提交与范围

W19 按 `docs/90` D-252 执行；提交切片：
- `bb5235ac` D-252 登记
- `34158208` 隔离验收工作区与测试成员 B
- `3133796e` CI 修复（ACD 用例隔离 + 5 张 Linux 视觉快照对齐官方 runner）
- `26950453` A-02 XLSX（excelize v2.11.1 + ParseXLSX）
- `561cc0de` B-09 OOXML 结构校验
- `43878e1e` D-03 语音守卫/账本
- `e07fb1c2` E-12 窗口枚举降级/代访问守卫
- `a5a1019f` E-15 MCP/OAuth 测试
- `be5ca913` E-16 飞书重放幂等/卡片白名单/重试
- `ef2d864e` E-17 协作边界回归
- `cee4aed4` C-04 防回流守卫扩包
- `bcae9232` A-02 跟进：重建 WASI 解析嵌入产物

未 stage/修改受保护文件（`.gitignore`、`agent_run_test.go`、`e19_goal_budget_concurrency_test.go`、`需求.txt`、`debug.log`、`server/test-results/*`）；`docs/46` 保持未跟踪不 stage；未 force push。

## 2. 组织者复核补强

- A-02：在 `ParseXLSX` 的 `excelize.OpenReader` 增加 ZIP 解压限额 `UnzipSizeLimit=256MiB` / `UnzipXMLSizeLimit=64MiB`（防压缩炸弹），并随 `26950453` 提交。
- A-02 的 `go.mod/go.sum` 变更导致 `TestWASISourceMatchesGeneratedArtifact` 失败（源哈希包含锁文件）；运行 `server/scripts/build-agent-document-parser.ps1` 重建 `parser.wasm` 与 `parser-source.sha256`（`bcae9232`），复跑 `go test ./internal/documentparse -count=1` → `ok 56.533s`，EXIT=0（`documentparse-retest.log`）。
- `gofmt` 全部改动 Go 文件；修正 `w16_acd_intelligence_role_test.go` 唯一 subreddit（见 `ci/report.md`）。

## 3. 本地验证结果

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| full `go test ./...`（首轮，串行） | `internal/db` 600s 超时、`internal/app` 600s 超时（既有本机包级资源问题；并行跑全套时触发）；`internal/documentparse` 因锁文件源哈希失败（已修复并复测）；其余 20+ 包 pass | `go-test-all.log` / `go-test-all.exit` |
| `internal/documentparse` 重建后复测 | PASS `ok 56.533s`，EXIT=0 | `documentparse-retest.log` |
| renderer `pnpm test:unit` | PASS，EXIT=0（529/529） | `renderer-unit.log` / `.exit` |
| renderer `pnpm typecheck` | PASS，EXIT=0 | `renderer-typecheck.log` / `.exit` |
| desktop `pnpm typecheck` | PASS，EXIT=0 | `desktop-typecheck.log` / `.exit` |
| desktop 定向 node 测试（窗口枚举 + MCP OAuth） | PASS，EXIT=0 | `desktop-targeted-tests.log` / `.exit` |
| 路由权限清单 `--check` | PASS（677 条，未找到 0） | `routes.log` / `.exit` |
| G-02 结构守卫 | PASS | `g02.log` / `.exit` |
| `ci-audit-gate.test.mjs` | PASS | `audit-gate-unit.log` / `.exit` |
| A-02 定向 | externaldata 27 PASS、TestExternalImport 7 PASS、govulncheck 0（切片日志） | `w19/a02/` |
| B-09 定向 | 9 例结构/回归 PASS、TestC3 回归 PASS（切片日志） | `w19/b09/` |
| D-03 定向 | 7 新例 + W16 13 例 PASS、vet 0（切片日志） | `w19/d03/` |
| E-12 定向 | worker 208 例（201 pass/7 skip/0 fail）+ Go 回归 PASS（切片日志） | `w19/e12/` |
| E-15 定向 | 服务端 5/5 + 桌面 OAuth 16/16 + 既有回归 PASS（切片日志） | `w19/e15/` |
| E-16 定向 | E1 13/13 PASS（切片日志） | `w19/e16/` |
| E-17 定向 | TestE17 9 例 + 协作子集 PASS、vet 0（切片日志） | `w19/e17/` |
| C-04 定向 | platformfmt 8 + skills + renderer 4 + g02 PASS（切片日志） | `w19/c04/` |
| `internal/app` 全量单独 `-timeout=20m` | PASS，`ok ops/internal/app 936.597s`，EXIT=0 | `app-full.log` / `app-full.exit` |
| `go build ./...` | PASS，EXIT=0 | `go-build.log` / `go-build.exit` |
| `go vet ./...` | EXIT=1，仅既有 `internal/documentparse/wasm_memory_windows.go:71 possible misuse of unsafe.Pointer`（W18 已登记基线告警，非 W19 引入）；W19 改动包定向 vet 均 0 | `go-vet.log` / `go-vet.exit` |

## 4. CI 与远程漏洞

详见 `ci/report.md`。基线 Run `51274586258` 的 `audit`/`desktop`/`desktop-e2e`/`e2e(1)`/`e2e(3)` success；修复 `server` ACD 唯一约束碰撞与 `e2e(2)` 5 张 Linux 视觉快照后，推送 `3133796e`（及后续 W19 提交）触发的新一轮 Actions 结果以 `gh run view` 补登。Dependabot open=0，远程提示的 1 critical + 1 high 对应已 fixed 的 vite/es-toolkit。修复提交随 W19 全部提交已推送 `575c785e..38ee6736`（未 force push）；GitHub Actions CI Run **`51287261113`**（`headSha=38ee6736`）**overall success**，7 个 job（server / audit / desktop / desktop-e2e / e2e(1) / e2e(2) / e2e(3)）全部 success；上一轮 server ACD 与 e2e(2) 视觉快照失败均在 GitHub runner 复验通过。Dependency Graph Run `51287265705` success；Deploy Run `51287261186` 收口时 in_progress（不属于 build/test/audit）。

## 5. 未验证 / 外部阻塞

A-02 三家真实脱敏样表；B-09 真实 Office/WPS 人工打开及桌面打开 IPC；D-03 真实供应商 Key/线上 ASR/TTS/realtime/真机；E-12 真实 GUI UIA/PrintWindow/物理桌面与模型-渲染器通道；E-15 真实第三方 IdP/生产 MCP/真实 Electron 凭证 E2E、24h 账本清理/SSE/动态注册；E-16 真实租户 token/真实群卡片/回调签名；E-17 真实多人协作与 CL-05/CL-07/CL-04 重型子项；C-04 真实平台能力矩阵与 UC-04-3/4 重型变更；B-01 不接线 OCR、保留 `not_scanned`。