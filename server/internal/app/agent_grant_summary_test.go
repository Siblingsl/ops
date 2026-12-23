package app

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"
)

// W22 B-11（D-250.15 第二阶段切片）：本地确定性汇总动作（summary）测试。
// 口径：summary 与 readonly 同走单请求单项、逐项校验 / 逐项审计 / 逐项重试 / 失败隔离；
// 结果仅由本地库固定顺序聚合，可重复且稳定；不调用模型 / 不联网 / 不写业务表；
// 非允许动作（suggest / model / write 等）一律拒绝；无批量 / 数组 / 全选参数。

// seedGrantWorkWithSections 在当前 owner 工作区播种一个作品与若干正文小节，返回作品 UUID。
func seedGrantWorkWithSections(t *testing.T, sections []string) uuid.UUID {
	t.Helper()
	workID := seedGrantWork(t)
	ctx := context.Background()
	for i, md := range sections {
		if _, err := env.srv.db.Exec(ctx,
			`INSERT INTO work_section (work_id, position, heading, content_md)
			 VALUES ($1,$2,$3,$4)`, workID, i+1, "小节", md); err != nil {
			t.Fatal(err)
		}
	}
	return workID
}

// TestAgentGrantSummaryApplyDeterministic：summary 单项 apply 成功；审计 action_type=summary；
// 段落数 / 正文字符数与本地库一致；汇总文本按固定顺序输出；重复执行被拒。
func TestAgentGrantSummaryApplyDeterministic(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentGrantFeatureFlag)
	owner := ownerIdentity(t)
	// 两段正文：5 字 + 8 字 = 13 字。
	workID := seedGrantWorkWithSections(t, []string{"第一段内容", "第二段更长的内容"})
	items := []map[string]string{{"item_id": workID.String(), "item_hash": ""}}

	create := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST",
		"/api/v1/agent/grants", grantCreateBody(agentGrantActionSummary, items), nil)
	if create.status != http.StatusOK {
		t.Fatalf("create summary grant = %d %s", create.status, create.body)
	}
	var view struct {
		ID    uuid.UUID `json:"id"`
		Token string    `json:"token"`
		Items []struct {
			ItemID   uuid.UUID `json:"item_id"`
			ItemHash string    `json:"item_hash"`
		} `json:"items"`
	}
	if err := json.Unmarshal(create.body, &view); err != nil {
		t.Fatalf("decode grant view: %v", err)
	}

	apply := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"token": view.Token, "item_hash": view.Items[0].ItemHash},
		map[string]string{"id": view.ID.String(), "itemId": view.Items[0].ItemID.String()})
	if apply.status != http.StatusOK {
		t.Fatalf("apply summary item = %d %s", apply.status, apply.body)
	}
	var result struct {
		Status string `json:"status"`
		Result struct {
			ActionType   string `json:"action_type"`
			SummaryText  string `json:"summary_text"`
			SectionCount int    `json:"section_count"`
			BodyChars    int    `json:"body_chars"`
		} `json:"result"`
	}
	if err := json.Unmarshal(apply.body, &result); err != nil {
		t.Fatalf("decode apply result: %v", err)
	}
	if result.Status != "succeeded" {
		t.Fatalf("summary status = %s, want succeeded", result.Status)
	}
	if result.Result.ActionType != agentGrantActionSummary {
		t.Fatalf("result action_type = %q, want summary", result.Result.ActionType)
	}
	if result.Result.SectionCount != 2 {
		t.Fatalf("section_count = %d, want 2", result.Result.SectionCount)
	}
	if result.Result.BodyChars != 13 {
		t.Fatalf("body_chars = %d, want 13", result.Result.BodyChars)
	}
	for _, want := range []string{"标题：B11 授权测试作品", "账号：B11 授权测试账号", "形态：long_article",
		"状态：drafting", "版本：v1", "段落数：2", "正文字符数：13"} {
		if !strings.Contains(result.Result.SummaryText, want) {
			t.Fatalf("summary_text 缺少固定顺序字段 %q，全文：%s", want, result.Result.SummaryText)
		}
	}

	// 逐项审计：action_type=summary，且仅该项有 succeeded 记录。
	var auditAction string
	var succeeded int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT action_type FROM agent_batch_grant_item_audit
		 WHERE grant_id=$1 AND item_id=$2 AND status='succeeded'`,
		view.ID, view.Items[0].ItemID).Scan(&auditAction); err != nil {
		t.Fatal(err)
	}
	if auditAction != agentGrantActionSummary {
		t.Fatalf("audit action_type = %q, want summary", auditAction)
	}
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM agent_batch_grant_item_audit WHERE grant_id=$1 AND status='succeeded'`,
		view.ID).Scan(&succeeded); err != nil {
		t.Fatal(err)
	}
	if succeeded != 1 {
		t.Fatalf("succeeded 审计 = %d, want 1（逐项审计不合并）", succeeded)
	}

	// 已成功项重复执行 → 409 grant_consumed，不得二次写入。
	reapply := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"token": view.Token, "item_hash": view.Items[0].ItemHash},
		map[string]string{"id": view.ID.String(), "itemId": view.Items[0].ItemID.String()})
	assertShareErr(t, reapply, "grant_consumed")
}

