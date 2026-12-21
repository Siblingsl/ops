# B-14 · 多形态逐篇内容转换 本地实现验收证据（UB-14-1 ~ UB-14-5；D-242 顺延自 D-240）

> 口径来源：`docs/46 §742–762 B-14`、U00-09（D-240 已批）、矩阵登记见 `docs/90`。
> 本目录只记录本环境真实运行结果；未执行环节标 **阻塞 / 未验证**，不以 mock 冒充真实模型效果。
> 路由、feature flag、AI taskType 路由、前端 re-export 按并行写集规则交 UINT-W4 接线；本工单未改
> `server.go`、`agent_*.go`、`shared/types.ts`、`shared/api.ts`、`App.tsx`、`settings-registry.ts`、`desktop/**`、`docs/04/05/06/08/90`。

## 1. 红线落实

- **显式逐篇**：源作品 → 目标形态预览（大纲 / 保留事实 / 结构差异 / 预估影响，不写作品）→ 用户确认 → 生成**新作品**；原作品与来源关系（`work.source_work_id` / `source_revision`）保留。
- **不覆盖原文**：确认后 INSERT 新作品，不回写源作品正文；转换记录只存参数、关系与校验 hash，不复制正文。
- **不批量 / 不定时 / 不入发布自动链路**：拒绝数组/批量入参（422）；无定时、无 cron、无自动转换；不接发布链路。路由与表名禁词 `draft/batch/bulk/all/schedule/cron` 由测试整词守卫断言。
- **首期正向矩阵**：长图文/文章 → 问答体 / 简报 / 清单 / 卡片 / 视频脚本；视频脚本 → 长图文 / 笔记 / 清单。
- **保真校验**：转换后缺必填段、出现源文未出现的数字/案例 → 标 `needs_review`，待核实条目进 `unverified`，前端列「待核实」，不静默通过。
- **反向组合阻塞**：目标→源逆向矩阵（qa_article/briefing/list_note/image_note → long_article）待 owner D-242 拍板；矩阵标 `planned`、`reason=pending_owner_decision`，不实现、不开放入口。
- **delegated 不重复造**：C-01 头条文章互转 / 微头条、D-05 视频派生既有实现承接，矩阵标 `delegated`。
- **flag 默认关**：`content_conversion` 未登记 agent_workbench 特性表、env 未显式列出时，接口返回 409 `agent_feature_unavailable`；前端面板 409 自隐藏。

## 2. 实现文件（全部新建，除注明外）

服务端：
- `server/internal/db/migrations/00154_work_conversion.sql`：`work_conversion`（`workspace_id, source_work_id, target_work_id NULL, target_platform, target_format, matrix_version, prompt_version, input_hash, nonce, status CHECK('previewed'/'created'/'failed'), needs_review, review_detail, error_code, error_text, created_by, created_at）；索引 `(workspace_id, source_work_id)`；nonce 部分唯一索引；Down 有数据 RAISE EXCEPTION 拒绝回滚。
- `server/internal/app/content_conversion.go`：flag 闸门、preview / create / list 三处理器、DB helpers、AI 接线（`runAIJSON`，taskType `content_conversion`）；`registerContentConversionRoutes(r chi.Router)` 供 UINT-W4 挂载，未写 `server.go`。
- `server/internal/app/conversion_matrix.go`：正向矩阵 + 保真校验 `assessConversionFidelity`。
- 测试：`server/internal/app/content_conversion_test.go`、`server/internal/db/work_conversion_migration_test.go`。

共享契约：`shared/content-conversion.ts`（DTO、矩阵镜像、helpers；未改 `shared/types.ts` / `shared/api.ts`）。

渲染器：
- `renderer/pages/work/ContentConversionPanel.tsx`：目标列表（禁用项说明原因）→ 预览大纲与保留事实 → 单次确认防重复提交 → 新作品来源链接；历史台账；无「全部转换」类按钮。
- `renderer/styles/content-conversion.css`：作用域 `.conv-*`。
- 挂载：`renderer/pages/Editor.tsx` 仅 import + 片段内一行挂载（flag 关时面板自隐藏）。
- 测试：`renderer/tests/b14-content-conversion.test.mjs`；E2E 占位 `renderer/e2e/b14-content-conversion.spec.ts`（未登记 config）。

## 3. 验证命令与结果（Windows PowerShell 7；NO_PROXY 排除回环）

```powershell
# 后端构建
cd server; go build ./...                       # exit 0

# 后端定向测试
go test ./internal/app -run 'TestContentConversion' -count=1
# PASS：12 例（矩阵允许/拒绝、保真 needs_review、数组 422、flag 关 409、preview 200、
# delegated/planned 422、跨工作区 404、viewer 403、源变更 409 conversion_source_changed、nonce 幂等、路由/表名禁词守卫）

# 迁移守卫
go test ./internal/db -run 'TestWorkConversionMigrationGuard' -count=1   # PASS（6.7s）

# 前端单测
cd renderer; node --test tests/b14-content-conversion.test.mjs        # pass 7 / fail 0
```

结果记录见同目录 `go-test-app.txt`、`go-test-db.txt`、`renderer-test.txt`。

## 4. 阻塞 / 未验证

- **反向组合待 owner D-242**：逆向矩阵未实现；矩阵 `planned / pending_owner_decision`，报告标阻塞。
- **真实模型 3×3 抽检**：无产品侧 Key，仅做合同级 mock，未冒充真实模型效果；AI 输出质量未验证。
- **接线请求（UINT-W4 / 后续工单）**：
  1. `agent_workbench.go` `agentWorkbenchFeatureNames` 登记 `content_conversion`（默认关），同步 4 处计数测试 + Admin / settings-registry；env 开关键沿用 `agentWorkbenchFeatureEnv`。
  2. `server.go` 鉴权分组内调用 `env.srv.registerContentConversionRoutes(r)`。
  3. AI taskType `content_conversion` 路由登记（resolveServerRouteTier 默认回退）。
  4. `shared/types.ts` / `shared/api.ts` re-export `shared/content-conversion.ts` 契约。
  5. E2E 在 `renderer/playwright.config.ts` testMatch 登记 `b14-content-conversion.spec.ts`，补真实导航步骤。
- **遗留无关项**：`renderer/pages/settings/DataSources.tsx` 存在 4 处 `preview.records` 可能为空的 TS 报错（兄弟工单在途代码，本工单未改）；本工单新增/修改文件在 typecheck 中无报错。