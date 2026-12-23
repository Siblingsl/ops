# W23 Organizer 复验

- 日期：2026-12-23（Asia/Shanghai）
- 基线：`main @ 2cd82fbb`（W22，已 push，CI Run 51324775409 全绿）
- 环境：Windows 本地；PostgreSQL 127.0.0.1:5440；目录锁 `%TEMP%\ops-w22-app-test.lock` 串行；独立 GOCACHE `%TEMP%\ops-w23-organizer-gocache`。
- 说明：首次运行发现子切片遗留的普通文件形式陈旧锁 `%TEMP%\ops-w22-app-test.lock`（无 go 进程），已清理后重跑，非测试失败。

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| `go build ./...` | EXIT=0，无输出 | `go-build.log`（0 字节=干净） |
| `go vet ./internal/app ./internal/db` | EXIT=0，无输出 | `go-vet.log`（0 字节=干净） |
| `go test ./internal/app -run 'TestAgentGrant|TestHC|TestW22|TestC3OfficeStructure' -count=1 -v` | EXIT=0，`ok ops/internal/app 70.465s`；含 W23 `TestAgentGrantLegacyStoredHashRejectedOnApply` / `TestAgentGrantHashCanonicalBindsSectionAndBody`、HC-01～31 全套、B-09/C3 Office | `app-targeted.log` |
| `go test ./internal/db -run 'TestAgentGrantSummary|TestF04' -count=1 -v` | EXIT=0，`ok ops/internal/db 154.730s`；00160/F04 矩阵与约束抽查通过 | `db-targeted.log` |
| `pnpm test:unit`（renderer） | EXIT=0，536 tests / 536 pass / 0 fail（W23 新增 fail-closed 重新发起授权守卫 1 例） | `renderer-unit.log` |
| `pnpm typecheck`（renderer） | EXIT=0，无诊断 | `renderer-typecheck.log` |
| `node scripts/g02-structure-guard.mjs` | EXIT=0，`G-02 PASS baseline=3e8be0c1a6f9 routes=111->140 migrations=111->160 deltas=92 exceptions=2` | `g02-guard.log` |
| `node scripts/check-route-permissions.mjs` | EXIT=0，677 条路由，未找到=0 | `route-permissions.log` |

## Organizer 增补

- `renderer/components/agent-grant-panel.tsx`：`grant_manifest_mismatch` 时明确提示“重试不会通过”，提供“重新发起授权”（清空当前内存凭证回到重新勾选/申请）；仍逐项手动执行，无全选/整清单/批量执行。
- `renderer/tests/b11-agent-grant.test.mjs`：新增 1 例守卫锁定上述 fail-closed UX 与逐项执行边界。
- 生产 Go 代码零改动（子切片确认并对新增 `agent_grant_hash_compat_test.go` 2 例完成验证）。

## 边界

- 未运行全量 Go 套件与全量桌面 E2E（沿用范围/资源口径）；真实 Office/WPS、模型/外部服务、真实账号/协作、生产存量窗口等外部项未验；`docs/46` 保持未跟踪未 stage。