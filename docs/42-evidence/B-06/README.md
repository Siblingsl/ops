# B-06 · 对话共享 / 导出 本地实现验收证据（W3，前置 U00-05 / D-238）

> 口径来源：`docs/46 §6.2 B-06`（UB-06-1 ~ UB-06-4）、`docs/90 D-238`。
> 本目录只记录本环境真实运行结果；未执行环节标 **未验证**，不以 mock 冒充真实平台流程。
> 路由 / flag / preload / 前端挂载按并行写集规则交 UINT-W3 接线，本工单未改 `server.go`、`routes_register.go`、`App.tsx`、`shared/types.ts` 等共享文件。

## 1. 红线落实

- 默认不共享：`agent_conversation_share` 无记录即不可见；非本人访问一律 404（不泄露存在性），覆盖管理员视角（`conversationAudienceFor`）。
- 共享对象仅限同工作区 active 成员；不能共享给自己；权限位 `readonly` / `comment`（评论写入后置只读，comment 位保留）。
- 导出强制脱敏：仅取 `user / assistant / system_note`，`tool / action_result` 整段排除；先跑工作区密钥/手机号/登录态掩码，再掩码 `sk-` 形态密钥与标准 UUID；附件内容不进产物；JSON 元数据不含内部消息/对话 ID。
- 导出动作写审计（`share_export`），审计 detail 不含消息正文；共享创建/撤销分别落 `share_create` / `share_revoke`。
- 无批量 / “全部确认 / 全部入库”类接口；每条共享逐条撤销。
- flag `conversation_share` 默认关：DB 特性表未登记、env 未显式列出时，共享/导出入口返回 409 `agent_feature_unavailable`（测试 `TestConversationShareFeatureFlagOff` 覆盖）。
- HC-31 对话隐私回归未改、未跳、未放宽。

## 2. 实现文件（全部新建）

服务端：
- `server/internal/db/migrations/00149_conversation_share.sql`：`agent_conversation_share` + `agent_conversation_share_audit`；唯一约束 `(conversation_id, shared_with_user_id)`；Down 守卫：两表任一有记录即 RAISE EXCEPTION 拒绝回滚（文案含“仍有”），空库可回退并前滚。
- `server/internal/app/conversation_share.go`：共享 CRUD、可见性判定、审计；暴露 `registerConversationShareRoutes(r chi.Router)` 交 UINT-W3 挂载。
- `server/internal/app/conversation_export.go`：脱敏导出 markdown / json；非法 format（含 pdf）422 `validation_failed`。
- `server/internal/app/conversation_share_test.go`、`server/internal/app/conversation_export_test.go`、`server/internal/db/conversation_share_migration_test.go`。

共享契约：`shared/conversation-share.ts`（DTO、权限/格式标签、文件名生成）。

渲染器：
- `renderer/lib/conversation-share.ts`：API 客户端 + 契约再导出。
- `renderer/pages/agent/ConversationShareExport.tsx`：共享抽屉（成员/权限/到期、列表、逐条撤销）+ 导出菜单（Markdown/JSON/PDF）；PDF 桥缺失时提示“PDF 导出仅桌面端可用”。
- `renderer/styles/conversation-share.css`：作用域 `.conversation-share-*`，走 `--ops-*` Token。
- `renderer/tests/conversation-share.test.mjs`：文件名/标签契约 + 源码守卫（无批量入口、桥降级、canManage 门控、评论后置）。

桌面：
- `desktop/src/ipc/conversation-share.ts`：`conversation-share:export-pdf`；业务窗口主框架守卫；独立 session 隔离；offscreen 隐藏窗 `printToPDF({printBackground:true, pageSize:'A4'})`；`showSaveDialog` 选路径；HTML 上限 256KB；finally 销毁窗并清 session。
- `desktop/src/conversation-share-preload.ts`：contextBridge 暴露 `window.conversationShare.exportPdf({title, html})` → `{ok, path?, code?, message?}`。

## 3. 验证命令与结果（本环境 Windows PowerShell 7）

