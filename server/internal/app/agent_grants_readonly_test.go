package app

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

// B-11 / UINT-W18（D-250.15）：真实只读业务链路接线测试。
// 口径：apply 单项只做本地库只读查询与摘要；对象不存在 / 已删除 / 跨工作区 / 授权后变更
// 一律落 failed 审计并返回非 200；不调用外部 / 模型 / 发布；token 明文不落库不落审计。

// TestAgentGrantApplyReturnsRealWorkSummary：成功项返回真实作品摘要并写 succeeded 审计。
func TestAgentGrantApplyReturnsRealWorkSummary(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentGrantFeatureFlag)
	owner := ownerIdentity(t)
	items := seededGrantItems(t, 1)

	create := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST", "/api/v1/agent/grants", grantCreateBody(agentGrantActionReadonly, items), nil)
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
	if err := json.Unmarshal(create.body, &view); err != nil {
		t.Fatalf("decode grant view: %v", err)
	}

	apply := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"token": view.Token, "item_hash": view.Items[0].ItemHash},
		map[string]string{"id": view.ID.String(), "itemId": view.Items[0].ItemID.String()})
	if apply.status != http.StatusOK {
		t.Fatalf("apply = %d %s", apply.status, apply.body)
	}
	var result struct {
		Status string `json:"status"`
		Result struct {
			WorkID        string    `json:"work_id"`
			Title         string    `json:"title"`
			ContentFormat string    `json:"content_format"`
			FormatFamily  string    `json:"format_family"`
			Status        string    `json:"status"`
			AccountName   string    `json:"account_name"`
			Revision      int       `json:"revision"`
			UpdatedAt     string    `json:"updated_at"`
		} `json:"result"`
		ResultDigest string `json:"result_digest"`
	}
	if err := json.Unmarshal(apply.body, &result); err != nil {
		t.Fatalf("decode apply result: %v", err)
	}
	if result.Status != "succeeded" {
		t.Fatalf("status = %s, want succeeded", result.Status)
	}
	if result.Result.WorkID != view.Items[0].ItemID.String() {
		t.Fatalf("result work_id = %s, want %s", result.Result.WorkID, view.Items[0].ItemID)
	}
	if result.Result.Title != "B11 授权测试作品" {
		t.Fatalf("result title = %q, want 真实作品标题", result.Result.Title)
	}
	if result.Result.ContentFormat != "long_article" {
		t.Fatalf("result content_format = %q", result.Result.ContentFormat)
	}
	if result.Result.Status != "drafting" {
		t.Fatalf("result status = %q", result.Result.Status)
	}
	if result.Result.AccountName != "B11 授权测试账号" {
		t.Fatalf("result account_name = %q", result.Result.AccountName)
	}
	if result.Result.Revision != 1 || result.Result.UpdatedAt == "" {
		t.Fatalf("result revision/updated_at = %d/%q", result.Result.Revision, result.Result.UpdatedAt)
	}
	if result.ResultDigest == "" {
		t.Fatal("result_digest 必须非空")
	}

	var succeeded int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM agent_batch_grant_item_audit WHERE grant_id=$1 AND item_id=$2 AND status='succeeded'`,
		view.ID, view.Items[0].ItemID).Scan(&succeeded); err != nil {
		t.Fatal(err)
	}
	if succeeded != 1 {
		t.Fatalf("succeeded 审计 = %d, want 1", succeeded)
	}

	// token 明文不得落库 / 落审计。
	var plaintext int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM agent_batch_grant_item_audit WHERE grant_id=$1 AND (item_hash LIKE '%'||$2||'%' OR result_digest LIKE '%'||$2||'%')`,
		view.ID, view.Token).Scan(&plaintext); err != nil {
		t.Fatal(err)
	}
	if plaintext != 0 {
		t.Fatal("token 明文不得写入逐项审计")
	}
}