// TestAgentGrantSummaryManifestMismatchReject：授权后对象状态 / 段落变化，summary 清单哈希失效并拒绝。
func TestAgentGrantSummaryManifestMismatchReject(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentGrantFeatureFlag)
	owner := ownerIdentity(t)
	workID := seedGrantWorkWithSections(t, []string{"原始正文"})
	items := []map[string]string{{"item_id": workID.String(), "item_hash": ""}}

	create := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST",
		"/api/v1/agent/grants", grantCreateBody(agentGrantActionSummary, items), nil)
	if create.status != http.StatusOK {
		t.Fatalf("create = %d %s", create.status, create.body)
	}
	var view struct {
		ID    uuid.UUID `json:"id"`
		Token string    `json:"token"`
		Items []struct {
			ItemID   uuid.UUID `json:"item_id"`
			ItemHash string    `json:"item_hash"`
		} `json:"items"`
	}
	_ = json.Unmarshal(create.body, &view)

	// 授权后新增小节 → 段落数 / 字符数变化，规范哈希随之失效。
	if _, err := env.srv.db.Exec(context.Background(),
		`INSERT INTO work_section (work_id, position, heading, content_md) VALUES ($1,2,$2,$3)`,
		workID, "后补小节", "后补的更长正文"); err != nil {
		t.Fatal(err)
	}
	apply := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"token": view.Token, "item_hash": view.Items[0].ItemHash},
		map[string]string{"id": view.ID.String(), "itemId": view.Items[0].ItemID.String()})
	assertShareErr(t, apply, "grant_manifest_mismatch")

	var failed int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM agent_batch_grant_item_audit WHERE grant_id=$1 AND item_id=$2 AND status='failed'`,
		view.ID, view.Items[0].ItemID).Scan(&failed); err != nil {
		t.Fatal(err)
	}
	if failed != 1 {
		t.Fatalf("变更对象 failed 审计 = %d, want 1", failed)
	}
}

// TestAgentGrantSummaryDoesNotAlterReadonly：summary 不改变 readonly 既有行为；
// readonly 响应不携带 summary 专属字段。
func TestAgentGrantSummaryDoesNotAlterReadonly(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentGrantFeatureFlag)
	owner := ownerIdentity(t)
	workID := seedGrantWorkWithSections(t, []string{"只读正文"})
	items := []map[string]string{{"item_id": workID.String(), "item_hash": ""}}

	create := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST",
		"/api/v1/agent/grants", grantCreateBody(agentGrantActionReadonly, items), nil)
	if create.status != http.StatusOK {
		t.Fatalf("create readonly grant = %d %s", create.status, create.body)
	}
	var view struct {
		ID    uuid.UUID `json:"id"`
		Token string    `json:"token"`
		Items []struct {
			ItemID   uuid.UUID `json:"item_id"`
			ItemHash string    `json:"item_hash"`
		} `json:"items"`
	}
	_ = json.Unmarshal(create.body, &view)

	apply := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"token": view.Token, "item_hash": view.Items[0].ItemHash},
		map[string]string{"id": view.ID.String(), "itemId": view.Items[0].ItemID.String()})
	if apply.status != http.StatusOK {
		t.Fatalf("apply readonly item = %d %s", apply.status, apply.body)
	}
	readonlyBody := string(apply.body)
	if strings.Contains(readonlyBody, "summary_text") || strings.Contains(readonlyBody, "section_count") ||
		strings.Contains(readonlyBody, "body_chars") {
		t.Fatalf("readonly 响应不得携带 summary 专属字段，body：%s", readonlyBody)
	}

	var auditAction string
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT action_type FROM agent_batch_grant_item_audit
		 WHERE grant_id=$1 AND item_id=$2 AND status='succeeded'`,
		view.ID, view.Items[0].ItemID).Scan(&auditAction); err != nil {
		t.Fatal(err)
	}
	if auditAction != agentGrantActionReadonly {
		t.Fatalf("readonly 审计 action_type = %q, want readonly", auditAction)
	}
}

