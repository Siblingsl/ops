package app

import (
	"encoding/json"
	"slices"
	"strings"
	"testing"
)

// HC-28（16 文档第 13.1 节）：工具目录静态检查。
// 每个条目对应已注册路由；不存在发表、群发、定时、批量类名称或路径；不存在第 3.7 节黑名单路径；
// confirm、resolution 等系统专属字段不出现在任何工具定义中；全部 /api/v1 路由都已在附录 A 或附录 B 归类。
func TestHC28_AgentToolCatalog(t *testing.T) {
	routes := agentRouteList(env.srv.Router())
	if len(routes) < 200 {
		t.Fatalf("路由清单异常，只读到 %d 条", len(routes))
	}
	if err := validateAgentCatalog(routes); err != nil {
		t.Fatal(err)
	}
}

// 系统专属字段永远不出现在工具定义中，只能来自执行请求（16 文档第 3.5 节）。
func TestHC28_SystemFieldsNotInToolDefs(t *testing.T) {
	systemFields := map[string]bool{
		"confirm": true, "confirm_published": true,
		"overwrite_choice": true, "confirm_over_limit": true,
		"resolution": true, "revision": true, "html": true,
		"html_chars": true, "html_bytes": true,
		"switch": true, "prepare": true,
	}
	for _, tool := range agentCatalog() {
		for _, p := range tool.Params {
			if systemFields[p.Name] {
				t.Errorf("条目 %s 的参数 %s 是系统专属字段，不得出现在工具定义中", tool.Name, p.Name)
			}
		}
	}
}

// 禁用词与黑名单路径的显式断言（与 HC-05、HC-06 的命名约束一致）。
func TestHC28_NoPublishBatchOrBlacklistedPaths(t *testing.T) {
	for _, tool := range agentCatalog() {
		low := strings.ToLower(tool.Name)
		if tool.Name != "notifications__read_all" && agentNameHasWord(low, "all") {
			t.Errorf("条目 %s 名称含禁用词 all", tool.Name)
		}
		for _, tok := range []string{"batch", "schedule", "cron", "timer", "mass", "publish_now"} {
			if strings.Contains(low, tok) {
				t.Errorf("条目 %s 名称含禁用词 %s", tool.Name, tok)
			}
		}
		for _, p := range agentPathPrefixBlacklist {
			if strings.HasPrefix(tool.Path, p) {
				t.Errorf("条目 %s 命中路径前缀黑名单 %s", tool.Name, p)
			}
		}
		// DEV-CU P4-3（docs/36 §P4-3 步骤 5）：computer 工具中不得出现批量/脚本类字样——
		// 名称与描述都扫（描述同样会进模型目录）。
		if tool.Domain == "computer" {
			for _, tok := range []string{"batch", "all", "execute_all", "script", "shell"} {
				if strings.Contains(low, tok) {
					t.Errorf("computer 条目 %s 名称含禁用字样 %s", tool.Name, tok)
				}
				if strings.Contains(strings.ToLower(tool.Description), tok) {
					t.Errorf("computer 条目 %s 描述含禁用字样 %s", tool.Name, tok)
				}
			}
		}
	}
}

// 第 3.7 节第 8 条：附录 A 与附录 B 合起来覆盖 server.go 注册的全部 /api/v1 路由。
// 本清单是「已归类路由清单」：新增路由未归类时本测试失败，迫使开发者决定其类别。
func TestHC28_RouteClassificationComplete(t *testing.T) {
	classified := agentClassifiedRouteList()
	var missing []string
	for _, r := range agentRouteList(env.srv.Router()) {
		if _, ok := classified[r.Method+" "+r.Path]; !ok {
			missing = append(missing, r.Method+" "+r.Path)
		}
	}
	if len(missing) > 0 {
		t.Fatalf("以下路由未在附录 A、附录 B 或元工具中归类（16 文档第 3.7 节第 8 条）：\n  %s",
			strings.Join(missing, "\n  "))
	}
}

