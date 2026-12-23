# W22 Organizer 复验

- 日期：2026-12-23（Asia/Shanghai）
- 基线：`main @ 1a01673b`（W21，已 push）
- 环境：Windows 本地；PostgreSQL 127.0.0.1:5440；目录锁 `%TEMP%\ops-w22-app-test.lock` 串行；独立 GOCACHE `%TEMP%\ops-w22-organizer-gocache`。

| 检查 | 结果 | 证据 |
| --- | --- | --- |
| `go build ./...` | EXIT=0，无输出 | 命令输出 `BUILD_EXIT=0` |
| `go vet ./internal/app ./internal/db` | EXIT=0，无输出 | 命令输出 `VET_EXIT=0` |
| `go test ./internal/app -run 'TestAgentGrant|TestHC|TestW22|TestC3OfficeStructure' -count=1 -v` | EXIT=0，`ok ops/internal/app 58.886s`，含 HC-01～31 全套、AgentGrant summary/readonly、W22 B-09 方案白名单与 C3 Office 结构回归 | `app-targeted.log` |
| `go test ./internal/db -run 'TestAgentGrantSummary|TestF04' -count=1 -v` | EXIT=0，`ok ops/internal/db 116.973s`；00160 F04 矩阵与 17 条约束抽查通过 | `db-targeted.log` |
| `pnpm test:unit`（renderer） | EXIT=0，535 tests / 535 pass / 0 fail | `renderer-unit.log` |
| `pnpm typecheck`（renderer） | EXIT=0，`tsc -b --noEmit` 无诊断 | `renderer-typecheck.log` |
| `node scripts/g02-structure-guard.mjs` | EXIT=0，`G-02 PASS baseline=3e8be0c1a6f9 routes=111->140 migrations=111->160 deltas=92 exceptions=2` | `g02-guard.log` |
| `node scripts/check-route-permissions.mjs` | EXIT=0，677 条路由，未找到=0 | `route-permissions.log` |
| `pnpm exec playwright test e2e/agent-p1-ix04-selection.spec.ts --project=desktop-renderer` | EXIT=0，1 passed (2.0m) | `e2e-ix04.log` |

## 说明

- W21 CI Run `51315445137` 唯一失败为 e2e(1) `agent-p1-ix04-selection.spec.ts`；修复为滚动后按真实文本 Range 拖拽，未放宽断言；本机定向 E2E 复跑通过。
- 未运行全量 Go 套件与全量桌面 E2E（沿用资源/范围口径）；真实 Office/WPS、模型/外部服务、真实账号/协作等外部项未验；`docs/46` 保持未跟踪未 stage。