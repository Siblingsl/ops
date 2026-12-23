# W18 Organizer 统一复核（2026-12-23）

基线：`main @ 057d353e`（W17 文档提交）。本报告只记录 W18 提交后 Organizer 复核结果；各切片原始日志见同目录 `b11/`、`f02/`、`f05/`、`b01/`、`e19/`、`tails/`。

## 提交切片

| 切片 | 提交 | 范围 |
| --- | --- | --- |
| W18-B11 | `e416015b` | `agent_grants.go` 真实本地只读链路、新增 readonly 测试；前端 `agent-grant.ts` / `agent-grant-panel.tsx` / Works 入口 / 守卫测试；`ui.tsx` IconButton 焦点可见样式 |
| W18-F02 | `6ce40c44` | 4 条共享会话/夹具泄漏测试修复；`external_imports.go` 幂等回放回填预览 Records |
| W18-F05 | `a00bae8a` | `.github/workflows/ci.yml` 独立 audit job；`ci-audit-gate.mjs` 与 9 例单测 |
| W18-B01 | `db5f304b` | `privacy_test.go` 锁定 `not_scanned` 诚实口径（未接线 OCR/vision） |
| W18-E19 | `f6c4efa3` | `documentparse/runner.go` 缓存 wazero 编译产物、逐次独立实例并 Close |
| W18-TAILS | `12d1a3a3` | F-04 `f04_migration_drill_test.go` 补 00158；`be03-permission-matrix.mjs` 退役薄委托 |

## Organizer 复核命令（提交前工作树包含以上全部改动）

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `cd server; go test ./internal/app -run 'TestAgentGrant|TestC10Xhs|TestHC28|TestExternalImportPreviewCommitIdempotent|TestAW11ArtifactDownloadRechecksSourceAndSecrets|TestCX13TopicStockLegacyUnknownAdoption|TestW16V07TTSFailureKeepsLedger|TestW13M01CandidateNotInjectedThenActiveInjected' -count=1` | 0 | `ok ops/internal/app 14.033s`（B11 真实链路/守卫 + C10 + HC28 + F02 目标五条） |
| `go test ./internal/app -run '^TestHC' -count=1` | 0 | `ok ops/internal/app 70.025s`（HC-01~31 全过，未复现 B11 报告中的临时 csrf 403） |
| `go test ./internal/domain/privacy/... -count=1` | 0 | privacy / imagemeta 均 ok |
| `go test ./internal/documentparse/... -count=1 -timeout 15m` | 0 | `ok ops/internal/documentparse 50.172s`（非 race 全套） |
| `go test ./internal/db -run 'TestF04PerMigrationGuardMatrix/00158' -count=1` | 0 | `ok ops/internal/db 10.223s` |
| `go vet ./internal/app ./internal/db ./internal/documentparse ./internal/domain/privacy` | 1 | 仅既有 `documentparse/wasm_memory_windows.go:71 possible misuse of unsafe.Pointer`，非 W18 引入 |
| `node scripts/check-route-permissions.mjs --check` | 0 | 677 条路由，未找到=0 |
| `node scripts/g02-structure-guard.mjs` | 0 | `PASS ... routes=111->140 migrations=111->158 deltas=90 exceptions=2` |
| `node scripts/ci-audit-gate.test.mjs` | 0 | 9/9 PASS |
| `node scripts/be03-permission-matrix.mjs` | 0 | 打印退役提示并委托权威检查器，677 条通过 |
| `node scripts/ci-audit-gate.mjs --workspace renderer --prod` | 0 | 0 high / 0 critical |
| `node scripts/ci-audit-gate.mjs --workspace desktop --prod` | 0 | 0 high / 0 critical |
| `node scripts/ci-audit-gate.mjs --workspace desktop --allow-ghsa GHSA-rwwr-mcmf-whxp` | 0 | high=1 为已登记 `plist 3.1.1`（`ALLOWED-KNOWN`），其余无新增阻断 |
| `cd renderer; pnpm test:unit` | 0 | 529/529 PASS |
| `cd renderer; pnpm typecheck` | 0 | `tsc -b --noEmit` 无报错 |

## 未在本轮复核/仍阻塞

- 真实 GitHub Actions 尚未触发；CI `audit` job 仅在本地以等价命令验证，待首次推送后以 CI 绿为准。
- `-race` documentparse 全套件受本机 worker 256 MiB 上限阻断（基线同样失败）；F02 全量 `-shuffle=on` 套件本机未干净跑完（长套件超过 13 分钟被中止，失败项不在原 5 条内），需在 CI/Linux 复测。
- B-01 OCR/vision 外发未接线，需 owner/产品批准；B-11 仅开放逐项只读查询，写入/批量/整份清单执行/外部发布不开放；E-19 阶段 C 真机/外部平台/物理采集未验收。
- 未 push。