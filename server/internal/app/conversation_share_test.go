package app

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

// B-06 / D-238：对话共享权限矩阵。默认不共享；未共享对话对其他成员（含管理员视角）不可见；
// 共享仅面向工作区内显式选择的成员；写操作审计落库。
// 路由挂载由 UINT-W3 在 server.go 鉴权分组内调用 registerConversationShareRoutes；
// 这里按既有在途工单惯例直接调用 handler + ctxMember 身份注入，不依赖路由已注册。

type shareCall struct {
	status int
	body   []byte
}

func (env *testEnv) callShare(t *testing.T, h handlerFunc, id *identity, method, path string, body any, params map[string]string) shareCall {
	t.Helper()
	var rdr io.Reader
	if body != nil {
		b, _ := json.Marshal(body)
		rdr = bytes.NewReader(b)
	}
	req := httptest.NewRequest(method, path, rdr)
	routeCtx := chi.NewRouteContext()
	for k, v := range params {
		routeCtx.URLParams.Add(k, v)
	}
	req = req.WithContext(context.WithValue(req.Context(), chi.RouteCtxKey, routeCtx))
	req = req.WithContext(context.WithValue(req.Context(), ctxMember, id))
	rr := httptest.NewRecorder()
	env.srv.h(h)(rr, req)
	return shareCall{status: rr.Code, body: rr.Body.Bytes()}
}

func assertShareErr(t *testing.T, call shareCall, wantCode string) {
	t.Helper()
	if call.status == http.StatusOK {
		t.Fatalf("want error %s, got 200: %s", wantCode, call.body)
	}
	var payload struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	if err := json.Unmarshal(call.body, &payload); err != nil {
		t.Fatalf("error body: %v / %s", err, call.body)
	}
	if payload.Error.Code != wantCode {
		t.Fatalf("error code = %s, want %s; body=%s", payload.Error.Code, wantCode, call.body)
	}
}

func ownerIdentity(t *testing.T) *identity {
	t.Helper()
	return &identity{UserID: uuid.MustParse(ownerUserID(t)), WorkspaceID: ownerWS(t), Role: "owner"}
}

// seedWorkspaceMember 直接在当前工作区插入一名指定角色成员，返回身份与用户 ID。
// 不经过 HTTP 邀请/会话链路，避免受并行工单的会话角色变更影响。
func seedWorkspaceMember(t *testing.T, role string) (*identity, uuid.UUID) {
	t.Helper()
	ctx := context.Background()
	var userID uuid.UUID
	if err := env.srv.db.QueryRow(ctx,
		`INSERT INTO app_user (username, password_hash) VALUES ($1, 'x') RETURNING id`,
		"cs-"+role+"-"+uuid.NewString()[:8]).Scan(&userID); err != nil {
		t.Fatal(err)
	}
	ws := ownerWS(t)
	if _, err := env.srv.db.Exec(ctx,
		`INSERT INTO workspace_member (workspace_id, user_id, role, status) VALUES ($1,$2,$3,'active')`,
		ws, userID, role); err != nil {
		t.Fatal(err)
	}
	return &identity{UserID: userID, WorkspaceID: ws, Role: role}, userID
}

// TestConversationShareFeatureFlagOff：flag 默认关时，共享/导出入口一律 409，不泄露存在性。
func TestConversationShareFeatureFlagOff(t *testing.T) {
	owner := ownerIdentity(t)
	conv := env.createConversation(t, map[string]any{})
	t.Cleanup(func() { deleteConversations(t, conv.ID) })

	create := env.callShare(t, env.srv.createConversationShare, owner, "POST",
		"/api/v1/agent/conversations/"+conv.ID.String()+"/shares",
		map[string]any{"shared_with_user_id": owner.UserID.String(), "permission": "readonly"},
		map[string]string{"id": conv.ID.String()})
	assertShareErr(t, create, "agent_feature_unavailable")

	list := env.callShare(t, env.srv.listSharedConversations, owner, "GET", "/api/v1/agent/shared-conversations", nil, nil)
	assertShareErr(t, list, "agent_feature_unavailable")

	export := env.callShare(t, env.srv.exportConversation, owner, "GET",
		"/api/v1/agent/conversations/"+conv.ID.String()+"/export?format=markdown", nil,
		map[string]string{"id": conv.ID.String()})
	assertShareErr(t, export, "agent_feature_unavailable")
}