// agentClassifiedRouteList 汇总全部已归类路由：附录 A 的条目、附录 B 的接口、第 3.3 节的元工具与公开接口。
func agentClassifiedRouteList() map[string]string {
	out := map[string]string{}
	for _, tool := range agentCatalog() {
		if tool.Path == "" {
			continue
		}
		out[tool.Method+" /api/v1"+tool.Path] = "附录 A：" + tool.Name
	}
	// 附录 B.1 只给链接。
	for _, r := range []string{
		"PUT /api/v1/accounts/{accountId}/wechat-credential",
		"POST /api/v1/model-providers",
		"POST /api/v1/model-providers/models",
		"PATCH /api/v1/model-providers/{id}",
		"DELETE /api/v1/model-providers/{id}",
		"PUT /api/v1/auth/password",
		"POST /api/v1/auth/reauth",
		"POST /api/v1/exports",
		"POST /api/v1/workspaces/{id}/switch",
		"POST /api/v1/workspaces/join",
		"POST /api/v1/workspaces/current/leave",
		"POST /api/v1/auth/logout",
		"POST /api/v1/admin/workspaces/{id}/enter",
		"POST /api/v1/admin/workspaces/exit",
		"PUT /api/v1/panels/{id}/bubbles",
		"POST /api/v1/sections/{id}/continue",
		"GET /api/v1/works/{id}/copilot",
		// DEV-CX01 页面只读语法预检，不作为智能体工具。
		"POST /api/v1/works/{id}/render-check",
		"POST /api/v1/works/{id}/copilot",
		"DELETE /api/v1/works/{id}/copilot",
		"GET /api/v1/assets/{id}/file",
		"GET /api/v1/works/{id}/xhs/pack.zip",
		"GET /api/v1/works/{id}/toutiao/pack.zip",
		// DEV-SK1 / 23 文档第 11 节：技能库与绑定配置页面入口；
		// DEV-SK3 将把 skills__* 管理工具列入附录 A（8.3 节），草拟接口随之登记。
		"GET /api/v1/skills",
		"POST /api/v1/skills",
		"POST /api/v1/skills/parse",
		"GET /api/v1/skills/{id}",
		"PUT /api/v1/skills/{id}",
		"DELETE /api/v1/skills/{id}",
		"GET /api/v1/skills/{id}/impact",
		"POST /api/v1/skills/{id}/diff",
		"GET /api/v1/skills/{id}/export",
		"GET /api/v1/accounts/{accountId}/skill-bindings",
		"PUT /api/v1/accounts/{accountId}/skill-bindings/{audience}/{skillId}",
		"GET /api/v1/accounts/{accountId}/skill-context",
		"GET /api/v1/ai-calls/{id}/skill-context",
		// D-221 / FR-M10-14：公众号草稿箱管理只在账号设置页做人工只读巡检与逐篇确认删除，
		// 不作为智能体工具（不含正文 AI 生成）。
		"GET /api/v1/accounts/{accountId}/wechat/drafts",
		"GET /api/v1/accounts/{accountId}/wechat/drafts/count",
		"DELETE /api/v1/accounts/{accountId}/wechat/drafts/{mediaId}",
	} {
		out[r] = "附录 B.1：只给链接"
	}
	// 附录 B.2 不提供。
	for _, r := range []string{
		// OT-04：工作台可观测聚合仅给 owner 诊断，不作为智能体工具。
		"GET /api/v1/agent/observability",
		"GET /api/v1/accounts/{accountId}/data-preferences",
		// DEV-CX08：视觉 DNA 只由账号档案页面调用，不提供智能体工具。
		"GET /api/v1/accounts/{accountId}/visual-dna",
		"GET /api/v1/accounts/{accountId}/visual-dna/versions",
		"GET /api/v1/accounts/{accountId}/visual-dna/versions/{version}",
		"PUT /api/v1/accounts/{accountId}/visual-dna",
		"POST /api/v1/accounts/{accountId}/visual-dna/rollback",
		// DEV-CX13-D：主页自检由本人页面调用，不对智能体开放。
		"GET /api/v1/accounts/{accountId}/profile-check",
		"POST /api/v1/accounts/{accountId}/profile-check",
		"GET /api/v1/accounts/{accountId}/account-analysis/basis",
		"POST /api/v1/accounts/{accountId}/account-analysis",
		"GET /api/v1/accounts/{accountId}/analyses",
		"GET /api/v1/diagnoses/{id}",
		"GET /api/v1/diagnoses",
		"PATCH /api/v1/diagnoses/{id}/account-analysis",
		"PATCH /api/v1/diagnoses/{id}/visual-plan",
		// DEV-CX13-A：发布进度与台账由本人页面读取和人工逐项确认，不对智能体开放。
		"GET /api/v1/works/{id}/publish-state",
		"POST /api/v1/works/{id}/publish-state/transition",
		// REF41 P1/P2：发布清单、任务与批次只由本人发布看板调用；批次只创建/排队/读取，
		// 不提供批量执行工具（D-117 / D-193）。
		"GET /api/v1/works/{id}/publish-manifests",
		"POST /api/v1/works/{id}/publish-manifests",
		"GET /api/v1/works/{id}/publish-manifests/{platform}",
		"POST /api/v1/works/{id}/publish-manifests/{platform}",
		"POST /api/v1/works/{id}/publish-manifests/{platform}/validate",
		"PATCH /api/v1/works/{id}/publish-manifests/{platform}",
		"GET /api/v1/works/{id}/publish-tasks",
		"POST /api/v1/works/{id}/publish-tasks",
		"GET /api/v1/publish/capabilities",
		"GET /api/v1/publish/labels",
		"GET /api/v1/publish-tasks",
		"GET /api/v1/publish-tasks/{id}/events",
		"POST /api/v1/publish-tasks/{id}/transition",
		"POST /api/v1/publish-tasks/{id}/queue",
		"POST /api/v1/publish-tasks/{id}/stop",
		"POST /api/v1/publish-tasks/{id}/retry",
		"POST /api/v1/publish-tasks/{id}/manual",
		"POST /api/v1/publish-tasks/{id}/skip",
		"GET /api/v1/publish-batches",
		"POST /api/v1/publish-batches",
		"GET /api/v1/publish-batches/{id}",
		"POST /api/v1/desktop/platform/publish/tasks/claim",
		"POST /api/v1/desktop/platform/publish/tasks/{id}/heartbeat",
		"POST /api/v1/desktop/platform/publish/tasks/{id}/results",
		// REF41 P5：发布通道体检（只读；桌面 proof 链路，不进入智能体工具目录）。
		"POST /api/v1/accounts/{accountId}/publish-health/check",
		"GET /api/v1/accounts/{accountId}/publish-health",
		"POST /api/v1/desktop/platform/publish/health/claim",
		"POST /api/v1/desktop/platform/publish/health/checks/{checkID}/heartbeat",
		"POST /api/v1/desktop/platform/publish/health/checks/{checkID}/results",
		// REF41 A4：记忆确认/停用/恢复/注入预览（单条操作；verify 命名避开 HC-20 批量关键字）。
		"POST /api/v1/accounts/{accountId}/memories/{memoryId}/verify",
		"POST /api/v1/accounts/{accountId}/memories/{memoryId}/disable",
		"POST /api/v1/accounts/{accountId}/memories/{memoryId}/enable",
		"GET /api/v1/accounts/{accountId}/memories/injection-preview",
		// REF41 P6：adopt/mark/submit 人工兜底（用户逐张操作入口，不进入智能体工具目录）。
		"POST /api/v1/publish-tasks/{id}/adopt",
		"POST /api/v1/publish-tasks/{id}/mark",
		"POST /api/v1/publish-tasks/{id}/submit-now",
		// 并发会话已登记路由（browser-grants / today-ops 属授权与只读运营面板）。
		"GET /api/v1/agent/conversations/{id}/browser-grants",
		"GET /api/v1/agent/today-ops",
		// REF41 A6：角色 bot（服务端路由，不进入智能体工具目录）。
		"GET /api/v1/agent-roles",
		"POST /api/v1/agent-roles",
		"PATCH /api/v1/agent-roles/{roleID}",
		"DELETE /api/v1/agent-roles/{roleID}",
		// 并发会话 I6/I7/A3/A8/A5 路由（各自证据 YAML 登记）。
		"POST /api/v1/agent-runs/{id}/distill-skill",
		"POST /api/v1/conversion-links/{id}/manual-event",
		"POST /api/v1/public/conversion/{code}",
		"POST /api/v1/skills/{id}/procedure/validate",
		"POST /api/v1/skills/{id}/replay",
		// UINT-W2：B-08 技能 A/B 只读实验统计（页面只读，不提供智能体工具）。
		"GET /api/v1/skills/experiment/ab",
		// UINT-W3：C-04 平台注册表、D-02 视频复盘分桶（页面只读，不提供智能体工具）。
		"GET /api/v1/platforms/registry",
		"GET /api/v1/review/video-buckets",
		// UINT-W3：D-01 视频资产/分镜（编辑器内逐条操作，不作为智能体工具）。
		"GET /api/v1/works/{id}/media-assets",
		"POST /api/v1/works/{id}/media-assets",
		"DELETE /api/v1/works/{id}/media-assets/{mid}",
		"GET /api/v1/works/{id}/beats",
		"PUT /api/v1/works/{id}/beats",
		"POST /api/v1/works/{id}/beats/generate",
		"POST /api/v1/works/{id}/beats/from-subtitle",
		// UINT-W3：B-05 去 AI 味检测与逐段建议（编辑器侧栏逐条采用，不提供智能体工具）。
		"POST /api/v1/works/{id}/naturalize/analyze",
		"POST /api/v1/works/{id}/naturalize/suggest",
		// UINT-W3：A-07 Reddit 情报（页面逐条采纳/存素材，不提供智能体工具）。
		"GET /api/v1/intelligence/presets",
		"GET /api/v1/intelligence/sources",
		"POST /api/v1/intelligence/sources",
		"PATCH /api/v1/intelligence/sources/{id}",
		"POST /api/v1/intelligence/sources/{id}/refresh",
		"GET /api/v1/intelligence/signals",
		"POST /api/v1/intelligence/signals/capture-url",
		"POST /api/v1/intelligence/signals/desktop-capture",
		"POST /api/v1/intelligence/signals/{id}/synthesize",
		"POST /api/v1/intelligence/signals/{id}/adopt-topic",
		"POST /api/v1/intelligence/signals/{id}/save-material",
		"POST /api/v1/intelligence/signals/{id}/dismiss",
		// UINT-W3：B-06 对话共享/导出（工作区内显式共享与脱敏导出，不提供智能体工具）。
		"POST /api/v1/agent/conversations/{id}/shares",
		"GET /api/v1/agent/conversations/{id}/shares",
		"DELETE /api/v1/agent/conversation-shares/{share_id}",
		"GET /api/v1/agent/shared-conversations",
		"GET /api/v1/agent/conversations/{id}/export",
		// UINT-W4：B-10 受限例行任务（只读/提案、写工具硬拒绝，页面管理入口，不进入智能体工具目录）。
		// W7：迁移至独立命名空间 /api/v1/agent/restricted-routines，不再与既有 routines 的 /api/v1/agent/routines 冲突。
		"GET /api/v1/agent/restricted-routines",
		"POST /api/v1/agent/restricted-routines",
		"GET /api/v1/agent/restricted-routines/{id}",
		"PATCH /api/v1/agent/restricted-routines/{id}",
		"DELETE /api/v1/agent/restricted-routines/{id}",
		"GET /api/v1/agent/restricted-routines/{id}/runs",
		"POST /api/v1/agent/restricted-routines/{id}/runs",
		"GET /api/v1/agent/restricted-routines/{id}/runs/{runId}",
		// UINT-W17（B-11 / D-250）：显式勾选清单 + 一次性授权 + 逐项审计（首批只读；不进入智能体工具目录）。
		"POST /api/v1/agent/grants",
		"POST /api/v1/agent/grants/{id}/revoke",
		"POST /api/v1/agent/grants/{id}/items/{itemId}/apply",
		// UINT-W5：A-08 行业竞品分析（页面逐条操作/只读聚合，不进入智能体工具目录）。
		"GET /api/v1/competitors/accounts",
		"POST /api/v1/competitors/accounts",
		"PATCH /api/v1/competitors/accounts/{id}",
		"DELETE /api/v1/competitors/accounts/{id}",
		"GET /api/v1/competitors/watches",
		"POST /api/v1/competitors/watches",
		"PATCH /api/v1/competitors/watches/{id}",
		"POST /api/v1/competitors/snapshots/refresh",
		"GET /api/v1/competitors/ranking",
		"GET /api/v1/competitors/compare",
		"GET /api/v1/competitors/{id}/trends",
		"GET /api/v1/competitors/opportunities",
		"GET /api/v1/competitors/export.csv",
		// UINT-W4：A-02 外部数据导入（设置页上传/预览/逐条提交，不进入智能体工具目录）。
		"GET /api/v1/external-imports",
		"POST /api/v1/external-imports/preview",
		"POST /api/v1/external-imports/{id}/commit",
		"GET /api/v1/external-sources",
		// UINT-W4：B-12 排版模板（设置页编辑器 CRUD/render/导入导出，不进入智能体工具目录）。
		"GET /api/v1/layout-templates",
		"POST /api/v1/layout-templates",
		"POST /api/v1/layout-templates/import",
		"GET /api/v1/layout-templates/{id}",
		"PUT /api/v1/layout-templates/{id}",
		"DELETE /api/v1/layout-templates/{id}",
		"POST /api/v1/layout-templates/{id}/copy",
		"PUT /api/v1/layout-templates/{id}/rename",
		"GET /api/v1/layout-templates/{id}/export",
		"POST /api/v1/layout-templates/{id}/render",
		// UINT-W4：C-06 B 站四形态发布校验（只存草稿/人工确认，不进入智能体工具目录）。
		"POST /api/v1/works/{id}/bilibili/validate",
		// UINT-W4：B-14 多形态内容转换（编辑器逐篇预览→确认→生成新作品，不进入智能体工具目录）。
		"GET /api/v1/works/{id}/conversions",
		"POST /api/v1/works/{id}/conversions",
		"POST /api/v1/works/{id}/conversions/preview",
		// UINT-W4：C-05 生态绑定（owner 在设置页显式绑定/解绑与只读归因，不进入智能体工具目录）。
		"GET /api/v1/workspaces/ecosystem-links",
		"POST /api/v1/workspaces/ecosystem-links",
		"GET /api/v1/workspaces/ecosystem-links/attribution",
		"DELETE /api/v1/workspaces/ecosystem-links/{id}",
		// UINT-W6：D-05 视频形态跨平台派生（编辑器内单篇预览/逐篇确认/切片清单/同题复盘只读，不进入智能体工具目录）。
		"GET /api/v1/works/{id}/derive-targets",
		"POST /api/v1/works/{id}/script-preview",
		"GET /api/v1/works/{id}/slice-lists",
		"POST /api/v1/works/{id}/slice-lists",
		"GET /api/v1/works/{id}/slice-lists/preview",
		"DELETE /api/v1/works/{id}/slice-lists/{sid}",
		"GET /api/v1/works/{id}/topic-review",
		"GET /api/v1/usage/agent-cost",
		"GET /api/v1/accounts/{accountId}/conversions",
		"POST /api/v1/accounts/{accountId}/followers/backfill",
		"GET /api/v1/accounts/{accountId}/followers/coverage",
		"GET /api/v1/accounts/{accountId}/followers/summary",
		// REF41 I6：CSV 导入只由粉丝复盘页调用，不进入智能体工具目录。
		"POST /api/v1/accounts/{accountId}/followers/import",
		"GET /api/v1/agent-capability-gaps",
		"PATCH /api/v1/agent-capability-gaps/{id}",
		"GET /api/v1/agent-runs/{id}/cost",
		"GET /api/v1/conversion-ingest-tokens",
		"POST /api/v1/conversion-ingest-tokens",
		"DELETE /api/v1/conversion-ingest-tokens/{id}",
		// REF41 A7：工作流模板（启动只建计划预览，不执行；不进入智能体工具目录）。
		"GET /api/v1/workflows",
		"POST /api/v1/workflows",
		"PATCH /api/v1/workflows/{templateID}",
		"DELETE /api/v1/workflows/{templateID}",
		"POST /api/v1/workflows/{templateID}/start",
		// REF41 C2：封面文案规则只由封面构建面板读取，不进入智能体工具目录。
		"GET /api/v1/cover-presets",
		// REF41 C1：智囊团（五席并行审稿；采纳/忽略仅记录，不进入智能体工具目录）。
		"POST /api/v1/works/{id}/panel-review",
		"GET /api/v1/works/{id}/panel-reviews",
		"GET /api/v1/works/{id}/panel-reviews/{reviewID}",
		"POST /api/v1/works/{id}/panel-reviews/{reviewID}/adopt",
		// REF41 F1：告警规则与健康事件只由系统任务页调用，不进入智能体工具目录。
		"GET /api/v1/alert-rules",
		"PUT /api/v1/alert-rules/{key}",
		"GET /api/v1/alert-events",
		// REF41 F2：停用影响清单/合并/合并日志只由账号设置页调用，不进入智能体工具目录。
		"GET /api/v1/accounts/{accountId}/deactivation-preview",
		"POST /api/v1/accounts/{accountId}/merge",
		"GET /api/v1/accounts/{accountId}/merge-logs",
		// REF41 F3：任务台账与手动补跑只由系统任务页调用，不进入智能体工具目录。
		"GET /api/v1/job-runs",
		"POST /api/v1/job-runs/run-now",
		// REF41 E2：MCP 令牌管理与只读工具调用入口；call 由外部 MCP 客户端经 Bearer 使用。
		"GET /api/v1/mcp/tokens",
		"POST /api/v1/mcp/tokens",
		"DELETE /api/v1/mcp/tokens/{tokenID}",
		"POST /api/v1/mcp/call",
		// REF41 F5：浏览器任务策略只由安全设置页调用，不进入智能体工具目录。
		"GET /api/v1/browser-task-policies",
		"POST /api/v1/browser-task-policies",
		"PATCH /api/v1/browser-task-policies/{policyID}",
		"POST /api/v1/browser-task-policies/{policyID}/renew",
		// REF41 F5：桌面发布 Preflight 策略闸的签名校验端点，仅桌面客户端调用。
		"POST /api/v1/desktop/platform/browser-policy/check",
		// 并行会话 F4：采集自学习（诊断页读取 + 桌面 proof 上报），不进入智能体工具目录。
		"POST /api/v1/desktop/parser-events",
		"GET /api/v1/parser-events/diagnostics",
		"POST /api/v1/parser-recipes/{id}/verify",
		"POST /api/v1/parser-recipes/{id}/activate",
		// 并行会话 E1：飞书机器人管理（webhook 密文，不进入智能体工具目录）+ 公共入站。
		"GET /api/v1/feishu-bots",
		"POST /api/v1/feishu-bots",
		"PUT /api/v1/feishu-bots/{id}",
		"DELETE /api/v1/feishu-bots/{id}",
		"POST /api/v1/feishu-bots/{id}/test",
		"GET /api/v1/feishu-bots/{id}/bindings",
		"PUT /api/v1/feishu-bots/{id}/bindings",
		"POST /api/v1/public/feishu/{bot_id}",
		// 并行会话 I7：转化链接管理只由作品设置调用，不进入智能体工具目录。
		"GET /api/v1/works/{id}/conversion-links",
		"POST /api/v1/works/{id}/conversion-links",
		"PUT /api/v1/works/{id}/conversion-links/{linkId}",
		// REF41 I1：竞对监控/观测/趋势/覆盖（只读公开页 + 桌面 proof 链路，不进入智能体工具目录）。
		"PATCH /api/v1/benchmark/targets/{id}/monitor",
		"GET /api/v1/benchmark/targets/{id}/observations",
		"GET /api/v1/benchmark/targets/{id}/trend",
		"GET /api/v1/benchmark/targets/{id}/coverage",
		"POST /api/v1/desktop/benchmark/tasks/claim",
		"POST /api/v1/desktop/benchmark/tasks/{taskID}/heartbeat",
		"POST /api/v1/desktop/benchmark/tasks/{taskID}/results",
		// DEV-CX13-B：多时点窗口与同口径对照只由本人复盘页读取，不进入智能体工具目录。
		"GET /api/v1/works/{id}/metrics/windows",
		"GET /api/v1/works/{id}/peer-compare",
		"GET /api/v1/accounts/{accountId}/metrics/compare",
		"GET /api/v1/accounts/{accountId}/experiments",
		"POST /api/v1/accounts/{accountId}/experiments",
		"PATCH /api/v1/review-reports/{id}/content",
		"GET /api/v1/experiments/{id}",
		"POST /api/v1/experiments/{id}/conclude",
		"POST /api/v1/experiments/{id}/abandon",
		"POST /api/v1/topics/{id}/diagnose",
		"GET /api/v1/topics/{id}/diagnoses",
		// REF41 I4：六维评分只由本人选题页调用，不作为智能体批量执行工具。
		"POST /api/v1/topics/{id}/score",
		"GET /api/v1/topics/{id}/score",
		"POST /api/v1/topics/score-batch",
		"POST /api/v1/works/{id}/diagnose-title",
		"GET /api/v1/works/{id}/diagnoses",
		"POST /api/v1/works/{id}/cards/suggest",
		"POST /api/v1/works/{id}/cards/preview",
		// DEV-CX12 / FR-CX-18：对标账号库与笔记拆解库只由账号设置页面调用，不提供智能体工具。
		"GET /api/v1/accounts/{accountId}/benchmarks",
		"POST /api/v1/accounts/{accountId}/benchmarks",
		"GET /api/v1/benchmarks/{benchmarkId}",
		"PATCH /api/v1/benchmarks/{benchmarkId}",
		"GET /api/v1/benchmarks/{benchmarkId}/notes",
		"POST /api/v1/benchmarks/{benchmarkId}/notes",
		"GET /api/v1/benchmark-notes/{noteId}",
		"PATCH /api/v1/benchmark-notes/{noteId}",
		// REF41 I2：竞对拆解只由笔记卡用户操作；批量只创建草稿，不提供批量确认。
		"POST /api/v1/benchmark/notes/{id}/decompose",
		"POST /api/v1/benchmark/notes/{id}/decompose/confirm",
		"POST /api/v1/benchmark/notes/{id}/decompose/discard",
		"POST /api/v1/benchmark/decompose-batch",
		// DEV-CX12 / FR-CX-14：结构拆解把用户粘贴的临时正文发给所选模型；不能由智能体自行取文或触发。
		"POST /api/v1/accounts/{accountId}/structure-extract",
		// DEV-CX12 / FR-CX-15：改写度检查同样只由检查页用户操作触发。
		"POST /api/v1/works/{id}/rewrite-check",
		// DEV-CX13-E / FR-CX-22：评论台账只由页面逐条操作，复制/已发由客户端显式回执；无发送路径。
		"GET /api/v1/accounts/{accountId}/comments",
		"POST /api/v1/comments",
		"GET /api/v1/comment-inbox/{commentId}",
		"PATCH /api/v1/comment-inbox/{commentId}",
		"DELETE /api/v1/comment-inbox/{commentId}",
		"POST /api/v1/comment-inbox/{commentId}/reply-suggest",
		"POST /api/v1/comment-inbox/{commentId}/copy-reply",
		"POST /api/v1/comment-inbox/{commentId}/confirm-sent",
		"GET /api/v1/comment-inbox/{commentId}/topic-preview",
		"POST /api/v1/comment-inbox/{commentId}/convert-topic",
		// REF41 I3：问题簇与读者关注点只由评论台账页面展示/操作；簇转选题逐簇点击，无批量入口。
		"GET /api/v1/accounts/{accountId}/comment-clusters",
		"POST /api/v1/comment-clusters/{clusterId}/convert",
		"POST /api/v1/comment-clusters/{clusterId}/ignore",
		"POST /api/v1/comment-clusters/{clusterId}/reopen",
		"GET /api/v1/accounts/{accountId}/reader-terms",
		// DEV-CX13-F / FR-CX-23：运营标准是软口径快照，由账号档案页管理，不提供智能体工具。
		"GET /api/v1/accounts/{accountId}/standards",
		"POST /api/v1/accounts/{accountId}/standards",
		"GET /api/v1/accounts/{accountId}/standards/effective",
		"GET /api/v1/accounts/{accountId}/standards/{version}",
		"POST /api/v1/accounts/{accountId}/standards/{version}/archive",
		// DEV-CX12 / FR-CX-14：骨架引用选择列表只由大纲生成界面读取。
		"GET /api/v1/accounts/{accountId}/skeleton-notes",
		// DEV-CX13-C / FR-CX-19：核验是人工判断「这条选题值得写」的门禁动作，
		// 库存水位是给页面的补给节奏读数；都不作为智能体工具（智能体不代行人工核验）。
		"POST /api/v1/topics/{id}/verify",
		"GET /api/v1/accounts/{accountId}/topic-stock",
		// DEV-CX02：产物构建/下载与本人隐私回执只由工作区用户页面调用。
		"POST /api/v1/works/{id}/builds",
		"GET /api/v1/works/{id}/builds",
		"GET /api/v1/builds/{id}",
		"POST /api/v1/builds/{id}/artifacts",
		"POST /api/v1/builds/{id}/office-render",
		"GET /api/v1/builds/{id}/artifacts/{artifactID}",
		"POST /api/v1/builds/{id}/complete",
		"POST /api/v1/builds/{id}/cancel",
		"GET /api/v1/builds/{id}/manifest.json",
		"GET /api/v1/builds/{id}/evidence.csv",
		"POST /api/v1/builds/{id}/privacy-ack",
		// B-02：隐私扫描器健康模型只读自检，只由工作区页面/诊断调用，不进入智能体工具目录。
		"GET /api/v1/cx/privacy-scanner/health",
		"GET /api/v1/agent/bootstrap",
		"GET /api/v1/agent/conversations",
		"POST /api/v1/agent/conversations",
		"GET /api/v1/agent/conversations/{id}",
		"PATCH /api/v1/agent/conversations/{id}",
		"DELETE /api/v1/agent/conversations/{id}",
		"GET /api/v1/agent/settings",
		"PUT /api/v1/agent/settings",
		"POST /api/v1/agent/conversations/{id}/messages",
		"POST /api/v1/agent/conversations/{id}/continue",
		"POST /api/v1/agent/conversations/{id}/regenerate",
		"POST /api/v1/agent/conversations/{id}/messages/{messageId}/edit",
		"POST /api/v1/agent/runs/{id}/cancel",
		"POST /api/v1/agent/actions/{id}/execute",
		"POST /api/v1/agent/actions/{id}/reject",
		"POST /api/v1/agent/attachments",
		"GET /api/v1/agent/attachments/{id}/file",
		"DELETE /api/v1/agent/attachments/{id}",
		// DEV-AI27-04（W04）浏览器配对/绑定/租约：本人工作台与本机桥调用，不进入模型工具目录。
		"GET /api/v1/agent/browser/capabilities",
		"GET /api/v1/agent/browser/bindings",
		"POST /api/v1/agent/browser/pairings",
		"POST /api/v1/agent/browser/pairings/{id}/confirm",
		"POST /api/v1/agent/conversations/{id}/browser-grants",
		"POST /api/v1/agent/conversations/{id}/browser-handback",
		// DEV-AI27-04 第二批：浏览器命令账本（本人工作台与本机桥调用）。
		"POST /api/v1/agent/browser/commands",
		"POST /api/v1/agent/browser/commands/{id}/dispatch",
		"POST /api/v1/agent/browser/commands/{id}/receipt",
		"GET /api/v1/agent/browser/commands",
		// A30b 片 2：桌面执行器领取 pending 命令（含载荷；本机桥调用，不进模型目录）。
		"GET /api/v1/agent/browser/commands/pending",
		// DEV-AI27-06（W06）工具派发端点（模型 dispatch 走 /tools/ 路径）。
		"POST /api/v1/tools/browser/commands",
		"GET /api/v1/tools/mcp/connections",
		// CF-DESK-03（90 D-186）：run 内 tools/call 执行入口（本机桥调用，不进模型目录）。
		"POST /api/v1/tools/mcp/calls",
		"POST /api/v1/tools/subagent/conversations/{conversationId}/delegation-groups",
		"POST /api/v1/tools/subagent/delegations/{id}/cancel",
		"GET /api/v1/tools/computer/grants",
		"POST /api/v1/tools/computer/grants/{id}/handoff",
		// DEV-CU P4-3（docs/36 §4.10）：run 内电脑控制命令入口（6 个固定动作共用）。
		"POST /api/v1/tools/computer/commands",
		// DEV-CU P4-5：桌面执行器领取与 CAS 派发（本机桥调用，不进模型目录）。
		"GET /api/v1/agent/computer/commands/pending",
		"POST /api/v1/agent/computer/commands/{id}/dispatch",
		// DEV-CU P4-6：桌面执行器回执。
		"POST /api/v1/agent/computer/commands/{id}/receipt",
		// DEV-CU P4-4/P4-7：显式信封建命令（桌面/渲染器直调）。
		"POST /api/v1/agent/computer/commands",
		// DEV-CU P4-8：命令查询（归属校验）与能力快照（不泄漏应用清单）。
		"GET /api/v1/agent/computer/commands",
		"GET /api/v1/agent/computer/capabilities",
		// A12：模型请求用户在本机选窗（选定后即时建 30s 租约）。
		"POST /api/v1/tools/computer/target-requests",
		// A30：模型请求用户在浏览器选标签（选定后即时建 30s 租约）。
		"POST /api/v1/tools/browser/tab-requests",
		// DEV-AI27-09（W09）浏览器证据与页面批注。
		"POST /api/v1/agent/browser/evidence",
		"GET /api/v1/agent/browser/evidence",
		"POST /api/v1/agent/browser/annotations",
		"GET /api/v1/agent/browser/annotations",
		// DEV-AI27-14（W14）插件/MCP：本人管理页与 run 工具调用共用。
		"GET /api/v1/agent/plugin-connections",
		"POST /api/v1/agent/plugin-connections",
		"POST /api/v1/agent/plugin-connections/{id}/actions",
		"DELETE /api/v1/agent/plugin-connections/{id}",
		"POST /api/v1/agent/plugin-calls",
		"POST /api/v1/agent/plugin-calls/{id}/receipt",
		// P0-3（CF-DESK-03 桌面消费接线）：桌面执行器领取与 CAS 领取。
		"GET /api/v1/agent/plugin-calls/pending",
		"POST /api/v1/agent/plugin-calls/{id}/claim",
		// DEV-AI27-15（W15）子智能体：父会话与任务面板共用。
		"POST /api/v1/agent/conversations/{conversationId}/delegation-groups",
		"GET /api/v1/agent/runs/{id}/delegations",
		"POST /api/v1/agent/delegations/{id}/cancel",
		"POST /api/v1/agent/delegations/{id}/result",
		"POST /api/v1/agent/delegation-groups/{id}/cancel",
		// DEV-A13（W06 续接）：组详情与显式"汇总子任务结果"（任务面板）。
		"GET /api/v1/agent/conversations/{conversationId}/delegation-groups",
		"GET /api/v1/agent/delegation-groups/{id}",
		"POST /api/v1/agent/delegation-groups/{id}/adopt",
		"PATCH /api/v1/agent/delegation-groups/{id}/budget",
		// DEV-AI27-16（W16）双模式语音：输入台语音条与实时语音条共用。
		"POST /api/v1/agent/conversations/{id}/voice-sessions",
		"POST /api/v1/agent/voice-sessions/{id}/turns",
		"PATCH /api/v1/agent/voice-sessions/{id}/turns/{turnId}",
		// DEV-AI27-16 第五批（A1）：TTS 合成（27 §11.4.4 / V07）。
		"POST /api/v1/agent/voice-sessions/{id}/turns/{turnId}/synthesize",
		// DEV-AI27-16 第六批（A2）：realtime 会话凭据（27 §11.4.5 / V08）。
		"POST /api/v1/agent/voice-sessions/{id}/realtime-token",
		// A2 服务端 WS 代理：桌面桥持短期令牌连接，供应商密钥不下发。
		"GET /api/v1/agent/voice-sessions/{id}/realtime-ws",
		"PATCH /api/v1/agent/voice-sessions/{id}",
		"GET /api/v1/agent/voice-sessions/{id}",
		// DEV-AI27-17（W17）Windows 电脑控制：选窗器与任务面板共用。
		"POST /api/v1/agent/conversations/{id}/computer-grants",
		"DELETE /api/v1/agent/computer-grants/{id}",
		"GET /api/v1/agent/computer-grants",
		"POST /api/v1/agent/computer-grants/{id}/handoff",
		// P1-4：设备确认（pending → active、revoking → revoked），202 只表示受理。
		"POST /api/v1/agent/computer/grants/{id}/device-ack",
		// DEV-DC03-S5（docs/45 §5.1）真实手机连接器：本人工作台/本机桥调用，不进入模型工具目录以外的执行面。
		"POST /api/v1/desktop/device-connectors/sync",
		"GET /api/v1/agent/devices",
		"GET /api/v1/agent/device/capabilities",
		"POST /api/v1/agent/conversations/{id}/device-grants",
		"GET /api/v1/agent/conversations/{id}/device-grants",
		"GET /api/v1/agent/conversations/{id}/device-target-requests",
		"POST /api/v1/agent/device-target-requests/{id}/dismiss",
		"DELETE /api/v1/agent/device-grants/{id}",
		"POST /api/v1/agent/device-grants/{id}/handoff",
		"GET /api/v1/agent/device-grants/pending",
		"POST /api/v1/agent/device-grants/{id}/device-ack",
		"POST /api/v1/agent/device/commands",
		"POST /api/v1/agent/device/cards/{card_id}/cancel",
		"GET /api/v1/agent/device/commands/pending",
		"POST /api/v1/agent/device/commands/{id}/dispatch",
		"POST /api/v1/agent/device/commands/{id}/receipt",
		"GET /api/v1/agent/device/commands",
		"GET /api/v1/agent/device/snapshots/{id}",
		// DEV-AI27-13（W13）个人跨对话记忆：本人设置页与 run 内提案工具共用，不进入模型工具目录以外的执行面。
		"GET /api/v1/agent/personal-memories",
		"POST /api/v1/agent/personal-memories",
		"PATCH /api/v1/agent/personal-memories/{id}",
		"DELETE /api/v1/agent/personal-memories/{id}",
		"GET /api/v1/agent/memory-settings",
		"PATCH /api/v1/agent/memory-settings",
		// DEV-AI27-W13b（A9）：本会话记忆使用可见性。
		"GET /api/v1/agent/conversations/{id}/memory-usage",
		"POST /api/v1/memories/personal-candidates",
		// 只减权清理路由（27 §13.4）：不挂 agentGate，智能体关闭后仍可解绑/撤权（T-AI27-25A）。
		"DELETE /api/v1/agent/browser/bindings/{id}",
		"DELETE /api/v1/agent/browser/grants/{id}",
		"POST /api/v1/agent/browser/grants/{id}/handoff",
		"POST /api/v1/agent/conversations/{id}/browser-handoff",
		// DEV-AW03 私有会话组织、阅读标记与正文检索由工作台本人页面调用，不进入模型工具目录。
		"GET /api/v1/agent/conversation-groups",
		"POST /api/v1/agent/conversation-groups",
		"PATCH /api/v1/agent/conversation-groups/{id}",
		"DELETE /api/v1/agent/conversation-groups/{id}",
		"POST /api/v1/agent/conversations/{id}/read",
		"GET /api/v1/agent/conversations/{id}/search",
		// DEV-AW04/AW05 引用与产物接口由本人工作台调用，不进入模型工具目录。
		"GET /api/v1/agent/context-candidates",
		"POST /api/v1/agent/context-preview",
		"GET /api/v1/agent/conversations/{id}/artifacts",
		"POST /api/v1/agent/conversations/{id}/fork",
		"GET /api/v1/agent/artifacts/{id}",
		"GET /api/v1/agent/artifacts/{id}/file",
		"POST /api/v1/agent/artifacts/{id}/versions",
		// DEV-AW06 本人页面只读事件回放，不作为模型工具。
		"GET /api/v1/agent/conversations/{id}/events",
		// DEV-AW07 本人页面接受计划与提交整组问题答案，仍通过v2事件协议启动run。
		"POST /api/v1/agent/questions/{id}/answer",
		"POST /api/v1/agent/plans/{id}/accept",
		// DEV-AW08 本人待处理输入，不提供给模型。
		"POST /api/v1/agent/conversations/{id}/inputs",
		"POST /api/v1/agent/conversations/{id}/inputs/resume",
		"PATCH /api/v1/agent/inputs/{id}",
		"DELETE /api/v1/agent/inputs/{id}",
		// DEV-AW09 本人任务目标管理与摘要整理，不属于模型业务工具。
		"POST /api/v1/agent/conversations/{id}/goal",
		"PATCH /api/v1/agent/conversations/{id}/goal",
		"POST /api/v1/agent/goals/{id}/control",
		"POST /api/v1/agent/goals/{id}/confirm-criterion",
		// FN-05 只读迭代投影、FN-06 只读能力清单（38 文档）。
		"GET /api/v1/agent/conversations/{id}/goal-runs",
		"GET /api/v1/agent/capabilities",
		// DEV-AW10 本人受限例行任务管理，不进入模型工具目录。
		"GET /api/v1/agent/routines",
		"POST /api/v1/agent/routines",
		"GET /api/v1/agent/routines/{id}",
		"PATCH /api/v1/agent/routines/{id}",
		"DELETE /api/v1/agent/routines/{id}",
		"POST /api/v1/agent/routines/{id}/control",
		"GET /api/v1/agent/routines/{id}/occurrences",
		"GET /api/v1/agent/conversations/{id}/compact-preview",
		"POST /api/v1/agent/conversations/{id}/compact",
		"GET /api/v1/auth/me",
		"POST /api/v1/auth/renew",
		"GET /api/v1/notifications/stream",
		"POST /api/v1/ux-events",
		"POST /api/v1/client-errors",
		"GET /api/v1/works/{id}/presence",
		"POST /api/v1/works/{id}/presence",
		// CK-03/04/06：检查与审阅的人工决策入口，不向智能体开放。
		"POST /api/v1/works/{id}/checks/fact-retry",
		"POST /api/v1/works/{id}/review/return",
		"POST /api/v1/works/{id}/check/exit",
		"GET /api/v1/healthz",
		"GET /healthz",
		// OPT-W03：服务端直出扫码预览 HTML，匿名只读，不作为智能体工具。
		"GET /preview/{token}",
		"GET /api/v1/auth/status",
		"GET /api/v1/desktop/capabilities",
		// OPT-E02：只读版本更新元数据，只供桌面客户端检查更新，不作为智能体工具。
		"GET /api/v1/desktop/release",
		"POST /api/v1/desktop/challenges",
		"GET /api/v1/desktop/channel",
		"POST /api/v1/desktop/connections",
		"GET /api/v1/desktop/devices",
		"POST /api/v1/desktop/devices",
		"DELETE /api/v1/desktop/devices/{id}",
		"GET /api/v1/desktop/model-tests/{id}",
		"GET /api/v1/desktop/models",
		"POST /api/v1/desktop/models",
		"DELETE /api/v1/desktop/models/{id}",
		"PUT /api/v1/desktop/models/{id}",
		"POST /api/v1/desktop/models/{id}/test",
		"GET /api/v1/desktop/policy",
		"PUT /api/v1/desktop/policy",
		"GET /api/v1/desktop/routes",
		"PUT /api/v1/desktop/routes",
		// 适配器版本熔断的查看与恢复（20 文档 §12）：恢复要求发布更高 mapping_version
		// 并写审计，属超管运维动作，不能让智能体自行解除熔断。
		"GET /api/v1/admin/platform/breakers",
		"POST /api/v1/admin/platform/breakers/{id}/resolve",
		// D-129 平台采集：设备证明登记与工作区采集策略，同样不向智能体提供。
		"POST /api/v1/desktop/platform/devices",
		"GET /api/v1/platform-collection/policy",
		"PUT /api/v1/platform-collection/policy",
		"GET /api/v1/platform-collection/diagnostics",
		// D-129 平台连接与作品绑定：连接/授权/绑定只能由用户逐条操作，智能体不提供工具。
		"GET /api/v1/accounts/{accountId}/platform-connection",
		"DELETE /api/v1/accounts/{accountId}/platform-connection",
		"PATCH /api/v1/accounts/{accountId}/platform-connection",
		// D-133 平台账号同步与镜像：本人平台内容的读取、关联和建稿由用户在业务页面逐篇操作。
		"POST /api/v1/accounts/{accountId}/platform-account-sync",
		"POST /api/v1/accounts/{accountId}/platform-metrics-refresh",
		"GET /api/v1/accounts/{accountId}/platform-profile",
		"GET /api/v1/accounts/{accountId}/platform-sync-operations",
		"GET /api/v1/accounts/{accountId}/platform-sync-operations/{operationId}",
		"POST /api/v1/accounts/{accountId}/platform-sync-operations/{operationId}/actions",
		"GET /api/v1/accounts/{accountId}/platform-sync-operations/{operationId}/items",
		"GET /api/v1/accounts/{accountId}/platform-works",
		"GET /api/v1/accounts/{accountId}/platform-works/{platformWorkId}",
		"POST /api/v1/accounts/{accountId}/platform-works/{platformWorkId}/draft",
		"GET /api/v1/desktop/platform/connections/mine",
		"DELETE /api/v1/desktop/platform/connections/{id}",
		"PUT /api/v1/works/{id}/platform-binding",
		"DELETE /api/v1/works/{id}/platform-binding",
		// DEV-PS07 平台任务与入站：领取/续租/提交/回执只能由本机证明驱动，智能体不提供工具。
		"POST /api/v1/desktop/platform/connections",
		"POST /api/v1/desktop/platform/connections/{id}/verify",
		"POST /api/v1/desktop/platform/presence",
		"POST /api/v1/desktop/platform/runs/claim",
		"POST /api/v1/desktop/platform/runs/{id}/heartbeat",
		"POST /api/v1/desktop/platform/runs/{id}/results",
		"GET /api/v1/desktop/platform/runs/{id}/receipts/{seq}",
		// P0-4（CF-P2-CXEF-06）：评论单条上报（设备证明，保管人本机；智能体不提供工具）。
		"POST /api/v1/desktop/platform/comments",
		"POST /api/v1/accounts/{accountId}/platform-sync",
		// DEV-PS08 观测查看与逐条确认：确认只作用于当前一条，智能体不提供批量工具。
		"GET /api/v1/accounts/{accountId}/metrics/observations",
		"POST /api/v1/metrics/observations/{id}/confirm",
		"POST /api/v1/auth/setup",
		"POST /api/v1/auth/register",
		"POST /api/v1/auth/login",
		"GET /api/v1/public-previews/{token}",
		"GET /api/v1/public-previews/{token}/assets/{assetId}",
		// DEV-416 / D-140：创作模板由用户在创建面板维护，内置模板只读；
		// 智能体不提供模板管理工具（避免模型替用户决定结构与语气）。
		"GET /api/v1/creation-templates",
		"POST /api/v1/creation-templates",
		"PUT /api/v1/creation-templates/{id}",
		"DELETE /api/v1/creation-templates/{id}",
		// UINT-W2：B-07 创作模板增强（页面能力，不提供智能体工具）。
		"GET /api/v1/creation-templates/impact",
		"GET /api/v1/creation-templates/recommended",
		"GET /api/v1/creation-templates/{id}/versions",
		"POST /api/v1/creation-templates/{id}/copy",
		// TP-01：丢掉灵感可撤销，但入口在收件箱，智能体不提供批量整理工具。
		"POST /api/v1/inbox/{id}/restore",
		// AI-09 / AI-53：GET /ai/overview 是只读页面聚合，权限域与 GET /ai/status 相同（登录工作区成员可读），
		// 仅由 AI 接入页面消费，不作为智能体工具、不新增工具目录条目（Q8=B 保持 55 项）。
		"GET /api/v1/ai/overview",
	} {
		out[r] = "附录 B.2：不提供"
	}
	return out
}

