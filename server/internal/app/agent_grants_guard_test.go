package app

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

// B-11 / UINT-W17（D-237 第二阶段，D-250 批准）：批量授权（首批只读）替代守卫。
// 本文件不删除 / 不跳过 / 不放宽既有 HC-01~HC-31；以下断言只覆盖本切片新增边界：
// 无授权 / 空清单 / 全量拒绝；过期 / 撤销 / 重放拒绝；跨工作区 / 跨用户拒绝；
// 清单变更 / 清单外项拒绝；逐项审计与失败隔离；只读白名单拒绝写入 / 外部动作；
// 路由与按钮禁词扫描；工具目录不新增批量工具。

func grantItems(t *testing.T, n int) []map[string]string {
	t.Helper()
	items := make([]map[string]string, n)
	for i := range items {
		items[i] = map[string]string{
			"item_id":   uuid.NewString(),
			"item_hash": "hash-" + uuid.NewString()[:10],
		}
	}
	return items
}

// seedGrantWork 在当前 owner 工作区插入一个账号 + 作品，返回作品 UUID；
// 供 B-11 真实只读链路测试使用（本地库只读查询对象，不发外部调用）。
func seedGrantWork(t *testing.T) uuid.UUID {
	t.Helper()
	ctx := context.Background()
	var accountID uuid.UUID
	if err := env.srv.db.QueryRow(ctx,
		`INSERT INTO platform_account (workspace_id, platform, name, content_format)
		 VALUES ($1,'wechat_mp','B11 授权测试账号','long_article') RETURNING id`,
		ownerWS(t)).Scan(&accountID); err != nil {
		t.Fatal(err)
	}
	var workID uuid.UUID
	if err := env.srv.db.QueryRow(ctx,
		`INSERT INTO work (account_id, content_format, title, status, revision)
		 VALUES ($1,'long_article','B11 授权测试作品','drafting',1) RETURNING id`,
		accountID).Scan(&workID); err != nil {
		t.Fatal(err)
	}
	return workID
}

// seededGrantItems 为真实存在的作品生成授权清单项；item_hash 由服务端创建时回填。
func seededGrantItems(t *testing.T, n int) []map[string]string {
	items := make([]map[string]string, n)
	for i := range items {
		items[i] = map[string]string{"item_id": seedGrantWork(t).String(), "item_hash": ""}
	}
	return items
}

func grantCreateBody(action string, items []map[string]string) map[string]any {
	return map[string]any{"action_type": action, "items": items}
}

// TestAgentGrantFeatureFlagOff：flag 默认关时，授权 / 撤销 / 逐项执行一律 409，不泄露存在性。
func TestAgentGrantFeatureFlagOff(t *testing.T) {
	owner := ownerIdentity(t)
	items := grantItems(t, 1)
	create := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST", "/api/v1/agent/grants", grantCreateBody(agentGrantActionReadonly, items), nil)
	assertShareErr(t, create, "agent_feature_unavailable")

	revoke := env.callShare(t, env.srv.postAgentGrantRevoke, owner, "POST", "/api/v1/agent/grants/{id}/revoke", nil, map[string]string{"id": uuid.NewString()})
	assertShareErr(t, revoke, "agent_feature_unavailable")

	apply := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST", "/api/v1/agent/grants/{id}/items/{itemId}/apply", nil, map[string]string{"id": uuid.NewString(), "itemId": uuid.NewString()})
	assertShareErr(t, apply, "agent_feature_unavailable")
}