// TestConversationSharePermissionMatrix：owner / editor / viewer / 被共享人 / 非共享人 可见性与写权限。
func TestConversationSharePermissionMatrix(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, "conversation_share")
	owner := ownerIdentity(t)
	ownerConv := env.createConversation(t, map[string]any{})
	t.Cleanup(func() { deleteConversations(t, ownerConv.ID) })

	editorIdentity, editorID := seedWorkspaceMember(t, "editor")
	viewerIdentity, _ := seedWorkspaceMember(t, "viewer")

	// 未共享：editor / viewer 读取共享记录与导出均 404，不泄露对话存在性。
	assertShareErr(t, env.callShare(t, env.srv.listConversationShares, editorIdentity, "GET",
		"/api/v1/agent/conversations/"+ownerConv.ID.String()+"/shares", nil,
		map[string]string{"id": ownerConv.ID.String()}), "not_found")
	assertShareErr(t, env.callShare(t, env.srv.listConversationShares, viewerIdentity, "GET",
		"/api/v1/agent/conversations/"+ownerConv.ID.String()+"/shares", nil,
		map[string]string{"id": ownerConv.ID.String()}), "not_found")
	assertShareErr(t, env.callShare(t, env.srv.exportConversation, viewerIdentity, "GET",
		"/api/v1/agent/conversations/"+ownerConv.ID.String()+"/export?format=json", nil,
		map[string]string{"id": ownerConv.ID.String()}), "not_found")

	var editorShared []sharedConversationDTO
	editorList := env.callShare(t, env.srv.listSharedConversations, editorIdentity, "GET", "/api/v1/agent/shared-conversations", nil, nil)
	if editorList.status != http.StatusOK {
		t.Fatalf("editor 共享列表: %d %s", editorList.status, editorList.body)
	}
	if err := json.Unmarshal(editorList.body, &editorShared); err != nil {
		t.Fatal(err)
	}
	if len(editorShared) != 0 {
		t.Fatal("未共享对话不应出现在「共享给我」列表")
	}

	// 本人创建共享给 editor（readonly）。
	create := env.callShare(t, env.srv.createConversationShare, owner, "POST",
		"/api/v1/agent/conversations/"+ownerConv.ID.String()+"/shares",
		map[string]any{"shared_with_user_id": editorID.String(), "permission": "readonly"},
		map[string]string{"id": ownerConv.ID.String()})
	if create.status != http.StatusOK {
		t.Fatalf("创建共享: %d %s", create.status, create.body)
	}
	var share conversationShareDTO
	if err := json.Unmarshal(create.body, &share); err != nil {
		t.Fatal(err)
	}
	if !share.Active || share.SharedWithUserID != editorID {
		t.Fatalf("共享记录异常：%+v", share)
	}

	// 本人列表可见全部记录；editor 仅见自己的记录；viewer 不可见。
	var ownerShares []conversationShareDTO
	ownerList := env.callShare(t, env.srv.listConversationShares, owner, "GET",
		"/api/v1/agent/conversations/"+ownerConv.ID.String()+"/shares", nil,
		map[string]string{"id": ownerConv.ID.String()})
	if err := json.Unmarshal(ownerList.body, &ownerShares); err != nil {
		t.Fatal(err)
	}
	if len(ownerShares) != 1 {
		t.Fatalf("本人共享列表=%d 条，want 1", len(ownerShares))
	}
	var editorShares []conversationShareDTO
	editorShareList := env.callShare(t, env.srv.listConversationShares, editorIdentity, "GET",
		"/api/v1/agent/conversations/"+ownerConv.ID.String()+"/shares", nil,
		map[string]string{"id": ownerConv.ID.String()})
	if err := json.Unmarshal(editorShareList.body, &editorShares); err != nil {
		t.Fatal(err)
	}
	if len(editorShares) != 1 || editorShares[0].SharedWithUserID != editorID {
		t.Fatalf("被共享人列表异常：%+v", editorShares)
	}
	assertShareErr(t, env.callShare(t, env.srv.listConversationShares, viewerIdentity, "GET",
		"/api/v1/agent/conversations/"+ownerConv.ID.String()+"/shares", nil,
		map[string]string{"id": ownerConv.ID.String()}), "not_found")

	// editor 出现在「共享给我」；viewer 不在。
	editorList = env.callShare(t, env.srv.listSharedConversations, editorIdentity, "GET", "/api/v1/agent/shared-conversations", nil, nil)
	if err := json.Unmarshal(editorList.body, &editorShared); err != nil {
		t.Fatal(err)
	}
	if len(editorShared) != 1 || editorShared[0].ConversationID != ownerConv.ID {
		t.Fatalf("共享给我列表异常：%+v", editorShared)
	}
	var viewerShared []sharedConversationDTO
	viewerList := env.callShare(t, env.srv.listSharedConversations, viewerIdentity, "GET", "/api/v1/agent/shared-conversations", nil, nil)
	if err := json.Unmarshal(viewerList.body, &viewerShared); err != nil {
		t.Fatal(err)
	}
	if len(viewerShared) != 0 {
		t.Fatal("viewer 不应看到共享对话")
	}

	// 被共享人不能代为创建共享；非接收人（viewer）不能撤销他人的共享。
	// 接收人解除自己共享见 TestConversationShareRecipientCanUnshareSelf。
	assertShareErr(t, env.callShare(t, env.srv.createConversationShare, editorIdentity, "POST",
		"/api/v1/agent/conversations/"+ownerConv.ID.String()+"/shares",
		map[string]any{"shared_with_user_id": viewerIdentity.UserID.String(), "permission": "readonly"},
		map[string]string{"id": ownerConv.ID.String()}), "not_found")
	assertShareErr(t, env.callShare(t, env.srv.revokeConversationShare, viewerIdentity, "DELETE",
		"/api/v1/agent/conversation-shares/"+share.ID.String(), nil,
		map[string]string{"share_id": share.ID.String()}), "not_found")

	// 不能共享给自己。
	assertShareErr(t, env.callShare(t, env.srv.createConversationShare, owner, "POST",
		"/api/v1/agent/conversations/"+ownerConv.ID.String()+"/shares",
		map[string]any{"shared_with_user_id": owner.UserID.String(), "permission": "readonly"},
		map[string]string{"id": ownerConv.ID.String()}), "validation_failed")

	// 审计：share_create 已落库。
	var createAudit int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM agent_conversation_share_audit WHERE conversation_id=$1 AND action='share_create'`,
		ownerConv.ID).Scan(&createAudit); err != nil {
		t.Fatal(err)
	}
	if createAudit != 1 {
		t.Fatalf("share_create 审计=%d，want 1", createAudit)
	}

	// 本人撤销共享；editor 随即不可见。
	revoke := env.callShare(t, env.srv.revokeConversationShare, owner, "DELETE",
		"/api/v1/agent/conversation-shares/"+share.ID.String(), nil,
		map[string]string{"share_id": share.ID.String()})
	if revoke.status != http.StatusOK {
		t.Fatalf("撤销共享: %d %s", revoke.status, revoke.body)
	}
	assertShareErr(t, env.callShare(t, env.srv.listConversationShares, editorIdentity, "GET",
		"/api/v1/agent/conversations/"+ownerConv.ID.String()+"/shares", nil,
		map[string]string{"id": ownerConv.ID.String()}), "not_found")
	editorList = env.callShare(t, env.srv.listSharedConversations, editorIdentity, "GET", "/api/v1/agent/shared-conversations", nil, nil)
	if err := json.Unmarshal(editorList.body, &editorShared); err != nil {
		t.Fatal(err)
	}
	if len(editorShared) != 0 {
		t.Fatal("撤销后不应再出现在共享列表")
	}

	var revokeAudit int
	if err := env.srv.db.QueryRow(context.Background(),
		`SELECT count(*) FROM agent_conversation_share_audit WHERE conversation_id=$1 AND action='share_revoke'`,
		ownerConv.ID).Scan(&revokeAudit); err != nil {
		t.Fatal(err)
	}
	if revokeAudit != 1 {
		t.Fatalf("share_revoke 审计=%d，want 1", revokeAudit)
	}

	// 已过期的共享对接收人不可见（复用已撤销行，置为过期且未撤销）。
	if _, err := env.srv.db.Exec(context.Background(),
		`UPDATE agent_conversation_share
		    SET expires_at = now() - interval '1 hour', revoked_at = NULL
		  WHERE conversation_id=$1 AND shared_with_user_id=$2`,
		ownerConv.ID, editorID); err != nil {
		t.Fatal(err)
	}
	assertShareErr(t, env.callShare(t, env.srv.listConversationShares, editorIdentity, "GET",
		"/api/v1/agent/conversations/"+ownerConv.ID.String()+"/shares", nil,
		map[string]string{"id": ownerConv.ID.String()}), "not_found")
}

// TestConversationShareRecipientCanUnshareSelf：被共享人可解除自己的共享（退出共享）。
func TestConversationShareRecipientCanUnshareSelf(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, "conversation_share")
	owner := ownerIdentity(t)
	ownerConv := env.createConversation(t, map[string]any{})
	t.Cleanup(func() { deleteConversations(t, ownerConv.ID) })

	memberIdentity, memberID := seedWorkspaceMember(t, "editor")

	create := env.callShare(t, env.srv.createConversationShare, owner, "POST",
		"/api/v1/agent/conversations/"+ownerConv.ID.String()+"/shares",
		map[string]any{"shared_with_user_id": memberID.String(), "permission": "comment"},
		map[string]string{"id": ownerConv.ID.String()})
	var share conversationShareDTO
	if err := json.Unmarshal(create.body, &share); err != nil {
		t.Fatal(err)
	}

	// 接收人撤销自己的共享：允许。
	revoke := env.callShare(t, env.srv.revokeConversationShare, memberIdentity, "DELETE",
		"/api/v1/agent/conversation-shares/"+share.ID.String(), nil,
		map[string]string{"share_id": share.ID.String()})
	if revoke.status != http.StatusOK {
		t.Fatalf("接收人撤销共享: %d %s", revoke.status, revoke.body)
	}
	assertShareErr(t, env.callShare(t, env.srv.listConversationShares, memberIdentity, "GET",
		"/api/v1/agent/conversations/"+ownerConv.ID.String()+"/shares", nil,
		map[string]string{"id": ownerConv.ID.String()}), "not_found")
}

// TestConversationShareConcurrentUpsertAndRevoke：同键并发创建/撤销必须幂等收口，
// 不得因 RepeatableRead 的并发更新序列化失败（SQLSTATE 40001）返回 500。
func TestConversationShareConcurrentUpsertAndRevoke(t *testing.T) {
	t.Setenv(agentWorkbenchFeatureEnv, "conversation_share")
	owner := ownerIdentity(t)
	conv := env.createConversation(t, map[string]any{})
	t.Cleanup(func() { deleteConversations(t, conv.ID) })
	_, memberID := seedWorkspaceMember(t, "editor")

	const workers = 6
	start := make(chan struct{})
	created := make(chan shareCall, workers)
	var wg sync.WaitGroup
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			created <- env.callShare(t, env.srv.createConversationShare, owner, "POST",
				"/api/v1/agent/conversations/"+conv.ID.String()+"/shares",
				map[string]any{"shared_with_user_id": memberID.String(), "permission": "readonly"},
				map[string]string{"id": conv.ID.String()})
		}()
	}
	close(start)
	wg.Wait()
	close(created)

	var share conversationShareDTO
	for call := range created {
		if call.status != http.StatusOK {
			t.Fatalf("并发创建共享应全部幂等 200，得到 %d %s", call.status, call.body)
		}
		if share.ID == uuid.Nil {
			if err := json.Unmarshal(call.body, &share); err != nil {
				t.Fatal(err)
			}
		}
	}
	if share.ID == uuid.Nil {
		t.Fatal("并发创建未返回共享 ID")
	}

	start = make(chan struct{})
	revoked := make(chan shareCall, workers)
	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			revoked <- env.callShare(t, env.srv.revokeConversationShare, owner, "DELETE",
				"/api/v1/agent/conversation-shares/"+share.ID.String(), nil,
				map[string]string{"share_id": share.ID.String()})
		}()
	}
	close(start)
	wg.Wait()
	close(revoked)

	okCount, conflictCount := 0, 0
	for call := range revoked {
		switch call.status {
		case http.StatusOK:
			okCount++
		case http.StatusConflict:
			conflictCount++
		default:
			t.Fatalf("并发撤销共享返回异常状态 %d %s", call.status, call.body)
		}
	}
	if okCount != 1 || conflictCount != workers-1 {
		t.Fatalf("并发撤销应 1 成功 %d 冲突，得到 ok=%d conflict=%d", workers-1, okCount, conflictCount)
	}
}