// 目录结构不变量：领域、角色、类别、描述长度、命名唯一。
func TestAG04CatalogShape(t *testing.T) {
	knownDomain := map[string]bool{"": true}
	for _, d := range agentDomains {
		knownDomain[d.Name] = true
	}
	validRole := map[Role]bool{roleViewer: true, roleEditor: true, roleOwner: true, roleSystemAdmin: true}
	validKind := map[ToolKind]bool{toolR: true, toolG: true, toolW: true, toolH: true, toolX: true}
	counts := map[string]int{}
	for _, tool := range agentCatalog() {
		counts[tool.Domain]++
		if !knownDomain[tool.Domain] {
			t.Errorf("条目 %s 的领域 %q 不在第 3.3 节的领域表中", tool.Name, tool.Domain)
		}
		if !validRole[tool.MinRole] {
			t.Errorf("条目 %s 的最低角色 %q 无效", tool.Name, tool.MinRole)
		}
		if !validKind[tool.Kind] {
			t.Errorf("条目 %s 的类别 %q 无效", tool.Name, tool.Kind)
		}
		if n := runeLen(tool.Description); n == 0 || n > 200 {
			t.Errorf("条目 %s 的描述长度为 %d，应为 1 至 200", tool.Name, n)
		}
		if tool.ExecTimeout <= 0 {
			t.Errorf("条目 %s 缺少执行超时", tool.Name)
		}
	}
	// 附录 A 共287条，加既有元工具及DEV-AW07/AW08/AW09编排元工具11条。
	// DEV-AI27 系列又加 16 条：browser_* 9（含 A30 请求选标签）、subagent 2、computer 3
	// （含 A12 请求选窗）、mcp__list_connections 1、memory__propose_candidate 1
	// —— 287 + 11 + 16 = 314。
	// DEV-CU P4-3 又加 6 条：computer_view/focus/scroll/select/click/type_target。
	// CF-TPL-06 又加 2 条：templates__list / templates__save（18 §3.7）。
	// REF41 A3 又加 1 条：report_capability_gap（能力缺口记录元工具，A3 证据登记）。
	// D-232 §4.10：新增 profile__suggest、works__suggest_format 两条只建议不保存的工具，
	// 目录条目数 323 → 325（工具只增不减，无批量/全部执行入口）。
	// DEV-DC03-S5：device 域 9 条（device_list/request_target/request_handoff/observe 与
	// tap/swipe/scroll/text/key 五个写类动作），目录条目数 325 → 334。
	if len(agentCatalog()) != 334 {
		t.Fatalf("目录条目数 %d，期望 334（附录 A 287 条 + 元工具 11 条 + DEV-AI27 16 条 + DEV-CU 6 条 + CF-TPL-06 2 条 + REF41-A3 1 条 + D-232 2 条 + DEV-DC03-S5 9 条）", len(agentCatalog()))
	}
	for _, d := range agentDomains {
		if counts[d.Name] == 0 {
			t.Errorf("领域 %s 没有任何条目", d.Name)
		}
	}
}