// TestAgentGrantApplyRejectsMissingOrDeletedWork：对象不存在 / 已删除不得当成功，落 failed 审计。
func TestAgentGrantApplyRejectsMissingOrDeletedWork(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentGrantFeatureFlag)
	owner := ownerIdentity(t)
	workID := seedGrantWork(t)
	items := []map[string]string{{"item_id": workID.String(), "item_hash": ""}}

	create := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST", "/api/v1/agent/grants", grantCreateBody(agentGrantActionReadonly, items), nil)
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

	// 软删除作品（对象已不存在于可见集合）。
	if _, err := env.srv.db.Exec(context.Background(),
		`UPDATE work SET deleted_at=now() WHERE id=$1`, workID); err != nil {
		t.Fatal(err)
	}

	apply := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"token": view.Token, "item_hash": view.Items[0].ItemHash},
		map[string]string{"id": view.ID.String(), "itemId": workID.String()})
	assertShareErr(t, apply, "grant_item_not_found")

	var failed int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM agent_batch_grant_item_audit WHERE grant_id=$1 AND item_id=$2 AND status='failed' AND error_code='work_not_found'`,
		view.ID, workID).Scan(&failed); err != nil {
		t.Fatal(err)
	}
	if failed != 1 {
		t.Fatalf("failed 审计 = %d, want 1（不存在/删除对象不得当成功）", failed)
	}

	// 失败项不消费授权；未标记 consumed_at。
	var consumedAt *time.Time
	if err := env.srv.db.QueryRow(context.Background(), `SELECT consumed_at FROM agent_batch_grant WHERE id=$1`, view.ID).Scan(&consumedAt); err != nil {
		t.Fatal(err)
	}
	if consumedAt != nil {
		t.Fatal("存在失败项时授权不得标记消费完毕")
	}
}

// TestAgentGrantApplyRejectsChangedObject：授权后对象状态变化即清单失效，落 failed 审计。
func TestAgentGrantApplyRejectsChangedObject(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentGrantFeatureFlag)
	owner := ownerIdentity(t)
	workID := seedGrantWork(t)
	items := []map[string]string{{"item_id": workID.String(), "item_hash": ""}}

	create := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST", "/api/v1/agent/grants", grantCreateBody(agentGrantActionReadonly, items), nil)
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

	// 授权后改动标题 / 版本 / 更新时间 → 规范哈希变化。
	if _, err := env.srv.db.Exec(context.Background(),
		`UPDATE work SET title='授权后改后的标题', revision=2, updated_at=now() WHERE id=$1`, workID); err != nil {
		t.Fatal(err)
	}

	apply := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"token": view.Token, "item_hash": view.Items[0].ItemHash},
		map[string]string{"id": view.ID.String(), "itemId": workID.String()})
	assertShareErr(t, apply, "grant_manifest_mismatch")

	var failed int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM agent_batch_grant_item_audit WHERE grant_id=$1 AND item_id=$2 AND status='failed' AND error_code='grant_manifest_mismatch'`,
		view.ID, workID).Scan(&failed); err != nil {
		t.Fatal(err)
	}
	if failed != 1 {
		t.Fatalf("变更对象 failed 审计 = %d, want 1", failed)
	}
}

// TestAgentGrantCreateRejectsUnknownItem：清单引用不存在 / 跨工作区对象时拒绝创建授权。
func TestAgentGrantCreateRejectsUnknownItem(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentGrantFeatureFlag)
	owner := ownerIdentity(t)
	unknownID := uuid.NewString()
	items := []map[string]string{{"item_id": unknownID, "item_hash": ""}}

	create := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST", "/api/v1/agent/grants", grantCreateBody(agentGrantActionReadonly, items), nil)
	assertShareErr(t, create, "grant_item_not_found")

	var grantRows int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM agent_batch_grant WHERE $1 = ANY(item_ids)`, unknownID).Scan(&grantRows); err != nil {
		t.Fatal(err)
	}
	if grantRows != 0 {
		t.Fatal("不存在对象不得登记进授权清单")
	}
}

// TestAgentGrantReadonlyNoWriteOrPublishPath：授权切片源码不得引入写入 / 草稿入库 / 外部发布路径。
func TestAgentGrantReadonlyNoWriteOrPublishPath(t *testing.T) {
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("runtime.Caller 失败")
	}
	src, err := os.ReadFile(filepath.Join(filepath.Dir(file), "agent_grants.go"))
	if err != nil {
		t.Fatal(err)
	}
	// 业务动作白名单只允许 readonly；写入 / 发布 / 外发动词不得出现在允许动作常量里。
	forbidden := []string{"\"publish\"", "\"draft\"", "\"send\"", "\"push\"", "\"export\"", "\"submit\"", "\"delete\"", "\"create\"", "\"update\""}
	for _, word := range forbidden {
		if strings.Contains(string(src), word) {
			t.Fatalf("授权切片源码出现写入/发布动作 %q", word)
		}
	}
	// 只读查询函数不得对业务表做写操作。
	lookup := string(src[strings.Index(string(src), "func (s *Server) lookupAgentGrantWork"):])
	for _, writeVerb := range []string{"INSERT INTO work", "UPDATE work", "DELETE FROM work", "INSERT INTO platform_account", "UPDATE platform_account"} {
		if strings.Contains(lookup, writeVerb) {
			t.Fatalf("只读查询链路出现业务表写操作 %q", writeVerb)
		}
	}
}