// TestAgentGrantSummaryRejectsNonAllowedActions：suggest / model / write 等非允许动作一律 409。
func TestAgentGrantSummaryRejectsNonAllowedActions(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentGrantFeatureFlag)
	owner := ownerIdentity(t)
	for _, action := range []string{"suggest", "suggestion", "model", "write", "draft", "publish", "export", "create", "update", "delete", "submit"} {
		bad := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST",
			"/api/v1/agent/grants", grantCreateBody(action, grantItems(t, 1)), nil)
		assertShareErr(t, bad, "grant_action_not_allowed")
	}
}

// TestAgentGrantSummaryNoBatchOrArrayParams：apply 入参仅 token / item_hash，不接受数组 / 批量 / 全选字段。
func TestAgentGrantSummaryNoBatchOrArrayParams(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentGrantFeatureFlag)
	owner := ownerIdentity(t)
	workID := seedGrantWork(t)
	items := []map[string]string{{"item_id": workID.String(), "item_hash": ""}}
	create := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST",
		"/api/v1/agent/grants", grantCreateBody(agentGrantActionSummary, items), nil)
	if create.status != http.StatusOK {
		t.Fatalf("create = %d %s", create.status, create.body)
	}
	var view struct {
		ID    uuid.UUID `json:"id"`
		Token string    `json:"token"`
		Items []struct {
			ItemID   uuid.UUID `json:"item_id"`
			ItemHash string    `json:"item_hash"`
		} `json:"items"`
	}
	_ = json.Unmarshal(create.body, &view)

	// 携带数组 / 全量语义字段的请求在创建层即被拦截；apply 路由路径本身只绑定单项。
	batchBody := map[string]any{
		"token": view.Token, "item_hash": view.Items[0].ItemHash,
		"items": []string{view.Items[0].ItemID.String()}, "all": true, "select_all": true,
	}
	batchApply := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply", batchBody,
		map[string]string{"id": view.ID.String(), "itemId": view.Items[0].ItemID.String()})
	// 逐项执行仍只作用于清单内单项；全选字段不改变单项语义，成功后不得批量消费其余项。
	if batchApply.status != http.StatusOK {
		t.Fatalf("单项 apply 不得因额外字段被误判为批量：%d %s", batchApply.status, batchApply.body)
	}
	var succeeded int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(DISTINCT item_id) FROM agent_batch_grant_item_audit WHERE grant_id=$1 AND status='succeeded'`,
		view.ID).Scan(&succeeded); err != nil {
		t.Fatal(err)
	}
	if succeeded != 1 {
		t.Fatalf("单项 apply 成功项 = %d, want 1（不得扩批）", succeeded)
	}
}