func TestToutiaoAgentCatalogUsesShapeAndServerFrozenPackageBasis(t *testing.T) {
	param := func(name string, tool *AgentTool) *ToolParam {
		for i := range tool.Params {
			if tool.Params[i].Name == name {
				return &tool.Params[i]
			}
		}
		return nil
	}
	assertEnum := func(t *testing.T, p *ToolParam, want ...string) {
		t.Helper()
		if p == nil {
			t.Fatal("missing tool parameter")
		}
		var schema struct {
			Enum []string `json:"enum"`
		}
		if err := json.Unmarshal(p.Schema, &schema); err != nil {
			t.Fatal(err)
		}
		for _, value := range want {
			if !slices.Contains(schema.Enum, value) {
				t.Errorf("enum %v is missing %q", schema.Enum, value)
			}
		}
	}
	account := agentTool("accounts__create")
	assertEnum(t, param("platform", account), "toutiao")
	assertEnum(t, param("content_format", account), "micro_post", "long_article")
	assertEnum(t, param("content_format", agentTool("works__create")), "micro_post", "long_article")
	assertEnum(t, param("target_content_format", agentTool("works__derive")), "micro_post", "long_article")

	create := agentTool("toutiao__create_pack")
	if create == nil || create.Kind != toolW || create.ProposePreview == nil || create.Project == nil {
		t.Fatal("Toutiao package creation must be a reviewed write with preview and safe projection")
	}
	basis := param("basis_revision", create)
	if basis == nil || basis.Required || basis.Source != "" {
		t.Fatalf("basis_revision must be optional and server-controlled, got %+v", basis)
	}
	get := agentTool("toutiao__get_pack")
	if get == nil || get.Kind != toolR || get.Path != "/works/{id}/toutiao/pack" {
		t.Fatal("Toutiao package view must be a read tool mapped to its platform route")
	}
	queryBasis := param("basis_revision", get)
	if queryBasis == nil || !queryBasis.Required || queryBasis.In != "query" {
		t.Fatalf("package view must require the basis revision query, got %+v", queryBasis)
	}
	share := agentTool("works__preview_link")
	shareBasis := param("basis_revision", share)
	if share.ProposePreview == nil || shareBasis == nil || shareBasis.Required || shareBasis.Source != "" {
		t.Fatal("分享卡片必须由服务端冻结修订号，不能取模型自造值")
	}
	for _, name := range []string{"metrics__create", "metrics__update", "metrics__confirm_screenshot_row"} {
		if param("impressions", agentTool(name)) == nil {
			t.Errorf("%s is missing impressions", name)
		}
	}
	if param("content_format", agentTool("reviews__create")) == nil || param("content_format", agentTool("review__top_works")) == nil {
		t.Fatal("Toutiao review tools must accept a content format")
	}

	projected, ok := projectToutiaoPack(200, []byte(`{"platform":"toutiao","content_format":"micro_post","basis_revision":7,"internal_title":"internal","body_text":"private-body","body_chars":12,"topics":["阅读"],"images":[{"file":"images/01.jpg","url":"/api/v1/private","asset_id":"asset","position":1}]}`)).(map[string]any)
	if !ok || projected["body_text"] != nil || !strings.Contains(agentChangeText(projected["images"]), "images/01.jpg") || strings.Contains(agentChangeText(projected["images"]), "private") {
		t.Fatalf("Toutiao package projection leaked text or protected image URL: %#v", projected)
	}
}