```powershell
# Go 共享/导出（NO_PROXY 已排除回环）
cd server; $env:NO_PROXY='127.0.0.1,localhost,::1'
go test ./internal/app/ -run 'TestConversationShare|TestConversationExport' -count=1 -v
# => PASS: TestConversationExportRedaction / TestConversationExportAudienceSharedRecipient
#    TestConversationShareFeatureFlagOff / TestConversationSharePermissionMatrix
#    TestConversationShareRecipientCanUnshareSelf；ok ops/internal/app 11.110s

# 迁移 Down 守卫
go test ./internal/db/ -run 'TestConversationShareMigration' -count=1 -v
# => PASS TestConversationShareMigrationDownGuard；ok ops/internal/db 9.967s

# HC 隐私回归子集
go test ./internal/app/ -run 'TestHC31|TestHC11|TestHC24|TestHC12|TestHC13' -count=1
# => ok ops/internal/app 13.308s

# 渲染器单测 + 类型
cd renderer; node --test tests/conversation-share.test.mjs tests/pages-color-tokens.test.mjs
# => pass 7 / fail 0
pnpm typecheck  # => exit 0

# 桌面类型
cd desktop; npx tsc --noEmit  # => exit 0
```

原始日志：`go-share-export.txt`、`go-migration.txt`、`go-hc-privacy.txt`、`renderer-tests.txt`、`renderer-tsc.txt`、`renderer-unit-all.txt`、`desktop-tsc.txt`。

## 4. 待 UINT-W3 接线项（本工单未改共享文件）

1. **路由挂载**：在 `server.go` 鉴权分组内调用 `env.srv.registerConversationShareRoutes(r)`（函数已在 `conversation_share.go` 暴露）。5 条路由：
   - POST `/api/v1/agent/conversations/{id}/shares`
   - GET  `/api/v1/agent/conversations/{id}/shares`
   - DELETE `/api/v1/agent/conversation-shares/{share_id}`
   - GET  `/api/v1/agent/shared-conversations`
   - GET  `/api/v1/agent/conversations/{id}/export?format=markdown|json`
2. **flag 登记**：`conversation_share` 加入 `agentWorkbenchFeatureNames`（默认关）；env 解析已实现。
3. **桌面接线**：`main.ts` `registerIpcHandlers()` 内调用 `registerConversationShareIpcHandlers({ipcHandle, businessWindow: () => businessWindow, isBusinessUrl})`；Electron `webPreferences.preload` 为单值，需把 `conversationShare` 暴露并入现有 `business-ui-preload.ts` 或合并入口（preload 白名单同步登记）。
4. **前端挂载**：`ConversationShareExport` 装入对话页（Workbench / ConversationHeader 扩展槽）；`canManage` 按本人判定；`useMe()` 取当前用户排除自己。
5. **HC 路由归类**：5 条新 `/agent` 路由接入后需进 HC 路由清单归类（HC28 口径）。`/api/v1/cx/privacy-scanner/health` 为他人并行项，非本工单缺陷。
6. **G-02 manifest / docs 回写**：00149 迁移、5 条路由、`conversation_share` flag 需登记进 `scripts/g02-structure-guard.mjs` 配套 manifest，并在 `docs/90` 回链决策（D-238 已登记）；`docs/04/06/08/46` 状态回写交 UINT-W3。

## 5. 已知缺口 / 未验证

- **E2E 未编写、未运行**：并行环境端口与产物存在抖动；桌面 E2E 用例是否补齐由后续调度决定。
- **被共享人经现有详情接口取详情**：`getAgentConversationDetail` 仍按本人校验，被共享人暂不可经该接口读详情；是否放宽由 UINT-W3 评估（本工单未改 `agent.go`）。
- **G-02 全绿未验证**：当前 2 条失败（test 247 / 255）源于在途未登记结构（他人 00145 迁移、D-232 路由采集），本工单 00149 / 路由 / flag 也需 manifest 登记后该守卫才能转绿；未删除、未跳过、未放宽任何测试。
- 迁移尚未在本地开发库执行前滚；服务端启动时按既有 Migrate 机制应用。
