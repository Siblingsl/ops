# D-05 视频形态跨平台派生（可本地完成部分 UD-05-1～UD-05-4）证据目录

工单：docs/46 §6.2 D-05；派生矩阵 docs/44 §3.4；发号登记 docs/90 D-247（迁移 00157）。
执行环境：Windows 本机 + PowerShell 7.6.4，Go 1.26.10，Node v22 / pnpm 10，PostgreSQL localhost:5440；执行时间 2026-12-21。

## 0. 结论先行

- UD-05-1 派生矩阵已在 `server/internal/platformfmt/registry.go` 扩展为跨平台/视频派生目标；**HC-09 同平台派生仍拒绝**，与 HC-09 冲突的同平台条目按红线剔除；planned 平台目标只作只读建议，不绕过「planned 不可建作品」限制。
- UD-05-2 分镜节拍 ↔ 口播稿确定性互转为纯函数（不触库、候选 beats 不落库），用户确认后仍走既有 `PUT /works/{id}/beats`。
- UD-05-3 切片清单迁移 00157（`work_video_slice`）Up/Down 守卫、候选预览/保存/查询/删除处理器落地；保存仅接受显式勾选的有限项（≤12），单篇作品，`requireEditor` + 工作区隔离。
- UD-05-4 同题横向复盘为只读聚合（`source_work_id` 家族递归 + 同 topic_id，LEFT JOIN `work_metric_d7`），不产出未经验证的 AI 结论。
- **接线未做**：7 条新路由尚未在 `server.go` 注册；面板尚未在 `Editor.tsx` 挂载；G-02 baseline 与 docs/90 回写由主窗口 UINT-W6 完成。本轮未改 `server.go` / `App.tsx` / `Editor.tsx` / baseline / `shared/types.ts`。

## 1. 交付文件

| 模块 | 文件 |
| --- | --- |
| 注册表扩展 | `server/internal/platformfmt/registry.go`（DeriveTargets 追加跨平台目标）、`registry_test.go`（期望值同步）、`testdata/registry.golden.json`（`go run ./cmd/ops registry export` 重生）、`shared/platform-registry.ts`（`renderer/scripts/gen-platform-registry.mjs` 重生） |
| 脚本互转/派生建议 | `server/internal/app/video_derive.go`（`beatsToScript` / `scriptToBeats`、建议视图、`registerVideoDeriveRoutes`） |
| 切片清单 | `server/internal/app/video_slice.go`（`buildSliceCandidates`、预览/保存/查询/删除）、迁移 `server/internal/db/migrations/00157_video_slice_list.sql`、`server/internal/db/video_slice_migration_test.go` |
| 同题复盘 | `server/internal/app/video_topic_review.go`（家族递归 + 同 topic 聚合，只读） |
| 后端测试 | `server/internal/app/video_derive_test.go`、`server/internal/db/f04_migration_drill_test.go`（追加 00157：表/约束/CHECK/UNIQUE/回退守卫） |
| 共享类型 | `shared/video-derive.ts`（未改 `shared/types.ts`） |
| 前端 | `renderer/pages/work/VideoDerivePanel.tsx`、`renderer/styles/video-derive.css`、`renderer/tests/d05-video-derive.test.mjs`、`renderer/e2e/d05-video-derive.spec.ts`（`test.skip` 待接线） |
| 既有断言调整 | `server/internal/app/toutiao_platform_test.go`、`renderer/tests/platform-registry-parity.test.mjs`（原目标必须仍在的子集断言，未删弱原语义） |

## 2. 红线落实

- 单篇触发、逐篇确认；无「全部转换 / 批量执行 / 一键」入口，无批量造作品接口；保存只接收显式勾选的有限项。
- 不自动发布、不进定时/例行任务；路由路径与 UI 不出现 draft/batch/bulk/all/schedule/cron/publish-all/submit-all 等禁词。
- 写操作 `requireEditor`，查询/删除按工作区隔离；切片保存事务内按工作区 + 作品范围整表替换。
- planned 平台派生目标仅展示建议，不进入既有 `deriveWork` 建作品流程；HC-09 同平台拒绝语义保持不变。
- 复盘为只读聚合，不写库、不生成 AI 结论。

## 3. 路由清单（待 UINT-W6 在鉴权分组内 `registerVideoDeriveRoutes(r, s)` 注册）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/works/{id}/derive-targets` | 派生目标建议（含 planned 只读标记） |
| POST | `/works/{id}/script-preview` | beats→口播稿 / 文本→候选 beats 预览（不落库） |
| GET | `/works/{id}/slice-lists/preview` | 切片候选时间码 + 标题/钩子/字幕建议（只读） |
| POST | `/works/{id}/slice-lists` | 保存显式勾选切片（单篇，≤12） |
| GET | `/works/{id}/slice-lists` | 查询本作品切片清单 |
| DELETE | `/works/{id}/slice-lists/{sid}` | 删除单条切片 |
| GET | `/works/{id}/topic-review` | 同题横向复盘只读聚合 |

## 4. 验证记录（2026-12-21）

- `cd server; go build ./...`：通过（exit 0）。
- `go test ./internal/platformfmt/ -run 'TestRegistry|TestDerive|TestFormat|TestPlatform|TestMetric|TestMedia' -count=1`：`TestRegistryGolden / TestRegistryInvariants / TestRegistryCounts / TestDeriveTargets / TestRegistryAPICopies` 全部 PASS。
- `go test ./internal/app -run 'TestVideoDerive|TestHC09|TestToutiaoPlatform|TestPlatformRegistry|TestDerive|TestVideoAsset|TestVideoBeat|TestHC28' -count=1`：ok（10.7s）。
- `go test ./internal/db -run 'TestF04|TestVideoSlice' -count=1`：ok（105.6s，F-04 演练矩阵已覆盖 00157）。
- `cd renderer; pnpm typecheck`：通过（exit 0）；`node --test tests/d05-video-derive.test.mjs tests/platform-registry-parity.test.mjs`：12/12 通过。
- E2E `d05-video-derive.spec.ts`：`test.skip`，待主窗口接线后实跑。

## 5. 未验证 / 阻塞项与已知偏差

- G-02 守卫在接线前报 `migration:00157_video_slice_list.sql:added` 未登记（连带 D-232 路由守卫用例失败）：任务约定由 UINT-W6 同步 `g02-structure-baseline.json` 与 docs/90；本工单不改 baseline。
- `platformfmt` 全量测试中 `TestHardcodeAllowlistCoversAllProductionReferences` 在 HEAD 基线即失败，涉及 `wechat_channels.go` / `conversion_matrix.go` / `ecosystem_link.go` / `channels.ts` / `bilibili.ts` 等既有文件，与本次改动无关；本次新增 Go 文件均经注册表查询，未新增平台特判。
- 新路由尚未注册进 `server.go`：HC-28 `TestHC28_RouteClassificationComplete` 目前只扫描已注册路由，故暂不触发；接线时需把上述 7 条路由补进附录分类清单（页面只读/逐篇写，非智能体工具）。
- `docs/44 §3.4` 中与 HC-09 冲突的同平台条目（如 bilibili long_video→bilibili dynamic_post、bilibili column_article→bilibili long_video）已按「保持 HC-09、跨平台目标先行」剔除，未纳入注册表。
- 本机 `server/test-results/` 下若干日志/探针文件为历史在途产物，非本次新增；`.gitignore` / `AGENTS.md` / `docs/90` / `docs/46-*` / `需求.txt` 的既有改动为其他在途状态，本轮未触碰。