// 第 5.7 节的二次确认方式必须逐条对上。
func TestAG04SecondConfirmMatchesDoc(t *testing.T) {
	want := map[string]string{
		"accounts__delete":          "account_name",
		"workspace__remove_member":  "username",
		"workspace__transfer_owner": "username",
		"admin__patch_user":         "username",
		"admin__reset_password":     "username",
		"admin__revoke_sessions":    "username",
	}
	for _, tool := range agentCatalog() {
		if tool.Kind != toolX {
			continue
		}
		if tool.SecondConfirm == nil {
			t.Errorf("不可逆条目 %s 缺少二次确认", tool.Name)
			continue
		}
		if got := want[tool.Name]; got != tool.SecondConfirm.TypeName {
			t.Errorf("条目 %s 的二次确认类型为 %q，期望 %q", tool.Name, tool.SecondConfirm.TypeName, got)
		}
	}
	for name, typ := range want {
		tool := agentTool(name)
		if tool == nil {
			t.Errorf("目录缺少条目 %s", name)
			continue
		}
		if tool.SecondConfirm == nil || tool.SecondConfirm.TypeName != typ {
			t.Errorf("条目 %s 的二次确认类型不是 %q", name, typ)
		}
	}
}

// 人工确认点条目的 Gate 与类别。
func TestAG04GateEntries(t *testing.T) {
	want := map[string]string{
		"topics__create": "H-01", "hot__convert_match": "H-01", "daily__adopt_item": "H-01",
		"daily__start_item": "H-01", "plan__adopt_slot": "H-01", "inbox__convert_to_topic": "H-01",
		"works__set_viewpoint": "H-02",
		"outline__confirm":     "H-03", "storyboard__confirm": "H-03", "works__organize_apply": "H-03",
		"checks__resolve_item": "H-04", "checks__complete": "H-04",
		"wechat__push":          "H-05",
		"works__mark_published": "H-07", "works__import_published": "H-07",
		"reviews__adopt_suggestion": "H-08",
		"works__approve_review":     "H-09",
		"memory__confirm":           "HC-20", "reviews__remember_insight": "HC-20",
	}
	for name, gate := range want {
		tool := agentTool(name)
		if tool == nil {
			t.Errorf("目录缺少条目 %s", name)
			continue
		}
		if tool.Gate != gate {
			t.Errorf("条目 %s 的门槛为 %q，期望 %q", name, tool.Gate, gate)
		}
		if tool.Kind != toolH {
			t.Errorf("条目 %s 有门槛却不是 H（%s）", name, tool.Kind)
		}
	}
	for _, tool := range agentCatalog() {
		if tool.Gate != "" {
			if _, ok := want[tool.Name]; !ok {
				t.Errorf("条目 %s 带门槛 %s，但不在第 5.6 节的确认点表中", tool.Name, tool.Gate)
			}
		}
	}
}