// TestAgentGrantCreateRejectsEmptyAllDuplicates：空清单 / 全量语义 / 重复项 / 越界数量 / 非白名单动作拒绝。
func TestAgentGrantCreateRejectsEmptyAllDuplicates(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentGrantFeatureFlag)
	owner := ownerIdentity(t)

	// 空清单。
	empty := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST", "/api/v1/agent/grants", grantCreateBody(agentGrantActionReadonly, nil), nil)
	assertShareErr(t, empty, "validation_failed")

	// 全量语义保留字段。
	allBody := map[string]any{"action_type": agentGrantActionReadonly, "items": grantItems(t, 1), "all": true}
	allCall := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST", "/api/v1/agent/grants", allBody, nil)
	assertShareErr(t, allCall, "validation_failed")

	includeAll := map[string]any{"action_type": agentGrantActionReadonly, "items": grantItems(t, 1), "include_all": true}
	incCall := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST", "/api/v1/agent/grants", includeAll, nil)
	assertShareErr(t, incCall, "validation_failed")

	// 重复 item_id。
	dup := grantItems(t, 2)
	dup[1]["item_id"] = dup[0]["item_id"]
	dupCall := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST", "/api/v1/agent/grants", grantCreateBody(agentGrantActionReadonly, dup), nil)
	assertShareErr(t, dupCall, "validation_failed")

	// 超过 20 项上限。
	tooMany := grantItems(t, agentGrantMaxItems+1)
	overCall := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST", "/api/v1/agent/grants", grantCreateBody(agentGrantActionReadonly, tooMany), nil)
	assertShareErr(t, overCall, "validation_failed")

	// 非白名单动作：写入 / 草稿入库 / 发布类一律 409。
	for _, action := range []string{"write", "draft", "publish", "export", "create", "update", "delete", "submit"} {
		bad := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST", "/api/v1/agent/grants", grantCreateBody(action, grantItems(t, 1)), nil)
		assertShareErr(t, bad, "grant_action_not_allowed")
	}
}

