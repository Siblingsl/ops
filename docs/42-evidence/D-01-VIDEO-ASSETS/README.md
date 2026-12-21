# D-01 视频资产底座（W3）证据目录

工单：docs/46 §6.4 D-01「视频资产底座」（UD-01-1 ~ UD-01-5）。
执行环境：Windows 本机 + PowerShell 7.6.4，Go 工具链，Node v22.23.2，pnpm 10；执行时间 2026-12-21。

## 0. 结论先行

- 迁移 00148（`work_media_asset` / `work_video_beat`）Up/Down 守卫单测通过；有数据 Down 拒绝，空库可回退并再次前滚。
- 服务端媒体资产 / 分镜 API、桌面本机导入模块、渲染器面板与安全区组件代码已落地；`go build ./...`、desktop `tsc`、renderer `tsc --noEmit` 均通过。
- **接线未做**：server.go 路由注册、桌面 preload/IPC、编辑器主入口挂载、g02 基线 manifest 回写按分工交 UINT-W3；本轮未改共享文件。
- 应用层 Go 测试因并行在途测试文件（conversation_export_test.go / conversation_share_test.go 引用未登记的 registerShareMember）编译受阻，未在本轮跑通；迁移包单测已独立通过。

## 1. 交付文件

| 模块 | 文件 |
| --- | --- |
| 迁移 | `server/internal/db/migrations/00148_video_assets.sql`、`server/internal/db/video_assets_migration_test.go` |
| 共享类型/纯函数 | `shared/video-assets.ts`（类型、安全区预设、分镜校验、SRT 解析） |
| 服务端媒体资产 | `server/internal/app/video_assets.go`、`server/internal/app/video_assets_test.go` |
| 服务端分镜 | `server/internal/app/video_beats.go`、`server/internal/app/video_beats_test.go` |
| 路由助手 | `server/internal/app/video_assets_routes.go`（暴露 `registerVideoAssetRoutes`，待 UINT-W3 接入 server.go） |
| 桌面本机导入 | `desktop/src/media/local-video.ts`、`desktop/test/local-video.test.cjs` |
| 渲染器 | `renderer/pages/work/VideoAssetsPanel.tsx`、`renderer/pages/work/BeatsEditor.tsx`、`renderer/components/CoverSafeAreaPreview.tsx`、`renderer/styles/video-assets.css`、`renderer/tests/video-assets.test.mjs` |

## 2. 红线落实

- HC-02：`POST /works/{id}/beats/generate` 在调用模型前校验作者核心观点；观点为空返回 409 `human_step_required` / checkpoint `H-02`，不调模型。
- AI 生成与字幕反推只返回草稿（`draft: true`），不覆盖最终稿；人工确认后经 PUT 落库。
- 大视频不经服务端：桌面模块只登记元数据/哈希/规格/本机加密路径索引；服务端不接收文件本体。
- 规格预检在服务端按平台注册表重算，不采信客户端自报 `passed`。
- 权限：写操作 `requireEditor`，查询/删除按工作区隔离；无批量/全部执行类接口。

## 3. 验证记录

- `go test ./internal/db/ -run TestVideoAssetsMigrationDownGuard`：ok（13.3s）。
- `go build ./...`（server）：通过。
- desktop `tsc --project tsconfig.json` + `node --test test/local-video.test.cjs`：6/6 通过。
- renderer `tsc --noEmit`：本次新增文件无错误；`node --test tests/video-assets.test.mjs`：5/5 通过。
- `node scripts/g02-structure-guard.mjs`：新迁移 00148 属未登记 delta，待 UINT-W3 同步基线 manifest；同批 00145 为其他在途工单。

## 4. 未验证 / 阻塞项

- 应用层 Go 测试（媒体/分镜 API 权限、隔离、HC-02、SRT 反推）待并行在途测试文件落地后复跑。
- E2E：面板尚未挂载编辑器主入口，桌面 preload/IPC 未接线；待 UINT-W3 接线后补桌面旅程 E2E。