// 附录 B.3：make_link 只拼接页面表中的路径。
func TestAG04MakeLink(t *testing.T) {
	acc := "11111111-1111-1111-1111-111111111111"
	wk := "22222222-2222-2222-2222-222222222222"
	conv := "33333333-3333-3333-3333-333333333333"
	cases := []struct {
		page string
		id   string // 附录 B.3：settings_* 的 id 为可选
		want string
	}{
		{"workbench", "", "/a/" + acc},
		{"inbox", "", "/a/" + acc + "/topics?tab=inbox"},
		{"work", "", "/works/" + wk},
		{"work_check_report", "", "/works/" + wk + "/check/report"},
		{"agent_conversation", "", "/agent/c/" + conv},
		{"images", "", "/images"},
		{"wechat_backend", "", "https://mp.weixin.qq.com/"},
		{"settings_agent", "", "/settings/agent"},
		{"settings_accounts", acc, "/settings/accounts?id=" + acc},
	}
	for _, c := range cases {
		got, err := agentBuildLink(c.page, acc, wk, conv, "", c.id)
		if err != nil {
			t.Fatalf("make_link %s：%v", c.page, err)
		}
		if got != c.want {
			t.Errorf("make_link %s = %q，期望 %q", c.page, got, c.want)
		}
	}
	got, err := agentBuildLink("search", "", "", "", "秋天的第一杯咖啡", "")
	if err != nil || !strings.HasPrefix(got, "/search?q=") {
		t.Fatalf("make_link search = %q, %v", got, err)
	}
	for _, bad := range []struct{ page, acc, wk, conv, q string }{
		{"", acc, wk, conv, ""},
		{"unknown_page", acc, wk, conv, ""},
		{"workbench", "not-a-uuid", wk, conv, ""},
		{"work", acc, "", conv, ""},
		{"search", acc, wk, conv, ""},
	} {
		if _, err := agentBuildLink(bad.page, bad.acc, bad.wk, bad.conv, bad.q, ""); err == nil {
			t.Errorf("make_link %q 应被拒绝", bad.page)
		}
	}
	if _, err := agentBuildLink("settings_not_a_page", "", "", "", "", ""); err == nil {
		t.Error("make_link 应拒绝页面表中没有的设置页")
	}
}