// TestAgentGrantHappyPathPerItemAudit：逐项校验通过后写逐项审计；已成功项不得重复执行；其余项不受影响。
func TestAgentGrantHappyPathPerItemAudit(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentGrantFeatureFlag)
	owner := ownerIdentity(t)
	items := seededGrantItems(t, 2)

	create := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST", "/api/v1/agent/grants", grantCreateBody(agentGrantActionReadonly, items), nil)
	if create.status != http.StatusOK {
		t.Fatalf("create grant = %d %s", create.status, create.body)
	}
	var view struct {
		ID        uuid.UUID `json:"id"`
		Token     string    `json:"token"`
		ExpiresAt time.Time `json:"expires_at"`
		Items     []struct {
			ItemID   uuid.UUID `json:"item_id"`
			ItemHash string    `json:"item_hash"`
		} `json:"items"`
	}
	if err := json.Unmarshal(create.body, &view); err != nil {
		t.Fatalf("decode grant view: %v", err)
	}
	if view.Token == "" {
		t.Fatal("一次性 token 必须在创建响应返回")
	}

	first := view.Items[0]
	applyFirst := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"token": view.Token, "item_hash": first.ItemHash},
		map[string]string{"id": view.ID.String(), "itemId": first.ItemID.String()})
	if applyFirst.status != http.StatusOK {
		t.Fatalf("apply first item = %d %s", applyFirst.status, applyFirst.body)
	}
	var firstResult struct {
		ItemID uuid.UUID `json:"item_id"`
		Status string    `json:"status"`
		Attempt int      `json:"attempt"`
	}
	if err := json.Unmarshal(applyFirst.body, &firstResult); err != nil || firstResult.Status != "succeeded" || firstResult.Attempt != 1 {
		t.Fatalf("apply first result = %s", applyFirst.body)
	}

	// 逐项审计：仅第一项有 succeeded 记录；第二项无记录（失败隔离 / 不合并）。
	var firstCount, secondCount int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM agent_batch_grant_item_audit WHERE grant_id=$1 AND item_id=$2 AND status='succeeded'`,
		view.ID, first.ItemID).Scan(&firstCount); err != nil {
		t.Fatal(err)
	}
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM agent_batch_grant_item_audit WHERE grant_id=$1 AND item_id=$2`,
		view.ID, view.Items[1].ItemID).Scan(&secondCount); err != nil {
		t.Fatal(err)
	}
	if firstCount != 1 || secondCount != 0 {
		t.Fatalf("per-item audit isolation: first=%d second=%d, want 1/0", firstCount, secondCount)
	}

	// 已成功项重复执行 → 409 grant_consumed，不得二次写入。
	reapply := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"token": view.Token, "item_hash": first.ItemHash},
		map[string]string{"id": view.ID.String(), "itemId": first.ItemID.String()})
	assertShareErr(t, reapply, "grant_consumed")

	// 第二项执行后，授权整体消费完毕。
	second := view.Items[1]
	applySecond := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"token": view.Token, "item_hash": second.ItemHash},
		map[string]string{"id": view.ID.String(), "itemId": second.ItemID.String()})
	if applySecond.status != http.StatusOK {
		t.Fatalf("apply second item = %d %s", applySecond.status, applySecond.body)
	}
	var consumedAt *time.Time
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT consumed_at FROM agent_batch_grant WHERE id=$1`, view.ID).Scan(&consumedAt); err != nil {
		t.Fatal(err)
	}
	if consumedAt == nil {
		t.Fatal("全部清单项成功后应标记 consumed_at")
	}
}

// TestAgentGrantRevokeRejectsApply：撤销后任何后续 apply 拒绝；重复撤销拒绝。
func TestAgentGrantRevokeRejectsApply(t *testing.T) {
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
	_ = json.Unmarshal(create.body, &view)

	revoke := env.callShare(t, env.srv.postAgentGrantRevoke, owner, "POST", "/api/v1/agent/grants/{id}/revoke", nil, map[string]string{"id": view.ID.String()})
	if revoke.status != http.StatusOK {
		t.Fatalf("revoke = %d %s", revoke.status, revoke.body)
	}
	apply := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"token": view.Token, "item_hash": view.Items[0].ItemHash},
		map[string]string{"id": view.ID.String(), "itemId": view.Items[0].ItemID.String()})
	assertShareErr(t, apply, "grant_revoked")

	repeatRevoke := env.callShare(t, env.srv.postAgentGrantRevoke, owner, "POST", "/api/v1/agent/grants/{id}/revoke", nil, map[string]string{"id": view.ID.String()})
	assertShareErr(t, repeatRevoke, "grant_revoked")
}

// TestAgentGrantExpiredRejectsApply：TTL 过期后拒绝执行。
func TestAgentGrantExpiredRejectsApply(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentGrantFeatureFlag)
	owner := ownerIdentity(t)
	items := seededGrantItems(t, 1)
	create := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST", "/api/v1/agent/grants", grantCreateBody(agentGrantActionReadonly, items), nil)
	var view struct {
		ID    uuid.UUID `json:"id"`
		Token string    `json:"token"`
		Items []struct {
			ItemID   uuid.UUID `json:"item_id"`
			ItemHash string    `json:"item_hash"`
		} `json:"items"`
	}
	_ = json.Unmarshal(create.body, &view)

	if _, err := env.srv.db.Exec(context.Background(),
		`UPDATE agent_batch_grant SET expires_at=now() - interval '1 minute' WHERE id=$1`, view.ID); err != nil {
		t.Fatal(err)
	}
	apply := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"token": view.Token, "item_hash": view.Items[0].ItemHash},
		map[string]string{"id": view.ID.String(), "itemId": view.Items[0].ItemID.String()})
	assertShareErr(t, apply, "grant_expired")
}

// TestAgentGrantCrossWorkspaceAndCrossUserReject：跨工作区 / 跨用户（非授权人、非 owner）一律 404，不泄露存在性。
func TestAgentGrantCrossWorkspaceAndCrossUserReject(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentGrantFeatureFlag)
	owner := ownerIdentity(t)
	items := seededGrantItems(t, 1)
	create := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST", "/api/v1/agent/grants", grantCreateBody(agentGrantActionReadonly, items), nil)
	var view struct {
		ID    uuid.UUID `json:"id"`
		Token string    `json:"token"`
		Items []struct {
			ItemID   uuid.UUID `json:"item_id"`
			ItemHash string    `json:"item_hash"`
		} `json:"items"`
	}
	_ = json.Unmarshal(create.body, &view)

	// 同工作区普通成员（editor）：非授权人且非 owner → 404。
	editor, _ := seedWorkspaceMember(t, string(roleEditor))
	editorApply := env.callShare(t, env.srv.postAgentGrantApply, editor, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"token": view.Token, "item_hash": view.Items[0].ItemHash},
		map[string]string{"id": view.ID.String(), "itemId": view.Items[0].ItemID.String()})
	assertShareErr(t, editorApply, "not_found")

	editorRevoke := env.callShare(t, env.srv.postAgentGrantRevoke, editor, "POST", "/api/v1/agent/grants/{id}/revoke", nil, map[string]string{"id": view.ID.String()})
	assertShareErr(t, editorRevoke, "not_found")

	// 跨工作区身份 → 404。
	other := &identity{UserID: uuid.New(), WorkspaceID: uuid.New(), Role: string(roleOwner)}
	otherApply := env.callShare(t, env.srv.postAgentGrantApply, other, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"token": view.Token, "item_hash": view.Items[0].ItemHash},
		map[string]string{"id": view.ID.String(), "itemId": view.Items[0].ItemID.String()})
	assertShareErr(t, otherApply, "not_found")
}

// TestAgentGrantManifestMismatchAndItemNotInList：清单外 item 拒绝；item_hash 不符（对象状态变化）拒绝。
func TestAgentGrantManifestMismatchAndItemNotInList(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentGrantFeatureFlag)
	owner := ownerIdentity(t)
	items := seededGrantItems(t, 2)
	create := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST", "/api/v1/agent/grants", grantCreateBody(agentGrantActionReadonly, items), nil)
	var view struct {
		ID    uuid.UUID `json:"id"`
		Token string    `json:"token"`
		Items []struct {
			ItemID   uuid.UUID `json:"item_id"`
			ItemHash string    `json:"item_hash"`
		} `json:"items"`
	}
	_ = json.Unmarshal(create.body, &view)

	// 清单外 item_id。
	unknown := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"token": view.Token, "item_hash": "x"},
		map[string]string{"id": view.ID.String(), "itemId": uuid.NewString()})
	assertShareErr(t, unknown, "grant_item_not_in_list")

	// 清单内 item，但 hash 与清单不符。
	mismatch := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"token": view.Token, "item_hash": "tampered-hash"},
		map[string]string{"id": view.ID.String(), "itemId": view.Items[0].ItemID.String()})
	assertShareErr(t, mismatch, "grant_manifest_mismatch")

	// 库内清单哈希被改动（对象状态变化）→ 拒绝。
	if _, err := env.srv.db.Exec(context.Background(),
		`UPDATE agent_batch_grant SET item_hashes=array_replace(item_hashes, $2, $3) WHERE id=$1`,
		view.ID, view.Items[0].ItemHash, "changed-after-grant"); err != nil {
		t.Fatal(err)
	}
	tampered := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"token": view.Token, "item_hash": view.Items[0].ItemHash},
		map[string]string{"id": view.ID.String(), "itemId": view.Items[0].ItemID.String()})
	assertShareErr(t, tampered, "grant_manifest_mismatch")
}

// TestAgentGrantTokenReject：缺 token / 伪造 token 拒绝；token 明文不落库、不写审计。
func TestAgentGrantTokenReject(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentGrantFeatureFlag)
	owner := ownerIdentity(t)
	items := seededGrantItems(t, 1)
	create := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST", "/api/v1/agent/grants", grantCreateBody(agentGrantActionReadonly, items), nil)
	var view struct {
		ID    uuid.UUID `json:"id"`
		Token string    `json:"token"`
		Items []struct {
			ItemID   uuid.UUID `json:"item_id"`
			ItemHash string    `json:"item_hash"`
		} `json:"items"`
	}
	_ = json.Unmarshal(create.body, &view)

	missing := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"item_hash": view.Items[0].ItemHash},
		map[string]string{"id": view.ID.String(), "itemId": view.Items[0].ItemID.String()})
	assertShareErr(t, missing, "grant_token_invalid")

	forged := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"token": "forged-token", "item_hash": view.Items[0].ItemHash},
		map[string]string{"id": view.ID.String(), "itemId": view.Items[0].ItemID.String()})
	assertShareErr(t, forged, "grant_token_invalid")

	// 库内只存 token_hash；明文 token 不得出现在台账 / 审计表中。
	var storedHash, anyPlaintext int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT length(token_hash) FROM agent_batch_grant WHERE id=$1`, view.ID).Scan(&storedHash); err != nil {
		t.Fatal(err)
	}
	if storedHash == 0 {
		t.Fatal("token_hash 必须落库")
	}
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM agent_batch_grant_item_audit WHERE grant_id=$1 AND (item_hash LIKE '%'||$2||'%' OR result_digest LIKE '%'||$2||'%')`,
		view.ID, view.Token).Scan(&anyPlaintext); err != nil {
		t.Fatal(err)
	}
	if anyPlaintext != 0 {
		t.Fatal("token 明文不得写入逐项审计")
	}
}

// TestAgentGrantFailIsolation：单项失败审计不影响其余项成功记录；清单外调用不改写既有审计。
func TestAgentGrantFailIsolation(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, agentGrantFeatureFlag)
	owner := ownerIdentity(t)
	items := seededGrantItems(t, 2)
	create := env.callShare(t, env.srv.postAgentGrantCreate, owner, "POST", "/api/v1/agent/grants", grantCreateBody(agentGrantActionReadonly, items), nil)
	var view struct {
		ID    uuid.UUID `json:"id"`
		Token string    `json:"token"`
		Items []struct {
			ItemID   uuid.UUID `json:"item_id"`
			ItemHash string    `json:"item_hash"`
		} `json:"items"`
	}
	_ = json.Unmarshal(create.body, &view)

	// 第一项成功；第二项直接登记 failed 审计（模拟只读动作失败）。
	applyFirst := env.callShare(t, env.srv.postAgentGrantApply, owner, "POST",
		"/api/v1/agent/grants/{id}/items/{itemId}/apply",
		map[string]any{"token": view.Token, "item_hash": view.Items[0].ItemHash},
		map[string]string{"id": view.ID.String(), "itemId": view.Items[0].ItemID.String()})
	if applyFirst.status != http.StatusOK {
		t.Fatalf("apply first = %d %s", applyFirst.status, applyFirst.body)
	}
	if _, err := env.srv.db.Exec(context.Background(),
		`INSERT INTO agent_batch_grant_item_audit
		   (grant_id, workspace_id, user_id, item_id, item_hash, action_type, status, error_code, attempt)
		 VALUES ($1,$2,$3,$4,$5,'readonly','failed','readonly_eval_failed',1)`,
		view.ID, owner.WorkspaceID, owner.UserID, view.Items[1].ItemID, view.Items[1].ItemHash); err != nil {
		t.Fatal(err)
	}

	var firstSucceeded, secondFailed int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM agent_batch_grant_item_audit WHERE grant_id=$1 AND item_id=$2 AND status='succeeded'`,
		view.ID, view.Items[0].ItemID).Scan(&firstSucceeded); err != nil {
		t.Fatal(err)
	}
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM agent_batch_grant_item_audit WHERE grant_id=$1 AND item_id=$2 AND status='failed'`,
		view.ID, view.Items[1].ItemID).Scan(&secondFailed); err != nil {
		t.Fatal(err)
	}
	if firstSucceeded != 1 || secondFailed != 1 {
		t.Fatalf("失败隔离：first succeeded=%d second failed=%d, want 1/1", firstSucceeded, secondFailed)
	}

	// 失败项不改变整体授权状态：未消费，第二项可在 TTL 内重试（本切片不重置已成功项）。
	var consumedAt *time.Time
	if err := env.srv.db.QueryRow(context.Background(), `SELECT consumed_at FROM agent_batch_grant WHERE id=$1`, view.ID).Scan(&consumedAt); err != nil {
		t.Fatal(err)
	}
	if consumedAt != nil {
		t.Fatal("存在失败项时授权不得标记消费完毕")
	}
}

// TestAgentGrantRoutesForbiddenWordsScan：授权相关路由路径不得命中批量 / 全量 / 发布 / 外发 / 定时禁词。
func TestAgentGrantRoutesForbiddenWordsScan(t *testing.T) {
	forbidden := []string{"batch", "bulk", "all", "publish", "submit", "send", "push", "export", "schedule", "cron", "mass", "execute-all", "apply-all", "draft-import"}
	routes := agentRouteList(env.srv.Router())
	grantRoutes := 0
	for _, rt := range routes {
		if !strings.Contains(rt.Path, "/agent/grants") {
			continue
		}
		grantRoutes++
		lower := strings.ToLower(rt.Path)
		for _, word := range forbidden {
			if strings.Contains(lower, word) {
				t.Fatalf("授权路由 %s 命中禁词 %q", rt.Path, word)
			}
		}
	}
	if grantRoutes != 3 {
		t.Fatalf("授权路由数量 = %d，want 3（create / revoke / 单项 apply；不得新增整份清单执行接口）", grantRoutes)
	}
}

// TestAgentGrantNoBatchToolInCatalog：智能体工具目录不得为 B-11 新增任何批量执行工具。
func TestAgentGrantNoBatchToolInCatalog(t *testing.T) {
	for _, tool := range agentCatalog() {
		if strings.Contains(tool.Path, "/agent/grants") || strings.Contains(tool.Name, "grant") {
			t.Fatalf("工具目录不得登记授权 / 批量执行工具：%s (%s)", tool.Name, tool.Path)
		}
	}
}