// 第 9.5 节：脱敏名单与按值匹配。
func TestAG04Redaction(t *testing.T) {
	raw := []byte(`{
		"name": "测试",
		"api_key": "sk-abcdefghijklmnopqrstuvwxyz",
		"key_mask": "sk-****wxyz",
		"app_secret": "wxsecretvalue",
		"temporary_password": "temp-pass-1234",
		"code": "INVITE-CODE-1",
		"nested": {"secret": "inner", "csrf_token": "abc"},
		"items": [{"access_token": "tok"}],
		"smtp": {"host": "smtp.example.com", "password": "p"},
		"error": {"code": "state_invalid", "message": "状态不对"},
		"key_version_enc": "v1"
	}`)
	out := agentRedactJSONBytes(raw, []string{"sk-abcdefghijklmnopqrstuvwxyz"})
	var got map[string]any
	if err := json.Unmarshal(out, &got); err != nil {
		t.Fatalf("脱敏结果不是 JSON：%v (%s)", err, out)
	}
	for _, k := range []string{"api_key", "key_mask", "app_secret", "temporary_password", "code", "smtp", "key_version_enc"} {
		if got[k] != agentHidden {
			t.Errorf("键 %s 未被脱敏：%v", k, got[k])
		}
	}
	nested, _ := got["nested"].(map[string]any)
	if nested["secret"] != agentHidden || nested["csrf_token"] != agentHidden {
		t.Errorf("嵌套对象未脱敏：%v", nested)
	}
	items, _ := got["items"].([]any)
	if len(items) != 1 || items[0].(map[string]any)["access_token"] != agentHidden {
		t.Errorf("数组元素未脱敏：%v", items)
	}
	// 错误信封的 error.code 是错误码，模型需要它。
	errObj, _ := got["error"].(map[string]any)
	if errObj["code"] != "state_invalid" {
		t.Errorf("错误信封的 error.code 被误脱敏：%v", errObj)
	}
	// 按值匹配：明文出现在普通字段时也要替换。
	val := []byte(`{"note": "key is sk-abcdefghijklmnopqrstuvwxyz ok"}`)
	if strings.Contains(string(agentRedactJSONBytes(val, []string{"sk-abcdefghijklmnopqrstuvwxyz"})), "sk-abcdefghijklmnopqrstuvwxyz") {
		t.Error("按值匹配未生效")
	}
	// 疑似密钥检测（第 9.5 节第 5 项）。
	if !agentContainsSecret("这是我的密钥 sk-abcdefghijklmnopqrstuvwxyz", nil) {
		t.Error("sk- 规则未命中")
	}
	if !agentContainsSecret("api key 是 abcdefghijklmnopqrst", nil) {
		t.Error("关键词规则未命中")
	}
	if agentContainsSecret("今天的选题是秋天的第一杯咖啡", nil) {
		t.Error("普通文字被误判为密钥")
	}
	if !agentContainsSecret("原文是 secretvalue1234567890", []string{"secretvalue1234567890"}) {
		t.Error("按值匹配的密钥检测未命中")
	}
	// Q-16（docs/41）：登录态赋值短值形态不适用 16 位阈值，入站文本闸须与出站脱敏一致。
	for _, form := range []string{
		"token: {{SECRET_z5e8kx4q}}",
		"authorization: Bearer {{SECRET_m7nwf2vd}}",
		"sessionid={{SECRET_q4hvclp9}}",
		"set-cookie: sid={{SECRET_t2jbry6w}}",
		"Cookie: {{SECRET_a9skdg3m}}",
	} {
		if !agentContainsSecret(form, nil) {
			t.Errorf("登录态赋值形态未拦：%s", form)
		}
	}
	// Q-12（docs/41）：中文变体关键词与 passcode 同语义，不得漏检。
	for _, form := range []string{
		"密匙abcdef0123456789",
		"密碼 ghijklmnopqrstuv",
		"口令是 wxyz0123456789ab",
		"passcode cdefghijklmnopqr",
		"pass phrase zqxwvutsrqponmlk",
	} {
		if !agentContainsSecret(form, nil) {
			t.Errorf("中文/passcode 变体未拦：%s", form)
		}
	}
	// 普通句子即使含冒号/等号也不得误判。
	if agentContainsSecret("配置文件路径是 config: app/settings", nil) {
		t.Error("普通赋值语句被误判为登录态")
	}
	if agentContainsSecret("访问时间 10:30 记录完成", nil) {
		t.Error("时间冒号被误判为登录态")
	}
}

// 第 3.6 节：作品投影不返回完整正文，read_sections 按 section_ids 返回。
func TestAG04WorkProjection(t *testing.T) {
	body := []byte(`{
		"id": "11111111-1111-1111-1111-111111111111",
		"account_id": "22222222-2222-2222-2222-222222222222",
		"platform": "wechat_mp", "content_format": "long_article",
		"status": "drafting", "title": "标题", "summary": "", "revision": 3, "locked": false,
		"viewpoint": "  ", "outline_confirmed_at": null,
		"sections": [
			{"id": "s1", "heading": "第一节", "content_md": "` + strings.Repeat("正文", 500) + `"},
			{"id": "s2", "heading": "第二节", "content_md": "第二段正文"}
		],
		"assets": [{"id": "a1"}]
	}`)
	out := agentProjectWork(200, body)
	obj, ok := out.(map[string]any)
	if !ok {
		t.Fatalf("投影结果类型异常：%T", out)
	}
	if obj["viewpoint_empty"] != true || obj["outline_confirmed"] != false {
		t.Errorf("观点或大纲状态投影不正确：%v %v", obj["viewpoint_empty"], obj["outline_confirmed"])
	}
	if obj["asset_count"] != 1 {
		t.Errorf("asset_count = %v", obj["asset_count"])
	}
	secs, _ := obj["sections"].([]any)
	if len(secs) != 2 {
		t.Fatalf("段落概要有 %d 条", len(secs))
	}
	first := secs[0].(map[string]any)
	if _, has := first["content_md"]; has {
		t.Error("作品详情投影不应包含完整正文")
	}
	if runeLen(agentStr(first["excerpt"])) != 200 {
		t.Errorf("摘要长度应为 200，实际 %d", runeLen(agentStr(first["excerpt"])))
	}

	full := agentProjectWorkSections(map[string]any{"section_ids": []any{"s2"}}, 200, body)
	fobj, _ := full.(map[string]any)
	fsecs, _ := fobj["sections"].([]any)
	if len(fsecs) != 1 {
		t.Fatalf("read_sections 返回 %d 段，期望 1 段", len(fsecs))
	}
	if agentStr(fsecs[0].(map[string]any)["content_md"]) != "第二段正文" {
		t.Errorf("read_sections 未返回完整正文：%v", fsecs[0])
	}
}

// 第 3.6 节第 2 项：投影结果超过 6000 字时截断并附标记。
func TestAG04ProjectionTruncation(t *testing.T) {
	long := map[string]any{"text": strings.Repeat("字", agentProjectionChars+100)}
	got := agentTruncateProjection(long)
	obj, ok := got.(map[string]any)
	if !ok || obj["truncated"] != true {
		t.Fatalf("截断标记缺失：%v", got)
	}
	if obj["hint"] == "" {
		t.Error("截断提示缺失")
	}
	short := agentTruncateProjection(map[string]any{"text": "短"})
	if _, ok := short.(map[string]any)["truncated"]; ok {
		t.Error("未超限的结果不应带截断标记")
	}
}

// 第 3.6 节第 4 项：错误结果统一为 {"ok":false,"status":..,"error":{code,message,detail}}。
func TestAG04ErrorEnvelope(t *testing.T) {
	body := []byte(`{"error":{"code":"human_step_required","message":"请先确认大纲","detail":{"checkpoint":"H-03"}}}`)
	var env map[string]any
	if err := json.Unmarshal(agentErrorEnvelope(409, body), &env); err != nil {
		t.Fatal(err)
	}
	if env["ok"] != false || env["status"] != float64(409) {
		t.Errorf("错误信封外层不正确：%v", env)
	}
	inner, _ := env["error"].(map[string]any)
	if inner["code"] != "human_step_required" || inner["message"] != "请先确认大纲" {
		t.Errorf("错误信封内层不正确：%v", inner)
	}
}
